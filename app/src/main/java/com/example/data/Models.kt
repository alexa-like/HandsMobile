package com.example.data

import androidx.annotation.Keep
import com.google.firebase.Timestamp
import com.google.firebase.firestore.DocumentId
import com.google.firebase.firestore.IgnoreExtraProperties
import com.google.firebase.firestore.ServerTimestamp

enum class WorkspaceTab(val label: String) {
    PREVIEW("Preview"),
    CODE("Code"),
    TERMINAL("Terminal"),
    SEARCH("Search"),
}

enum class MobilePane(val label: String) {
    CHAT("Agent"),
    FILES("Files"),
    WORKSPACE("Preview"),
}

enum class ReasoningMode(val label: String, val key: String) {
    AUTO("Auto", "auto"),
    FAST("Fast", "fast"),
    DEEP("Deep", "deep");

    companion object {
        fun fromKey(raw: String?): ReasoningMode =
            entries.firstOrNull { it.key == raw } ?: AUTO
    }
}

enum class AutonomyMode(val key: String) {
    ASK_RISKY("ask_risky"),
    FULL_AUTO("full_auto");

    companion object {
        fun fromKey(raw: String?): AutonomyMode =
            entries.firstOrNull { it.key == raw } ?: ASK_RISKY
    }
}

enum class AiProvider(val label: String, val key: String, val shortLabel: String) {
    CLOUDFLARE_WORKERS_AI(
        label = "Cloudflare Workers AI",
        key = "cloudflare_workers_ai",
        shortLabel = "Cloudflare AI",
    );

    companion object {
        fun fromKey(raw: String?): AiProvider =
            entries.firstOrNull { it.key == raw } ?: CLOUDFLARE_WORKERS_AI
    }
}

data class CloudflareModelOption(
    val id: String,
    val label: String,
    val tag: String,
)

const val DEFAULT_CLOUDFLARE_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast"
const val FAST_CLOUDFLARE_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast"

val CURATED_CLOUDFLARE_MODELS = listOf(
    CloudflareModelOption(
        id = "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        label = "Llama 3.3 70B",
        tag = "Default",
    ),
    CloudflareModelOption(
        id = "@cf/qwen/qwen2.5-coder-32b-instruct",
        label = "Qwen 2.5 Coder 32B",
        tag = "Code",
    ),
    CloudflareModelOption(
        id = "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b",
        label = "DeepSeek R1 32B",
        tag = "Reason",
    ),
    CloudflareModelOption(
        id = "@cf/meta/llama-3.1-8b-instruct-fast",
        label = "Llama 3.1 8B Fast",
        tag = "Fast",
    ),
)

enum class SearchSource(val id: String, val label: String) {
    ALL("all", "All"),
    WEB("web", "Web"),
    DOCS("docs", "MDN"),
    STACKOVERFLOW("stackoverflow", "StackOverflow"),
    GITHUB("github", "GitHub"),
}

sealed interface UiState<out T> {
    data object Idle : UiState<Nothing>
    data object Loading : UiState<Nothing>
    data class Success<T>(val data: T) : UiState<T>
    data class Error(val message: String) : UiState<Nothing>
}

data class ProjectSummary(
    val id: String,
    val name: String,
    val createdAt: String,
    val updatedAt: String,
    val fileCount: Int,
)

data class WorkspaceFileEntry(
    val path: String,
    val size: Long,
    val updatedAt: String,
)

data class AgentPlanItem(
    val title: String,
    val status: String, // "pending" | "in_progress" | "done" | "failed"
)

data class AgentFileChange(
    val path: String,
    val action: String, // "created" | "modified" | "deleted" | "moved"
    val added: Int,
    val removed: Int,
    val newPath: String? = null,
    val preview: String? = null,
)

data class AgentToolStep(
    val id: String,
    val name: String,
    val argsSummary: String,
    val argsJson: String,
    val result: String? = null,
    val status: String, // "running" | "done" | "error"
    val durationMs: Long? = null,
)

data class WebSource(
    val url: String,
    val title: String? = null,
)

data class PendingCommandApproval(
    val id: String,
    val command: String,
    val reason: String,
)

data class AgentMemoryEntry(
    val key: String,
    val category: String, // "architecture" | "decision" | "preference" | "bugfix" | "summary"
    val note: String,
    val updatedAt: String,
)

