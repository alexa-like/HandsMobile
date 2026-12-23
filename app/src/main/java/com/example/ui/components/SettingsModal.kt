package com.example.ui.components

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.OpenInBrowser
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.BuildConfig
import com.example.data.AiProvider
import com.example.data.AppSettings
import com.example.data.CURATED_CLOUDFLARE_MODELS
import com.example.data.ProotConnection
import com.example.data.UpdateCheckResult
import com.example.theme.HandsColors
import com.example.theme.MonoFontFamily

private enum class SettingsTab(val label: String) {
    AI("AI"),
    UPDATES("Updates"),
    BACKEND("Backend"),
    RUNTIME("Runtime"),
}

@Composable
fun SettingsModal(
    settings: AppSettings,
    updateResult: UpdateCheckResult?,
    updateChecking: Boolean,
    updateError: String?,
    backendProbeStatus: String?,
    backendProbing: Boolean,
    aiTestStatus: String?,
    aiTestSuccess: Boolean?,
    aiTesting: Boolean,
    prootConnection: ProotConnection?,
    onUpdateSettings: ((AppSettings) -> AppSettings) -> Unit,
    onSaveAiProvider: (AiProvider, String, String, String) -> Unit,
    onClearCloudflareKey: () -> Unit,
    onTestCloudflare: (String, String, String) -> Unit,
    onCheckUpdates: () -> Unit,
    onTestBackend: (String) -> Unit,
    onOpenProotModal: () -> Unit,
    onClearHistory: () -> Unit,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    var activeTab by remember { mutableStateOf(SettingsTab.AI) }
    var repoDraft by remember(settings.githubRepo) { mutableStateOf(settings.githubRepo) }
    var backendDraft by remember(settings.backendUrl) { mutableStateOf(settings.backendUrl) }
    var selectedProvider by remember(settings.aiProvider) { mutableStateOf(settings.aiProvider) }
    var cfAccountDraft by remember(settings.cloudflareAccountId) { mutableStateOf(settings.cloudflareAccountId) }
    var cfApiKeyDraft by remember(settings.cloudflareApiKey) { mutableStateOf(settings.cloudflareApiKey) }
    var cfModelDraft by remember(settings.cloudflareModel) { mutableStateOf(settings.cloudflareModel) }
    var showApiKey by remember { mutableStateOf(false) }
    var confirmClear by remember { mutableStateOf(false) }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = HandsColors.Surface,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 24.dp),
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 18.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Outlined.Settings, null, tint = HandsColors.Accent, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = "Settings",
                        style = MaterialTheme.typography.titleMedium,
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(onClick = onDismiss, modifier = Modifier.testTag("close_settings_modal")) {
                        Icon(Icons.Outlined.Close, contentDescription = "Close settings")
                    }
                }
                HorizontalDivider(color = HandsColors.BorderHairline)

                // Tab bar
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    SettingsTab.entries.forEach { tab ->
                        val active = tab == activeTab
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = if (active) HandsColors.AccentSoft else HandsColors.SurfaceSubtle,
                            border = BorderStroke(1.dp, if (active) HandsColors.AccentBorderStrong else Color.Transparent),
                            modifier = Modifier
                                .weight(1f)
                                .height(48.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { activeTab = tab }
                                .testTag("settings_tab_${tab.name.lowercase()}"),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Text(
                                    text = tab.label,
                                    style = MaterialTheme.typography.labelLarge,
                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                                    color = if (active) HandsColors.AccentDark else HandsColors.InkSecondary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
                HorizontalDivider(color = HandsColors.BorderHairline)

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    when (activeTab) {
                        SettingsTab.AI -> {
                            // Provider card header + status pill
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = HandsColors.Canvas,
                                border = BorderStroke(1.dp, HandsColors.AccentBorderStrong),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Surface(
                                        shape = RoundedCornerShape(10.dp),
                                        color = HandsColors.AccentSoft,
                                        modifier = Modifier.size(40.dp),
                                    ) {
                                        Box(contentAlignment = Alignment.Center) {
                                            Icon(
                                                imageVector = Icons.Outlined.Cloud,
                                                contentDescription = null,
                                                tint = HandsColors.AccentDark,
                                                modifier = Modifier.size(22.dp),
                                            )
                                        }
                                    }
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = selectedProvider.label,
                                            style = MaterialTheme.typography.titleSmall,
                                            color = HandsColors.Ink,
                                        )
                                        Text(
                                            text = "Active AI provider",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = HandsColors.InkSecondary,
                                        )
                                    }
                                    val configured = settings.isAiConfigured
                                    Surface(
                                        shape = RoundedCornerShape(999.dp),
                                        color = if (configured) HandsColors.SuccessSoft else HandsColors.AccentSoft,
                                        border = BorderStroke(
                                            1.dp,
                                            if (configured) HandsColors.SuccessBorder else HandsColors.AccentBorder,
                                        ),
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                                        ) {
                                            Icon(
                                                imageVector = if (configured) Icons.Outlined.CheckCircle else Icons.Outlined.WarningAmber,
                                                contentDescription = null,
                                                tint = if (configured) HandsColors.SuccessDark else HandsColors.AccentDark,
                                                modifier = Modifier.size(14.dp),
                                            )
                                            Text(
                                                text = if (configured) "Ready" else "Setup needed",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = if (configured) HandsColors.SuccessDark else HandsColors.AccentDark,
                                                fontWeight = FontWeight.SemiBold,
                                            )
                                        }
                                    }
                                }
                            }

                            OutlinedTextField(
                                value = cfAccountDraft,
                                onValueChange = { cfAccountDraft = it },
                                label = { Text("Cloudflare Account ID") },
                                placeholder = { Text("32-character hex ID") },
                                singleLine = true,
                                textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = MonoFontFamily),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("cloudflare_account_id_input"),
                            )

                            OutlinedTextField(
                                value = cfApiKeyDraft,
                                onValueChange = { cfApiKeyDraft = it },
                                label = { Text("Cloudflare Workers AI API Token") },
                                placeholder = { Text("Paste API token") },
                                singleLine = true,
                                visualTransformation = if (showApiKey) VisualTransformation.None else PasswordVisualTransformation(),
                                textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = MonoFontFamily),
                                trailingIcon = {
                                    IconButton(
                                        onClick = { showApiKey = !showApiKey },
                                        modifier = Modifier.testTag("toggle_cloudflare_key_visibility"),
                                    ) {
                                        Icon(
                                            imageVector = if (showApiKey) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                                            contentDescription = if (showApiKey) "Hide API token" else "Show API token",
                                        )
                                    }
                                },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("cloudflare_api_key_input"),
                            )

                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(
                                    text = "Model",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = HandsColors.Ink,
                                )
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .horizontalScroll(rememberScrollState()),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    CURATED_CLOUDFLARE_MODELS.forEach { option ->
                                        val active = cfModelDraft.trim() == option.id
                                        Surface(
                                            shape = RoundedCornerShape(8.dp),
                                            color = if (active) HandsColors.AccentSoft else HandsColors.SurfaceSubtle,
                                            border = BorderStroke(
                                                1.dp,
                                                if (active) HandsColors.AccentBorderStrong else HandsColors.BorderHairline,
                                            ),
                                            modifier = Modifier
                                                .minimumInteractiveComponentSize()
                                                .clip(RoundedCornerShape(8.dp))
                                                .clickable { cfModelDraft = option.id }
                                                .testTag("cf_model_chip_${option.tag.lowercase()}"),
                                        ) {
                                            Row(
                                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 10.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                Text(
                                                    text = option.label,
                                                    style = MaterialTheme.typography.labelMedium,
                                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                                                    color = if (active) HandsColors.AccentDark else HandsColors.Ink,
                                                )
                                                Text(
                                                    text = option.tag,
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = if (active) HandsColors.AccentDark else HandsColors.InkSecondary,
                                                )
                                            }
                                        }
                                    }
                                }
                                OutlinedTextField(
                                    value = cfModelDraft,
                                    onValueChange = { cfModelDraft = it },
                                    label = { Text("Cloudflare Model ID") },
                                    placeholder = { Text("@cf/meta/llama-3.3-70b-instruct-fp8-fast") },
                                    singleLine = true,
                                    textStyle = MaterialTheme.typography.bodySmall.copy(fontFamily = MonoFontFamily),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .testTag("cloudflare_model_input"),
                                )
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                OutlinedButton(
                                    onClick = { onTestCloudflare(cfAccountDraft, cfApiKeyDraft, cfModelDraft) },
                                    enabled = !aiTesting &&
                                        cfAccountDraft.isNotBlank() &&
                                        cfApiKeyDraft.isNotBlank() &&
                                        cfModelDraft.isNotBlank(),
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(48.dp)
                                        .testTag("test_cloudflare_button"),
                                ) {
                                    if (aiTesting) {
                                        CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(6.dp))
                                        Text("Testing...")
                                    } else {
                                        Text("Test Key")
                                    }
                                }
                                Button(
                                    onClick = {
                                        onSaveAiProvider(
                                            selectedProvider,
                                            cfAccountDraft,
                                            cfApiKeyDraft,
                                            cfModelDraft,
                                        )
                                    },
                                    colors = ButtonDefaults.buttonColors(containerColor = HandsColors.Accent),
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(48.dp)
                                        .testTag("save_cloudflare_button"),
                                ) {
                                    Text("Save Provider")
                                }
                            }

                            aiTestStatus?.let { msg ->
                                val ok = aiTestSuccess == true
                                Surface(
                                    shape = RoundedCornerShape(10.dp),
                                    color = if (ok) HandsColors.SuccessSoft else HandsColors.ErrorSoft,
                                    border = BorderStroke(
                                        1.dp,
                                        if (ok) HandsColors.SuccessBorder else HandsColors.ErrorBorder,
                                    ),
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Row(
                                        modifier = Modifier.padding(10.dp),
                                        verticalAlignment = Alignment.Top,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Icon(
                                            imageVector = if (ok) Icons.Outlined.CheckCircle else Icons.Outlined.ErrorOutline,
                                            contentDescription = null,
                                            tint = if (ok) HandsColors.SuccessDark else HandsColors.ErrorDark,
                                            modifier = Modifier.size(18.dp),
                                        )
                                        Text(
                                            text = msg,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = if (ok) HandsColors.SuccessDark else HandsColors.ErrorDark,
                                        )
                                    }
                                }
                            }

                            if (settings.cloudflareApiKey.isNotBlank() || cfApiKeyDraft.isNotBlank()) {
                                TextButton(
                                    onClick = {
                                        cfApiKeyDraft = ""
                                        onClearCloudflareKey()
                                    },
                                    modifier = Modifier.testTag("clear_cloudflare_key_button"),
                                ) {
                                    Icon(
                                        Icons.Outlined.DeleteOutline,
                                        contentDescription = null,
                                        tint = HandsColors.Error,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Spacer(Modifier.width(4.dp))
                                    Text("Remove saved API token", color = HandsColors.Error)
                                }
                            }

                            Text(
                                text = "Your API token is encrypted with Android Keystore on this device and never synced to the cloud. Get your Account ID and create a Workers AI token in the Cloudflare dashboard under AI → Workers AI.",
                                style = MaterialTheme.typography.bodySmall,
                                color = HandsColors.InkSecondary,
                            )
                        }

                        SettingsTab.UPDATES -> {
                            Text(
                                text = "Current version: v${BuildConfig.VERSION_NAME}",
                                style = MaterialTheme.typography.bodyMedium,
                                fontFamily = MonoFontFamily,
                            )
                            OutlinedTextField(
                                value = repoDraft,
                                onValueChange = { repoDraft = it },
                                label = { Text("GitHub releases repo (owner/repo)") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text("Check on launch", style = MaterialTheme.typography.bodyMedium)
                                Switch(
                                    checked = settings.autoCheckUpdates,
                                    onCheckedChange = { checked ->
                                        onUpdateSettings { it.copy(autoCheckUpdates = checked, githubRepo = repoDraft.trim()) }
                                    },
                                )
                            }
                            Button(
                                onClick = {
                                    onUpdateSettings { it.copy(githubRepo = repoDraft.trim()) }
                                    onCheckUpdates()
                                },
                                enabled = !updateChecking,
                                colors = ButtonDefaults.buttonColors(containerColor = HandsColors.Accent),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(48.dp)
                                    .testTag("check_updates_button"),
                            ) {
                                if (updateChecking) {
                                    CircularProgressIndicator(color = Color.White, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                                } else {
                                    Text("Check GitHub Releases")
                                }
                            }
                            updateError?.let {
                                Text(it, color = HandsColors.Error, style = MaterialTheme.typography.bodySmall)
                            }
                            updateResult?.let { res ->
                                Surface(
                                    shape = RoundedCornerShape(10.dp),
                                    color = if (res.hasUpdate) HandsColors.AccentSoft else HandsColors.SuccessSoft,
                                    border = BorderStroke(1.dp, if (res.hasUpdate) HandsColors.AccentBorder else HandsColors.SuccessBorder),
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Column(
                                        modifier = Modifier.padding(12.dp),
                                        verticalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Text(
                                            text = if (res.hasUpdate) "Update available: v${res.latestVersion}" else res.releaseName,
                                            style = MaterialTheme.typography.titleSmall,
                                            color = if (res.hasUpdate) HandsColors.AccentDark else HandsColors.SuccessDark,
                                        )
                                        if (res.releaseNotes.isNotBlank()) {
                                            Text(res.releaseNotes, style = MaterialTheme.typography.bodySmall, color = HandsColors.InkSecondary)
                                        }
                                        TextButton(
                                            onClick = {
                                                runCatching {
                                                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(res.htmlUrl)))
                                                }
                                            },
                                        ) {
                                            Icon(Icons.Outlined.OpenInBrowser, null, modifier = Modifier.size(16.dp))
                                            Spacer(Modifier.width(4.dp))
                                            Text("View release in browser")
                                        }
                                    }
                                }
                            }
                        }

                        SettingsTab.BACKEND -> {
                            Text(
                                text = "HandsMobile connects directly to your configured Cloudflare Workers AI account over HTTPS. Optionally test a custom HTTPS backend URL below.",
                                style = MaterialTheme.typography.bodySmall,
                                color = HandsColors.InkSecondary,
                            )
                            OutlinedTextField(
                                value = backendDraft,
                                onValueChange = { backendDraft = it },
                                label = { Text("Custom backend HTTPS URL (optional)") },
                                placeholder = { Text("https://example.com") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(
                                    onClick = { onTestBackend(backendDraft) },
                                    enabled = !backendProbing && backendDraft.isNotBlank(),
                                    modifier = Modifier.height(48.dp),
                                ) {
                                    Text(if (backendProbing) "Testing..." else "Test URL")
                                }
                                Button(
                                    onClick = { onUpdateSettings { it.copy(backendUrl = backendDraft.trim()) } },
                                    colors = ButtonDefaults.buttonColors(containerColor = HandsColors.Accent),
                                    modifier = Modifier.height(48.dp),
                                ) {
                                    Text("Save URL")
                                }
                            }
                            backendProbeStatus?.let {
                                Text(it, style = MaterialTheme.typography.bodySmall, color = HandsColors.InkSecondary)
                            }
                        }

                        SettingsTab.RUNTIME -> {
                            Surface(
                                shape = RoundedCornerShape(10.dp),
                                color = HandsColors.Canvas,
                                border = BorderStroke(1.dp, HandsColors.BorderHairline),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(
                                    modifier = Modifier.padding(12.dp),
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Text(
                                        text = if (prootConnection != null) {
                                            "PRoot bridge active (${prootConnection.distroLabel})"
                                        } else {
                                            "On-device workspace sandbox"
                                        },
                                        style = MaterialTheme.typography.titleSmall,
                                        color = if (prootConnection != null) HandsColors.SuccessDark else HandsColors.Ink,
                                    )
                                    Text(
                                        text = if (prootConnection != null) {
                                            "Commands run over loopback at ${prootConnection.baseUrl}. Live Preview serves files privately from app storage."
                                        } else {
                                            "Files stay privately inside app storage. Live Preview runs in a sandboxed WebView, and Terminal runs safe built-in commands. Connect a local Termux/PRoot bridge for full Linux tools."
                                        },
                                        style = MaterialTheme.typography.bodySmall,
                                        color = HandsColors.InkSecondary,
                                    )
                                    Spacer(Modifier.height(6.dp))
                                    OutlinedButton(
                                        onClick = onOpenProotModal,
                                        modifier = Modifier.height(48.dp).testTag("open_proot_modal_button"),
                                    ) {
                                        Text(if (prootConnection != null) "Manage PRoot Bridge" else "Connect PRoot Bridge")
                                    }
                                }
                            }
                            if (confirmClear) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text("Clear all saved chat & terminal logs?", style = MaterialTheme.typography.bodySmall, color = HandsColors.ErrorDark)
                                    Row {
                                        TextButton(onClick = { confirmClear = false }) { Text("Cancel") }
                                        Button(
                                            onClick = {
                                                onClearHistory()
                                                confirmClear = false
                                            },
                                            colors = ButtonDefaults.buttonColors(containerColor = HandsColors.Error),
                                            modifier = Modifier.testTag("confirm_clear_history_button"),
                                        ) {
                                            Text("Clear")
                                        }
                                    }
                                }
                            } else {
                                OutlinedButton(
                                    onClick = { confirmClear = true },
                                    modifier = Modifier.fillMaxWidth().height(48.dp).testTag("clear_history_button"),
                                ) {
                                    Text("Clear saved chat & terminal history", color = HandsColors.Error)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
