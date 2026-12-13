package com.fries.pidesk.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.fries.pidesk.ui.theme.LocalFriesColors
import com.fries.pidesk.ui.theme.LocalFriesPrefs

private sealed interface MdBlock {
    data class Code(val lang: String, val content: String) : MdBlock
    data class Heading(val level: Int, val text: String) : MdBlock
    data class Quote(val text: String) : MdBlock
    data class ListItem(val bullet: String, val text: String) : MdBlock
    data class Table(val rows: List<List<String>>) : MdBlock
    data object Divider : MdBlock
    data class Paragraph(val text: String) : MdBlock
}

private fun parseMarkdownBlocks(raw: String): List<MdBlock> {
    val lines = raw.replace("\r\n", "\n").split("\n")
    val out = mutableListOf<MdBlock>()
    var i = 0
    val paraBuf = mutableListOf<String>()

    fun flushPara() {
        if (paraBuf.isNotEmpty()) {
            out += MdBlock.Paragraph(paraBuf.joinToString("\n"))
            paraBuf.clear()
        }
    }

    while (i < lines.size) {
        val line = lines[i]
        val trimmed = line.trim()

        // Fenced code block
        if (trimmed.startsWith("```")) {
            flushPara()
            val lang = trimmed.removePrefix("```").trim()
            val codeLines = mutableListOf<String>()
            i++
            while (i < lines.size && !lines[i].trim().startsWith("```")) {
                codeLines += lines[i]
                i++
            }
            if (i < lines.size) i++
            out += MdBlock.Code(lang, codeLines.joinToString("\n"))
            continue
        }

        // Blank line
        if (trimmed.isEmpty()) {
            flushPara()
            i++
            continue
        }

        // Divider
        if (trimmed.matches(Regex("^(-{3,}|\\*{3,}|_{3,})$"))) {
            flushPara()
            out += MdBlock.Divider
            i++
            continue
        }

        // Heading
        val hMatch = Regex("^(#{1,4})\\s+(.+)$").matchEntire(trimmed)
        if (hMatch != null) {
            flushPara()
            out += MdBlock.Heading(hMatch.groupValues[1].length, hMatch.groupValues[2])
            i++
            continue
        }

        // Table (starts with | and next line is separator |---|)
        if (trimmed.startsWith("|") && i + 1 < lines.size && lines[i + 1].trim().matches(Regex("^\\|?[-:\\s|]+\\|?$"))) {
            flushPara()
            val rows = mutableListOf<List<String>>()
            rows += trimmed.trim('|').split('|').map { it.trim() }
            i += 2
            while (i < lines.size && lines[i].trim().startsWith("|")) {
                rows += lines[i].trim().trim('|').split('|').map { it.trim() }
                i++
            }
            out += MdBlock.Table(rows)
            continue
        }

        // Blockquote
        if (trimmed.startsWith(">")) {
            flushPara()
            val qLines = mutableListOf<String>()
            while (i < lines.size && lines[i].trim().startsWith(">")) {
                qLines += lines[i].trim().removePrefix(">").trimStart()
                i++
            }
            out += MdBlock.Quote(qLines.joinToString("\n"))
            continue
        }

        // List item
        val ulMatch = Regex("^\\s*([-*+])\\s+(.+)$").matchEntire(line)
        val olMatch = Regex("^\\s*(\\d+\\.)\\s+(.+)$").matchEntire(line)
        if (ulMatch != null) {
            flushPara()
            out += MdBlock.ListItem("•", ulMatch.groupValues[2])
            i++
            continue
        }
        if (olMatch != null) {
            flushPara()
            out += MdBlock.ListItem(olMatch.groupValues[1], olMatch.groupValues[2])
            i++
            continue
        }

        paraBuf += line
        i++
    }
    flushPara()
    return out
}

