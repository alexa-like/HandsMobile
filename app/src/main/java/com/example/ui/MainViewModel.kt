package com.example.ui

import android.app.Application
import android.net.Uri
import android.provider.OpenableColumns
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.BuildConfig
import com.example.data.AgentMemoryEntry
import com.example.data.AgentRepository
import com.example.data.AgentTurnCallbacks
import com.example.data.AiProvider
import com.example.data.AppSettings
import com.example.data.AutonomyMode
import com.example.data.ChatMessage
import com.example.data.CloudProject
import com.example.data.CloudSyncHelpers
import com.example.data.CloudSyncRepository
import com.example.data.CloudflareAiClient
import com.example.data.ContextCompactor
import com.example.data.MobilePane
import com.example.data.PendingCommandApproval
import com.example.data.PreviewErrorEvent
import com.example.data.ProjectSummary
import com.example.data.ProotBridgeClient
import com.example.data.ProotConnection
import com.example.data.ReadPageData
import com.example.data.ReasoningMode
import com.example.data.SearchResponse
import com.example.data.SearchSource
import com.example.data.SettingsStore
import com.example.data.TerminalEntry
import com.example.data.UiState
import com.example.data.UpdateAndProbeClient
import com.example.data.UpdateCheckResult
import com.example.data.WebSearchClient
import com.example.data.WorkspaceFileEntry
import com.example.data.WorkspaceRepository
import com.example.data.WorkspaceTab
import com.example.data.AgentPlanItem
import com.example.data.AgentToolStep
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.auth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.util.UUID

data class MainUiState(
    val projects: List<ProjectSummary> = emptyList(),
    val activeProjectId: String = "",
    val files: List<WorkspaceFileEntry> = emptyList(),
    val selectedFilePath: String? = null,
    val editorContent: String = "",
    val editorDirty: Boolean = false,
    val editorSaving: Boolean = false,
    val editorSavedNotice: Boolean = false,
    val workspaceTab: WorkspaceTab = WorkspaceTab.PREVIEW,
    val mobilePane: MobilePane = MobilePane.CHAT,
    val previewVersion: Int = 1,
    val previewDesktopMode: Boolean = false,
    val previewErrors: List<PreviewErrorEvent> = emptyList(),
    val messages: List<ChatMessage> = emptyList(),
    val terminalEntries: List<TerminalEntry> = emptyList(),
    val terminalRunning: Boolean = false,
    val agentRunning: Boolean = false,
    val agentElapsedMs: Long = 0L,
    val liveSteps: List<AgentToolStep> = emptyList(),
    val livePlan: List<AgentPlanItem> = emptyList(),
    val agentMemory: List<AgentMemoryEntry> = emptyList(),
    val pendingApproval: PendingCommandApproval? = null,
    val appSettings: AppSettings = AppSettings(),
    val updateResult: UpdateCheckResult? = null,
    val updateChecking: Boolean = false,
    val updateError: String? = null,
    val backendProbeStatus: String? = null,
    val backendProbing: Boolean = false,
    val aiTestStatus: String? = null,
    val aiTestSuccess: Boolean? = null,
    val aiTesting: Boolean = false,
    val prootConnection: ProotConnection? = null,
    val searchQuery: String = "",
    val searchSource: SearchSource = SearchSource.ALL,
    val searchState: UiState<SearchResponse> = UiState.Idle,
    val readingPage: UiState<ReadPageData> = UiState.Idle,
    val cloudUser: FirebaseUser? = null,
    val cloudProjects: List<CloudProject> = emptyList(),
    val cloudLoading: Boolean = false,
    val cloudSyncing: Boolean = false,
    val cloudError: String? = null,
    val lastCloudSyncSummary: String? = null,
    val showCloudModal: Boolean = false,
    val showSettingsModal: Boolean = false,
    val showProotModal: Boolean = false,
    val showNewProjectDialog: Boolean = false,
    val showRenameProjectDialog: Boolean = false,
    val showDeleteProjectDialog: Boolean = false,
) {
    val activeProject: ProjectSummary?
        get() = projects.firstOrNull { it.id == activeProjectId }
}

