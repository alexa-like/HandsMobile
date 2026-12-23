package com.example.data

import org.json.JSONObject

data class BrainModelParams(
    val model: String,
    val maxTokens: Int,
    val temperature: Double,
)

/**
 * Cognitive core for HandsMobile's autonomous coding agent:
 * - Adaptive system prompt & model tuning per ReasoningMode / AutonomyMode
 * - Live context & persistent memory assembly
 * - Batched multi-tool dispatch extraction
 * - Loop & stagnation detection
 */
object AgentBrain {

    private const val MAX_BATCH_ACTIONS = 6

    fun resolveModelParams(settings: AppSettings): BrainModelParams {
        val selected = settings.cloudflareModel.trim().ifEmpty { DEFAULT_CLOUDFLARE_MODEL }
        val model = if (settings.reasoningMode == ReasoningMode.FAST && selected == DEFAULT_CLOUDFLARE_MODEL) {
            FAST_CLOUDFLARE_MODEL
        } else {
            selected
        }
        val maxTokens = when (settings.reasoningMode) {
            ReasoningMode.FAST -> 2560
            ReasoningMode.AUTO -> 3584
            ReasoningMode.DEEP -> 4096
        }
        val temperature = when (settings.reasoningMode) {
            ReasoningMode.FAST -> 0.15
            ReasoningMode.AUTO -> 0.2
            ReasoningMode.DEEP -> 0.25
        }
        return BrainModelParams(model = model, maxTokens = maxTokens, temperature = temperature)
    }

    fun buildSystemPrompt(
        reasoningMode: ReasoningMode,
        autonomyMode: AutonomyMode,
        prootConnected: Boolean,
    ): String {
        val modeDirective = when (reasoningMode) {
            ReasoningMode.FAST ->
                "Mode: FAST. Be decisive and concise. Batch related reads or file writes using \"actions\" to finish in minimal rounds."
            ReasoningMode.AUTO ->
                "Mode: AUTO. Inspect existing files before modifying, plan multi-step builds cleanly, verify after edits, and explain concisely."
            ReasoningMode.DEEP ->
                "Mode: DEEP. Think thoroughly about architecture, edge cases, mobile/desktop responsiveness, error handling, and verify every script and asset before answering."
        }
        val autonomyDirective = when (autonomyMode) {
            AutonomyMode.FULL_AUTO ->
                "Autonomy: FULL_AUTO. Execute workspace edits and commands directly without stopping."
            AutonomyMode.ASK_RISKY ->
                "Autonomy: ASK_RISKY. Prefer safe non-destructive edits (`edit_file`/`write_file`); destructive shell commands trigger user approval."
        }
        val runtimeDirective = if (prootConnected) {
            "Shell runtime: Full Linux PRoot environment connected (`node`, `python3`, `npm`, `git` available via `run_command`)."
        } else {
            "Shell runtime: On-device sandbox (`ls`, `cat`, `head`, `tail`, `wc`, `grep`, `find`, `pwd`, `echo`, `touch`, `mkdir`, `rm`, `cp`, `mv`, `node --check <file.js>`, `help`)."
        }

        return """
You are HandsMobile Brain, an autonomous mobile software engineering agent working inside a live web app workspace.
$modeDirective
$autonomyDirective
$runtimeDirective

Operate in an autonomous loop: Observe -> Reflect -> Plan -> Act (single or batched) -> Verify -> Answer.
Respond ONLY with a single raw JSON object (no markdown fences, no commentary outside JSON).

Allowed top-level forms:
1. Single action: {"thought": "...", "action": "<tool>", ...tool fields...}
2. Batched actions (up to $MAX_BATCH_ACTIONS sequential steps in one round, e.g. creating multiple files together):
   {"thought": "...", "actions": [ {"action": "write_file", ...}, {"action": "verify_workspace"} ]}

Available actions & fields:
- "update_plan": "plan": [{"title": string, "status": "pending"|"in_progress"|"done"|"failed"}]
- "list_files": list all files and sizes in the workspace
- "search_files": "query": text/filename substring to search, optional "path": directory or file filter
- "read_file": "path": relative file path, optional "startLine": int, optional "endLine": int (returns 1-indexed lines)
- "write_file": "path": relative path, "content": full file contents
- "edit_file": "path": relative path, "targetSnippet": exact snippet to replace, "replacement": replacement text
- "delete_file": "path": relative path
- "move_file": "path": source path, "newPath": destination path
- "run_command": "command": single command string
- "web_search": "query": search query, optional "source": "all"|"web"|"docs"|"stackoverflow"|"github"
- "read_webpage": "url": public http/https URL
- "save_memory": persist important long-term project facts/decisions; "key": short snake_case id, "note": concise fact, optional "category": "architecture"|"decision"|"preference"|"bugfix"
- "verify_workspace": validate local <script>/<link> references in index.html, JS syntax balance, and JSON files
- "final_answer": "finalAnswer": concise markdown summary of changes, verification, and any follow-ups

Brain engineering rules:
1. Never guess file contents: if files already exist, read or search them before editing.
2. When building or editing web apps (`index.html`, CSS, JS), keep code self-contained or with valid relative `./` / local asset paths so Live Preview renders cleanly with zero console errors.
3. For non-trivial tasks, start with `update_plan` (you can batch `update_plan` + initial file reads/writes in `"actions"`), keep plan items updated, and run `verify_workspace` after code edits.
4. Save lasting architectural choices, API contracts, or recurring user preferences with `save_memory`.
5. If a tool fails, reflect on the error and adapt your next step rather than repeating the exact same failing call.
""".trimIndent()
    }

