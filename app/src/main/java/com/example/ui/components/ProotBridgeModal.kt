package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.data.ProotBridgeClient
import com.example.data.ProotConnection
import com.example.theme.HandsColors
import com.example.theme.MonoFontFamily
import kotlinx.coroutines.launch

@Composable
fun ProotBridgeModal(
    currentConnection: ProotConnection?,
    onConnect: suspend (String, String) -> Result<ProotConnection>,
    onDisconnect: () -> Unit,
    onDismiss: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    var baseUrl by remember(currentConnection) {
        mutableStateOf(currentConnection?.baseUrl ?: ProotBridgeClient.DEFAULT_URL)
    }
    var token by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var copiedNotice by remember { mutableStateOf(false) }

    val setupScript = remember(token) {
        ProotBridgeClient.buildTermuxBridgeScript(token.trim().ifEmpty { "change-me-1234" })
    }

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
                    Icon(Icons.Outlined.Terminal, null, tint = HandsColors.Accent, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = "PRoot Loopback Bridge",
                        style = MaterialTheme.typography.titleMedium,
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(onClick = onDismiss, modifier = Modifier.testTag("close_proot_modal")) {
                        Icon(Icons.Outlined.Close, contentDescription = "Close PRoot dialog")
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
                    Text(
                        text = "Connect to your own Termux or PRoot Linux distro running locally on this phone over loopback (127.0.0.1). HandsMobile does not download or execute external binaries inside the app. Your bridge token stays in memory only.",
                        style = MaterialTheme.typography.bodySmall,
                        color = HandsColors.InkSecondary,
                    )
                    OutlinedTextField(
                        value = baseUrl,
                        onValueChange = { baseUrl = it },
                        label = { Text("Loopback bridge URL") },
                        placeholder = { Text(ProotBridgeClient.DEFAULT_URL) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth().testTag("proot_url_input"),
                    )
                    OutlinedTextField(
                        value = token,
                        onValueChange = { token = it },
                        label = { Text("Bridge token (min 8 chars)") },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth().testTag("proot_token_input"),
                    )
                    error?.let {
                        Text(it, color = HandsColors.Error, style = MaterialTheme.typography.bodySmall)
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End,
                    ) {
                        if (currentConnection != null) {
                            OutlinedButton(
                                onClick = {
                                    onDisconnect()
                                    onDismiss()
                                },
                                modifier = Modifier.height(48.dp).testTag("proot_disconnect_button"),
                            ) {
                                Text("Disconnect", color = HandsColors.Error)
                            }
                            Spacer(Modifier.width(8.dp))
                        }
                        Button(
                            onClick = {
                                busy = true
                                error = null
                                scope.launch {
                                    val res = onConnect(baseUrl, token)
                                    busy = false
                                    res.onFailure { error = it.message ?: "Could not connect to PRoot bridge." }
                                }
                            },
                            enabled = !busy && baseUrl.isNotBlank() && token.trim().length >= 8,
                            colors = ButtonDefaults.buttonColors(containerColor = HandsColors.Accent),
                            modifier = Modifier.height(48.dp).testTag("proot_connect_button"),
                        ) {
                            Text(if (busy) "Connecting..." else "Connect")
                        }
                    }

                    HorizontalDivider(color = HandsColors.BorderHairline)

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = "Termux / PRoot launch script",
                            style = MaterialTheme.typography.titleSmall,
                            color = HandsColors.Ink,
                        )
                        TextButton(
                            onClick = {
                                clipboard.setText(AnnotatedString(setupScript))
                                copiedNotice = true
                            },
                            modifier = Modifier.testTag("copy_proot_script_button"),
                        ) {
                            Icon(Icons.Outlined.ContentCopy, null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(4.dp))
                            Text(if (copiedNotice) "Copied" else "Copy")
                        }
                    }
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = HandsColors.CodeBg,
                        border = BorderStroke(1.dp, HandsColors.CodeBorder),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = setupScript,
                            fontFamily = MonoFontFamily,
                            fontSize = 11.sp,
                            lineHeight = 16.sp,
                            color = HandsColors.CodeText,
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState())
                                .padding(12.dp),
                        )
                    }
                }
            }
        }
    }
}
