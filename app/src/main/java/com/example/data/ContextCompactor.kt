package com.example.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

data class TurnStepRecord(
    val round: Int,
    val action: String,
    val argsSummary: String,
    val thought: String?,
    val observation: String,
    val isError: Boolean,
)

data class CompactTurnResult(
    val rollingSummary: String,
    val keptRecords: List<TurnStepRecord>,
    val compactedCount: Int,
    val totalChars: Int,
)

/**
 * Fast, deterministic context compactor supporting up to 500,000 characters
 * of rolling agent turn context while keeping recent steps verbatim.
 * Runs off the main thread on Dispatchers.Default with zero extra API calls.
 */
object ContextCompactor {
    const val MAX_CONTEXT_CHARS = 500_000
    const val AUTO_COMPACT_TRIGGER_CHARS = 375_000
    const val COMPACT_TARGET_CHARS = 240_000
    const val MAX_DIGEST_CHARS = 80_000
    const val EMERGENCY_CONTEXT_CHARS = 60_000

    const val RECENT_STEPS_VERBATIM = 6
    const val RECENT_HISTORY_MESSAGES_VERBATIM = 12
    const val AUTO_COMPACT_STEP_COUNT_TRIGGER = 16

    /**
     * Builds a compact rolling digest from conversation history up to [maxChars].
     * Older messages are distilled into concise lines preserving intent, errors,
     * and touched files; the most recent messages stay verbatim up to budget.
     */
    suspend fun compactHistory(
        messages: List<ChatMessage>,
        maxChars: Int = MAX_CONTEXT_CHARS,
        keepRecent: Int = RECENT_HISTORY_MESSAGES_VERBATIM,
    ): String = withContext(Dispatchers.Default) {
        if (messages.isEmpty()) return@withContext ""

        val splitIndex = (messages.size - keepRecent).coerceAtLeast(0)
        val older = messages.subList(0, splitIndex)
        val recent = messages.subList(splitIndex, messages.size)

        val sb = StringBuilder()

        if (older.isNotEmpty()) {
            val digestBudget = (maxChars / 4).coerceAtMost(MAX_DIGEST_CHARS)
            val lines = ArrayList<String>(older.size)
            val touchedFiles = LinkedHashSet<String>()
            for (msg in older) {
                val role = if (msg.role == "user") "User" else "Agent"
                val snippet = flattenForDigest(msg.content, 220)
                val filesNote = if (msg.changes.isNotEmpty()) {
                    msg.changes.forEach { touchedFiles.add("${it.action}:${it.path}") }
                    val preview = msg.changes.take(6).joinToString(", ") { "${it.action} ${it.path}" }
                    " [files: $preview]"
                } else {
                    ""
                }
                val errNote = if (msg.error) " [ERROR]" else ""
                lines.add("- $role$errNote: $snippet$filesNote")
            }

            sb.append("Earlier conversation digest (${older.size} messages):\n")
            if (touchedFiles.isNotEmpty()) {
                sb.append("Files touched earlier: ")
                sb.append(touchedFiles.take(40).joinToString(", "))
                sb.append("\n")
            }
            // Keep the newest digest lines first if over budget
            val keptLines = ArrayDeque<String>()
            var used = sb.length
            for (i in lines.lastIndex downTo 0) {
                val line = lines[i]
                if (used + line.length + 1 > digestBudget) break
                keptLines.addFirst(line)
                used += line.length + 1
            }
            if (keptLines.size < lines.size) {
                sb.append("... (${lines.size - keptLines.size} oldest messages condensed)\n")
            }
            keptLines.forEach { sb.append(it).append('\n') }
            sb.append('\n')
        }

        if (recent.isNotEmpty()) {
            val remainingBudget = (maxChars - sb.length).coerceAtLeast(8_000)
            val perMessageBudget = (remainingBudget / recent.size.coerceAtLeast(1)).coerceIn(800, 12_000)
            sb.append("Recent conversation context:\n")
            val recentBlocks = ArrayDeque<String>()
            var usedRecent = 0
            for (i in recent.lastIndex downTo 0) {
                val msg = recent[i]
                val role = if (msg.role == "user") "User" else "Assistant"
                val content = trimHeadTail(msg.content.trim(), perMessageBudget)
                val changesLine = if (msg.changes.isNotEmpty()) {
                    "\n  Changed: " + msg.changes.take(12).joinToString(", ") {
                        "${it.action} ${it.path}"
                    }
                } else {
                    ""
                }
                val block = "$role: $content$changesLine\n"
                if (usedRecent + block.length > remainingBudget && recentBlocks.isNotEmpty()) break
                recentBlocks.addFirst(block)
                usedRecent += block.length
            }
            recentBlocks.forEach { sb.append(it) }
        }

        trimHeadTail(sb.toString().trim(), maxChars)
    }