@Composable
private fun inlineAnnotated(text: String): AnnotatedString {
    val colors = LocalFriesColors.current
    val prefs = LocalFriesPrefs.current
    return remember(text, colors, prefs.codeFontSize) {
        buildAnnotatedString {
            val tokenRe = Regex("(`[^`]+`|\\*\\*[^*]+\\*\\*|\\*[^*]+\\*|\\[([^\\]]+)\\]\\(([^)]+)\\))")
            var last = 0
            for (m in tokenRe.findAll(text)) {
                if (m.range.first > last) {
                    append(text.substring(last, m.range.first))
                }
                val tok = m.value
                when {
                    tok.startsWith("`") -> {
                        withStyle(
                            SpanStyle(
                                fontFamily = FontFamily.Monospace,
                                fontSize = (prefs.codeFontSize).sp,
                                background = colors.surface2,
                                color = colors.accent,
                            )
                        ) {
                            append(" ${tok.removeSurrounding("`")} ")
                        }
                    }
                    tok.startsWith("**") -> {
                        withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = colors.fg)) {
                            append(tok.removeSurrounding("**"))
                        }
                    }
                    tok.startsWith("*") -> {
                        withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                            append(tok.removeSurrounding("*"))
                        }
                    }
                    tok.startsWith("[") -> {
                        val label = m.groupValues[2]
                        withStyle(SpanStyle(color = colors.accent, fontWeight = FontWeight.Medium)) {
                            append(label)
                        }
                    }
                    else -> append(tok)
                }
                last = m.range.last + 1
            }
            if (last < text.length) append(text.substring(last))
        }
    }
}

@Composable
fun MarkdownView(
    text: String,
    modifier: Modifier = Modifier,
    onCopyCode: ((String) -> Unit)? = null,
) {
    val colors = LocalFriesColors.current
    val prefs = LocalFriesPrefs.current
    val clipboard = LocalClipboardManager.current
    val blocks = remember(text) { parseMarkdownBlocks(text) }

    SelectionContainer(modifier = modifier) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            blocks.forEach { block ->
                when (block) {
                    is MdBlock.Heading -> {
                        val size = when (block.level) {
                            1 -> prefs.bodyFontSize + 5f
                            2 -> prefs.bodyFontSize + 3f
                            3 -> prefs.bodyFontSize + 1.5f
                            else -> prefs.bodyFontSize + 0.5f
                        }
                        Text(
                            text = inlineAnnotated(block.text),
                            color = colors.fg,
                            fontSize = size.sp,
                            fontWeight = FontWeight.Bold,
                            lineHeight = (size * 1.35f).sp,
                            modifier = Modifier.padding(top = 4.dp),
                        )
                    }
                    is MdBlock.Paragraph -> {
                        Text(
                            text = inlineAnnotated(block.text),
                            color = colors.fg,
                            fontSize = prefs.bodyFontSize.sp,
                            lineHeight = (prefs.bodyFontSize * 1.62f).sp,
                        )
                    }
                    is MdBlock.ListItem -> {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                text = block.bullet,
                                color = colors.accent,
                                fontSize = prefs.bodyFontSize.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                text = inlineAnnotated(block.text),
                                color = colors.fg,
                                fontSize = prefs.bodyFontSize.sp,
                                lineHeight = (prefs.bodyFontSize * 1.58f).sp,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                    is MdBlock.Quote -> {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(6.dp))
                                .background(colors.surface)
                                .padding(vertical = 6.dp, horizontal = 10.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .width(3.dp)
                                    .heightIn(min = 18.dp)
                                    .background(colors.accent.copy(alpha = 0.7f), RoundedCornerShape(2.dp))
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = inlineAnnotated(block.text),
                                color = colors.fg2,
                                fontSize = (prefs.bodyFontSize - 0.5f).sp,
                                lineHeight = (prefs.bodyFontSize * 1.55f).sp,
                            )
                        }
                    }
                    is MdBlock.Code -> {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(colors.surface)
                                .border(1.dp, colors.line, RoundedCornerShape(10.dp)),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(colors.surface2)
                                    .padding(horizontal = 10.dp, vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = block.lang.ifBlank { "code" },
                                    color = colors.fg3,
                                    fontSize = 11.sp,
                                    fontFamily = FontFamily.Monospace,
                                    modifier = Modifier.weight(1f),
                                )
                                Row(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(6.dp))
                                        .clickable {
                                            clipboard.setText(AnnotatedString(block.content))
                                            onCopyCode?.invoke("代码已复制")
                                        }
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Icon(
                                        Icons.Outlined.ContentCopy,
                                        contentDescription = "复制",
                                        tint = colors.fg2,
                                        modifier = Modifier.size(13.dp),
                                    )
                                    Text("复制", color = colors.fg2, fontSize = 11.sp)
                                }
                            }
                            Text(
                                text = block.content,
                                color = colors.fg,
                                fontFamily = FontFamily.Monospace,
                                fontSize = prefs.codeFontSize.sp,
                                lineHeight = (prefs.codeFontSize * 1.48f).sp,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .horizontalScroll(rememberScrollState())
                                    .padding(10.dp),
                            )
                        }
                    }
                    is MdBlock.Table -> {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState())
                                .clip(RoundedCornerShape(8.dp))
                                .border(1.dp, colors.line, RoundedCornerShape(8.dp)),
                        ) {
                            block.rows.forEachIndexed { rIdx, row ->
                                Row(
                                    modifier = Modifier
                                        .background(if (rIdx == 0) colors.surface2 else colors.surface)
                                        .padding(vertical = 6.dp, horizontal = 8.dp),
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    row.forEach { cell ->
                                        Text(
                                            text = cell,
                                            color = if (rIdx == 0) colors.fg else colors.fg2,
                                            fontWeight = if (rIdx == 0) FontWeight.SemiBold else FontWeight.Normal,
                                            fontSize = (prefs.bodyFontSize - 1f).sp,
                                            modifier = Modifier.widthIn(min = 64.dp, max = 180.dp),
                                        )
                                    }
                                }
                                if (rIdx < block.rows.lastIndex) {
                                    HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                                }
                            }
                        }
                    }
                    MdBlock.Divider -> {
                        HorizontalDivider(color = colors.line, thickness = 1.dp, modifier = Modifier.padding(vertical = 2.dp))
                    }
                }
            }
        }
    }
}
