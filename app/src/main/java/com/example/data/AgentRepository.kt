package com.example.data

import android.util.Log
import com.google.firebase.Firebase
import com.google.firebase.ai.GenerativeModel
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.QuotaExceededException
import com.google.firebase.ai.type.RequestTimeoutException
import com.google.firebase.ai.type.Schema
import com.google.firebase.ai.type.ServerException
import com.google.firebase.ai.type.ThinkingLevel
import com.google.firebase.ai.type.content
import com.google.firebase.ai.type.generationConfig
import com.google.firebase.ai.type.thinkingConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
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
) {
    private val primaryTimeoutMs = 25_000L
    private val fallbackTimeoutMs = 35_000L
    private val maxRounds = 12

    private val transientHttpRegex = Regex("""\b(429|503|504)\b""")
    private val nonTransientHttpRegex = Regex("""\b(400|401|403|404)\b""")
    private val transientPhrases = listOf(
        "temporarily unavailable",
        "overloaded",
        "try again later",
        "resource exhausted",
        "resource_exhausted",
        "quota",
        "rate limit",
        "too many requests",
        "deadline exceeded",
    )

    private val systemPrompt = """
You are HandsMobile, an autonomous mobile coding agent working inside a sandboxed web app workspace.
You can inspect, create, edit, move, and delete workspace files, run safe sandbox commands, search the web/MDN/StackOverflow/GitHub, and read public web pages.

For each turn, respond ONLY with a JSON object matching the provided schema. Choose exactly one action per step:
- "update_plan": Update the visible checklist in `plan` (array of {title, status: "pending"|"in_progress"|"done"|"failed"}).
- "list_files": List all files in the workspace.
- "read_file": Read a file by `path`.
- "write_file": Create or overwrite a file at `path` with full `content`. Build polished, modern, responsive HTML/CSS/JS apps.
- "edit_file": Replace exact `targetSnippet` with `replacement` in `path`. Read the file first if unsure.
- "delete_file": Delete file at `path`.
- "move_file": Move/rename `path` to `newPath`.
- "run_command": Run a single safe sandbox command (`ls`, `cat`, `head`, `tail`, `wc`, `grep`, `find`, `pwd`, `echo`, `touch`, `mkdir`, `rm`, `cp`, `mv`, `node --check <file.js>`, `help`). No pipes, redirects, or chaining.
- "web_search": Search public docs/web using `query`.
- "read_webpage": Fetch readable text from a public `url`.
- "final_answer": Finish the task and give a concise, clear summary in `finalAnswer` (markdown allowed).

Workflow best practices:
1. For non-trivial builds, start by calling `update_plan` with concise steps, then keep statuses updated as you finish.
2. Always keep `index.html`, CSS, and JS cleanly separated or self-contained so Live Preview renders beautifully on mobile and desktop with zero console errors.
3. After writing JS files, consider running `node --check <file.js>` to verify balanced syntax.
4. When done, mark plan items `done` and call `final_answer` with a helpful summary of what you built or changed.
""".trimIndent()

    private val responseSchema: Schema = Schema.obj(
        mapOf(
            "action" to Schema.enumeration(
                listOf(
                    "update_plan",
                    "list_files",
                    "read_file",
                    "write_file",
                    "edit_file",
                    "delete_file",
                    "move_file",
                    "run_command",
                    "web_search",
                    "read_webpage",
                    "final_answer",
                ),
                description = "Next tool action to execute or final_answer to finish.",
            ),
            "thought" to Schema.string(description = "Brief reasoning for this step.", nullable = true),
            "plan" to Schema.array(
                Schema.obj(
                    mapOf(
                        "title" to Schema.string(description = "Short plan item title."),
                        "status" to Schema.enumeration(listOf("pending", "in_progress", "done", "failed")),
                    ),
                ),
                description = "Checklist items for update_plan.",
                nullable = true,
            ),
            "path" to Schema.string(description = "Relative workspace file path.", nullable = true),
            "newPath" to Schema.string(description = "Destination path for move_file.", nullable = true),
            "content" to Schema.string(description = "Full file contents for write_file.", nullable = true),
            "targetSnippet" to Schema.string(description = "Exact text to replace for edit_file.", nullable = true),
            "replacement" to Schema.string(description = "Replacement text for edit_file.", nullable = true),
            "command" to Schema.string(description = "Single safe sandbox command for run_command.", nullable = true),
            "query" to Schema.string(description = "Search query for web_search.", nullable = true),
            "url" to Schema.string(description = "Public http/https URL for read_webpage.", nullable = true),
            "finalAnswer" to Schema.string(description = "Markdown summary when action is final_answer.", nullable = true),
        ),
        optionalProperties = listOf(
            "thought",
            "plan",
            "path",
            "newPath",
            "content",
            "targetSnippet",
            "replacement",
            "command",
            "query",
            "url",
            "finalAnswer",
        ),
    )

    private fun createModel(modelName: String, level: ThinkingLevel): GenerativeModel =
        Firebase.ai.generativeModel(
            modelName = modelName,
            generationConfig = generationConfig {
                responseMimeType = "application/json"
                responseSchema = this@AgentRepository.responseSchema
                maxOutputTokens = 8192
                thinkingConfig = thinkingConfig {
                    thinkingLevel = level
                }
            },
            systemInstruction = content { text(systemPrompt) },
        )

    private val primaryModel by lazy {
        // gemini-4-hydrogen rejects ThinkingLevel.MINIMAL with HTTP 400; LOW minimizes latency safely.
        createModel(modelName = "gemini-4-hydrogen", level = ThinkingLevel.LOW)
    }

    private val fallbackModel by lazy {
        createModel(modelName = "gemini-3.5-flash-lite", level = ThinkingLevel.MINIMAL)
    }

    private fun isTransientAiFailure(e: Exception): Boolean {
        if (e is RequestTimeoutException || e is QuotaExceededException) return true
        if (e is ServerException) {
            val message = e.message.orEmpty().lowercase()
            if ("app check" in message || nonTransientHttpRegex.containsMatchIn(message)) {
                return false
            }
            return transientHttpRegex.containsMatchIn(message) ||
                transientPhrases.any { it in message }
        }
        return false
    }

    private suspend fun callModel(
        prompt: String,
        reasoningMode: ReasoningMode,
    ): Pair<String, String> {
        if (reasoningMode == ReasoningMode.FAST) {
            val text = withTimeout(fallbackTimeoutMs) {
                streamText(fallbackModel, prompt)
            }
            return text to "gemini-3.5-flash-lite"
        }

        try {
            val text = withTimeout(primaryTimeoutMs) {
                streamText(primaryModel, prompt)
            }
            return text to "gemini-4-hydrogen"
        } catch (e: TimeoutCancellationException) {
            currentCoroutineContext().ensureActive()
            Log.w(TAG, "Primary model timed out after ${primaryTimeoutMs}ms; falling back", e)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!isTransientAiFailure(e)) throw e
            Log.w(TAG, "Primary model transient failure; falling back to flash-lite", e)
        }

        currentCoroutineContext().ensureActive()
        val fallbackText = withTimeout(fallbackTimeoutMs) {
            streamText(fallbackModel, prompt)
        }
        return fallbackText to "gemini-3.5-flash-lite"
    }

    private suspend fun streamText(model: GenerativeModel, prompt: String): String {
        val sb = StringBuilder()
        model.generateContentStream(content { text(prompt) }).collect { chunk ->
            chunk.text?.let { sb.append(it) }
        }
        return sb.toString()
    }

    suspend fun runAgentTurn(
        projectId: String,
        userPrompt: String,
        history: List<ChatMessage>,
        reasoningMode: ReasoningMode,
        autonomyMode: AutonomyMode,
        callbacks: AgentTurnCallbacks,
        prootConnection: ProotConnection? = null,
    ): AgentTurnResult {
        val snapshotId = runCatching { workspace.captureSnapshot(projectId) }.getOrNull()
        val currentFiles = workspace.listFiles(projectId)
        val fileListSummary = if (currentFiles.isEmpty()) {
            "(empty workspace)"
        } else {
            currentFiles.joinToString("\n") { "- ${it.path} (${it.size} bytes)" }
        }

        val conversationLog = StringBuilder()
        if (prootConnection != null) {
            conversationLog.append(
                "Shell runtime: Connected to local PRoot Linux bridge (${prootConnection.distroLabel}). `run_command` executes full shell commands (node, python3, npm, git, pipes, etc.) inside ~/handsmobile-workspace.\n\n",
            )
        }
        conversationLog.append("Current workspace files:\n").append(fileListSummary).append("\n\n")

        val recentHistory = history.takeLast(8)
        if (recentHistory.isNotEmpty()) {
            conversationLog.append("Recent conversation context:\n")
            recentHistory.forEach { m ->
                val role = if (m.role == "user") "User" else "Assistant"
                conversationLog.append("$role: ${m.content.take(800)}\n")
            }
            conversationLog.append("\n")
        }
        conversationLog.append("User request:\n").append(userPrompt.trim()).append("\n")

        var plan = emptyList<AgentPlanItem>()
        val steps = mutableListOf<AgentToolStep>()
        val changes = mutableListOf<AgentFileChange>()
        val sources = mutableListOf<WebSource>()
        val seenSourceUrls = mutableSetOf<String>()
        var lastModelUsed = if (reasoningMode == ReasoningMode.FAST) "gemini-3.5-flash-lite" else "gemini-4-hydrogen"

        for (round in 1..maxRounds) {
            currentCoroutineContext().ensureActive()
            val roundPrompt = buildString {
                append(conversationLog)
                append("\nStep $round of $maxRounds. Return the next JSON action.")
            }

            val (rawJson, modelUsed) = callModel(roundPrompt, reasoningMode)
            lastModelUsed = modelUsed
            val obj = try {
                JSONObject(rawJson)
            } catch (e: Exception) {
                throw IllegalStateException("Agent returned invalid JSON: ${e.message}")
            }

            val action = obj.optString("action", "final_answer")
            val thought = obj.optString("thought").takeIf { it.isNotBlank() && it != "null" }

            if (action == "final_answer") {
                val answer = obj.optString("finalAnswer").ifBlank {
                    thought ?: "Finished updating the workspace."
                }
                return AgentTurnResult(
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
            val runningStep = AgentToolStep(
                id = stepId,
                name = action,
                argsSummary = argsSummary,
                argsJson = obj.toString().take(1500),
                status = "running",
            )
            steps.add(runningStep)
            callbacks.onStepUpdate(steps.toList())

            var observation = ""
            var isError = false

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
                        val path = obj.optString("path")
                        workspace.readFile(projectId, path).take(16_000)
                    }
                    "write_file" -> {
                        val path = obj.optString("path")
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
                        callbacks.onFilesChanged()
                        "Wrote $savedPath (${content.length} chars, +$added/-$removed lines)."
                    }
                    "edit_file" -> {
                        val path = obj.optString("path")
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
                        callbacks.onFilesChanged()
                        "Edited $savedPath (+$added/-$removed lines)."
                    }
                    "delete_file" -> {
                        val path = obj.optString("path")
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
                        callbacks.onFilesChanged()
                        "Deleted $path."
                    }
                    "move_file" -> {
                        val from = obj.optString("path")
                        val to = obj.optString("newPath")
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
                            callbacks.onFilesChanged()
                            buildString {
                                append("exit=${res.exitCode}")
                                if (res.stdout.isNotBlank()) append("\nstdout:\n${res.stdout.take(4000)}")
                                if (res.stderr.isNotBlank()) append("\nstderr:\n${res.stderr.take(2000)}")
                            }
                        }
                    }
                    "web_search" -> {
                        val q = obj.optString("query")
                        val resp = webSearch.search(q, SearchSource.ALL)
                        resp.results.take(5).forEach { r ->
                            if (seenSourceUrls.add(r.url)) {
                                sources.add(WebSource(r.url, r.title))
                            }
                        }
                        if (resp.results.isEmpty()) {
                            "No results found for '$q'."
                        } else {
                            resp.results.take(6).joinToString("\n") {
                                "- [${it.source}] ${it.title}: ${it.url}\n  ${it.snippet.take(200)}"
                            }
                        }
                    }
                    "read_webpage" -> {
                        val url = obj.optString("url")
                        val page = webSearch.readPage(url)
                        if (seenSourceUrls.add(page.finalUrl)) {
                            sources.add(WebSource(page.finalUrl, page.title.ifBlank { page.finalUrl }))
                        }
                        "Title: ${page.title}\nURL: ${page.finalUrl}\n\n${page.text.take(6000)}"
                    }
                    else -> {
                        isError = true
                        "Unknown action: $action"
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                isError = true
                "Error: ${e.message ?: "Tool execution failed."}"
            }

            val elapsed = System.currentTimeMillis() - startMs
            val idx = steps.indexOfFirst { it.id == stepId }
            if (idx >= 0) {
                steps[idx] = steps[idx].copy(
                    status = if (isError) "error" else "done",
                    result = observation.take(2000),
                    durationMs = elapsed,
                )
            }
            callbacks.onStepUpdate(steps.toList())

            conversationLog.append("\nStep $round action: $action ($argsSummary)")
            if (thought != null) conversationLog.append("\nThought: $thought")
            conversationLog.append("\nObservation:\n${observation.take(8000)}\n")
        }

        return AgentTurnResult(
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
        "read_file", "write_file", "edit_file", "delete_file" -> obj.optString("path")
        "move_file" -> "${obj.optString("path")} → ${obj.optString("newPath")}"
        "run_command" -> obj.optString("command").take(60)
        "web_search" -> obj.optString("query").take(60)
        "read_webpage" -> obj.optString("url").take(60)
        else -> ""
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

    companion object {
        private const val TAG = "AgentRepository"
    }
}