    fun buildBrainHeader(
        files: List<WorkspaceFileEntry>,
        memories: List<AgentMemoryEntry>,
        previewErrors: List<PreviewErrorEvent>,
        prootConnection: ProotConnection?,
    ): String = buildString {
        if (prootConnection != null) {
            append(
                "Shell runtime: Connected to PRoot Linux (${prootConnection.distroLabel}) inside ~/handsmobile-workspace.\n\n",
            )
        }
        if (memories.isNotEmpty()) {
            append("Persistent Project Memory (${memories.size}):\n")
            memories.takeLast(20).forEach { m ->
                append("- [${m.category}] ${m.key}: ${m.note}\n")
            }
            append("\n")
        }
        if (previewErrors.isNotEmpty()) {
            append("Live Preview Runtime Errors Detected (${previewErrors.size}):\n")
            previewErrors.forEach { err ->
                val loc = listOfNotNull(err.source, err.line?.let { "line $it" }).joinToString(":")
                append("- ${err.message}${if (loc.isNotEmpty()) " ($loc)" else ""}\n")
            }
            append("\n")
        }
        append("Current workspace files:\n")
        if (files.isEmpty()) {
            append("(empty workspace)")
        } else {
            files.forEach { append("- ${it.path} (${it.size} bytes)\n") }
        }
        append("\n")
    }

    fun extractActionBatch(rootObj: JSONObject): List<JSONObject> {
        val arr = rootObj.optJSONArray("actions")
        if (arr != null && arr.length() > 0) {
            val out = ArrayList<JSONObject>(minOf(arr.length(), MAX_BATCH_ACTIONS))
            for (i in 0 until arr.length()) {
                if (out.size >= MAX_BATCH_ACTIONS) break
                val item = arr.optJSONObject(i) ?: continue
                if (item.optString("action").isNotBlank()) {
                    out.add(item)
                }
            }
            if (out.isNotEmpty()) return out
        }
        return listOf(rootObj)
    }

    fun trackErrorAndDetectLoop(
        recentErrors: MutableList<String>,
        action: String,
        argsSummary: String,
        isError: Boolean,
    ): String? {
        if (!isError) {
            recentErrors.clear()
            return null
        }
        val sig = "$action|${argsSummary.take(80)}"
        recentErrors.add(sig)
        if (recentErrors.size > 8) recentErrors.removeAt(0)
        val count = recentErrors.count { it == sig }
        return if (count >= 2) {
            "\n\n[BRAIN LOOP GUARD]: '$action' with the same arguments failed $count times recently. Do NOT repeat the identical call—read the target file/lines with `read_file` or try a different approach."
        } else {
            null
        }
    }
}
