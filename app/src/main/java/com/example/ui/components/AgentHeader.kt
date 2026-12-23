package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.MobilePane
import com.example.data.ProjectSummary
import com.example.theme.DisplayFontFamily
import com.example.theme.HandsColors
import com.google.firebase.auth.FirebaseUser

@Composable
fun AgentHeader(
    projects: List<ProjectSummary>,
    activeProject: ProjectSummary?,
    cloudUser: FirebaseUser?,
    cloudSyncing: Boolean,
    hasUpdateAvailable: Boolean,
    onSelectProject: (String) -> Unit,
    onNewProject: () -> Unit,
    onRenameProject: () -> Unit,
    onDeleteProject: () -> Unit,
    onExportZip: () -> Unit,
    onOpenCloudSync: () -> Unit,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var projectMenuExpanded by remember { mutableStateOf(false) }

    Surface(
        color = HandsColors.Surface,
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.statusBarsPadding()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                // Brand badge + wordmark
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(28.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(HandsColors.Accent),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = "H",
                            color = Color.White,
                            fontFamily = DisplayFontFamily,
                            fontWeight = FontWeight.Bold,
                            fontSize = 15.sp,
                        )
                    }
                    Text(
                        text = "HandsMobile",
                        fontFamily = DisplayFontFamily,
                        fontWeight = FontWeight.Bold,
                        fontSize = 15.sp,
                        color = HandsColors.Ink,
                        maxLines = 1,
                    )
                }

                Spacer(Modifier.weight(1f))

                // Cloud Sync button
                IconButton(
                    onClick = onOpenCloudSync,
                    modifier = Modifier.testTag("cloud_sync_button"),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = if (cloudUser != null) Icons.Filled.CloudDone else Icons.Outlined.CloudOff,
                            contentDescription = if (cloudUser != null) "Cloud Sync active" else "Sign in for Cloud Sync",
                            tint = when {
                                cloudSyncing -> HandsColors.AccentBeacon
                                cloudUser != null -> HandsColors.Success
                                else -> HandsColors.InkMuted
                            },
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }

                // Export ZIP
                IconButton(
                    onClick = onExportZip,
                    modifier = Modifier.testTag("export_zip_button"),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Download,
                        contentDescription = "Export project ZIP",
                        tint = HandsColors.InkSecondary,
                        modifier = Modifier.size(20.dp),
                    )
                }

                // Settings with optional update dot
                IconButton(
                    onClick = onOpenSettings,
                    modifier = Modifier.testTag("settings_button"),
                ) {
                    Box {
                        Icon(
                            imageVector = Icons.Outlined.Settings,
                            contentDescription = "Open settings",
                            tint = HandsColors.InkSecondary,
                            modifier = Modifier.size(20.dp),
                        )
                        if (hasUpdateAvailable) {
                            Box(
                                modifier = Modifier
                                    .size(8.dp)
                                    .align(Alignment.TopEnd)
                                    .clip(CircleShape)
                                    .background(HandsColors.Accent),
                            )
                        }
                    }
                }
            }

            // Secondary compact project switcher bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 12.dp, end = 6.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Box(modifier = Modifier.weight(1f)) {
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = HandsColors.Canvas,
                        border = BorderStroke(1.dp, HandsColors.BorderHairline),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(48.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .clickable { projectMenuExpanded = true }
                            .testTag("project_selector_button"),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.Folder,
                                contentDescription = null,
                                tint = HandsColors.Accent,
                                modifier = Modifier.size(16.dp),
                            )
                            Text(
                                text = activeProject?.name ?: "Workspace",
                                style = MaterialTheme.typography.labelLarge,
                                color = HandsColors.Ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            activeProject?.let {
                                Text(
                                    text = "${it.fileCount} files",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = HandsColors.InkMuted,
                                )
                            }
                            Icon(
                                imageVector = Icons.Filled.KeyboardArrowDown,
                                contentDescription = "Switch project",
                                tint = HandsColors.InkMuted,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }

                    DropdownMenu(
                        expanded = projectMenuExpanded,
                        onDismissRequest = { projectMenuExpanded = false },
                        modifier = Modifier.background(HandsColors.Surface),
                    ) {
                        projects.forEach { proj ->
                            DropdownMenuItem(
                                text = {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Text(
                                            text = proj.name,
                                            fontWeight = if (proj.id == activeProject?.id) FontWeight.SemiBold else FontWeight.Normal,
                                            color = if (proj.id == activeProject?.id) HandsColors.Accent else HandsColors.Ink,
                                        )
                                        Spacer(Modifier.width(8.dp))
                                        Text(
                                            text = "${proj.fileCount}",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = HandsColors.InkMuted,
                                        )
                                    }
                                },
                                onClick = {
                                    projectMenuExpanded = false
                                    onSelectProject(proj.id)
                                },
                            )
                        }
                    }
                }

                IconButton(
                    onClick = onNewProject,
                    modifier = Modifier.testTag("new_project_button"),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Add,
                        contentDescription = "New project",
                        tint = HandsColors.InkSecondary,
                        modifier = Modifier.size(20.dp),
                    )
                }
                IconButton(
                    onClick = onRenameProject,
                    modifier = Modifier.testTag("rename_project_button"),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Edit,
                        contentDescription = "Rename project",
                        tint = HandsColors.InkSecondary,
                        modifier = Modifier.size(18.dp),
                    )
                }
                if (projects.size > 1) {
                    IconButton(
                        onClick = onDeleteProject,
                        modifier = Modifier.testTag("delete_project_button"),
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.DeleteOutline,
                            contentDescription = "Delete project",
                            tint = HandsColors.Error,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }
            }
            HorizontalDivider(color = HandsColors.BorderHairline)
        }
    }
}

