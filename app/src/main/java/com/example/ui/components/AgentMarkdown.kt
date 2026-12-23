package com.example.ui.components

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.ClickableText
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.theme.HandsColors
import com.example.theme.MonoFontFamily
import kotlinx.coroutines.delay

private sealed interface MdBlock {
    data class Heading(val level: Int, val text: String) : MdBlock
    data class Code(val lang: String, val content: String) : MdBlock
    data class BulletList(val items: List<String>) : MdBlock
    data class NumberedList(val items: List<String>) : MdBlock
    data class Paragraph(val text: String) : MdBlock
}

@Composable
fun AgentMarkdown(
    markdown: String,
    modifier: Modifier = Modifier,
) {
    val blocks = remember(markdown) { parseMarkdownBlocks(markdown) }
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        blocks.forEach { block ->
            when (block) {
                is MdBlock.Heading -> {
                    val style = when (block.level) {
                        1 -> MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold)
                        2 -> MaterialTheme.typography.titleSmall.copy(fontSize = 14.sp, fontWeight = FontWeight.Bold)
                        else -> MaterialTheme.typography.titleSmall
                    }
                    InlineMarkdownText(
                        text = block.text,
                        style = style,
                        color = HandsColors.Ink,
                    )
                }
                is MdBlock.Code -> MarkdownCodeBlock(lang = block.lang, code = block.content)
                is MdBlock.BulletList -> {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        block.items.forEach { item ->
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(
                                    text = "•",
                                    color = HandsColors.InkMuted,
                                    style = MaterialTheme.typography.bodyMedium,
                                )
                                InlineMarkdownText(
                                    text = item,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = HandsColors.InkBody,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        }
                    }
                }
                is MdBlock.NumberedList -> {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        block.items.forEachIndexed { idx, item ->
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(
                                    text = "${idx + 1}.",
                                    color = HandsColors.InkMuted,
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.Medium,
                                )
                                InlineMarkdownText(
                                    text = item,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = HandsColors.InkBody,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        }
                    }
                }
                is MdBlock.Paragraph -> {
                    InlineMarkdownText(
                        text = block.text,
                        style = MaterialTheme.typography.bodyMedium,
                        color = HandsColors.InkBody,
                    )
                }
            }
        }
    }
}

@Composable
private fun MarkdownCodeBlock(lang: String, code: String) {
    val clipboard = LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }

    LaunchedEffect(copied) {
        if (copied) {
            delay(1800)
            copied = false
        }
    }

    Surface(
        shape = RoundedCornerShape(10.dp),
        color = HandsColors.CodeBg,
        border = BorderStroke(1.dp, HandsColors.CodeBorder),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(HandsColors.CodeHeader)
                    .padding(start = 12.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = lang.ifBlank { "code" }.uppercase(),
                    color = HandsColors.CodeMuted,
                    fontFamily = MonoFontFamily,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Medium,
                )
                IconButton(
                    onClick = {
                        clipboard.setText(AnnotatedString(code))
                        copied = true
                    },
                    modifier = Modifier.testTag("copy_code_button"),
                ) {
                    Icon(
                        imageVector = if (copied) Icons.Filled.Check else Icons.Outlined.ContentCopy,
                        contentDescription = if (copied) "Copied" else "Copy code",
                        tint = if (copied) HandsColors.CodeSuccess else HandsColors.CodeSubtle,
                        modifier = Modifier.size(16.dp),
                    )
                }
            }
            Text(
                text = code,
                color = HandsColors.CodeText,
                fontFamily = MonoFontFamily,
                fontSize = 12.sp,
                lineHeight = 18.sp,
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(12.dp),
            )
        }
    }
}

@Suppress("DEPRECATION")
@Composable
private fun InlineMarkdownText(
    text: String,
    style: androidx.compose.ui.text.TextStyle,
    color: androidx.compose.ui.graphics.Color,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val annotated = remember(text) { buildInlineAnnotated(text) }

    ClickableText(
        text = annotated,
        style = style.copy(color = color),
        modifier = modifier,
        onClick = { offset ->
            annotated.getStringAnnotations(tag = "URL", start = offset, end = offset)
                .firstOrNull()?.let { ann ->
                    val url = ann.item
                    if (url.startsWith("https://") || url.startsWith("http://")) {
                        runCatching {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                        }
                    }
                }
        },
    )
}

