package com.example.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

data class AgentTurnCallbacks(
    val onPlanUpdate: (List<AgentPlanItem>) -> Unit,
    val onStepUpdate: (List<AgentToolStep>) -> Unit,
    val onTerminalEntry: (TerminalEntry) -> Unit,
    val onFilesChanged: () -> Unit,
    val onRequestApproval: suspend (PendingCommandApproval) -> Boolean,
    val onMemoryChanged: () -> Unit = {},
)

data class AgentTurnResult(
    val content: String,
    val plan: List<AgentPlanItem>,
    val changes: List<AgentFileChange>,
    val toolSteps: List<AgentToolStep>,
    val sources: List<WebSource>,
    val hitMaxRounds: Boolean,
    val modelUsed: String,
    val snapshotId: String?,
)

class AgentRepository(
    private val workspace: WorkspaceRepository,
    private val webSearch: WebSearchClient,
    private val prootBridge: ProotBridgeClient = ProotBridgeClient(),
    private val cloudflareAi: CloudflareAiClient = CloudflareAiClient(),
) {
    private val roundTimeoutMs = 65_000L
    private val maxRounds = 40
    private val maxReadFileChars = 48_000
    private val maxObservationChars = 32_000

    private suspend fun callModel(
        messages: List<AiChatMessage>,
        settings: AppSettings,
        preferJsonResponse: Boolean = true,
    ): Pair<String, String> {
        if (!settings.isAiConfigured) {
            throw IllegalStateException(
                "Cloudflare Workers AI is not configured. Open Settings → AI and add your Account ID and API token.",
            )
        }
        val params = AgentBrain.resolveModelParams(settings)
        val text = withTimeout(roundTimeoutMs) {
            cloudflareAi.chatCompletion(
                accountId = settings.cloudflareAccountId,
                apiKey = settings.cloudflareApiKey,
                model = params.model,
                messages = messages,
                temperature = params.temperature,
                maxTokens = params.maxTokens,
                preferJsonResponse = preferJsonResponse,
            )
        }
        return text to params.model
    }

    private suspend fun callBrainWithRepair(
        systemPrompt: String,
        roundPrompt: String,
        settings: AppSettings,
        allowPlainFallbackOnRoundOne: Boolean,
    ): Triple<JSONObject?, String, String> {
        val baseMessages = listOf(
            AiChatMessage("system", systemPrompt),
            AiChatMessage("user", roundPrompt),
        )
        val (rawText, modelUsed) = callModel(baseMessages, settings, preferJsonResponse = true)
        runCatching { CloudflareAiClient.extractActionJson(rawText) }.getOrNull()?.let { obj ->
            return Triple(obj, rawText, modelUsed)
        }

        // If on round 1 the model answered conversationally with no JSON or tool intent, allow direct reply
        if (allowPlainFallbackOnRoundOne && rawText.isNotBlank() && !rawText.contains("\"action\"")) {
            return Triple(null, rawText, modelUsed)
        }

        // Fast JSON format self-repair round (no abort on stray markdown/prose)
        val repairMessages = listOf(
            AiChatMessage("system", systemPrompt),
            AiChatMessage("user", roundPrompt),
            AiChatMessage("assistant", rawText.take(2500)),
            AiChatMessage(
                "user",
                "Your previous output could not be parsed as a valid JSON action object. Return ONLY a single valid raw JSON object matching the schema (e.g. {\"action\": \"final_answer\", \"finalAnswer\": \"...\"} or a tool action).",
            ),
        )
        val (repairedRaw, repairedModel) = callModel(repairMessages, settings, preferJsonResponse = true)
        val repairedObj = CloudflareAiClient.extractActionJson(repairedRaw)
        return Triple(repairedObj, repairedRaw, repairedModel)
    }

    suspend fun runAgentTurn(
        projectId: String,
        userPrompt: String,
        history: List<ChatMessage>,
        settings: AppSettings,
        callbacks: AgentTurnCallbacks,
        prootConnection: ProotConnection? = null,
        precomputedHistoryDigest: String? = null,
        previewErrors: List<PreviewErrorEvent> = emptyList(),
    ): AgentTurnResult = coroutineScope {
        if (!settings.isAiConfigured) {
            throw IllegalStateException(
                "Cloudflare Workers AI is not configured. Open Settings → AI and add your Account ID and API token.",
            )
        }

        val snapshotId = runCatching { workspace.captureSnapshot(projectId) }.getOrNull()
        val currentFiles = workspace.listFiles(projectId)
        val initialMemories = workspace.loadAgentMemory(projectId)
        val systemPrompt = AgentBrain.buildSystemPrompt(
            reasoningMode = settings.reasoningMode,
            autonomyMode = settings.autonomyMode,
            prootConnected = prootConnection != null,
        )
        var header = AgentBrain.buildBrainHeader(
            files = currentFiles,
            memories = initialMemories,
            previewErrors = previewErrors,
            prootConnection = prootConnection,
        )

        var historyDigest = if (!precomputedHistoryDigest.isNullOrBlank()) {
            precomputedHistoryDigest
        } else {
            ContextCompactor.compactHistory(history, maxChars = ContextCompactor.MAX_CONTEXT_CHARS)
        }

        var rollingSummary = ""
        val turnRecords = mutableListOf<TurnStepRecord>()
        var compactJob: Deferred<CompactTurnResult>? = null
        var compactSnapshotSize = 0
        var activeMaxContextChars = ContextCompactor.MAX_CONTEXT_CHARS

        var plan = emptyList<AgentPlanItem>()
        val steps = mutableListOf<AgentToolStep>()
        val changes = mutableListOf<AgentFileChange>()
        val sources = mutableListOf<WebSource>()
        val seenSourceUrls = mutableSetOf<String>()
        val recentErrors = mutableListOf<String>()
        var lastModelUsed = AgentBrain.resolveModelParams(settings).model
        val autonomyMode = settings.autonomyMode
        val userRequestTrimmed = userPrompt.trim()

        var verifiedSinceLastEdit = false
        var verificationBounceCount = 0

        suspend fun refreshHeaderFromWorkspace() {
            val latestFiles = workspace.listFiles(projectId)
            val latestMem = workspace.loadAgentMemory(projectId)
            header = AgentBrain.buildBrainHeader(
                files = latestFiles,
                memories = latestMem,
                previewErrors = previewErrors,
                prootConnection = prootConnection,
            )
        }

        suspend fun mergeFinishedCompaction(forceAwait: Boolean) {
            val job = compactJob ?: return
            if (!forceAwait && !job.isCompleted) return
            val result = job.await()
            compactJob = null
            rollingSummary = result.rollingSummary
            val newlyAdded = if (compactSnapshotSize < turnRecords.size) {
                turnRecords.subList(compactSnapshotSize, turnRecords.size).toList()
            } else {
                emptyList()
            }
            turnRecords.clear()
            turnRecords.addAll(result.keptRecords)
            turnRecords.addAll(newlyAdded)
            compactSnapshotSize = 0
        }

        fun maybeStartBackgroundCompaction() {
            if (compactJob != null) return
            val totalChars = ContextCompactor.estimateTurnChars(
                headerLength = header.length,
                historyDigestLength = historyDigest.length,
                userRequestLength = userRequestTrimmed.length,
                rollingSummary = rollingSummary,
                records = turnRecords,
            )
            val trigger = (activeMaxContextChars * 0.75).toInt()
                .coerceAtMost(ContextCompactor.AUTO_COMPACT_TRIGGER_CHARS)
            val shouldCompact = totalChars >= trigger ||
                turnRecords.size >= ContextCompactor.AUTO_COMPACT_STEP_COUNT_TRIGGER
            if (!shouldCompact) return

            val snapshotRecords = turnRecords.toList()
            val snapshotSummary = rollingSummary
            compactSnapshotSize = snapshotRecords.size
            val target = (activeMaxContextChars / 2)
                .coerceIn(24_000, ContextCompactor.COMPACT_TARGET_CHARS)
            compactJob = async(Dispatchers.Default) {
                ContextCompactor.compactTurnRecords(
                    records = snapshotRecords,
                    rollingSummary = snapshotSummary,
                    targetChars = target,
                )
            }
        }

        suspend fun recordAutoProjectSummary(answerText: String) {
            if (changes.size >= 2) {
                val touched = changes.map { it.newPath ?: it.path }.distinct().take(8).joinToString(", ")
                val summary = "Built/updated [$touched] for: ${userRequestTrimmed.take(140)}. ${answerText.replace('\n', ' ').take(180)}"
                runCatching {
                    workspace.upsertAgentMemory(projectId, "project_overview", "summary", summary)
                    callbacks.onMemoryChanged()
                }
            }
        }

        for (round in 1..maxRounds) {
            currentCoroutineContext().ensureActive()
            mergeFinishedCompaction(forceAwait = false)

            var estimatedChars = ContextCompactor.estimateTurnChars(
                headerLength = header.length,
                historyDigestLength = historyDigest.length,
                userRequestLength = userRequestTrimmed.length,
                rollingSummary = rollingSummary,
                records = turnRecords,
            )
            if (estimatedChars > activeMaxContextChars) {
                if (compactJob != null) mergeFinishedCompaction(forceAwait = true)
                estimatedChars = ContextCompactor.estimateTurnChars(
                    headerLength = header.length,
                    historyDigestLength = historyDigest.length,
                    userRequestLength = userRequestTrimmed.length,
                    rollingSummary = rollingSummary,
                    records = turnRecords,
                )
                if (estimatedChars > activeMaxContextChars) {
                    val compacted = ContextCompactor.compactTurnRecords(
                        records = turnRecords.toList(),
                        rollingSummary = rollingSummary,
                        targetChars = (activeMaxContextChars * 0.6).toInt().coerceAtLeast(20_000),
                    )
                    rollingSummary = compacted.rollingSummary
                    turnRecords.clear()
                    turnRecords.addAll(compacted.keptRecords)
                }
            }

            maybeStartBackgroundCompaction()

            val roundPrompt = ContextCompactor.buildBoundedPrompt(
                header = header,
                historyDigest = historyDigest,
                rollingSummary = rollingSummary,
                keptRecords = turnRecords,
                userRequest = userRequestTrimmed,
                round = round,
                maxRounds = maxRounds,
                maxTotalChars = activeMaxContextChars,
            )

            val (parsedObj, rawText, modelUsed) = try {
                callBrainWithRepair(
                    systemPrompt = systemPrompt,
                    roundPrompt = roundPrompt,
                    settings = settings,
                    allowPlainFallbackOnRoundOne = round == 1,
                )
            } catch (e: TimeoutCancellationException) {
                currentCoroutineContext().ensureActive()
                throw IllegalStateException("Cloudflare Workers AI timed out. Try Fast mode or a smaller model.")
            } catch (e: Exception) {
                if (!ContextCompactor.isContextLengthError(e) || activeMaxContextChars <= ContextCompactor.EMERGENCY_CONTEXT_CHARS) {
                    throw e
                }
                compactJob?.cancel()
                compactJob = null
                activeMaxContextChars = ContextCompactor.EMERGENCY_CONTEXT_CHARS
                historyDigest = ContextCompactor.compactHistory(
                    messages = history,
                    maxChars = ContextCompactor.EMERGENCY_CONTEXT_CHARS / 3,
                    keepRecent = 4,
                )
                val emergency = ContextCompactor.compactTurnRecords(
                    records = turnRecords.toList(),
                    rollingSummary = rollingSummary,
                    targetChars = ContextCompactor.EMERGENCY_CONTEXT_CHARS / 2,
                    keepRecent = 3,
                )
                rollingSummary = emergency.rollingSummary
                turnRecords.clear()
                turnRecords.addAll(emergency.keptRecords)

                val retryPrompt = ContextCompactor.buildBoundedPrompt(
                    header = header,
                    historyDigest = historyDigest,
                    rollingSummary = rollingSummary,
                    keptRecords = turnRecords,
                    userRequest = userRequestTrimmed,
                    round = round,
                    maxRounds = maxRounds,
                    maxTotalChars = activeMaxContextChars,
                )
                callBrainWithRepair(
                    systemPrompt = systemPrompt,
                    roundPrompt = retryPrompt,
                    settings = settings,
                    allowPlainFallbackOnRoundOne = round == 1,
                )
            }
            lastModelUsed = modelUsed

            if (parsedObj == null) {
                compactJob?.cancel()
                return@coroutineScope AgentTurnResult(
                    content = rawText.trim(),
                    plan = plan,
                    changes = changes,
                    toolSteps = steps.toList(),
                    sources = sources.toList(),
                    hitMaxRounds = false,
                    modelUsed = lastModelUsed,
                    snapshotId = snapshotId,
                )
            }

            val rootThought = parsedObj.optString("thought")
                .ifBlank { parsedObj.optString("reflection") }
                .takeIf { it.isNotBlank() && it != "null" }
            val actionBatch = AgentBrain.extractActionBatch(parsedObj)

            for (obj in actionBatch) {
                currentCoroutineContext().ensureActive()
                val action = obj.optString("action", "final_answer").trim()
                val stepThought = obj.optString("thought")
                    .takeIf { it.isNotBlank() && it != "null" } ?: rootThought

                if (action == "final_answer") {
                    // Autonomous Self-Verification Gate before concluding when files changed
                    if (round < maxRounds && changes.isNotEmpty() && !verifiedSinceLastEdit && verificationBounceCount < 1) {
                        val verifyStepId = "step-${UUID.randomUUID().toString().take(8)}"
                        val vStart = System.currentTimeMillis()
                        steps.add(
                            AgentToolStep(
                                id = verifyStepId,
                                name = "verify_workspace",
                                argsSummary = "auto pre-finish check",
                                argsJson = "{}",
                                status = "running",
                            ),
                        )
                        callbacks.onStepUpdate(steps.toList())
                        val verification = workspace.verifyWorkspace(projectId)
                        verifiedSinceLastEdit = true
                        val vElapsed = System.currentTimeMillis() - vStart
                        val vSummaryText = if (verification.passed) {
                            "Verification passed (${verification.checkedFiles} files checked)."
                        } else {
                            "Verification found ${verification.issues.size} issue(s):\n" +
                                verification.issues.joinToString("\n") { "- $it" }
                        }
                        val vIdx = steps.indexOfFirst { it.id == verifyStepId }
                        if (vIdx >= 0) {
                            steps[vIdx] = steps[vIdx].copy(
                                status = if (verification.passed) "done" else "error",
                                result = vSummaryText.take(2000),
                                durationMs = vElapsed,
                            )
                        }
                        callbacks.onStepUpdate(steps.toList())

                        if (!verification.passed) {
                            verificationBounceCount += 1
                            turnRecords.add(
                                TurnStepRecord(
                                    round = round,
                                    action = "verify_workspace",
                                    argsSummary = "auto pre-finish check",
                                    thought = stepThought,
                                    observation = "$vSummaryText\n\n[BRAIN VERIFICATION GATE]: Fix the issues above before calling final_answer.",
                                    isError = true,
                                ),
                            )
                            break
                        }
                    }

                    compactJob?.cancel()
                    val answer = obj.optString("finalAnswer").ifBlank {
                        stepThought ?: "Finished updating the workspace."
                    }
                    recordAutoProjectSummary(answer)
                    return@coroutineScope AgentTurnResult(
                        content = answer,
                        plan = plan.map { if (it.status == "in_progress") it.copy(status = "done") else it },
                        changes = changes,
                        toolSteps = steps.toList(),
                        sources = sources.toList(),
                        hitMaxRounds = false,
                        modelUsed = lastModelUsed,
                        snapshotId = snapshotId,
                    )
                }

                val stepId = "step-${UUID.randomUUID().toString().take(8)}"
                val argsSummary = summarizeArgs(action, obj)
                val startMs = System.currentTimeMillis()
                steps.add(
                    AgentToolStep(
                        id = stepId,
                        name = action,
                        argsSummary = argsSummary,
                        argsJson = obj.toString().take(1500),
                        status = "running",
                    ),
                )
                callbacks.onStepUpdate(steps.toList())

                var observation = ""
                var isError = false
                var needsHeaderRefresh = false

                try {
                    observation = when (action) {
                        "update_plan" -> {
                            val arr = obj.optJSONArray("plan") ?: JSONArray()
                            val updated = (0 until arr.length()).mapNotNull { i ->
                                val item = arr.optJSONObject(i) ?: return@mapNotNull null
                                val title = item.optString("title").takeIf { it.isNotBlank() } ?: return@mapNotNull null
                                val status = item.optString("status", "pending")
                                AgentPlanItem(title, status)
                            }
                            plan = updated
                            callbacks.onPlanUpdate(plan)
                            "Plan updated (${plan.size} items)."
                        }
                        "list_files" -> {
                            val files = workspace.listFiles(projectId)
                            if (files.isEmpty()) "(workspace is empty)"
                            else files.joinToString("\n") { "${it.path} (${it.size} bytes)" }
                        }
                        "read_file" -> {
                            val path = obj.optString("path").trim()
                            val startLine = if (obj.has("startLine")) obj.optInt("startLine", 1) else null
                            val endLine = if (obj.has("endLine")) obj.optInt("endLine", Int.MAX_VALUE) else null
                            workspace.readFileWithLineNumbers(
                                projectId = projectId,
                                relPath = path,
                                startLine = startLine,
                                endLine = endLine,
                                maxChars = maxReadFileChars,
                            )
                        }
                        "write_file" -> {
                            val path = obj.optString("path").trim()
                            val content = obj.optString("content")
                            val before = runCatching { workspace.readFile(projectId, path) }.getOrNull()
                            val savedPath = workspace.writeFile(projectId, path, content)
                            val (added, removed) = computeLineDiff(before.orEmpty(), content)
                            changes.add(
                                AgentFileChange(
                                    path = savedPath,
                                    action = if (before == null) "created" else "modified",
                                    added = added,
                                    removed = removed,
                                    preview = content.lines().take(6).joinToString("\n"),
                                ),
                            )
                            verifiedSinceLastEdit = false
                            needsHeaderRefresh = true
                            callbacks.onFilesChanged()
                            "Wrote $savedPath (${content.length} chars, +$added/-$removed lines)."
                        }
                        "edit_file" -> {
                            val path = obj.optString("path").trim()
                            val target = obj.optString("targetSnippet")
                            val replacement = obj.optString("replacement")
                            val before = workspace.readFile(projectId, path)
                            val savedPath = workspace.editFile(projectId, path, target, replacement)
                            val after = workspace.readFile(projectId, savedPath)
                            val (added, removed) = computeLineDiff(before, after)
                            changes.add(
                                AgentFileChange(
                                    path = savedPath,
                                    action = "modified",
                                    added = added,
                                    removed = removed,
                                    preview = replacement.lines().take(6).joinToString("\n"),
                                ),
                            )
                            verifiedSinceLastEdit = false
                            needsHeaderRefresh = true
                            callbacks.onFilesChanged()
                            "Edited $savedPath (+$added/-$removed lines)."
                        }
                        "delete_file" -> {
                            val path = obj.optString("path").trim()
                            val before = runCatching { workspace.readFile(projectId, path) }.getOrNull()
                            workspace.deleteFile(projectId, path)
                            changes.add(
                                AgentFileChange(
                                    path = path,
                                    action = "deleted",
                                    added = 0,
                                    removed = before?.lines()?.size ?: 0,
                                ),
                            )
                            verifiedSinceLastEdit = false
                            needsHeaderRefresh = true
                            callbacks.onFilesChanged()
                            "Deleted $path."
                        }
                        "move_file" -> {
                            val from = obj.optString("path").trim()
                            val to = obj.optString("newPath").trim()
                            val (movedFrom, movedTo) = workspace.moveFile(projectId, from, to)
                            changes.add(
                                AgentFileChange(
                                    path = movedFrom,
                                    action = "moved",
                                    added = 0,
                                    removed = 0,
                                    newPath = movedTo,
                                ),
                            )
                            verifiedSinceLastEdit = false
                            needsHeaderRefresh = true
                            callbacks.onFilesChanged()
                            "Moved $movedFrom -> $movedTo."
                        }
                        "run_command" -> {
                            val cmd = obj.optString("command").trim()
                            val riskReason = workspace.isRiskyCommand(cmd)
                            val approved = if (riskReason != null && autonomyMode == AutonomyMode.ASK_RISKY) {
                                callbacks.onRequestApproval(
                                    PendingCommandApproval(
                                        id = "appr-${UUID.randomUUID().toString().take(6)}",
                                        command = cmd,
                                        reason = riskReason,
                                    ),
                                )
                            } else {
                                true
                            }
                            if (!approved) {
                                isError = true
                                "User denied running command: $cmd"
                            } else {
                                val res = if (prootConnection != null) {
                                    prootBridge.exec(prootConnection, cmd)
                                } else {
                                    workspace.runSafeCommand(projectId, cmd)
                                }
                                callbacks.onTerminalEntry(
                                    TerminalEntry(
                                        id = "term-${UUID.randomUUID().toString().take(8)}",
                                        command = cmd,
                                        stdout = res.stdout,
                                        stderr = res.stderr,
                                        exitCode = res.exitCode,
                                        timestamp = workspace.nowLabel(),
                                        source = "agent",
                                    ),
                                )
                                if (res.exitCode != 0) isError = true
                                needsHeaderRefresh = true
                                callbacks.onFilesChanged()
                                buildString {
                                    append("exit=${res.exitCode}")
                                    if (res.stdout.isNotBlank()) append("\nstdout:\n${res.stdout.take(8000)}")
                                    if (res.stderr.isNotBlank()) append("\nstderr:\n${res.stderr.take(4000)}")
                                }
                            }
                        }
                        "search_files" -> {
                            val q = obj.optString("query")
                                .ifBlank { obj.optString("q") }
                                .ifBlank { obj.optString("pattern") }
                                .trim()
                            val pathFilter = obj.optString("path").trim().ifBlank { null }
                            if (q.isBlank()) {
                                isError = true
                                "Missing required 'query' parameter for search_files."
                            } else {
                                val hits = workspace.searchFiles(projectId, q, pathFilter)
                                if (hits.isEmpty()) {
                                    "No workspace matches found for '$q'${if (pathFilter != null) " in $pathFilter" else ""}."
                                } else {
                                    hits.joinToString("\n") { hit ->
                                        if (hit.lineNumber != null) {
                                            "${hit.path}:${hit.lineNumber}: ${hit.preview}"
                                        } else {
                                            "${hit.path}: ${hit.preview}"
                                        }
                                    }
                                }
                            }
                        }
                        "web_search" -> {
                            val q = obj.optString("query")
                                .ifBlank { obj.optString("q") }
                                .trim()
                            if (q.isBlank()) {
                                isError = true
                                "Missing required 'query' parameter for web_search."
                            } else {
                                val src = parseSearchSource(obj.optString("source"))
                                val resp = webSearch.search(q, src)
                                resp.results.take(6).forEach { r ->
                                    if (seenSourceUrls.add(r.url)) {
                                        sources.add(WebSource(r.url, r.title))
                                    }
                                }
                                if (resp.results.isEmpty()) {
                                    val warnText = if (resp.warnings.isNotEmpty()) {
                                        "\nProvider warnings: ${resp.warnings.joinToString("; ")}"
                                    } else ""
                                    "No results found for '$q' (source=${src.id}).$warnText"
                                } else {
                                    buildString {
                                        append(
                                            resp.results.take(8).joinToString("\n") {
                                                "- [${it.source}] ${it.title}: ${it.url}\n  ${it.snippet.take(220)}"
                                            },
                                        )
                                        if (resp.warnings.isNotEmpty()) {
                                            append("\n\nPartial warnings: ${resp.warnings.joinToString("; ")}")
                                        }
                                    }
                                }
                            }
                        }
                        "read_webpage" -> {
                            val rawUrl = obj.optString("url").trim()
                            if (rawUrl.isBlank()) {
                                isError = true
                                "Missing required 'url' parameter for read_webpage."
                            } else {
                                val normalizedUrl = if (!rawUrl.contains("://")) "https://$rawUrl" else rawUrl
                                val page = webSearch.readPage(normalizedUrl)
                                if (seenSourceUrls.add(page.finalUrl)) {
                                    sources.add(WebSource(page.finalUrl, page.title.ifBlank { page.finalUrl }))
                                }
                                "Title: ${page.title}\nURL: ${page.finalUrl}\n\n${page.text.take(12_000)}"
                            }
                        }
                        "save_memory" -> {
                            val key = obj.optString("key").trim()
                            val note = obj.optString("note").ifBlank { obj.optString("value") }.trim()
                            val category = obj.optString("category", "decision")
                            if (key.isBlank() || note.isBlank()) {
                                isError = true
                                "Both 'key' and 'note' are required for save_memory."
                            } else {
                                val savedList = workspace.upsertAgentMemory(projectId, key, category, note)
                                needsHeaderRefresh = true
                                callbacks.onMemoryChanged()
                                "Saved memory [$category] '$key' (total ${savedList.size} entries)."
                            }
                        }
                        "verify_workspace" -> {
                            val res = workspace.verifyWorkspace(projectId)
                            verifiedSinceLastEdit = true
                            if (!res.passed) isError = true
                            if (res.passed) {
                                "Verification passed (${res.checkedFiles} files checked, 0 issues)."
                            } else {
                                "Verification found ${res.issues.size} issue(s):\n" +
                                    res.issues.joinToString("\n") { "- $it" }
                            }
                        }
                        else -> {
                            isError = true
                            "Unknown action: $action"
                        }
                    }
                } catch (e: CancellationException) {
                    compactJob?.cancel()
                    throw e
                } catch (e: Exception) {
                    isError = true
                    "Error: ${e.message ?: "Tool execution failed."}"
                }

                if (needsHeaderRefresh) {
                    runCatching { refreshHeaderFromWorkspace() }
                }

                val loopWarning = AgentBrain.trackErrorAndDetectLoop(
                    recentErrors = recentErrors,
                    action = action,
                    argsSummary = argsSummary,
                    isError = isError,
                )
                val finalObs = if (loopWarning != null) observation + loopWarning else observation

                val elapsed = System.currentTimeMillis() - startMs
                val idx = steps.indexOfFirst { it.id == stepId }
                if (idx >= 0) {
                    steps[idx] = steps[idx].copy(
                        status = if (isError) "error" else "done",
                        result = finalObs.take(2000),
                        durationMs = elapsed,
                    )
                }
                callbacks.onStepUpdate(steps.toList())

                turnRecords.add(
                    TurnStepRecord(
                        round = round,
                        action = action,
                        argsSummary = argsSummary,
                        thought = stepThought,
                        observation = finalObs.take(maxObservationChars),
                        isError = isError,
                    ),
                )
                maybeStartBackgroundCompaction()
            }
        }

        compactJob?.cancel()
        AgentTurnResult(
            content = "Reached the maximum number of steps ($maxRounds) for this turn. Tap **Continue** to keep going.",
            plan = plan,
            changes = changes,
            toolSteps = steps.toList(),
            sources = sources.toList(),
            hitMaxRounds = true,
            modelUsed = lastModelUsed,
            snapshotId = snapshotId,
        )
    }

    private fun summarizeArgs(action: String, obj: JSONObject): String = when (action) {
        "update_plan" -> "${obj.optJSONArray("plan")?.length() ?: 0} items"
        "list_files" -> "workspace"
        "read_file" -> {
            val path = obj.optString("path")
            if (obj.has("startLine") || obj.has("endLine")) {
                "$path:${obj.optInt("startLine", 1)}-${obj.optInt("endLine", 0)}"
            } else {
                path
            }
        }
        "write_file", "edit_file", "delete_file" -> obj.optString("path")
        "move_file" -> "${obj.optString("path")} → ${obj.optString("newPath")}"
        "run_command" -> obj.optString("command").take(60)
        "search_files" -> obj.optString("query").ifBlank { obj.optString("q") }.ifBlank { obj.optString("pattern") }.take(60)
        "web_search" -> {
            val q = obj.optString("query").ifBlank { obj.optString("q") }.take(50)
            val src = obj.optString("source").trim()
            if (src.isNotBlank() && src != "all") "$q ($src)" else q
        }
        "read_webpage" -> obj.optString("url").take(60)
        "save_memory" -> obj.optString("key").take(40)
        "verify_workspace" -> "checks"
        else -> ""
    }

    private fun parseSearchSource(raw: String?): SearchSource = when (raw?.trim()?.lowercase()) {
        "web", "ddg", "duckduckgo" -> SearchSource.WEB
        "docs", "mdn" -> SearchSource.DOCS
        "stackoverflow", "so", "stack_overflow" -> SearchSource.STACKOVERFLOW
        "github", "gh" -> SearchSource.GITHUB
        else -> SearchSource.ALL
    }

    private fun computeLineDiff(before: String, after: String): Pair<Int, Int> {
        val oldLines = if (before.isEmpty()) emptyList() else before.lines()
        val newLines = if (after.isEmpty()) emptyList() else after.lines()
        val oldCounts = oldLines.groupingBy { it }.eachCount().toMutableMap()
        var added = 0
        for (line in newLines) {
            val left = oldCounts[line] ?: 0
            if (left > 0) oldCounts[line] = left - 1 else added += 1
        }
        val newCounts = newLines.groupingBy { it }.eachCount().toMutableMap()
        var removed = 0
        for (line in oldLines) {
            val left = newCounts[line] ?: 0
            if (left > 0) newCounts[line] = left - 1 else removed += 1
        }
        return added to removed
    }
}