@Composable
fun HandsBottomNavBar(
    activePane: MobilePane,
    errorCount: Int,
    fileCount: Int,
    onSelectPane: (MobilePane) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier) {
        HorizontalDivider(color = HandsColors.BorderHairline)
        NavigationBar(
            containerColor = HandsColors.Surface,
            tonalElevation = 0.dp,
        ) {
            MobilePane.entries.forEach { pane ->
                val selected = pane == activePane
                val icon = when (pane) {
                    MobilePane.CHAT -> if (selected) Icons.Filled.AutoAwesome else Icons.Outlined.AutoAwesome
                    MobilePane.FILES -> if (selected) Icons.Filled.Folder else Icons.Outlined.Folder
                    MobilePane.WORKSPACE -> if (selected) Icons.Filled.PlayArrow else Icons.Outlined.PlayArrow
                }
                val label = when (pane) {
                    MobilePane.CHAT -> "Agent"
                    MobilePane.FILES -> if (fileCount > 0) "Files ($fileCount)" else "Files"
                    MobilePane.WORKSPACE -> if (errorCount > 0) "Preview ($errorCount)" else "Preview"
                }
                NavigationBarItem(
                    selected = selected,
                    onClick = { onSelectPane(pane) },
                    icon = {
                        Icon(
                            imageVector = icon,
                            contentDescription = pane.label,
                            modifier = Modifier.size(22.dp),
                        )
                    },
                    label = {
                        Text(
                            text = label,
                            style = MaterialTheme.typography.labelMedium,
                            maxLines = 1,
                        )
                    },
                    colors = NavigationBarItemDefaults.colors(
                        selectedIconColor = HandsColors.Accent,
                        selectedTextColor = HandsColors.Accent,
                        indicatorColor = HandsColors.AccentSoft,
                        unselectedIconColor = HandsColors.InkMuted,
                        unselectedTextColor = HandsColors.InkMuted,
                    ),
                    modifier = Modifier.testTag("nav_${pane.name.lowercase()}"),
                )
            }
        }
    }
}