private fun buildInlineAnnotated(input: String): AnnotatedString = buildAnnotatedString {
    val tokenRegex = Regex(
        """(\*\*[^*]+\*\*)|(`[^`]+`)|(\*[^*]+\*)|(\[([^\]]+)\]\((https?://[^)]+)\))""",
    )
    var lastIndex = 0
    for (match in tokenRegex.findAll(input)) {
        if (match.range.first > lastIndex) {
            append(input.substring(lastIndex, match.range.first))
        }
        val token = match.value
        when {
            token.startsWith("**") && token.endsWith("**") -> {
                pushStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = HandsColors.Ink))
                append(token.substring(2, token.length - 2))
                pop()
            }
            token.startsWith("`") && token.endsWith("`") -> {
                pushStyle(
                    SpanStyle(
                        fontFamily = MonoFontFamily,
                        fontSize = 12.sp,
                        background = HandsColors.SurfaceSubtle,
                        color = HandsColors.AccentDark,
                    ),
                )
                append(" ${token.substring(1, token.length - 1)} ")
                pop()
            }
            token.startsWith("*") && token.endsWith("*") -> {
                pushStyle(SpanStyle(fontStyle = FontStyle.Italic))
                append(token.substring(1, token.length - 1))
                pop()
            }
            match.groups[5] != null && match.groups[6] != null -> {
                val label = match.groups[5]!!.value
                val url = match.groups[6]!!.value
                pushStringAnnotation(tag = "URL", annotation = url)
                pushStyle(
                    SpanStyle(
                        color = HandsColors.Accent,
                        textDecoration = TextDecoration.Underline,
                    ),
                )
                append(label)
                pop()
                pop()
            }
        }
        lastIndex = match.range.last + 1
    }
    if (lastIndex < input.length) {
        append(input.substring(lastIndex))
    }
}

private fun parseMarkdownBlocks(raw: String): List<MdBlock> {
    val lines = raw.replace("\r\n", "\n").lines()
    val blocks = mutableListOf<MdBlock>()
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        val trimmed = line.trim()
        when {
            trimmed.isEmpty() -> i += 1
            trimmed.startsWith("```") -> {
                val lang = trimmed.removePrefix("```").trim()
                val codeLines = mutableListOf<String>()
                i += 1
                while (i < lines.size && !lines[i].trim().startsWith("```")) {
                    codeLines.add(lines[i])
                    i += 1
                }
                i += 1 // skip closing ```
                blocks.add(MdBlock.Code(lang, codeLines.joinToString("\n")))
            }
            trimmed.startsWith("### ") -> {
                blocks.add(MdBlock.Heading(3, trimmed.removePrefix("### ").trim()))
                i += 1
            }
            trimmed.startsWith("## ") -> {
                blocks.add(MdBlock.Heading(2, trimmed.removePrefix("## ").trim()))
                i += 1
            }
            trimmed.startsWith("# ") -> {
                blocks.add(MdBlock.Heading(1, trimmed.removePrefix("# ").trim()))
                i += 1
            }
            trimmed.startsWith("- ") || trimmed.startsWith("* ") -> {
                val items = mutableListOf<String>()
                while (i < lines.size) {
                    val t = lines[i].trim()
                    if (t.startsWith("- ") || t.startsWith("* ")) {
                        items.add(t.substring(2).trim())
                        i += 1
                    } else break
                }
                blocks.add(MdBlock.BulletList(items))
            }
            Regex("""^\d+\.\s+""").containsMatchIn(trimmed) -> {
                val items = mutableListOf<String>()
                while (i < lines.size) {
                    val t = lines[i].trim()
                    val m = Regex("""^\d+\.\s+(.*)""").find(t)
                    if (m != null) {
                        items.add(m.groupValues[1].trim())
                        i += 1
                    } else break
                }
                blocks.add(MdBlock.NumberedList(items))
            }
            else -> {
                val paraLines = mutableListOf<String>()
                while (i < lines.size) {
                    val t = lines[i].trim()
                    if (t.isEmpty() || t.startsWith("```") || t.startsWith("#") ||
                        t.startsWith("- ") || t.startsWith("* ") ||
                        Regex("""^\d+\.\s+""").containsMatchIn(t)
                    ) break
                    paraLines.add(t)
                    i += 1
                }
                blocks.add(MdBlock.Paragraph(paraLines.joinToString(" ")))
            }
        }
    }
    return blocks
}