    /**
     * Compacts older in-turn step records into [rollingSummary], preserving the
     * newest [keepRecent] steps verbatim and bounding total length within [targetChars].
     */
    suspend fun compactTurnRecords(
        records: List<TurnStepRecord>,
        rollingSummary: String,
        targetChars: Int = COMPACT_TARGET_CHARS,
        keepRecent: Int = RECENT_STEPS_VERBATIM,
    ): CompactTurnResult = withContext(Dispatchers.Default) {
        if (records.isEmpty()) {
            val trimmed = trimSummaryLines(rollingSummary, MAX_DIGEST_CHARS.coerceAtMost(targetChars / 3))
            return@withContext CompactTurnResult(
                rollingSummary = trimmed,
                keptRecords = emptyList(),
                compactedCount = 0,
                totalChars = trimmed.length,
            )
        }

        val splitIndex = (records.size - keepRecent).coerceAtLeast(0)
        val toCompact = records.subList(0, splitIndex)
        var kept = records.subList(splitIndex, records.size).toList()

        val summaryBuilder = StringBuilder()
        if (rollingSummary.isNotBlank()) {
            summaryBuilder.append(rollingSummary.trim()).append('\n')
        }
        toCompact.forEach { rec ->
            summaryBuilder.append(summarizeStep(rec)).append('\n')
        }

        val summaryBudget = (targetChars / 3).coerceIn(4_000, MAX_DIGEST_CHARS)
        var newSummary = trimSummaryLines(summaryBuilder.toString().trim(), summaryBudget)

        // If kept records still exceed remaining budget, compact further and trim observations smartly
        val keptBudget = (targetChars - newSummary.length).coerceAtLeast(4_000)
        var keptChars = kept.sumOf { estimateRecordChars(it) }
        if (keptChars > keptBudget && kept.size > 2) {
            val mutableKept = kept.toMutableList()
            val extraLines = StringBuilder(newSummary)
            if (extraLines.isNotEmpty()) extraLines.append('\n')
            while (mutableKept.size > 2 && keptChars > keptBudget) {
                val dropped = mutableKept.removeAt(0)
                keptChars -= estimateRecordChars(dropped)
                extraLines.append(summarizeStep(dropped)).append('\n')
            }
            newSummary = trimSummaryLines(extraLines.toString().trim(), summaryBudget)
            kept = mutableKept
        }

        // Still over budget (e.g. a single massive file read)? Trim each kept observation head+tail.
        keptChars = kept.sumOf { estimateRecordChars(it) }
        if (keptChars > keptBudget && kept.isNotEmpty()) {
            val perObs = ((keptBudget / kept.size) - 240).coerceAtLeast(1_200)
            kept = kept.map { rec ->
                if (rec.observation.length > perObs) {
                    rec.copy(observation = trimHeadTail(rec.observation, perObs))
                } else {
                    rec
                }
            }
        }

        val finalTotal = newSummary.length + kept.sumOf { estimateRecordChars(it) }
        CompactTurnResult(
            rollingSummary = newSummary,
            keptRecords = kept,
            compactedCount = toCompact.size,
            totalChars = finalTotal,
        )
    }

