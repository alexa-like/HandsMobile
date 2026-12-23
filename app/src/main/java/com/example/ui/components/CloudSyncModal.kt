package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.CloudDownload
import androidx.compose.material.icons.outlined.CloudUpload
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Logout
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.credentials.CredentialManager
import coil.compose.AsyncImage
import com.example.data.CloudProject
import com.example.firebase.onGoogleSignInClicked
import com.example.firebase.signOutFromGoogle
import com.example.theme.HandsColors
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.auth

@Composable
fun CloudSyncModal(
    user: FirebaseUser?,
    activeProjectName: String,
    cloudProjects: List<CloudProject>,
    loading: Boolean,
    syncing: Boolean,
    autoSyncEnabled: Boolean,
    lastSyncSummary: String?,
    errorMessage: String?,
    onAuthChanged: (FirebaseUser?) -> Unit,
    onToggleAutoSync: (Boolean) -> Unit,
    onSaveNow: () -> Unit,
    onRefresh: () -> Unit,
    onOpenCloudProject: (String) -> Unit,
    onDeleteCloudProject: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val credentialManager = remember(context) { CredentialManager.create(context) }
    var authBusy by remember { mutableStateOf(false) }
    var authError by remember { mutableStateOf<String?>(null) }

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
                    Icon(
                        imageVector = Icons.Filled.CloudDone,
                        contentDescription = null,
                        tint = HandsColors.Accent,
                        modifier = Modifier.size(20.dp),
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = "Cloud Sync & Account",
                        style = MaterialTheme.typography.titleMedium,
                        color = HandsColors.Ink,
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(onClick = onDismiss, modifier = Modifier.testTag("close_cloud_modal")) {
                        Icon(Icons.Outlined.Close, contentDescription = "Close cloud sync")
                    }
                }
                HorizontalDivider(color = HandsColors.BorderHairline)

                if (user == null) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(20.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text(
                            text = "Sign in with Google to back up your projects, files, and chats privately across devices.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = HandsColors.InkSecondary,
                        )
                        authError?.let { msg ->
                            Surface(
                                color = HandsColors.ErrorSoft,
                                border = BorderStroke(1.dp, HandsColors.ErrorBorder),
                                shape = RoundedCornerShape(8.dp),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(
                                    text = msg,
                                    color = HandsColors.ErrorDark,
                                    style = MaterialTheme.typography.bodySmall,
                                    modifier = Modifier.padding(10.dp),
                                )
                            }
                        }
                        Button(
                            onClick = {
                                authBusy = true
                                authError = null
                                onGoogleSignInClicked(
                                    context = context,
                                    credentialManager = credentialManager,
                                    scope = scope,
                                    onAuthSuccess = {
                                        authBusy = false
                                        onAuthChanged(Firebase.auth.currentUser)
                                    },
                                    onAuthError = { msg ->
                                        authBusy = false
                                        authError = msg
                                    },
                                    onAuthCancelled = {
                                        authBusy = false
                                    },
                                )
                            },
                            enabled = !authBusy,
                            colors = ButtonDefaults.buttonColors(containerColor = HandsColors.Accent),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp)
                                .testTag("google_sign_in_button"),
                        ) {
                            if (authBusy) {
                                CircularProgressIndicator(
                                    color = Color.White,
                                    strokeWidth = 2.dp,
                                    modifier = Modifier.size(18.dp),
                                )
                            } else {
                                Text("Continue with Google")
                            }
                        }
                    }
                } else {
                    // Key signed-in UI by uid so state resets cleanly on account switches
                    key(user.uid) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            // Profile card
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = HandsColors.Canvas,
                                border = BorderStroke(1.dp, HandsColors.BorderHairline),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Row(
                                    modifier = Modifier.padding(12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    if (user.photoUrl != null) {
                                        AsyncImage(
                                            model = user.photoUrl,
                                            contentDescription = "Account photo",
                                            contentScale = ContentScale.Crop,
                                            modifier = Modifier
                                                .size(40.dp)
                                                .clip(CircleShape),
                                        )
                                    } else {
                                        Box(
                                            modifier = Modifier
                                                .size(40.dp)
                                                .clip(CircleShape)
                                                .background(HandsColors.AccentSoft),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            Text(
                                                text = (user.displayName ?: user.email ?: "U").take(1).uppercase(),
                                                color = HandsColors.AccentDark,
                                                fontWeight = FontWeight.Bold,
                                            )
                                        }
                                    }
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = user.displayName ?: "Signed in",
                                            style = MaterialTheme.typography.titleSmall,
                                            color = HandsColors.Ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = user.email.orEmpty(),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = HandsColors.InkMuted,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    IconButton(
                                        onClick = {
                                            signOutFromGoogle(
                                                credentialManager = credentialManager,
                                                scope = scope,
                                                onSignOutComplete = { onAuthChanged(null) },
                                            )
                                        },
                                        modifier = Modifier.testTag("sign_out_button"),
                                    ) {
                                        Icon(
                                            imageVector = Icons.Outlined.Logout,
                                            contentDescription = "Sign out",
                                            tint = HandsColors.InkSecondary,
                                        )
                                    }
                                }
                            }

                            // Active project sync controls
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Button(
                                    onClick = onSaveNow,
                                    enabled = !syncing,
                                    colors = ButtonDefaults.buttonColors(containerColor = HandsColors.Accent),
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(48.dp)
                                        .testTag("cloud_save_now_button"),
                                ) {
                                    if (syncing) {
                                        CircularProgressIndicator(
                                            color = Color.White,
                                            strokeWidth = 2.dp,
                                            modifier = Modifier.size(16.dp),
                                        )
                                    } else {
                                        Icon(Icons.Outlined.CloudUpload, null, modifier = Modifier.size(18.dp))
                                        Spacer(Modifier.width(6.dp))
                                        Text("Sync \"$activeProjectName\"", maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                                OutlinedButton(
                                    onClick = onRefresh,
                                    enabled = !loading,
                                    modifier = Modifier.height(48.dp).testTag("cloud_refresh_button"),
                                ) {
                                    Icon(Icons.Outlined.Refresh, contentDescription = "Refresh cloud list", modifier = Modifier.size(18.dp))
                                }
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column {
                                    Text("Auto-sync after agent turns", style = MaterialTheme.typography.bodyMedium)
                                    lastSyncSummary?.let {
                                        Text(it, style = MaterialTheme.typography.labelSmall, color = HandsColors.SuccessDark)
                                    }
                                }
                                Switch(
                                    checked = autoSyncEnabled,
                                    onCheckedChange = onToggleAutoSync,
                                    modifier = Modifier.testTag("auto_cloud_sync_switch"),
                                )
                            }

                            errorMessage?.let { err ->
                                Text(err, color = HandsColors.Error, style = MaterialTheme.typography.bodySmall)
                            }

                            HorizontalDivider(color = HandsColors.BorderHairline)
                            Text(
                                text = "CLOUD PROJECTS (${cloudProjects.size})",
                                style = MaterialTheme.typography.labelSmall,
                                color = HandsColors.InkMuted,
                                fontWeight = FontWeight.SemiBold,
                            )
                            if (cloudProjects.isEmpty()) {
                                Text(
                                    text = if (loading) "Loading cloud projects..." else "No synced projects yet.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = HandsColors.InkMuted,
                                )
                            } else {
                                LazyColumn(
                                    modifier = Modifier.heightIn(max = 220.dp),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    items(cloudProjects, key = { it.id }) { cp ->
                                        Surface(
                                            shape = RoundedCornerShape(10.dp),
                                            color = HandsColors.Canvas,
                                            border = BorderStroke(1.dp, HandsColors.BorderHairline),
                                            modifier = Modifier.fillMaxWidth(),
                                        ) {
                                            Row(
                                                modifier = Modifier.padding(start = 12.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                Column(modifier = Modifier.weight(1f)) {
                                                    Text(
                                                        text = cp.name,
                                                        style = MaterialTheme.typography.bodyMedium,
                                                        fontWeight = FontWeight.Medium,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                    Text(
                                                        text = "${cp.fileCount} files",
                                                        style = MaterialTheme.typography.labelSmall,
                                                        color = HandsColors.InkMuted,
                                                    )
                                                }
                                                TextButton(onClick = { onOpenCloudProject(cp.id) }) {
                                                    Icon(Icons.Outlined.CloudDownload, null, modifier = Modifier.size(16.dp))
                                                    Spacer(Modifier.width(4.dp))
                                                    Text("Open")
                                                }
                                                IconButton(onClick = { onDeleteCloudProject(cp.id) }) {
                                                    Icon(
                                                        Icons.Outlined.DeleteOutline,
                                                        contentDescription = "Delete ${cp.name} from cloud",
                                                        tint = HandsColors.Error,
                                                        modifier = Modifier.size(18.dp),
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
