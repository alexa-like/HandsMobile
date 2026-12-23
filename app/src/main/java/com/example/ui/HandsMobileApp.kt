package com.example.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.data.MobilePane
import com.example.theme.HandsColors
import com.example.ui.components.AgentChatPane
import com.example.ui.components.AgentHeader
import com.example.ui.components.CloudSyncModal
import com.example.ui.components.DeleteProjectDialog
import com.example.ui.components.FileSidebar
import com.example.ui.components.HandsBottomNavBar
import com.example.ui.components.NewProjectDialog
import com.example.ui.components.ProotBridgeModal
import com.example.ui.components.RenameProjectDialog
import com.example.ui.components.SettingsModal
import com.example.ui.components.WorkspacePane

@Composable
fun HandsMobileApp(
    viewModel: MainViewModel = viewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(viewModel) {
        viewModel.snackbar.collect { msg ->
            snackbarHostState.showSnackbar(msg)
        }
    }

    // Zero-permission SAF / Photo Picker / ZIP export launchers
    val docPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments(),
    ) { uris ->
        if (uris.isNotEmpty()) viewModel.importDocuments(uris)
    }

    val photoPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickMultipleVisualMedia(maxItems = 5),
    ) { uris ->
        if (uris.isNotEmpty()) viewModel.importDocuments(uris)
    }

    val zipExportLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/zip"),
    ) { uri ->
        if (uri != null) viewModel.exportProjectZip(uri)
    }

    val availableSnapshots = remember(state.activeProjectId, state.messages) {
        if (state.activeProjectId.isBlank()) emptySet()
        else viewModel.workspace.getAvailableSnapshotIds(state.activeProjectId)
    }

    // Back handling when switching away from default Chat pane on compact screens
    BackHandler(
        enabled = state.mobilePane != MobilePane.CHAT &&
            !state.showCloudModal &&
            !state.showSettingsModal &&
            !state.showProotModal,
    ) {
        viewModel.selectMobilePane(MobilePane.CHAT)
    }

    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
        val isExpanded = maxWidth >= 840.dp

        Scaffold(
            containerColor = HandsColors.Canvas,
            contentWindowInsets = WindowInsets(0, 0, 0, 0),
            snackbarHost = { SnackbarHost(snackbarHostState) },
            topBar = {
                AgentHeader(
                    projects = state.projects,
                    activeProject = state.activeProject,
                    cloudUser = state.cloudUser,
                    cloudSyncing = state.cloudSyncing,
                    hasUpdateAvailable = state.updateResult?.hasUpdate == true,
                    onSelectProject = viewModel::selectProject,
                    onNewProject = { viewModel.setNewProjectDialogVisible(true) },
                    onRenameProject = { viewModel.setRenameProjectDialogVisible(true) },
                    onDeleteProject = { viewModel.setDeleteProjectDialogVisible(true) },
                    onExportZip = {
                        val safeName = (state.activeProject?.name ?: "handsmobile-project")
                            .lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-')
                        zipExportLauncher.launch("$safeName.zip")
                    },
                    onOpenCloudSync = { viewModel.setCloudModalVisible(true) },
                    onOpenSettings = { viewModel.setSettingsModalVisible(true) },
                )
            },
            bottomBar = {
                if (!isExpanded) {
                    HandsBottomNavBar(
                        activePane = state.mobilePane,
                        errorCount = state.previewErrors.size,
                        fileCount = state.files.size,
                        onSelectPane = viewModel::selectMobilePane,
                        modifier = Modifier.windowInsetsPadding(WindowInsets.navigationBars),
                    )
                }
            },
        ) { innerPadding ->
            val contentModifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .imePadding()

            if (isExpanded) {
                // Canonical 3-pane IDE layout on tablets / expanded screens
                Row(modifier = contentModifier) {
                    FileSidebar(
                        files = state.files,
                        selectedPath = state.selectedFilePath,
                        onOpenFile = { viewModel.openFile(it, switchToCode = true) },
                        onCreateFile = viewModel::createNewFile,
                        onDeleteFile = viewModel::deleteFile,
                        onImportDocuments = { docPickerLauncher.launch(arrayOf("*/*")) },
                        onPickPhotos = {
                            photoPickerLauncher.launch(
                                PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                            )
                        },
                        modifier = Modifier.width(230.dp).fillMaxHeight(),
                    )
                    VerticalDivider(color = HandsColors.BorderHairline)
                    AgentChatPane(
                        messages = state.messages,
                        files = state.files,
                        agentRunning = state.agentRunning,
                        agentElapsedMs = state.agentElapsedMs,
                        liveSteps = state.liveSteps,
                        livePlan = state.livePlan,
                        pendingApproval = state.pendingApproval,
                        reasoningMode = state.appSettings.reasoningMode,
                        autonomyMode = state.appSettings.autonomyMode,
                        onReasoningChange = viewModel::setReasoningMode,
                        onAutonomyChange = viewModel::setAutonomyMode,
                        onSendPrompt = viewModel::sendPrompt,
                        onStopAgent = viewModel::stopAgent,
                        onClearChat = viewModel::clearChat,
                        onResolveApproval = viewModel::resolveApproval,
                        onUndoSnapshot = viewModel::undoSnapshot,
                        onOpenFile = { viewModel.openFile(it, switchToCode = true) },
                        availableSnapshotIds = availableSnapshots,
                        isAiConfigured = state.appSettings.isAiConfigured,
                        activeProviderLabel = state.appSettings.aiProvider.shortLabel,
                        onOpenAiSettings = { viewModel.setSettingsModalVisible(true) },
                        brainMemory = state.agentMemory,
                        onDeleteMemory = viewModel::deleteAgentMemory,
                        onClearMemory = viewModel::clearAgentMemory,
                        modifier = Modifier.weight(0.45f).fillMaxHeight(),
                    )
                    VerticalDivider(color = HandsColors.BorderHairline)
                    WorkspacePane(
                        workspace = viewModel.workspace,
                        projectId = state.activeProjectId,
                        tab = state.workspaceTab,
                        previewVersion = state.previewVersion,
                        previewDesktopMode = state.previewDesktopMode,
                        previewErrors = state.previewErrors,
                        selectedFilePath = state.selectedFilePath,
                        editorContent = state.editorContent,
                        editorDirty = state.editorDirty,
                        editorSaving = state.editorSaving,
                        editorSavedNotice = state.editorSavedNotice,
                        terminalEntries = state.terminalEntries,
                        terminalRunning = state.terminalRunning,
                        searchQuery = state.searchQuery,
                        searchSource = state.searchSource,
                        searchState = state.searchState,
                        readingPage = state.readingPage,
                        onSelectTab = viewModel::selectWorkspaceTab,
                        onToggleDesktop = viewModel::togglePreviewDesktopMode,
                        onRefreshPreview = viewModel::refreshPreview,
                        onPreviewError = viewModel::addPreviewError,
                        onClearPreviewErrors = viewModel::clearPreviewErrors,
                        onFixPreviewErrors = viewModel::fixPreviewErrorsWithAgent,
                        onEditorChange = viewModel::updateEditorContent,
                        onSaveFile = viewModel::saveCurrentFile,
                        onDeleteFile = viewModel::deleteFile,
                        onRunTerminal = viewModel::runTerminalCommand,
                        onSearchQueryChange = viewModel::setSearchQuery,
                        onSearchSourceChange = viewModel::setSearchSource,
                        onSearchSubmit = viewModel::performSearch,
                        onReadPage = viewModel::openReadablePage,
                        onClosePage = viewModel::closeReadablePage,
                        modifier = Modifier.weight(0.55f).fillMaxHeight(),
                    )
                }
            } else {
                // Mobile single-pane view with bottom nav bar
                Box(modifier = contentModifier) {
                    when (state.mobilePane) {
                        MobilePane.CHAT -> AgentChatPane(
                            messages = state.messages,
                            files = state.files,
                            agentRunning = state.agentRunning,
                            agentElapsedMs = state.agentElapsedMs,
                            liveSteps = state.liveSteps,
                            livePlan = state.livePlan,
                            pendingApproval = state.pendingApproval,
                            reasoningMode = state.appSettings.reasoningMode,
                            autonomyMode = state.appSettings.autonomyMode,
                            onReasoningChange = viewModel::setReasoningMode,
                            onAutonomyChange = viewModel::setAutonomyMode,
                            onSendPrompt = viewModel::sendPrompt,
                            onStopAgent = viewModel::stopAgent,
                            onClearChat = viewModel::clearChat,
                            onResolveApproval = viewModel::resolveApproval,
                            onUndoSnapshot = viewModel::undoSnapshot,
                            onOpenFile = { viewModel.openFile(it, switchToCode = true) },
                            availableSnapshotIds = availableSnapshots,
                            isAiConfigured = state.appSettings.isAiConfigured,
                            activeProviderLabel = state.appSettings.aiProvider.shortLabel,
                            onOpenAiSettings = { viewModel.setSettingsModalVisible(true) },
                            brainMemory = state.agentMemory,
                            onDeleteMemory = viewModel::deleteAgentMemory,
                            onClearMemory = viewModel::clearAgentMemory,
                        )
                        MobilePane.FILES -> FileSidebar(
                            files = state.files,
                            selectedPath = state.selectedFilePath,
                            onOpenFile = { viewModel.openFile(it, switchToCode = true) },
                            onCreateFile = viewModel::createNewFile,
                            onDeleteFile = viewModel::deleteFile,
                            onImportDocuments = { docPickerLauncher.launch(arrayOf("*/*")) },
                            onPickPhotos = {
                                photoPickerLauncher.launch(
                                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                                )
                            },
                        )
                        MobilePane.WORKSPACE -> WorkspacePane(
                            workspace = viewModel.workspace,
                            projectId = state.activeProjectId,
                            tab = state.workspaceTab,
                            previewVersion = state.previewVersion,
                            previewDesktopMode = state.previewDesktopMode,
                            previewErrors = state.previewErrors,
                            selectedFilePath = state.selectedFilePath,
                            editorContent = state.editorContent,
                            editorDirty = state.editorDirty,
                            editorSaving = state.editorSaving,
                            editorSavedNotice = state.editorSavedNotice,
                            terminalEntries = state.terminalEntries,
                            terminalRunning = state.terminalRunning,
                            searchQuery = state.searchQuery,
                            searchSource = state.searchSource,
                            searchState = state.searchState,
                            readingPage = state.readingPage,
                            onSelectTab = viewModel::selectWorkspaceTab,
                            onToggleDesktop = viewModel::togglePreviewDesktopMode,
                            onRefreshPreview = viewModel::refreshPreview,
                            onPreviewError = viewModel::addPreviewError,
                            onClearPreviewErrors = viewModel::clearPreviewErrors,
                            onFixPreviewErrors = viewModel::fixPreviewErrorsWithAgent,
                            onEditorChange = viewModel::updateEditorContent,
                            onSaveFile = viewModel::saveCurrentFile,
                            onDeleteFile = viewModel::deleteFile,
                            onRunTerminal = viewModel::runTerminalCommand,
                            onSearchQueryChange = viewModel::setSearchQuery,
                            onSearchSourceChange = viewModel::setSearchSource,
                            onSearchSubmit = viewModel::performSearch,
                            onReadPage = viewModel::openReadablePage,
                            onClosePage = viewModel::closeReadablePage,
                        )
                    }
                }
            }
        }
    }

    // ---- Modals & Dialogs ----

    if (state.showCloudModal) {
        CloudSyncModal(
            user = state.cloudUser,
            activeProjectName = state.activeProject?.name ?: "Workspace",
            cloudProjects = state.cloudProjects,
            loading = state.cloudLoading,
            syncing = state.cloudSyncing,
            autoSyncEnabled = state.appSettings.autoCloudSync,
            lastSyncSummary = state.lastCloudSyncSummary,
            errorMessage = state.cloudError,
            onAuthChanged = viewModel::onAuthChanged,
            onToggleAutoSync = { enabled ->
                viewModel.updateSettings { it.copy(autoCloudSync = enabled) }
            },
            onSaveNow = { viewModel.pushActiveProjectToCloud(silent = false) },
            onRefresh = viewModel::refreshCloudProjects,
            onOpenCloudProject = viewModel::pullCloudProject,
            onDeleteCloudProject = viewModel::deleteCloudProject,
            onDismiss = { viewModel.setCloudModalVisible(false) },
        )
    }

    if (state.showSettingsModal) {
        SettingsModal(
            settings = state.appSettings,
            updateResult = state.updateResult,
            updateChecking = state.updateChecking,
            updateError = state.updateError,
            backendProbeStatus = state.backendProbeStatus,
            backendProbing = state.backendProbing,
            aiTestStatus = state.aiTestStatus,
            aiTestSuccess = state.aiTestSuccess,
            aiTesting = state.aiTesting,
            prootConnection = state.prootConnection,
            onUpdateSettings = viewModel::updateSettings,
            onSaveAiProvider = viewModel::saveAiProviderSettings,
            onClearCloudflareKey = viewModel::clearCloudflareApiKey,
            onTestCloudflare = viewModel::testCloudflareConnection,
            onCheckUpdates = { viewModel.checkForUpdates(silent = false) },
            onTestBackend = viewModel::testBackendUrl,
            onOpenProotModal = {
                viewModel.setSettingsModalVisible(false)
                viewModel.setProotModalVisible(true)
            },
            onClearHistory = viewModel::clearAllHistory,
            onDismiss = { viewModel.setSettingsModalVisible(false) },
        )
    }

    if (state.showProotModal) {
        ProotBridgeModal(
            currentConnection = state.prootConnection,
            onConnect = viewModel::connectProot,
            onDisconnect = viewModel::disconnectProot,
            onDismiss = { viewModel.setProotModalVisible(false) },
        )
    }

    if (state.showNewProjectDialog) {
        NewProjectDialog(
            onDismiss = { viewModel.setNewProjectDialogVisible(false) },
            onCreate = viewModel::createProject,
        )
    }

    if (state.showRenameProjectDialog) {
        RenameProjectDialog(
            currentName = state.activeProject?.name ?: "",
            onDismiss = { viewModel.setRenameProjectDialogVisible(false) },
            onRename = viewModel::renameActiveProject,
        )
    }

    if (state.showDeleteProjectDialog) {
        DeleteProjectDialog(
            projectName = state.activeProject?.name ?: "project",
            onDismiss = { viewModel.setDeleteProjectDialogVisible(false) },
            onConfirm = viewModel::deleteActiveProject,
        )
    }
}
