package com.example.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.RadioButtonUnchecked
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.Undo
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.AgentFileChange
import com.example.data.AgentMemoryEntry
import com.example.data.AgentPlanItem
import com.example.data.AgentTimer
import com.example.data.AgentToolStep
import com.example.data.AutonomyMode
import com.example.data.ChatMessage
import com.example.data.PendingCommandApproval
import com.example.data.ReasoningMode
import com.example.data.WorkspaceFileEntry
import com.example.theme.DisplayFontFamily
import com.example.theme.HandsColors
import com.example.theme.MonoFontFamily

private val starterPrompts = listOf(
    "Build a sleek Pomodoro focus timer with session stats",
    "Create an expense tracker with category totals & chart",
    "Make a responsive habit tracker with daily streaks",
    "Build a tip & split-bill calculator with live rounding",
)

@Composable
fun AgentChatPane(
    messages: List<ChatMessage>,
    files: List<WorkspaceFileEntry>,
    agentRunning: Boolean,
    agentElapsedMs: Long,
    liveSteps: List<AgentToolStep>,
    livePlan: List<AgentPlanItem>,
    pendingApproval: PendingCommandApproval?,
    reasoningMode: ReasoningMode,
    autonomyMode: AutonomyMode,
    onReasoningChange: (ReasoningMode) -> Unit,
    onAutonomyChange: (AutonomyMode) -> Unit,
    onSendPrompt: (String) -> Unit,
    onStopAgent: () -> Unit,
    onClearChat: () -> Unit,
    onResolveApproval: (Boolean) -> Unit,
    onUndoSnapshot: (String, String) -> Unit,
    onOpenFile: (String) -> Unit,
    availableSnapshotIds: Set<String>,
    isAiConfigured: Boolean = true,
    activeProviderLabel: String = "Cloudflare Workers AI",
    onOpenAiSettings: () -> Unit = {},
    brainMemory: List<AgentMemoryEntry> = emptyList(),
    onDeleteMemory: (String) -> Unit = {},
    onClearMemory: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    var input by remember { mutableStateOf("") }
    var showBrainMemoryDialog by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()

    LaunchedEffect(messages.size, agentRunning, liveSteps.size) {
        val total = messages.size + (if (agentRunning) 1 else 0)
        if (total > 0) {
            listState.animateScrollToItem(total - 1)
        }
    }

    // Detect @mention token at end of input
    val mentionQuery = remember(input) {
        val match = Regex("""@([a-zA-Z0-9_./-]*)$""").find(input)
        match?.groupValues?.get(1)
    }
    val mentionSuggestions = remember(mentionQuery, files) {
        if (mentionQuery == null) emptyList()
        else files.filter { it.path.contains(mentionQuery, ignoreCase = true) }.take(5)
    }

    Surface(
        color = HandsColors.Canvas,
        modifier = modifier.fillMaxSize(),
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            if (!isAiConfigured) {
                Surface(
                    color = HandsColors.WarningSoft,
                    border = BorderStroke(1.dp, HandsColors.WarningBorder),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 10.dp, vertical = 6.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .clickable { onOpenAiSettings() }
                        .testTag("configure_ai_banner"),
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Settings,
                            contentDescription = null,
                            tint = HandsColors.WarningDark,
                            modifier = Modifier.size(18.dp),
                        )
                        Text(
                            text = "Add your $activeProviderLabel API key to start building.",
                            style = MaterialTheme.typography.bodySmall,
                            color = HandsColors.WarningDark,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(
                            onClick = onOpenAiSettings,
                            modifier = Modifier.testTag("configure_ai_banner_button"),
                        ) {
                            Text("Configure", color = HandsColors.WarningDeep, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
            // Controls toolbar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(HandsColors.Surface)
                    .padding(start = 10.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                // Reasoning segmented chips
                Row(
                    modifier = Modifier
                        .horizontalScroll(rememberScrollState())
                        .weight(1f),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    ReasoningMode.entries.forEach { mode ->
                        val active = mode == reasoningMode
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = if (active) HandsColors.AccentSoft else HandsColors.SurfaceSubtle,
                            border = BorderStroke(
                                1.dp,
                                if (active) HandsColors.AccentBorderStrong else Color.Transparent,
                            ),
                            modifier = Modifier
                                .minimumInteractiveComponentSize()
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { onReasoningChange(mode) }
                                .testTag("reasoning_${mode.key}"),
                        ) {
                            Text(
                                text = mode.label,
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                                color = if (active) HandsColors.AccentDark else HandsColors.InkSecondary,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            )
                        }
                    }

                    // Autonomy toggle
                    val fullAuto = autonomyMode == AutonomyMode.FULL_AUTO
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = if (fullAuto) HandsColors.WarningSoft else HandsColors.SurfaceSubtle,
                        border = BorderStroke(
                            1.dp,
                            if (fullAuto) HandsColors.WarningBorder else Color.Transparent,
                        ),
                        modifier = Modifier
                            .minimumInteractiveComponentSize()
                            .clip(RoundedCornerShape(8.dp))
                            .clickable {
                                onAutonomyChange(
                                    if (fullAuto) AutonomyMode.ASK_RISKY else AutonomyMode.FULL_AUTO,
                                )
                            }
                            .testTag("autonomy_toggle"),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Icon(
                                imageVector = if (fullAuto) Icons.Filled.Shield else Icons.Outlined.Shield,
                                contentDescription = if (fullAuto) "Full auto enabled" else "Ask before risky commands",
                                tint = if (fullAuto) HandsColors.Warning else HandsColors.InkSecondary,
                                modifier = Modifier.size(14.dp),
                            )
                            Text(
                                text = if (fullAuto) "Full auto" else "Ask risky",
                                style = MaterialTheme.typography.labelMedium,
                                color = if (fullAuto) HandsColors.WarningDark else HandsColors.InkSecondary,
                            )
                        }
                    }

                    // Brain Memory inspector pill
                    val hasMemory = brainMemory.isNotEmpty()
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = if (hasMemory) HandsColors.AccentSoft else HandsColors.SurfaceSubtle,
                        border = BorderStroke(
                            1.dp,
                            if (hasMemory) HandsColors.AccentBorderStrong else Color.Transparent,
                        ),
                        modifier = Modifier
                            .minimumInteractiveComponentSize()
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { showBrainMemoryDialog = true }
                            .testTag("brain_memory_button"),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.Psychology,
                                contentDescription = "Agent brain memory",
                                tint = if (hasMemory) HandsColors.AccentDark else HandsColors.InkSecondary,
                                modifier = Modifier.size(14.dp),
                            )
                            Text(
                                text = if (hasMemory) "Brain · ${brainMemory.size}" else "Brain",
                                style = MaterialTheme.typography.labelMedium,
                                color = if (hasMemory) HandsColors.AccentDark else HandsColors.InkSecondary,
                            )
                        }
                    }
                }

                if (messages.isNotEmpty() && !agentRunning) {
                    IconButton(
                        onClick = onClearChat,
                        modifier = Modifier.testTag("clear_chat_button"),
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.DeleteOutline,
                            contentDescription = "Clear chat",
                            tint = HandsColors.InkMuted,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }
            }
            HorizontalDivider(color = HandsColors.BorderHairline)

            // Message feed or starter prompts
            if (messages.isEmpty() && !agentRunning) {
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(20.dp),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Box(
                        modifier = Modifier
                            .size(48.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(HandsColors.AccentSoft),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = Icons.Filled.AutoAwesome,
                            contentDescription = null,
                            tint = HandsColors.Accent,
                            modifier = Modifier.size(24.dp),
                        )
                    }
                    Spacer(Modifier.height(12.dp))
                    Text(
                        text = "What should we build?",
                        fontFamily = DisplayFontFamily,
                        fontWeight = FontWeight.Bold,
                        fontSize = 18.sp,
                        color = HandsColors.Ink,
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = "Describe an app or edit. Mention files with @.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = HandsColors.InkMuted,
                    )
                    Spacer(Modifier.height(20.dp))
                    Column(
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        starterPrompts.forEachIndexed { idx, prompt ->
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = HandsColors.Surface,
                                border = BorderStroke(1.dp, HandsColors.BorderHairline),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(12.dp))
                                    .clickable { onSendPrompt(prompt) }
                                    .testTag("starter_prompt_$idx"),
                            ) {
                                Text(
                                    text = prompt,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = HandsColors.Ink,
                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 14.dp),
                                )
                            }
                        }
                    }
                }
            } else {
                LazyColumn(
                    state = listState,
                    contentPadding = PaddingValues(12.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    items(messages, key = { it.id }) { msg ->
                        ChatMessageCard(
                            message = msg,
                            canUndo = msg.snapshotId != null && !msg.snapshotUndone && msg.snapshotId in availableSnapshotIds,
                            onUndo = { snapId -> onUndoSnapshot(msg.id, snapId) },
                            onContinue = { onSendPrompt("Continue from where you left off.") },
                            onOpenFile = onOpenFile,
                        )
                    }
                    if (agentRunning) {
                        item(key = "live-running-card") {
                            RunningAgentCard(
                                elapsedMs = agentElapsedMs,
                                livePlan = livePlan,
                                liveSteps = liveSteps,
                            )
                        }
                    }
                }
            }

            // Risky command approval banner
            AnimatedVisibility(visible = pendingApproval != null) {
                pendingApproval?.let { appr ->
                    Surface(
                        color = HandsColors.WarningSoft,
                        border = BorderStroke(1.dp, HandsColors.WarningBorderStrong),
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Column(
                            modifier = Modifier.padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                text = "Approval required",
                                style = MaterialTheme.typography.titleSmall,
                                color = HandsColors.WarningDeep,
                            )
                            Text(
                                text = appr.command,
                                fontFamily = MonoFontFamily,
                                fontSize = 12.sp,
                                color = HandsColors.Ink,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(HandsColors.Surface, RoundedCornerShape(6.dp))
                                    .padding(8.dp),
                            )
                            Text(
                                text = appr.reason,
                                style = MaterialTheme.typography.bodySmall,
                                color = HandsColors.WarningDark,
                            )
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.End,
                            ) {
                                OutlinedButton(
                                    onClick = { onResolveApproval(false) },
                                    modifier = Modifier.testTag("deny_command_button"),
                                ) {
                                    Text("Deny")
                                }
                                Spacer(Modifier.width(8.dp))
                                Button(
                                    onClick = { onResolveApproval(true) },
                                    colors = ButtonDefaults.buttonColors(containerColor = HandsColors.Warning),
                                    modifier = Modifier.testTag("approve_command_button"),
                                ) {
                                    Text("Approve & Run")
                                }
                            }
                        }
                    }
                }
            }

            // @ mention popup
            if (mentionSuggestions.isNotEmpty()) {
                Surface(
                    color = HandsColors.Surface,
                    border = BorderStroke(1.dp, HandsColors.BorderHairline),
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 4.dp),
                ) {
                    Column {
                        mentionSuggestions.forEach { entry ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(48.dp)
                                    .clickable {
                                        input = input.replace(Regex("""@[a-zA-Z0-9_./-]*$"""), "@${entry.path} ")
                                    }
                                    .padding(horizontal = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "@${entry.path}",
                                    fontFamily = MonoFontFamily,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = HandsColors.AccentDark,
                                )
                            }
                        }
                    }
                }
            }

            // Composer bar
            Surface(
                color = HandsColors.Surface,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column {
                    HorizontalDivider(color = HandsColors.BorderHairline)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.Bottom,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedTextField(
                            value = input,
                            onValueChange = { input = it },
                            placeholder = { Text("Describe what to build or change...") },
                            maxLines = 4,
                            shape = RoundedCornerShape(12.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                unfocusedBorderColor = HandsColors.BorderHairline,
                                focusedBorderColor = HandsColors.Accent,
                                unfocusedContainerColor = HandsColors.Canvas,
                                focusedContainerColor = HandsColors.Surface,
                            ),
                            modifier = Modifier
                                .weight(1f)
                                .testTag("agent_prompt_input"),
                        )
                        if (agentRunning) {
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = HandsColors.Error,
                                modifier = Modifier
                                    .size(48.dp)
                                    .clip(RoundedCornerShape(12.dp))
                                    .clickable { onStopAgent() }
                                    .testTag("stop_agent_button"),
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Icon(
                                        imageVector = Icons.Filled.Stop,
                                        contentDescription = "Stop agent",
                                        tint = Color.White,
                                        modifier = Modifier.size(20.dp),
                                    )
                                }
                            }
                        } else {
                            val canSend = input.isNotBlank()
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = if (canSend) HandsColors.Accent else HandsColors.SurfaceSubtle,
                                modifier = Modifier
                                    .size(48.dp)
                                    .clip(RoundedCornerShape(12.dp))
                                    .clickable(enabled = canSend) {
                                        val prompt = input.trim()
                                        input = ""
                                        onSendPrompt(prompt)
                                    }
                                    .testTag("send_prompt_button"),
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Icon(
                                        imageVector = Icons.AutoMirrored.Filled.Send,
                                        contentDescription = "Send prompt",
                                        tint = if (canSend) Color.White else HandsColors.InkPlaceholder,
                                        modifier = Modifier.size(20.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showBrainMemoryDialog) {
        AlertDialog(
            onDismissRequest = { showBrainMemoryDialog = false },
            title = {
                Text("Agent Brain Memory", style = MaterialTheme.typography.titleMedium)
            },
            text = {
                if (brainMemory.isEmpty()) {
                    Text(
                        text = "The autonomous brain automatically saves architectural decisions, build summaries, and project preferences here across turns so it remembers context even as long conversations compact.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = HandsColors.InkSecondary,
                    )
                } else {
                    LazyColumn(
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(260.dp),
                    ) {
                        items(brainMemory, key = { it.key }) { mem ->
                            Surface(
                                shape = RoundedCornerShape(10.dp),
                                color = HandsColors.Canvas,
                                border = BorderStroke(1.dp, HandsColors.BorderHairline),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Row(
                                    modifier = Modifier.padding(start = 10.dp, top = 8.dp, bottom = 8.dp, end = 2.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = "${mem.category.uppercase()} · ${mem.key}",
                                            fontFamily = MonoFontFamily,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = HandsColors.AccentDark,
                                            fontWeight = FontWeight.SemiBold,
                                        )
                                        Text(
                                            text = mem.note,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = HandsColors.Ink,
                                        )
                                    }
                                    IconButton(
                                        onClick = { onDeleteMemory(mem.key) },
                                        modifier = Modifier.testTag("delete_memory_${mem.key}"),
                                    ) {
                                        Icon(
                                            imageVector = Icons.Outlined.DeleteOutline,
                                            contentDescription = "Forget ${mem.key}",
                                            tint = HandsColors.InkMuted,
                                            modifier = Modifier.size(18.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showBrainMemoryDialog = false }) {
                    Text("Close")
                }
            },
            dismissButton = {
                if (brainMemory.isNotEmpty()) {
                    TextButton(
                        onClick = {
                            onClearMemory()
                            showBrainMemoryDialog = false
                        },
                        modifier = Modifier.testTag("clear_brain_memory_button"),
                    ) {
                        Text("Clear all", color = HandsColors.Error)
                    }
                }
            },
        )
    }
}

@Composable
private fun ChatMessageCard(
    message: ChatMessage,
    canUndo: Boolean,
    onUndo: (String) -> Unit,
    onContinue: () -> Unit,
    onOpenFile: (String) -> Unit,
) {
    val isUser = message.role == "user"
    var stepsExpanded by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = if (isUser) Alignment.End else Alignment.Start,
    ) {
        Surface(
            shape = RoundedCornerShape(14.dp),
            color = when {
                isUser -> HandsColors.Accent
                message.error -> HandsColors.ErrorSoft
                else -> HandsColors.Surface
            },
            border = if (isUser) null else BorderStroke(
                1.dp,
                if (message.error) HandsColors.ErrorBorder else HandsColors.BorderHairline,
            ),
            modifier = Modifier.fillMaxWidth(if (isUser) 0.88f else 1f),
        ) {
            Column(
                modifier = Modifier.padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (isUser) {
                    Text(
                        text = message.content,
                        style = MaterialTheme.typography.bodyLarge,
                        color = Color.White,
                    )
                } else {
                    if (message.plan.isNotEmpty()) {
                        PlanChecklistCard(plan = message.plan)
                    }
                    if (message.toolSteps.isNotEmpty()) {
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = HandsColors.Canvas,
                            border = BorderStroke(1.dp, HandsColors.BorderHairline),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { stepsExpanded = !stepsExpanded },
                        ) {
                            Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(
                                        text = "${message.toolSteps.size} tool step${if (message.toolSteps.size == 1) "" else "s"}",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = HandsColors.InkSecondary,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                    Icon(
                                        imageVector = if (stepsExpanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                                        contentDescription = "Toggle tool steps",
                                        tint = HandsColors.InkMuted,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                                if (stepsExpanded) {
                                    Spacer(Modifier.height(6.dp))
                                    message.toolSteps.forEach { step ->
                                        ToolStepRow(step)
                                    }
                                }
                            }
                        }
                    }

                    AgentMarkdown(markdown = message.content)

                    if (message.changes.isNotEmpty()) {
                        FileChangesSummary(changes = message.changes, onOpenFile = onOpenFile)
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = listOfNotNull(message.timestamp, message.modelUsed).joinToString(" · "),
                            style = MaterialTheme.typography.labelSmall,
                            color = HandsColors.InkPlaceholder,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            if (message.hitMaxRounds) {
                                TextButton(
                                    onClick = onContinue,
                                    modifier = Modifier.testTag("continue_agent_button"),
                                ) {
                                    Icon(Icons.Outlined.Refresh, null, modifier = Modifier.size(14.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text("Continue")
                                }
                            }
                            if (canUndo && message.snapshotId != null) {
                                TextButton(
                                    onClick = { onUndo(message.snapshotId) },
                                    modifier = Modifier.testTag("undo_changes_button"),
                                ) {
                                    Icon(Icons.Outlined.Undo, null, modifier = Modifier.size(14.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text("Undo these changes")
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RunningAgentCard(
    elapsedMs: Long,
    livePlan: List<AgentPlanItem>,
    liveSteps: List<AgentToolStep>,
) {
    val transition = rememberInfiniteTransition(label = "agent_glow")
    val pulse by transition.animateFloat(
        initialValue = 0.85f,
        targetValue = 1.15f,
        animationSpec = infiniteRepeatable(tween(900), RepeatMode.Reverse),
        label = "beacon_pulse",
    )
    val sweep by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(1400, easing = LinearEasing), RepeatMode.Restart),
        label = "bar_sweep",
    )

    Surface(
        shape = RoundedCornerShape(14.dp),
        color = HandsColors.AccentTint,
        border = BorderStroke(1.dp, HandsColors.AccentBorder),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(3.dp)
                    .clip(RoundedCornerShape(2.dp))
                    .background(HandsColors.AccentBorder),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth(0.45f)
                        .height(3.dp)
                        .align(Alignment.CenterStart)
                        .background(
                            Brush.horizontalGradient(
                                listOf(HandsColors.AccentBeacon, HandsColors.Accent, HandsColors.AccentBeacon),
                            ),
                        )
                        .alpha(0.55f + 0.45f * sweep),
                )
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(10.dp)
                        .scale(pulse)
                        .clip(CircleShape)
                        .background(HandsColors.AccentBeacon),
                )
                Text(
                    text = AgentTimer.getRunningStatusLabel(liveSteps),
                    style = MaterialTheme.typography.titleSmall,
                    color = HandsColors.AccentDark,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = AgentTimer.formatElapsedTime(elapsedMs),
                    fontFamily = MonoFontFamily,
                    style = MaterialTheme.typography.labelMedium,
                    color = HandsColors.Accent,
                )
            }
            if (livePlan.isNotEmpty()) {
                PlanChecklistCard(plan = livePlan)
            }
            if (liveSteps.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    liveSteps.takeLast(4).forEach { ToolStepRow(it) }
                }
            }
        }
    }
}

@Composable
private fun PlanChecklistCard(plan: List<AgentPlanItem>) {
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = HandsColors.SurfaceSoft,
        border = BorderStroke(1.dp, HandsColors.BorderHairline),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                text = "PLAN",
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
                color = HandsColors.InkMuted,
            )
            plan.forEach { item ->
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(
                        imageVector = when (item.status) {
                            "done" -> Icons.Filled.CheckCircle
                            "failed" -> Icons.Filled.ErrorOutline
                            else -> Icons.Outlined.RadioButtonUnchecked
                        },
                        contentDescription = null,
                        tint = when (item.status) {
                            "done" -> HandsColors.Success
                            "failed" -> HandsColors.Error
                            "in_progress" -> HandsColors.Accent
                            else -> HandsColors.InkPlaceholder
                        },
                        modifier = Modifier.size(14.dp),
                    )
                    Text(
                        text = item.title,
                        style = MaterialTheme.typography.bodySmall,
                        color = if (item.status == "done") HandsColors.InkMuted else HandsColors.Ink,
                    )
                }
            }
        }
    }
}

@Composable
private fun ToolStepRow(step: AgentToolStep) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (step.status == "running") {
            CircularProgressIndicator(
                strokeWidth = 2.dp,
                color = HandsColors.Accent,
                modifier = Modifier.size(12.dp),
            )
        } else {
            Icon(
                imageVector = if (step.status == "error") Icons.Filled.ErrorOutline else Icons.Filled.CheckCircle,
                contentDescription = null,
                tint = if (step.status == "error") HandsColors.Error else HandsColors.Success,
                modifier = Modifier.size(13.dp),
            )
        }
        Text(
            text = step.name,
            fontFamily = MonoFontFamily,
            fontSize = 11.sp,
            fontWeight = FontWeight.Medium,
            color = HandsColors.Ink,
        )
        Text(
            text = step.argsSummary,
            fontFamily = MonoFontFamily,
            fontSize = 11.sp,
            color = HandsColors.InkMuted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        step.durationMs?.let {
            Text(
                text = "${it}ms",
                fontFamily = MonoFontFamily,
                fontSize = 10.sp,
                color = HandsColors.InkPlaceholder,
            )
        }
    }
}

@Composable
private fun FileChangesSummary(
    changes: List<AgentFileChange>,
    onOpenFile: (String) -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = HandsColors.SuccessSoft,
        border = BorderStroke(1.dp, HandsColors.SuccessBorder),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                text = "${changes.size} file change${if (changes.size == 1) "" else "s"}",
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
                color = HandsColors.SuccessDark,
            )
            changes.forEach { change ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(36.dp)
                        .minimumInteractiveComponentSize()
                        .clip(RoundedCornerShape(6.dp))
                        .clickable { if (change.action != "deleted") onOpenFile(change.newPath ?: change.path) }
                        .padding(horizontal = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = change.action.uppercase(),
                        fontFamily = MonoFontFamily,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (change.action == "deleted") HandsColors.Error else HandsColors.SuccessDark,
                    )
                    Text(
                        text = change.newPath?.let { "${change.path} → $it" } ?: change.path,
                        fontFamily = MonoFontFamily,
                        fontSize = 11.sp,
                        color = HandsColors.Ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        text = "+${change.added} -${change.removed}",
                        fontFamily = MonoFontFamily,
                        fontSize = 10.sp,
                        color = HandsColors.InkMuted,
                    )
                }
            }
        }
    }
}
