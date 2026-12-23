package com.example.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material.icons.outlined.UploadFile
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import com.example.data.CloudSyncHelpers
import com.example.data.WorkspaceFileEntry
import com.example.theme.HandsColors
import com.example.theme.MonoFontFamily

@Composable
fun FileSidebar(
    files: List<WorkspaceFileEntry>,
    selectedPath: String?,
    onOpenFile: (String) -> Unit,
    onCreateFile: (String) -> Unit,
    onDeleteFile: (String) -> Unit,
    onImportDocuments: () -> Unit,
    onPickPhotos: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var creating by remember { mutableStateOf(false) }
    var newFileName by remember { mutableStateOf("") }

    Surface(
        color = HandsColors.Surface,
        modifier = modifier.fillMaxSize(),
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "FILES",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = HandsColors.InkMuted,
                )
                Spacer(Modifier.size(6.dp))
                Text(
                    text = "${files.size}",
                    style = MaterialTheme.typography.labelMedium,
                    color = HandsColors.InkPlaceholder,
                )
                Spacer(Modifier.weight(1f))
                IconButton(
                    onClick = onPickPhotos,
                    modifier = Modifier.testTag("pick_photo_button"),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.PhotoLibrary,
                        contentDescription = "Add image from Photo Picker",
                        tint = HandsColors.InkSecondary,
                        modifier = Modifier.size(18.dp),
                    )
                }
                IconButton(
                    onClick = onImportDocuments,
                    modifier = Modifier.testTag("import_files_button"),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.UploadFile,
                        contentDescription = "Import files",
                        tint = HandsColors.InkSecondary,
                        modifier = Modifier.size(18.dp),
                    )
                }
                IconButton(
                    onClick = { creating = !creating },
                    modifier = Modifier.testTag("new_file_toggle_button"),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Add,
                        contentDescription = "Create new file",
                        tint = HandsColors.Accent,
                        modifier = Modifier.size(20.dp),
                    )
                }
            }
            HorizontalDivider(color = HandsColors.BorderHairline)

            if (creating) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(HandsColors.Canvas)
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedTextField(
                        value = newFileName,
                        onValueChange = { newFileName = it },
                        placeholder = { Text("e.g. script.js or styles/app.css") },
                        singleLine = true,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("new_file_input"),
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End,
                    ) {
                        TextButton(onClick = {
                            creating = false
                            newFileName = ""
                        }) {
                            Text("Cancel")
                        }
                        Spacer(Modifier.size(8.dp))
                        Button(
                            onClick = {
                                if (newFileName.isNotBlank()) {
                                    onCreateFile(newFileName.trim())
                                    newFileName = ""
                                    creating = false
                                }
                            },
                            colors = ButtonDefaults.buttonColors(containerColor = HandsColors.Accent),
                            modifier = Modifier.testTag("create_file_confirm_button"),
                        ) {
                            Text("Create")
                        }
                    }
                }
                HorizontalDivider(color = HandsColors.BorderHairline)
            }

            if (files.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(24.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "No files yet. Ask the agent to build an app or tap + to create a file.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = HandsColors.InkMuted,
                    )
                }
            } else {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(vertical = 4.dp),
                ) {
                    items(files, key = { it.path }) { entry ->
                        val active = entry.path == selectedPath
                        val isImage = Regex("""\.(png|jpe?g|gif|webp|ico|bmp|svg)$""", RegexOption.IGNORE_CASE)
                            .containsMatchIn(entry.path)
                        val isCode = Regex("""\.(html|htm|css|js|mjs|json|md|txt)$""", RegexOption.IGNORE_CASE)
                            .containsMatchIn(entry.path)

                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp)
                                .padding(horizontal = 8.dp, vertical = 2.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .background(if (active) HandsColors.AccentSoft else Color.Transparent)
                                .clickable { onOpenFile(entry.path) }
                                .padding(start = 10.dp, end = 2.dp)
                                .testTag("file_item_${entry.path.replace('/', '_')}"),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(
                                imageVector = when {
                                    isImage -> Icons.Outlined.Image
                                    isCode -> Icons.Outlined.Code
                                    else -> Icons.Outlined.Description
                                },
                                contentDescription = null,
                                tint = if (active) HandsColors.Accent else HandsColors.InkMuted,
                                modifier = Modifier.size(16.dp),
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = entry.path,
                                    fontFamily = MonoFontFamily,
                                    style = MaterialTheme.typography.bodySmall,
                                    fontWeight = if (active) FontWeight.Medium else FontWeight.Normal,
                                    color = if (active) HandsColors.AccentDark else HandsColors.Ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            Text(
                                text = CloudSyncHelpers.formatBytesCompact(entry.size),
                                style = MaterialTheme.typography.labelSmall,
                                color = HandsColors.InkPlaceholder,
                            )
                            IconButton(
                                onClick = { onDeleteFile(entry.path) },
                                modifier = Modifier.testTag("delete_file_${entry.path.replace('/', '_')}"),
                            ) {
                                Icon(
                                    imageVector = Icons.Outlined.DeleteOutline,
                                    contentDescription = "Delete ${entry.path}",
                                    tint = HandsColors.InkPlaceholder,
                                    modifier = Modifier.size(16.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