class MainViewModel @JvmOverloads constructor(
    application: Application,
) : AndroidViewModel(application) {

    val workspace = WorkspaceRepository(application)
    private val webSearch = WebSearchClient()
    private val prootBridge = ProotBridgeClient()
    private val cloudflareAi = CloudflareAiClient()
    private val agent = AgentRepository(workspace, webSearch, prootBridge, cloudflareAi)
    private val settingsStore = SettingsStore(application)
    private val cloudSync = CloudSyncRepository(application)
    private val updateClient = UpdateAndProbeClient()

    private val _state = MutableStateFlow(MainUiState(cloudUser = Firebase.auth.currentUser))
    val state: StateFlow<MainUiState> = _state.asStateFlow()

    private val _snackbar = MutableSharedFlow<String>(extraBufferCapacity = 8)
    val snackbar: SharedFlow<String> = _snackbar.asSharedFlow()

    private var agentJob: Job? = null
    private var timerJob: Job? = null
    private var approvalDeferred: CompletableDeferred<Boolean>? = null
    private var cloudObserveJob: Job? = null
    private var historyCompactJob: Job? = null
    private var searchJob: Job? = null
    private var readPageJob: Job? = null
    private val historyDigestCache = java.util.concurrent.ConcurrentHashMap<String, String>()

    init {
        viewModelScope.launch {
            settingsStore.settingsFlow.collect { prefs ->
                _state.update { it.copy(appSettings = prefs) }
            }
        }
        viewModelScope.launch {
            loadInitialWorkspace()
            val prefs = settingsStore.settingsFlow.first()
            if (prefs.autoCheckUpdates) {
                checkForUpdates(silent = true)
            }
            if (Firebase.auth.currentUser != null) {
                startObservingCloudProjects()
            }
        }
    }

    private suspend fun loadInitialWorkspace() {
        val projects = workspace.listProjects()
        val firstId = projects.first().id
        _state.update { it.copy(projects = projects, activeProjectId = firstId) }
        loadProjectData(firstId)
    }

    private suspend fun loadProjectData(projectId: String) {
        val files = workspace.listFiles(projectId)
        val messages = workspace.loadChatMessages(projectId)
        val terminal = workspace.loadTerminalEntries(projectId)
        val memory = workspace.loadAgentMemory(projectId)
        val firstEditable = files.firstOrNull { it.path == "index.html" }?.path
            ?: files.firstOrNull()?.path
        val editorContent = if (firstEditable != null && !isRasterImage(firstEditable)) {
            runCatching { workspace.readFile(projectId, firstEditable) }.getOrDefault("")
        } else {
            ""
        }
        _state.update {
            it.copy(
                activeProjectId = projectId,
                files = files,
                selectedFilePath = firstEditable,
                editorContent = editorContent,
                editorDirty = false,
                editorSavedNotice = false,
                messages = messages,
                terminalEntries = terminal,
                agentMemory = memory,
                previewErrors = emptyList(),
                previewVersion = it.previewVersion + 1,
            )
        }
        val storedDigest = workspace.loadHistoryDigest(projectId)
        if (storedDigest.isNotBlank()) {
            historyDigestCache[projectId] = storedDigest
        }
        scheduleBackgroundHistoryCompaction(projectId, messages)
    }

    private fun scheduleBackgroundHistoryCompaction(projectId: String, messages: List<ChatMessage>) {
        historyCompactJob?.cancel()
        if (messages.isEmpty()) {
            historyDigestCache.remove(projectId)
            viewModelScope.launch(Dispatchers.IO) {
                workspace.clearHistoryDigest(projectId)
            }
            return
        }
        val snapshot = messages.toList()
        historyCompactJob = viewModelScope.launch(Dispatchers.Default) {
            val digest = ContextCompactor.compactHistory(
                messages = snapshot,
                maxChars = ContextCompactor.MAX_CONTEXT_CHARS,
            )
            historyDigestCache[projectId] = digest
            workspace.saveHistoryDigest(projectId, digest)
        }
    }

    private fun isRasterImage(path: String): Boolean =
        Regex("""\.(png|jpe?g|gif|webp|ico|bmp)$""", RegexOption.IGNORE_CASE).containsMatchIn(path)

    private fun emitToast(msg: String) {
        _snackbar.tryEmit(msg)
    }

    // ---- Navigation & UI state ----

    fun selectMobilePane(pane: MobilePane) {
        _state.update { it.copy(mobilePane = pane) }
    }

    fun selectWorkspaceTab(tab: WorkspaceTab) {
        _state.update { it.copy(workspaceTab = tab, mobilePane = MobilePane.WORKSPACE) }
    }

    fun togglePreviewDesktopMode() {
        _state.update { it.copy(previewDesktopMode = !it.previewDesktopMode) }
    }

    fun refreshPreview() {
        _state.update { it.copy(previewErrors = emptyList(), previewVersion = it.previewVersion + 1) }
    }

    fun addPreviewError(message: String, source: String?, line: Int?, column: Int?) {
        val clean = message.trim()
        if (clean.isEmpty()) return
        _state.update { current ->
            val duplicate = current.previewErrors.any { it.message == clean && it.line == line }
            if (duplicate || current.previewErrors.size >= 8) {
                current
            } else {
                val evt = PreviewErrorEvent(
                    id = "err-${UUID.randomUUID().toString().take(8)}",
                    message = clean,
                    source = source?.takeIf { it.isNotBlank() },
                    line = line?.takeIf { it > 0 },
                    column = column?.takeIf { it > 0 },
                    timestamp = workspace.nowLabel(),
                )
                current.copy(previewErrors = current.previewErrors + evt)
            }
        }
    }

    fun clearPreviewErrors() {
        _state.update { it.copy(previewErrors = emptyList()) }
    }

    fun fixPreviewErrorsWithAgent() {
        val errs = _state.value.previewErrors
        if (errs.isEmpty()) return
        val summary = errs.joinToString("\n") { e ->
            val loc = listOfNotNull(e.source, e.line?.let { "line $it" }).joinToString(":")
            "- ${e.message}${if (loc.isNotEmpty()) " ($loc)" else ""}"
        }
        _state.update { it.copy(mobilePane = MobilePane.CHAT) }
        sendPrompt("Please inspect the workspace and fix these live preview errors:\n$summary")
    }

    // ---- Modal visibility ----

    fun setCloudModalVisible(visible: Boolean) {
        _state.update { it.copy(showCloudModal = visible, cloudError = null) }
        if (visible && _state.value.cloudUser != null) {
            refreshCloudProjects()
        }
    }

    fun setSettingsModalVisible(visible: Boolean) {
        _state.update { it.copy(showSettingsModal = visible) }
    }

    fun setProotModalVisible(visible: Boolean) {
        _state.update { it.copy(showProotModal = visible) }
    }

    fun setNewProjectDialogVisible(visible: Boolean) {
        _state.update { it.copy(showNewProjectDialog = visible) }
    }

    fun setRenameProjectDialogVisible(visible: Boolean) {
        _state.update { it.copy(showRenameProjectDialog = visible) }
    }

    fun setDeleteProjectDialogVisible(visible: Boolean) {
        _state.update { it.copy(showDeleteProjectDialog = visible) }
    }

    // ---- Project CRUD ----

    fun selectProject(projectId: String) {
        if (projectId == _state.value.activeProjectId) return
        stopAgent()
        viewModelScope.launch {
            loadProjectData(projectId)
        }
    }

    fun createProject(name: String) {
        viewModelScope.launch {
            runCatching {
                val created = workspace.createProject(name)
                val projects = workspace.listProjects()
                _state.update { it.copy(projects = projects, showNewProjectDialog = false) }
                loadProjectData(created.id)
                emitToast("Created \"${created.name}\"")
            }.onFailure {
                emitToast(it.message ?: "Failed to create project.")
            }
        }
    }

    fun renameActiveProject(newName: String) {
        val id = _state.value.activeProjectId
        if (id.isBlank()) return
        viewModelScope.launch {
            runCatching {
                val updated = workspace.renameProject(id, newName)
                val projects = workspace.listProjects()
                _state.update { it.copy(projects = projects, showRenameProjectDialog = false) }
                emitToast("Renamed to \"${updated.name}\"")
            }.onFailure {
                emitToast(it.message ?: "Failed to rename project.")
            }
        }
    }

    fun deleteActiveProject() {
        val id = _state.value.activeProjectId
        if (id.isBlank()) return
        viewModelScope.launch {
            runCatching {
                workspace.deleteProject(id)
                val projects = workspace.listProjects()
                _state.update { it.copy(projects = projects, showDeleteProjectDialog = false) }
                loadProjectData(projects.first().id)
                emitToast("Project deleted.")
            }.onFailure {
                emitToast(it.message ?: "Failed to delete project.")
            }
        }
    }

    // ---- Files & Editor ----

    fun refreshFiles() {
        val id = _state.value.activeProjectId
        if (id.isBlank()) return
        viewModelScope.launch {
            val files = workspace.listFiles(id)
            val projects = workspace.listProjects()
            _state.update {
                it.copy(
                    files = files,
                    projects = projects,
                    previewVersion = it.previewVersion + 1,
                )
            }
        }
    }

    fun openFile(path: String, switchToCode: Boolean = true) {
        val id = _state.value.activeProjectId
        if (id.isBlank()) return
        viewModelScope.launch {
            val content = if (isRasterImage(path)) {
                ""
            } else {
                runCatching { workspace.readFile(id, path) }.getOrElse {
                    emitToast(it.message ?: "Could not open $path")
                    return@launch
                }
            }
            _state.update {
                it.copy(
                    selectedFilePath = path,
                    editorContent = content,
                    editorDirty = false,
                    editorSavedNotice = false,
                    workspaceTab = if (switchToCode) WorkspaceTab.CODE else it.workspaceTab,
                    mobilePane = if (switchToCode) MobilePane.WORKSPACE else it.mobilePane,
                )
            }
        }
    }

    fun updateEditorContent(newText: String) {
        _state.update { it.copy(editorContent = newText, editorDirty = true, editorSavedNotice = false) }
    }

    fun saveCurrentFile() {
        val s = _state.value
        val path = s.selectedFilePath ?: return
        if (s.activeProjectId.isBlank()) return
        viewModelScope.launch {
            _state.update { it.copy(editorSaving = true) }
            runCatching {
                workspace.writeFile(s.activeProjectId, path, s.editorContent)
                val files = workspace.listFiles(s.activeProjectId)
                _state.update {
                    it.copy(
                        files = files,
                        editorDirty = false,
                        editorSaving = false,
                        editorSavedNotice = true,
                        previewVersion = it.previewVersion + 1,
                    )
                }
            }.onFailure {
                _state.update { st -> st.copy(editorSaving = false) }
                emitToast(it.message ?: "Failed to save file.")
            }
        }
    }

    fun createNewFile(rawPath: String) {
        val id = _state.value.activeProjectId
        val path = rawPath.trim()
        if (id.isBlank() || path.isEmpty()) return
        viewModelScope.launch {
            runCatching {
                val saved = workspace.writeFile(id, path, "")
                val files = workspace.listFiles(id)
                _state.update {
                    it.copy(
                        files = files,
                        selectedFilePath = saved,
                        editorContent = "",
                        editorDirty = false,
                        workspaceTab = WorkspaceTab.CODE,
                        mobilePane = MobilePane.WORKSPACE,
                    )
                }
                emitToast("Created $saved")
            }.onFailure {
                emitToast(it.message ?: "Could not create file.")
            }
        }
    }

    fun deleteFile(path: String) {
        val id = _state.value.activeProjectId
        if (id.isBlank()) return
        viewModelScope.launch {
            runCatching {
                workspace.deleteFile(id, path)
                val files = workspace.listFiles(id)
                val nextSelected = if (_state.value.selectedFilePath == path) {
                    files.firstOrNull()?.path
                } else {
                    _state.value.selectedFilePath
                }
                val nextContent = if (nextSelected != null && !isRasterImage(nextSelected)) {
                    runCatching { workspace.readFile(id, nextSelected) }.getOrDefault("")
                } else ""
                _state.update {
                    it.copy(
                        files = files,
                        selectedFilePath = nextSelected,
                        editorContent = nextContent,
                        editorDirty = false,
                        previewVersion = it.previewVersion + 1,
                    )
                }
                emitToast("Deleted $path")
            }.onFailure {
                emitToast(it.message ?: "Failed to delete $path.")
            }
        }
    }

    fun importDocuments(uris: List<Uri>) {
        val id = _state.value.activeProjectId
        if (id.isBlank() || uris.isEmpty()) return
        val resolver = getApplication<Application>().contentResolver
        viewModelScope.launch {
            var count = 0
            for (uri in uris) {
                runCatching {
                    val name = queryDisplayName(uri) ?: "imported-${UUID.randomUUID().toString().take(6)}"
                    val bytes = resolver.openInputStream(uri)?.use { it.readBytes() }
                        ?: return@runCatching
                    workspace.writeBinaryFile(id, name, bytes)
                    count += 1
                }
            }
            if (count > 0) {
                val files = workspace.listFiles(id)
                _state.update { it.copy(files = files, previewVersion = it.previewVersion + 1) }
                emitToast("Imported $count file${if (count == 1) "" else "s"}")
            } else {
                emitToast("No files could be imported.")
            }
        }
    }

    private fun queryDisplayName(uri: Uri): String? {
        val resolver = getApplication<Application>().contentResolver
        return resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }?.replace(Regex("[^a-zA-Z0-9._-]"), "_")
    }

    fun exportProjectZip(destinationUri: Uri) {
        val id = _state.value.activeProjectId
        if (id.isBlank()) return
        viewModelScope.launch {
            runCatching {
                val count = workspace.exportProjectZip(id, destinationUri)
                emitToast("Exported $count files to ZIP.")
            }.onFailure {
                emitToast(it.message ?: "ZIP export failed.")
            }
        }
    }

    // ---- Terminal ----

    fun runTerminalCommand(rawCommand: String) {
        val id = _state.value.activeProjectId
        val cmd = rawCommand.trim()
        if (id.isBlank() || cmd.isEmpty()) return
        viewModelScope.launch {
            _state.update { it.copy(terminalRunning = true) }
            val proot = _state.value.prootConnection
            val result = if (proot != null) {
                prootBridge.exec(proot, cmd)
            } else {
                workspace.runSafeCommand(id, cmd)
            }
            val entry = TerminalEntry(
                id = "term-${UUID.randomUUID().toString().take(8)}",
                command = cmd,
                stdout = result.stdout,
                stderr = result.stderr,
                exitCode = result.exitCode,
                timestamp = workspace.nowLabel(),
                source = "user",
            )
            val updated = _state.value.terminalEntries + entry
            workspace.saveTerminalEntries(id, updated)
            val files = workspace.listFiles(id)
            _state.update {
                it.copy(
                    terminalEntries = updated,
                    terminalRunning = false,
                    files = files,
                    previewVersion = it.previewVersion + 1,
                )
            }
        }
    }

    // ---- Agent ----

    fun setReasoningMode(mode: ReasoningMode) {
        viewModelScope.launch {
            val next = _state.value.appSettings.copy(reasoningMode = mode)
            settingsStore.saveSettings(next)
        }
    }

    fun setAutonomyMode(mode: AutonomyMode) {
        viewModelScope.launch {
            val next = _state.value.appSettings.copy(autonomyMode = mode)
            settingsStore.saveSettings(next)
        }
    }

    fun resolveApproval(approved: Boolean) {
        approvalDeferred?.complete(approved)
        approvalDeferred = null
        _state.update { it.copy(pendingApproval = null) }
    }

    fun clearChat() {
        val id = _state.value.activeProjectId
        if (id.isBlank()) return
        viewModelScope.launch {
            _state.update { it.copy(messages = emptyList(), livePlan = emptyList(), liveSteps = emptyList()) }
            historyCompactJob?.cancel()
            historyDigestCache.remove(id)
            workspace.saveChatMessages(id, emptyList())
            workspace.clearHistoryDigest(id)
        }
    }

    fun deleteAgentMemory(key: String) {
        val id = _state.value.activeProjectId
        if (id.isBlank()) return
        viewModelScope.launch {
            val updated = workspace.deleteAgentMemory(id, key)
            _state.update { it.copy(agentMemory = updated) }
        }
    }

    fun clearAgentMemory() {
        val id = _state.value.activeProjectId
        if (id.isBlank()) return
        viewModelScope.launch {
            workspace.clearAgentMemory(id)
            _state.update { it.copy(agentMemory = emptyList()) }
            emitToast("Cleared agent memory for this project.")
        }
    }

    fun stopAgent() {
        approvalDeferred?.complete(false)
        approvalDeferred = null
        agentJob?.cancel()
        agentJob = null
        timerJob?.cancel()
        timerJob = null
        _state.update {
            it.copy(
                agentRunning = false,
                pendingApproval = null,
            )
        }
    }

    fun sendPrompt(rawPrompt: String) {
        val prompt = rawPrompt.trim()
        val s = _state.value
        if (prompt.isEmpty() || s.agentRunning || s.activeProjectId.isBlank()) return
        if (!s.appSettings.isAiConfigured) {
            _state.update { it.copy(showSettingsModal = true) }
            emitToast("Add your Cloudflare Workers AI Account ID and API token first.")
            return
        }

        val projectId = s.activeProjectId
        val userMsg = ChatMessage(
            id = "msg-${UUID.randomUUID().toString().take(8)}",
            role = "user",
            content = prompt,
            timestamp = workspace.nowLabel(),
        )
        val historyBefore = s.messages
        val withUser = historyBefore + userMsg
        _state.update {
            it.copy(
                messages = withUser,
                agentRunning = true,
                agentElapsedMs = 0L,
                liveSteps = emptyList(),
                livePlan = emptyList(),
                pendingApproval = null,
            )
        }

        val startedAt = System.currentTimeMillis()
        timerJob?.cancel()
        timerJob = viewModelScope.launch {
            while (true) {
                delay(100L)
                _state.update { it.copy(agentElapsedMs = System.currentTimeMillis() - startedAt) }
            }
        }

        agentJob = viewModelScope.launch {
            workspace.saveChatMessages(projectId, withUser)
            try {
                val result = agent.runAgentTurn(
                    projectId = projectId,
                    userPrompt = prompt,
                    history = historyBefore,
                    settings = _state.value.appSettings,
                    prootConnection = _state.value.prootConnection,
                    precomputedHistoryDigest = historyDigestCache[projectId],
                    previewErrors = s.previewErrors,
                    callbacks = AgentTurnCallbacks(
                        onPlanUpdate = { plan ->
                            _state.update { it.copy(livePlan = plan) }
                        },
                        onStepUpdate = { steps ->
                            _state.update { it.copy(liveSteps = steps) }
                        },
                        onTerminalEntry = { entry ->
                            val updated = _state.value.terminalEntries + entry
                            _state.update { it.copy(terminalEntries = updated) }
                            viewModelScope.launch {
                                workspace.saveTerminalEntries(projectId, updated)
                            }
                        },
                        onFilesChanged = {
                            viewModelScope.launch {
                                val files = workspace.listFiles(projectId)
                                _state.update {
                                    it.copy(
                                        files = files,
                                        previewVersion = it.previewVersion + 1,
                                    )
                                }
                            }
                        },
                        onRequestApproval = { approval ->
                            val deferred = CompletableDeferred<Boolean>()
                            approvalDeferred = deferred
                            _state.update { it.copy(pendingApproval = approval) }
                            deferred.await()
                        },
                        onMemoryChanged = {
                            viewModelScope.launch {
                                val updatedMem = workspace.loadAgentMemory(projectId)
                                _state.update { it.copy(agentMemory = updatedMem) }
                            }
                        },
                    ),
                )

                val assistantMsg = ChatMessage(
                    id = "msg-${UUID.randomUUID().toString().take(8)}",
                    role = "assistant",
                    content = result.content,
                    plan = result.plan,
                    changes = result.changes,
                    toolSteps = result.toolSteps,
                    sources = result.sources,
                    timestamp = workspace.nowLabel(),
                    hitMaxRounds = result.hitMaxRounds,
                    snapshotId = result.snapshotId,
                    modelUsed = result.modelUsed,
                )
                val finalMessages = _state.value.messages + assistantMsg
                workspace.saveChatMessages(projectId, finalMessages)
                val files = workspace.listFiles(projectId)
                val projects = workspace.listProjects()
                val updatedMemory = workspace.loadAgentMemory(projectId)
                val sel = _state.value.selectedFilePath
                val refreshedEditor = if (sel != null && !isRasterImage(sel)) {
                    runCatching { workspace.readFile(projectId, sel) }.getOrNull()
                } else null

                _state.update {
                    it.copy(
                        projects = projects,
                        files = files,
                        agentMemory = updatedMemory,
                        editorContent = if (!it.editorDirty && refreshedEditor != null) refreshedEditor else it.editorContent,
                        messages = finalMessages,
                        previewErrors = emptyList(),
                        previewVersion = it.previewVersion + 1,
                    )
                }

                if (_state.value.cloudUser != null && _state.value.appSettings.autoCloudSync) {
                    pushActiveProjectToCloud(silent = true)
                }
                scheduleBackgroundHistoryCompaction(projectId, finalMessages)
            } catch (e: TimeoutCancellationException) {
                appendErrorMessage(projectId, "The AI agent timed out. Please try again or switch to Fast mode.")
            } catch (e: CancellationException) {
                val cancelledMsg = ChatMessage(
                    id = "msg-${UUID.randomUUID().toString().take(8)}",
                    role = "assistant",
                    content = "Stopped by user.",
                    toolSteps = _state.value.liveSteps,
                    plan = _state.value.livePlan,
                    timestamp = workspace.nowLabel(),
                    cancelled = true,
                )
                val finalMessages = _state.value.messages + cancelledMsg
                _state.update { it.copy(messages = finalMessages) }
                runCatching { workspace.saveChatMessages(projectId, finalMessages) }
                throw e
            } catch (e: Exception) {
                val msg = e.message?.takeIf { it.isNotBlank() } ?: "Agent request failed."
                appendErrorMessage(projectId, msg)
            } finally {
                timerJob?.cancel()
                timerJob = null
                approvalDeferred = null
                _state.update {
                    it.copy(
                        agentRunning = false,
                        pendingApproval = null,
                        liveSteps = emptyList(),
                        livePlan = emptyList(),
                    )
                }
            }
        }
    }

    private suspend fun appendErrorMessage(projectId: String, text: String) {
        val errMsg = ChatMessage(
            id = "msg-${UUID.randomUUID().toString().take(8)}",
            role = "assistant",
            content = text,
            toolSteps = _state.value.liveSteps,
            plan = _state.value.livePlan,
            timestamp = workspace.nowLabel(),
            error = true,
        )
        val updated = _state.value.messages + errMsg
        _state.update { it.copy(messages = updated) }
        workspace.saveChatMessages(projectId, updated)
    }

    fun undoSnapshot(messageId: String, snapshotId: String) {
        val id = _state.value.activeProjectId
        if (id.isBlank()) return
        viewModelScope.launch {
            runCatching {
                val (restored, removed) = workspace.restoreSnapshot(id, snapshotId)
                val updatedMsgs = _state.value.messages.map {
                    if (it.id == messageId) it.copy(snapshotUndone = true) else it
                }
                workspace.saveChatMessages(id, updatedMsgs)
                val files = workspace.listFiles(id)
                val sel = _state.value.selectedFilePath
                val content = if (sel != null && !isRasterImage(sel)) {
                    runCatching { workspace.readFile(id, sel) }.getOrDefault("")
                } else ""
                _state.update {
                    it.copy(
                        files = files,
                        editorContent = content,
                        editorDirty = false,
                        messages = updatedMsgs,
                        previewVersion = it.previewVersion + 1,
                    )
                }
                emitToast("Restored $restored files (removed $removed).")
            }.onFailure {
                emitToast(it.message ?: "Snapshot is no longer available.")
            }
        }
    }

    // ---- Web Search ----

    fun setSearchQuery(query: String) {
        if (query.isEmpty()) {
            searchJob?.cancel()
            readPageJob?.cancel()
            _state.update {
                it.copy(
                    searchQuery = "",
                    searchState = UiState.Idle,
                    readingPage = UiState.Idle,
                )
            }
        } else {
            _state.update { it.copy(searchQuery = query) }
        }
    }

    fun setSearchSource(source: SearchSource) {
        _state.update { it.copy(searchSource = source) }
        if (_state.value.searchQuery.isNotBlank()) {
            performSearch()
        }
    }

    fun performSearch() {
        val q = _state.value.searchQuery.trim()
        if (q.isEmpty()) return
        val source = _state.value.searchSource
        searchJob?.cancel()
        readPageJob?.cancel()
        searchJob = viewModelScope.launch {
            _state.update { it.copy(searchState = UiState.Loading, readingPage = UiState.Idle) }
            try {
                val resp = webSearch.search(q, source)
                _state.update { it.copy(searchState = UiState.Success(resp)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(searchState = UiState.Error(e.message ?: "Search failed.")) }
            }
        }
    }

    fun openReadablePage(url: String) {
        val normalized = url.trim().let { raw ->
            if (raw.isNotEmpty() && !raw.contains("://")) "https://$raw" else raw
        }
        if (normalized.isEmpty()) return
        readPageJob?.cancel()
        readPageJob = viewModelScope.launch {
            _state.update { it.copy(readingPage = UiState.Loading) }
            try {
                val page = webSearch.readPage(normalized)
                _state.update { it.copy(readingPage = UiState.Success(page)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(readingPage = UiState.Error(e.message ?: "Could not load page.")) }
            }
        }
    }

    fun closeReadablePage() {
        readPageJob?.cancel()
        _state.update { it.copy(readingPage = UiState.Idle) }
    }

    // ---- Cloud Sync & Auth ----

    fun onAuthChanged(user: FirebaseUser?) {
        _state.update {
            it.copy(
                cloudUser = user,
                cloudProjects = if (user == null) emptyList() else it.cloudProjects,
                cloudError = null,
            )
        }
        cloudObserveJob?.cancel()
        if (user != null) {
            viewModelScope.launch {
                cloudSync.ensureUserProfile()
                startObservingCloudProjects()
            }
        }
    }

    private fun startObservingCloudProjects() {
        cloudObserveJob?.cancel()
        val uid = Firebase.auth.currentUser?.uid ?: return
        cloudObserveJob = viewModelScope.launch {
            try {
                cloudSync.observeCloudProjects().collect { list ->
                    if (Firebase.auth.currentUser?.uid == uid) {
                        _state.update { it.copy(cloudProjects = list, cloudError = null) }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (Firebase.auth.currentUser?.uid == uid) {
                    _state.update { it.copy(cloudError = e.message ?: "Cloud sync listener error.") }
                }
            }
        }
    }

    fun refreshCloudProjects() {
        if (Firebase.auth.currentUser == null) return
        viewModelScope.launch {
            _state.update { it.copy(cloudLoading = true, cloudError = null) }
            cloudSync.listCloudProjects()
                .onSuccess { list ->
                    _state.update { it.copy(cloudProjects = list, cloudLoading = false) }
                }
                .onFailure { e ->
                    _state.update { it.copy(cloudLoading = false, cloudError = e.message ?: "Could not load cloud projects.") }
                }
        }
    }

    fun pushActiveProjectToCloud(silent: Boolean = false) {
        val s = _state.value
        val active = s.activeProject ?: return
        if (Firebase.auth.currentUser == null) return
        viewModelScope.launch {
            _state.update { it.copy(cloudSyncing = true, cloudError = null) }
            val files = workspace.readAllTextFilesForSync(active.id)
            val prevManifest = settingsStore.loadSyncManifest(active.id)
            cloudSync.pushProjectDelta(active.id, active.name, files, s.messages, prevManifest)
                .onSuccess { res ->
                    settingsStore.saveSyncManifest(active.id, res.nextManifest)
                    val summary = if (res.uploadedFiles == 0 && res.deletedFiles == 0) {
                        "Up to date (${res.skippedFiles} unchanged)"
                    } else {
                        "Synced ${res.uploadedFiles} file${if (res.uploadedFiles == 1) "" else "s"} (${CloudSyncHelpers.formatBytesCompact(res.uploadBytes.toLong())})"
                    }
                    _state.update {
                        it.copy(cloudSyncing = false, lastCloudSyncSummary = summary)
                    }
                    if (!silent) emitToast(summary)
                }
                .onFailure { e ->
                    _state.update {
                        it.copy(cloudSyncing = false, cloudError = e.message ?: "Cloud sync failed.")
                    }
                    if (!silent) emitToast(e.message ?: "Cloud sync failed.")
                }
        }
    }

    fun pullCloudProject(cloudProjectId: String) {
        if (Firebase.auth.currentUser == null) return
        viewModelScope.launch {
            _state.update { it.copy(cloudSyncing = true, cloudError = null) }
            cloudSync.pullProject(cloudProjectId)
                .onSuccess { pulled ->
                    val localProj = workspace.createProject(pulled.project.name, preferredId = cloudProjectId)
                    pulled.files.forEach { f ->
                        runCatching { workspace.writeFile(localProj.id, f.path, f.content) }
                    }
                    val restoredMessages = pulled.messages.map { m ->
                        ChatMessage(
                            id = "msg-${UUID.randomUUID().toString().take(8)}",
                            role = m.role,
                            content = m.content,
                            timestamp = m.timestampLabel.ifBlank { workspace.nowLabel() },
                        )
                    }
                    workspace.saveChatMessages(localProj.id, restoredMessages)
                    settingsStore.saveSyncManifest(localProj.id, pulled.manifest)
                    val projects = workspace.listProjects()
                    _state.update {
                        it.copy(
                            projects = projects,
                            cloudSyncing = false,
                            showCloudModal = false,
                        )
                    }
                    loadProjectData(localProj.id)
                    emitToast("Opened \"${pulled.project.name}\" from cloud.")
                }
                .onFailure { e ->
                    _state.update {
                        it.copy(cloudSyncing = false, cloudError = e.message ?: "Failed to pull cloud project.")
                    }
                }
        }
    }

    fun deleteCloudProject(cloudProjectId: String) {
        if (Firebase.auth.currentUser == null) return
        viewModelScope.launch {
            cloudSync.deleteCloudProject(cloudProjectId)
                .onSuccess { emitToast("Removed project from cloud.") }
                .onFailure { e -> emitToast(e.message ?: "Failed to delete cloud project.") }
        }
    }

    // ---- Settings & Updates ----

    fun updateSettings(transform: (AppSettings) -> AppSettings) {
        viewModelScope.launch {
            settingsStore.saveSettings(transform(_state.value.appSettings))
        }
    }

    fun checkForUpdates(silent: Boolean = false) {
        val repo = _state.value.appSettings.githubRepo
        viewModelScope.launch {
            _state.update { it.copy(updateChecking = true, updateError = null) }
            runCatching { updateClient.checkGithubReleases(repo, BuildConfig.VERSION_NAME) }
                .onSuccess { result ->
                    _state.update { it.copy(updateResult = result, updateChecking = false) }
                    if (!silent) {
                        emitToast(if (result.hasUpdate) "Update v${result.latestVersion} available." else "HandsMobile is up to date.")
                    }
                }
                .onFailure { e ->
                    _state.update { it.copy(updateChecking = false, updateError = e.message) }
                    if (!silent) emitToast(e.message ?: "Update check failed.")
                }
        }
    }

    fun testBackendUrl(url: String) {
        viewModelScope.launch {
            _state.update { it.copy(backendProbing = true, backendProbeStatus = null) }
            updateClient.probeBackendStatus(url)
                .onSuccess { status ->
                    _state.update { it.copy(backendProbing = false, backendProbeStatus = status) }
                }
                .onFailure { e ->
                    _state.update { it.copy(backendProbing = false, backendProbeStatus = "Error: ${e.message}") }
                }
        }
    }

    fun saveAiProviderSettings(
        provider: AiProvider,
        accountId: String,
        apiKey: String,
        model: String,
    ) {
        viewModelScope.launch {
            val next = _state.value.appSettings.copy(
                aiProvider = provider,
                cloudflareAccountId = accountId.trim(),
                cloudflareApiKey = apiKey.trim(),
                cloudflareModel = model.trim(),
            )
            settingsStore.saveSettings(next)
            _state.update { it.copy(aiTestStatus = null, aiTestSuccess = null) }
            emitToast(
                if (next.isAiConfigured) "Saved ${provider.label} settings."
                else "Saved provider settings. Enter both Account ID and API token to enable chat.",
            )
        }
    }

    fun clearCloudflareApiKey() {
        viewModelScope.launch {
            settingsStore.clearCloudflareApiKey()
            _state.update { it.copy(aiTestStatus = null, aiTestSuccess = null) }
            emitToast("Cleared saved Cloudflare API token.")
        }
    }

    fun testCloudflareConnection(accountId: String, apiKey: String, model: String) {
        viewModelScope.launch {
            _state.update { it.copy(aiTesting = true, aiTestStatus = null, aiTestSuccess = null) }
            cloudflareAi.testConnection(accountId, apiKey, model)
                .onSuccess { message ->
                    _state.update {
                        it.copy(
                            aiTesting = false,
                            aiTestStatus = message,
                            aiTestSuccess = true,
                        )
                    }
                }
                .onFailure { e ->
                    _state.update {
                        it.copy(
                            aiTesting = false,
                            aiTestStatus = e.message ?: "Connection failed.",
                            aiTestSuccess = false,
                        )
                    }
                }
        }
    }

    suspend fun connectProot(baseUrl: String, token: String): Result<ProotConnection> {
        val result = prootBridge.probe(baseUrl, token)
        result.onSuccess { conn ->
            _state.update { it.copy(prootConnection = conn, showProotModal = false) }
            emitToast("Connected to PRoot bridge (${conn.distroLabel}).")
        }
        return result
    }

    fun disconnectProot() {
        _state.update { it.copy(prootConnection = null) }
        emitToast("Disconnected from PRoot bridge.")
    }

    fun clearAllHistory() {
        viewModelScope.launch {
            workspace.clearAllHistory()
            _state.update { it.copy(messages = emptyList(), terminalEntries = emptyList()) }
            emitToast("Cleared saved chat and terminal history.")
        }
    }
}
