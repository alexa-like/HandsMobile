package com.example.data

import java.util.Locale

object AgentTimer {
    fun formatElapsedTime(elapsedMs: Long): String {
        val safeMs = if (elapsedMs > 0L) elapsedMs else 0L
        val totalTenths = safeMs / 100L
        if (totalTenths < 600L) {
            return String.format(Locale.US, "%.1fs", totalTenths / 10.0)
        }
        val totalSeconds = safeMs / 1000L
        val hours = totalSeconds / 3600L
        val minutes = (totalSeconds % 3600L) / 60L
        val seconds = totalSeconds % 60L
        return if (hours > 0L) {
            String.format(Locale.US, "%dh %02dm", hours, minutes)
        } else {
            String.format(Locale.US, "%dm %02ds", minutes, seconds)
        }
    }

    fun getRunningStatusLabel(liveSteps: List<AgentToolStep>): String {
        val active = liveSteps.lastOrNull { it.status == "running" }
            ?: return "Working on your workspace..."
        return when (active.name) {
            "write_file" -> "Writing workspace file..."
            "edit_file" -> "Applying code edits..."
            "read_file" -> "Inspecting files..."
            "list_files" -> "Scanning workspace..."
            "search_files" -> "Searching project files..."
            "delete_file" -> "Removing file..."
            "move_file" -> "Moving file..."
            "update_plan" -> "Updating execution plan..."
            "run_command" -> "Running shell command..."
            "web_search", "read_webpage" -> "Researching docs..."
            "save_memory" -> "Saving to agent memory..."
            "verify_workspace" -> "Verifying workspace & syntax..."
            "batch" -> "Executing batch steps..."
            else -> "Running ${active.name}..."
        }
    }
}