    /**
     * Assembles the final prompt string strictly bounded to <= [maxTotalChars].
     */
    fun buildBoundedPrompt(
        header: String,
        historyDigest: String,
        rollingSummary: String,
        keptRecords: List<TurnStepRecord>,
        userRequest: String,
        round: Int,
        maxRounds: Int,
        maxTotalChars: Int = MAX_CONTEXT_CHARS,
    ): String {
        val footer = "\nStep $round of $maxRounds. Return ONLY the next JSON action object."
        val fixedPart = buildString {
            append(header)
            if (historyDigest.isNotBlank()) {
                append(historyDigest.trim()).append("\n\n")
            }
            append("User request:\n").append(userRequest.trim()).append("\n")
        }

        val sb = StringBuilder(fixedPart.length + rollingSummary.length + footer.length + 1024)
        sb.append(fixedPart)
        if (rollingSummary.isNotBlank()) {
            sb.append("\nEarlier turn steps (compacted):\n")
            sb.append(rollingSummary.trim()).append('\n')
        }
        keptRecords.forEach { rec ->
            sb.append(formatStepRecord(rec))
        }
        sb.append(footer)

        val raw = sb.toString()
        if (raw.length <= maxTotalChars) return raw

        // Hard safety clamp preserving header, user request, newest observations, and footer
        val availableMiddle = (maxTotalChars - footer.length - header.length - userRequest.length - 400)
            .coerceAtLeast(2_000)
        val trimmedSummary = if (rollingSummary.isNotBlank()) {
            val sumCap = (availableMiddle / 4).coerceAtLeast(800)
            "\nEarlier turn steps (compacted):\n" + trimSummaryLines(rollingSummary, sumCap) + "\n"
        } else {
            ""
        }
        val stepsBudget = (availableMiddle - trimmedSummary.length).coerceAtLeast(1_000)
        val stepsRaw = keptRecords.joinToString("") { formatStepRecord(it) }
        val trimmedSteps = if (stepsRaw.length > stepsBudget) {
            "...\n" + stepsRaw.takeLast(stepsBudget)
        } else {
            stepsRaw
        }
        val trimmedHistory = if (historyDigest.isNotBlank()) {
            trimHeadTail(historyDigest, (availableMiddle / 5).coerceAtLeast(600)) + "\n\n"
        } else {
            ""
        }
        return buildString {
            append(header)
            append(trimmedHistory)
            append("User request:\n").append(userRequest.trim()).append('\n')
            append(trimmedSummary)
            append(trimmedSteps)
            append(footer)
        }.take(maxTotalChars)
    }

    fun estimateTurnChars(
        headerLength: Int,
        historyDigestLength: Int,
        userRequestLength: Int,
        rollingSummary: String,
        records: List<TurnStepRecord>,
    ): Int = headerLength + historyDigestLength + userRequestLength + rollingSummary.length +
        records.sumOf { estimateRecordChars(it) }

    fun isContextLengthError(e: Exception): Boolean {
        val msg = e.message.orEmpty().lowercase()
        return "context length" in msg ||
            "too many tokens" in msg ||
            "maximum context" in msg ||
            "token limit" in msg ||
            "prompt is too long" in msg ||
            "payload too large" in msg ||
            "413" in msg
    }

    private fun estimateRecordChars(rec: TurnStepRecord): Int =
        64 + rec.action.length + rec.argsSummary.length + (rec.thought?.length ?: 0) + rec.observation.length

    private fun formatStepRecord(rec: TurnStepRecord): String = buildString {
        append("\nStep ").append(rec.round).append(" action: ").append(rec.action)
        if (rec.argsSummary.isNotBlank()) append(" (").append(rec.argsSummary).append(')')
        if (!rec.thought.isNullOrBlank()) append("\nThought: ").append(rec.thought)
        append("\nObservation:\n").append(rec.observation).append('\n')
    }

    private fun summarizeStep(rec: TurnStepRecord): String {
        val statusTag = if (rec.isError) "ERR" else "OK"
        val obsPreview = flattenForDigest(rec.observation, 180)
        val args = if (rec.argsSummary.isNotBlank()) " (${rec.argsSummary.take(80)})" else ""
        return "- S${rec.round} [$statusTag] ${rec.action}$args -> $obsPreview"
    }

    private fun flattenForDigest(raw: String, maxChars: Int): String {
        val collapsed = raw.replace(Regex("""\s+"""), " ").trim()
        return if (collapsed.length <= maxChars) collapsed else collapsed.take(maxChars - 1) + "…"
    }

    private fun trimSummaryLines(summary: String, maxChars: Int): String {
        if (summary.length <= maxChars) return summary
        val lines = summary.lineSequence().filter { it.isNotBlank() }.toList()
        val kept = ArrayDeque<String>()
        var used = 0
        for (i in lines.lastIndex downTo 0) {
            val line = lines[i]
            if (used + line.length + 1 > maxChars) break
            kept.addFirst(line)
            used += line.length + 1
        }
        val droppedCount = lines.size - kept.size
        return buildString {
            if (droppedCount > 0) append("... ($droppedCount older steps condensed)\n")
            kept.forEach { append(it).append('\n') }
        }.trim()
    }

    private fun trimHeadTail(text: String, maxChars: Int): String {
        if (text.length <= maxChars) return text
        if (maxChars < 80) return text.take(maxChars)
        val marker = "\n... [compacted ${text.length - maxChars + 40} chars] ...\n"
        val usable = (maxChars - marker.length).coerceAtLeast(40)
        val head = (usable * 0.6).toInt()
        val tail = usable - head
        return text.take(head) + marker + text.takeLast(tail)
    }
}
