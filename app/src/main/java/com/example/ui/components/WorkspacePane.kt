package com.example.ui.components

import android.annotation.SuppressLint
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.outlined.AutoFixHigh
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.DesktopWindows
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Save
import androidx.compose.material.icons.outlined.Smartphone
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import coil.compose.AsyncImage
import com.example.data.PreviewErrorEvent
import com.example.data.ReadPageData
import com.example.data.SearchResponse
import com.example.data.SearchSource
import com.example.data.TerminalEntry
import com.example.data.UiState
import com.example.data.WorkspaceRepository
import com.example.data.WorkspaceTab
import com.example.theme.HandsColors
import com.example.theme.MonoFontFamily
import kotlinx.coroutines.runBlocking
import java.io.ByteArrayInputStream

private const val PREVIEW_ORIGIN = "https://preview.handsmobile.local/"

private class PreviewJsBridge(
    private val onErrorCallback: (String, String?, Int?, Int?) -> Unit,
) {
    @JavascriptInterface
    fun onError(message: String, source: String?, line: Int, column: Int) {
        onErrorCallback(message, source, line, column)
    }
}

@Composable
fun WorkspacePane(
    workspace: WorkspaceRepository,
    projectId: String,
    tab: WorkspaceTab,
    previewVersion: Int,
    previewDesktopMode: Boolean,
    previewErrors: List<PreviewErrorEvent>,
    selectedFilePath: String?,
    editorContent: String,
    editorDirty: Boolean,
    editorSaving: Boolean,
    editorSavedNotice: Boolean,
    terminalEntries: List<TerminalEntry>,
    terminalRunning: Boolean,
    searchQuery: String,
    searchSource: SearchSource,
    searchState: UiState<SearchResponse>,
    readingPage: UiState<ReadPageData>,
    onSelectTab: (WorkspaceTab) -> Unit,
    onToggleDesktop: () -> Unit,
    onRefreshPreview: () -> Unit,
    onPreviewError: (String, String?, Int?, Int?) -> Unit,
    onClearPreviewErrors: () -> Unit,
    onFixPreviewErrors: () -> Unit,
    onEditorChange: (String) -> Unit,
    onSaveFile: () -> Unit,
    onDeleteFile: (String) -> Unit,
    onRunTerminal: (String) -> Unit,
    onSearchQueryChange: (String) -> Unit,
    onSearchSourceChange: (SearchSource) -> Unit,
    onSearchSubmit: () -> Unit,
    onReadPage: (String) -> Unit,
    onClosePage: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier.fillMaxSize().background(HandsColors.Canvas)) {
        // Segmented tab bar
        Surface(color = HandsColors.Surface, modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 8.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                WorkspaceTab.entries.forEach { t ->
                    val active = t == tab
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = if (active) HandsColors.AccentSoft else Color.Transparent,
                        border = BorderStroke(
                            1.dp,
                            if (active) HandsColors.AccentBorderStrong else Color.Transparent,
                        ),
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { onSelectTab(t) }
                            .testTag("workspace_tab_${t.name.lowercase()}"),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text(
                                text = t.label,
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                                color = if (active) HandsColors.AccentDark else HandsColors.InkSecondary,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
        HorizontalDivider(color = HandsColors.BorderHairline)

        when (tab) {
            WorkspaceTab.PREVIEW -> PreviewTab(
                workspace = workspace,
                projectId = projectId,
                previewVersion = previewVersion,
                desktopMode = previewDesktopMode,
                errors = previewErrors,
                onToggleDesktop = onToggleDesktop,
                onRefresh = onRefreshPreview,
                onPreviewError = onPreviewError,
                onClearErrors = onClearPreviewErrors,
                onFixErrors = onFixPreviewErrors,
            )
            WorkspaceTab.CODE -> CodeTab(
                workspace = workspace,
                projectId = projectId,
                filePath = selectedFilePath,
                content = editorContent,
                dirty = editorDirty,
                saving = editorSaving,
                savedNotice = editorSavedNotice,
                onContentChange = onEditorChange,
                onSave = onSaveFile,
                onDelete = onDeleteFile,
            )
            WorkspaceTab.TERMINAL -> TerminalTab(
                entries = terminalEntries,
                running = terminalRunning,
                onRunCommand = onRunTerminal,
            )
            WorkspaceTab.SEARCH -> WorkspaceSearchTab(
                query = searchQuery,
                source = searchSource,
                searchState = searchState,
                readingPage = readingPage,
                onQueryChange = onSearchQueryChange,
                onSourceChange = onSearchSourceChange,
                onSearch = onSearchSubmit,
                onReadPage = onReadPage,
                onClosePage = onClosePage,
            )
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun PreviewTab(
    workspace: WorkspaceRepository,
    projectId: String,
    previewVersion: Int,
    desktopMode: Boolean,
    errors: List<PreviewErrorEvent>,
    onToggleDesktop: () -> Unit,
    onRefresh: () -> Unit,
    onPreviewError: (String, String?, Int?, Int?) -> Unit,
    onClearErrors: () -> Unit,
    onFixErrors: () -> Unit,
) {
    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(HandsColors.Surface)
                .padding(horizontal = 8.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = if (desktopMode) "Desktop viewport" else "Mobile viewport",
                style = MaterialTheme.typography.labelMedium,
                color = HandsColors.InkMuted,
                modifier = Modifier.padding(start = 8.dp),
            )
            Row {
                IconButton(onClick = onToggleDesktop, modifier = Modifier.testTag("toggle_viewport_button")) {
                    Icon(
                        imageVector = if (desktopMode) Icons.Outlined.Smartphone else Icons.Outlined.DesktopWindows,
                        contentDescription = "Toggle viewport size",
                        tint = HandsColors.InkSecondary,
                        modifier = Modifier.size(18.dp),
                    )
                }
                IconButton(onClick = onRefresh, modifier = Modifier.testTag("refresh_preview_button")) {
                    Icon(
                        imageVector = Icons.Outlined.Refresh,
                        contentDescription = "Refresh live preview",
                        tint = HandsColors.InkSecondary,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
        }
        HorizontalDivider(color = HandsColors.BorderHairline)

        if (errors.isNotEmpty()) {
            Surface(
                color = HandsColors.ErrorSoft,
                border = BorderStroke(1.dp, HandsColors.ErrorBorder),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = "${errors.size} error${if (errors.size == 1) "" else "s"}: ${errors.first().message}",
                        style = MaterialTheme.typography.bodySmall,
                        color = HandsColors.ErrorDeep,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(onClick = onClearErrors) { Text("Clear") }
                    Button(
                        onClick = onFixErrors,
                        colors = ButtonDefaults.buttonColors(containerColor = HandsColors.Error),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        modifier = Modifier.testTag("fix_errors_button"),
                    ) {
                        Icon(Icons.Outlined.AutoFixHigh, null, modifier = Modifier.size(14.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Fix", fontSize = 12.sp)
                    }
                }
            }
        }

        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .background(HandsColors.SurfaceSubtle),
            contentAlignment = Alignment.TopCenter,
        ) {
            val frameModifier = if (desktopMode) {
                Modifier.fillMaxSize()
            } else {
                Modifier
                    .widthIn(max = 420.dp)
                    .fillMaxHeight()
                    .fillMaxWidth()
            }

            val hasEntry = remember(projectId, previewVersion) {
                workspace.hasPreviewEntry(projectId)
            }

            if (projectId.isNotBlank() && hasEntry) {
                AndroidView(
                    modifier = frameModifier.background(Color.White),
                    factory = { ctx ->
                        WebView(ctx).apply {
                            settings.javaScriptEnabled = true
                            settings.domStorageEnabled = true
                            settings.allowFileAccess = false
                            settings.allowContentAccess = false
                            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                            addJavascriptInterface(
                                PreviewJsBridge { msg, src, line, col ->
                                    post { onPreviewError(msg, src, line, col) }
                                },
                                "HandsMobileBridge",
                            )
                        }
                    },
                    update = { webView ->
                        val tagKey = "$projectId:$previewVersion:$desktopMode"
                        if (webView.tag != tagKey) {
                            webView.tag = tagKey
                            webView.settings.useWideViewPort = desktopMode
                            webView.settings.loadWithOverviewMode = desktopMode
                            webView.webViewClient = object : WebViewClient() {
                                override fun shouldInterceptRequest(
                                    view: WebView?,
                                    request: WebResourceRequest?,
                                ): WebResourceResponse? {
                                    val url = request?.url ?: return null
                                    if (url.host != "preview.handsmobile.local") return null
                                    val rawPath = url.path?.trimStart('/').orEmpty().ifEmpty { "index.html" }
                                    val bytes = runBlocking {
                                        workspace.readFileBytes(projectId, rawPath)
                                    } ?: return WebResourceResponse(
                                        "text/plain",
                                        "UTF-8",
                                        404,
                                        "Not Found",
                                        emptyMap(),
                                        ByteArrayInputStream("Not found: $rawPath".toByteArray()),
                                    )
                                    val mime = workspace.mimeTypeFor(rawPath)
                                    val payload = if (mime == "text/html") {
                                        workspace.injectErrorBridge(String(bytes, Charsets.UTF_8))
                                            .toByteArray(Charsets.UTF_8)
                                    } else {
                                        bytes
                                    }
                                    return WebResourceResponse(
                                        mime,
                                        if (mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json")) "UTF-8" else null,
                                        ByteArrayInputStream(payload),
                                    )
                                }
                            }
                            webView.loadUrl("${PREVIEW_ORIGIN}index.html")
                        }
                    },
                )
            } else {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(24.dp),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Code,
                        contentDescription = null,
                        tint = HandsColors.InkPlaceholder,
                        modifier = Modifier.size(32.dp),
                    )
                    Spacer(Modifier.height(10.dp))
                    Text(
                        text = "No preview yet",
                        style = MaterialTheme.typography.titleSmall,
                        color = HandsColors.InkSecondary,
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = "Ask the AI agent to build something or create an index.html file in Files.",
                        style = MaterialTheme.typography.bodySmall,
                        color = HandsColors.InkMuted,
                    )
                }
            }
        }
    }
}

@Composable
private fun CodeTab(
    workspace: WorkspaceRepository,
    projectId: String,
    filePath: String?,
    content: String,
    dirty: Boolean,
    saving: Boolean,
    savedNotice: Boolean,
    onContentChange: (String) -> Unit,
    onSave: () -> Unit,
    onDelete: (String) -> Unit,
) {
    if (filePath == null) {
        Box(
            modifier = Modifier.fillMaxSize().background(HandsColors.CodeBg),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = "Select a file from Files to inspect or edit.",
                color = HandsColors.CodeMuted,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        return
    }

    val isImage = remember(filePath) {
        Regex("""\.(png|jpe?g|gif|webp|ico|bmp)$""", RegexOption.IGNORE_CASE).containsMatchIn(filePath)
    }

    Column(modifier = Modifier.fillMaxSize().background(HandsColors.CodeBg)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(HandsColors.CodeHeader)
                .padding(start = 12.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = filePath,
                fontFamily = MonoFontFamily,
                fontSize = 12.sp,
                color = HandsColors.CodeText,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            when {
                saving -> Text("Saving...", fontSize = 11.sp, color = HandsColors.CodePrompt)
                dirty -> Text("Unsaved", fontSize = 11.sp, color = HandsColors.CodeWarn)
                savedNotice -> Text("Saved", fontSize = 11.sp, color = HandsColors.CodeSuccess)
            }
            if (!isImage) {
                IconButton(
                    onClick = onSave,
                    enabled = dirty && !saving,
                    modifier = Modifier.testTag("save_file_button"),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Save,
                        contentDescription = "Save file",
                        tint = if (dirty) HandsColors.CodePrompt else HandsColors.CodeMuted,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
            IconButton(
                onClick = { onDelete(filePath) },
                modifier = Modifier.testTag("editor_delete_file_button"),
            ) {
                Icon(
                    imageVector = Icons.Outlined.DeleteOutline,
                    contentDescription = "Delete file",
                    tint = HandsColors.CodeError,
                    modifier = Modifier.size(18.dp),
                )
            }
        }

        if (isImage) {
            val imageFile = remember(projectId, filePath) {
                runCatching {
                    val dir = workspace.getWorkspaceDir(projectId)
                    workspace.resolveSafePath(dir, filePath)
                }.getOrNull()
            }
            Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                if (imageFile != null && imageFile.exists()) {
                    AsyncImage(
                        model = imageFile,
                        contentDescription = filePath,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.fillMaxSize(),
                    )
                } else {
                    Text("Unable to load image preview.", color = HandsColors.CodeMuted)
                }
            }
        } else {
            BasicTextField(
                value = content,
                onValueChange = onContentChange,
                textStyle = TextStyle(
                    fontFamily = MonoFontFamily,
                    fontSize = 12.sp,
                    lineHeight = 19.sp,
                    color = HandsColors.CodeText,
                ),
                cursorBrush = SolidColor(HandsColors.CodePrompt),
                modifier = Modifier
                    .fillMaxSize()
                    .padding(12.dp)
                    .testTag("code_editor_input"),
            )
        }
    }
}

@Composable
private fun TerminalTab(
    entries: List<TerminalEntry>,
    running: Boolean,
    onRunCommand: (String) -> Unit,
) {
    var cmd by remember { mutableStateOf("") }
    val listState = rememberLazyListState()

    LaunchedEffect(entries.size) {
        if (entries.isNotEmpty()) {
            listState.animateScrollToItem(entries.size - 1)
        }
    }

    Column(modifier = Modifier.fillMaxSize().background(HandsColors.CodeBg)) {
        LazyColumn(
            state = listState,
            contentPadding = PaddingValues(12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier.weight(1f),
        ) {
            if (entries.isEmpty()) {
                item {
                    Text(
                        text = "On-device sandbox terminal.\nType `help` to list safe commands (ls, cat, grep, wc, find, touch, mkdir, node --check, etc.).",
                        fontFamily = MonoFontFamily,
                        fontSize = 12.sp,
                        color = HandsColors.CodeMuted,
                    )
                }
            }
            items(entries, key = { it.id }) { entry ->
                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = if (entry.source == "agent") "agent$" else "$",
                            fontFamily = MonoFontFamily,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = HandsColors.CodePrompt,
                        )
                        Text(
                            text = entry.command,
                            fontFamily = MonoFontFamily,
                            fontSize = 12.sp,
                            color = HandsColors.CodeText,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = "exit ${entry.exitCode}",
                            fontFamily = MonoFontFamily,
                            fontSize = 10.sp,
                            color = if (entry.exitCode == 0) HandsColors.CodeSuccess else HandsColors.CodeError,
                        )
                    }
                    if (entry.stdout.isNotBlank()) {
                        Text(
                            text = entry.stdout,
                            fontFamily = MonoFontFamily,
                            fontSize = 11.sp,
                            lineHeight = 16.sp,
                            color = HandsColors.CodeSubtle,
                        )
                    }
                    if (entry.stderr.isNotBlank()) {
                        Text(
                            text = entry.stderr,
                            fontFamily = MonoFontFamily,
                            fontSize = 11.sp,
                            lineHeight = 16.sp,
                            color = HandsColors.CodeError,
                        )
                    }
                }
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(HandsColors.CodeInputBar)
                .padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "$",
                fontFamily = MonoFontFamily,
                fontSize = 14.sp,
                fontWeight = FontWeight.Bold,
                color = HandsColors.CodePrompt,
            )
            BasicTextField(
                value = cmd,
                onValueChange = { cmd = it },
                singleLine = true,
                textStyle = TextStyle(
                    fontFamily = MonoFontFamily,
                    fontSize = 13.sp,
                    color = HandsColors.CodeText,
                ),
                cursorBrush = SolidColor(HandsColors.CodePrompt),
                decorationBox = { inner ->
                    Box(Modifier.fillMaxWidth()) {
                        if (cmd.isEmpty()) {
                            Text(
                                text = "Run command (e.g. ls, help)...",
                                fontFamily = MonoFontFamily,
                                fontSize = 13.sp,
                                color = HandsColors.CodeMuted,
                            )
                        }
                        inner()
                    }
                },
                modifier = Modifier
                    .weight(1f)
                    .minimumInteractiveComponentSize()
                    .testTag("terminal_command_input"),
            )
            IconButton(
                onClick = {
                    val toRun = cmd.trim()
                    if (toRun.isNotEmpty()) {
                        cmd = ""
                        onRunCommand(toRun)
                    }
                },
                enabled = !running && cmd.isNotBlank(),
                modifier = Modifier.testTag("terminal_run_button"),
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Filled.Send,
                    contentDescription = "Run command",
                    tint = if (cmd.isNotBlank()) HandsColors.CodePrompt else HandsColors.CodeMuted,
                    modifier = Modifier.size(18.dp),
                )
            }
        }
    }
}