data class WorkspaceVerificationResult(
    val passed: Boolean,
    val issues: List<String>,
    val checkedFiles: Int,
)

data class ChatMessage(
    val id: String,
    val role: String, // "user" | "assistant"
    val content: String,
    val plan: List<AgentPlanItem> = emptyList(),
    val changes: List<AgentFileChange> = emptyList(),
    val toolSteps: List<AgentToolStep> = emptyList(),
    val sources: List<WebSource> = emptyList(),
    val timestamp: String,
    val error: Boolean = false,
    val cancelled: Boolean = false,
    val hitMaxRounds: Boolean = false,
    val snapshotId: String? = null,
    val snapshotUndone: Boolean = false,
    val modelUsed: String? = null,
)

data class PreviewErrorEvent(
    val id: String,
    val message: String,
    val source: String? = null,
    val line: Int? = null,
    val column: Int? = null,
    val timestamp: String,
)

data class TerminalEntry(
    val id: String,
    val command: String,
    val stdout: String,
    val stderr: String,
    val exitCode: Int,
    val timestamp: String,
    val source: String, // "agent" | "user"
)

data class SearchResultItem(
    val title: String,
    val url: String,
    val snippet: String,
    val source: String, // "DuckDuckGo" | "MDN" | "StackOverflow" | "GitHub"
)

data class SearchResponse(
    val query: String,
    val providersUsed: List<String>,
    val results: List<SearchResultItem>,
    val warnings: List<String>,
)

data class ReadPageData(
    val url: String,
    val finalUrl: String,
    val title: String,
    val text: String,
    val truncated: Boolean,
)

data class AppSettings(
    val backendUrl: String = "",
    val githubRepo: String = "alexa-like/HandsMobile",
    val autoCheckUpdates: Boolean = false,
    val autoCloudSync: Boolean = true,
    val autonomyMode: AutonomyMode = AutonomyMode.ASK_RISKY,
    val reasoningMode: ReasoningMode = ReasoningMode.AUTO,
    val aiProvider: AiProvider = AiProvider.CLOUDFLARE_WORKERS_AI,
    val cloudflareAccountId: String = "",
    val cloudflareApiKey: String = "",
    val cloudflareModel: String = DEFAULT_CLOUDFLARE_MODEL,
) {
    val isAiConfigured: Boolean
        get() = when (aiProvider) {
            AiProvider.CLOUDFLARE_WORKERS_AI ->
                cloudflareAccountId.trim().isNotEmpty() &&
                    cloudflareApiKey.trim().isNotEmpty() &&
                    cloudflareModel.trim().isNotEmpty()
        }
}

data class UpdateCheckResult(
    val hasUpdate: Boolean,
    val currentVersion: String,
    val latestVersion: String,
    val releaseName: String,
    val releaseNotes: String,
    val htmlUrl: String,
    val checkedAt: String,
)

data class ProotConnection(
    val baseUrl: String,
    val token: String, // Kept in memory only; never persisted to disk
    val distroLabel: String = "PRoot",
)

// ---- Firestore Data Models (all defaulted, @Keep, @IgnoreExtraProperties) ----

@Keep
@IgnoreExtraProperties
data class CloudUserProfile(
    val uid: String = "",
    val displayName: String? = null,
    val email: String? = null,
    val photoURL: String? = null,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null,
)

@Keep
@IgnoreExtraProperties
data class CloudProject(
    @DocumentId val id: String = "",
    val ownerId: String = "",
    val name: String = "",
    val fileCount: Long = 0L,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null,
)

@Keep
@IgnoreExtraProperties
data class CloudProjectFile(
    val ownerId: String = "",
    val projectId: String = "",
    val path: String = "",
    val content: String = "",
    val hash: String = "",
    val size: Long = 0L,
    @ServerTimestamp val updatedAt: Timestamp? = null,
)

@Keep
@IgnoreExtraProperties
data class CloudChatMessage(
    val ownerId: String = "",
    val projectId: String = "",
    val role: String = "user",
    val content: String = "",
    val timestampLabel: String = "",
    val order: Long = 0L,
    @ServerTimestamp val createdAt: Timestamp? = null,
)
