package com.example.ui.components

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.OpenInBrowser
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.data.ReadPageData
import com.example.data.SearchResponse
import com.example.data.SearchSource
import com.example.data.UiState
import com.example.theme.HandsColors
import com.example.theme.MonoFontFamily

@Composable
fun WorkspaceSearchTab(
    query: String,
    source: SearchSource,
    searchState: UiState<SearchResponse>,
    readingPage: UiState<ReadPageData>,
    onQueryChange: (String) -> Unit,
    onSourceChange: (SearchSource) -> Unit,
    onSearch: () -> Unit,
    onReadPage: (String) -> Unit,
    onClosePage: () -> Unit,
) {
    val context = LocalContext.current

    if (readingPage !is UiState.Idle) {
        BackHandler(onBack = onClosePage)
        Column(modifier = Modifier.fillMaxSize().background(HandsColors.Surface)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 4.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onClosePage, modifier = Modifier.testTag("close_reader_button")) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back to search results")
                }
                Text(
                    text = if (readingPage is UiState.Success) readingPage.data.title.ifBlank { "Readable View" } else "Loading page...",
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (readingPage is UiState.Success) {
                    IconButton(onClick = {
                        runCatching {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(readingPage.data.finalUrl)))
                        }
                    }) {
                        Icon(Icons.Outlined.OpenInBrowser, contentDescription = "Open in browser")
                    }
                }
            }
            HorizontalDivider(color = HandsColors.BorderHairline)
            when (readingPage) {
                is UiState.Loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = HandsColors.Accent)
                }
                is UiState.Error -> Box(Modifier.fillMaxSize().padding(20.dp), contentAlignment = Alignment.Center) {
                    Text(readingPage.message, color = HandsColors.Error)
                }
                is UiState.Success -> {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = readingPage.data.finalUrl,
                            fontFamily = MonoFontFamily,
                            style = MaterialTheme.typography.labelSmall,
                            color = HandsColors.InkMuted,
                        )
                        Text(
                            text = readingPage.data.text,
                            style = MaterialTheme.typography.bodyMedium,
                            color = HandsColors.InkBody,
                        )
                    }
                }
                UiState.Idle -> Unit
            }
        }
        return
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(HandsColors.Canvas),
    ) {
        Surface(color = HandsColors.Surface, modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedTextField(
                        value = query,
                        onValueChange = onQueryChange,
                        placeholder = { Text("Search MDN, web, StackOverflow, GitHub...") },
                        singleLine = true,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("web_search_input"),
                    )
                    Button(
                        onClick = onSearch,
                        enabled = query.isNotBlank(),
                        colors = ButtonDefaults.buttonColors(containerColor = HandsColors.Accent),
                        modifier = Modifier
                            .height(52.dp)
                            .testTag("web_search_button"),
                    ) {
                        Icon(Icons.Outlined.Search, contentDescription = "Search", modifier = Modifier.size(18.dp))
                    }
                }
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    SearchSource.entries.forEach { src ->
                        val active = src == source
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = if (active) HandsColors.AccentSoft else HandsColors.SurfaceSubtle,
                            border = BorderStroke(1.dp, if (active) HandsColors.AccentBorderStrong else Color.Transparent),
                            modifier = Modifier
                                .minimumInteractiveComponentSize()
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { onSourceChange(src) }
                                .testTag("search_source_${src.id}"),
                        ) {
                            Text(
                                text = src.label,
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                                color = if (active) HandsColors.AccentDark else HandsColors.InkSecondary,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                            )
                        }
                    }
                }
            }
        }
        HorizontalDivider(color = HandsColors.BorderHairline)

        when (searchState) {
            UiState.Idle -> Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                Text(
                    text = "Search live documentation without leaving HandsMobile.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = HandsColors.InkMuted,
                )
            }
            UiState.Loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = HandsColors.Accent)
            }
            is UiState.Error -> Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                Text(searchState.message, color = HandsColors.Error)
            }
            is UiState.Success -> {
                val resp = searchState.data
                if (resp.results.isEmpty()) {
                    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Text(
                            text = if (resp.warnings.isNotEmpty()) resp.warnings.joinToString("\n")
                            else "No results found for \"${resp.query}\".",
                            style = MaterialTheme.typography.bodyMedium,
                            color = HandsColors.InkMuted,
                        )
                    }
                } else {
                    LazyColumn(
                        contentPadding = PaddingValues(12.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        items(resp.results, key = { it.url }) { item ->
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = HandsColors.Surface,
                                border = BorderStroke(1.dp, HandsColors.BorderHairline),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(
                                    modifier = Modifier.padding(12.dp),
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Text(
                                        text = item.source.uppercase(),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = HandsColors.Accent,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                    Text(
                                        text = item.title,
                                        style = MaterialTheme.typography.titleSmall,
                                        color = HandsColors.Ink,
                                    )
                                    if (item.snippet.isNotBlank()) {
                                        Text(
                                            text = item.snippet,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = HandsColors.InkSecondary,
                                            maxLines = 3,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.End,
                                    ) {
                                        TextButton(onClick = { onReadPage(item.url) }) {
                                            Text("Read page")
                                        }
                                        Spacer(Modifier.width(4.dp))
                                        TextButton(onClick = {
                                            runCatching {
                                                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(item.url)))
                                            }
                                        }) {
                                            Text("Open")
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
