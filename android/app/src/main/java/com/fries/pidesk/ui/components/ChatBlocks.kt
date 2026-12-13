package com.fries.pidesk.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.fries.pidesk.data.*
import com.fries.pidesk.ui.theme.LocalFriesColors
import com.fries.pidesk.ui.theme.LocalFriesPrefs
import com.fries.pidesk.ui.theme.toolCategoryColor
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

@Composable
fun ThinkingBlock(
    thinking: String,
    isLive: Boolean,
) {
    val colors = LocalFriesColors.current
    var expanded by remember { mutableStateOf(false) }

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
                .clickable { expanded = !expanded }
                .padding(horizontal = 10.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(
                Icons.Outlined.Psychology,
                contentDescription = null,
                tint = colors.fg3,
                modifier = Modifier.size(15.dp),
            )
            Text(
                if (isLive) "思考中…" else "思考过程 (${thinking.length} 字)",
                color = colors.fg3,
                fontSize = 12.sp,
                modifier = Modifier.weight(1f),
            )
            Icon(
                if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                contentDescription = null,
                tint = colors.fg3,
                modifier = Modifier.size(16.dp),
            )
        }
        AnimatedVisibility(visible = expanded) {
            Text(
                text = thinking,
                color = colors.fg2,
                fontSize = 12.sp,
                lineHeight = 18.sp,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 10.dp, end = 10.dp, bottom = 10.dp),
            )
        }
    }
}

@Composable
fun ToolCard(
    name: String,
    args: JsonObject?,
    live: LiveTool?,
    result: PiMessage?,
    onCopy: (String) -> Unit,
) {
    val colors = LocalFriesColors.current
    val prefs = LocalFriesPrefs.current
    val clipboard = LocalClipboardManager.current
    var expanded by remember { mutableStateOf(false) }

    val running = live?.running == true && result == null
    val isError = result?.isError == true || live?.isError == true
    val durMs = result?.durationMs ?: live?.durationMs
    val cat = categorizeTool(name)
    val catColor = toolCategoryColor(cat, colors.isDark)
    val outputText = result?.plainText()?.ifBlank { live?.out.orEmpty() } ?: live?.out.orEmpty()
    val todoItems = remember(name, args, result?.details, outputText) {
        extractTodosFromTool(name, args, result?.details, outputText)
    }
    val summary = remember(name, args, todoItems) {
        if (!todoItems.isNullOrEmpty()) {
            val done = todoItems.count { it.status == "completed" }
            val active = todoItems.firstOrNull { it.status == "in_progress" }?.let { it.activeForm ?: it.content }
            if (active != null) "$done/${todoItems.size} · $active" else "$done/${todoItems.size} 项任务"
        } else {
            summarizeToolArgs(name, args)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.surface)
            .border(
                1.dp,
                when {
                    running -> colors.accent.copy(alpha = 0.55f)
                    isError -> colors.err.copy(alpha = 0.5f)
                    else -> colors.line
                },
                RoundedCornerShape(10.dp),
            ),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable { expanded = !expanded }
                .padding(horizontal = 10.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = name.take(24),
                color = catColor,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                modifier = Modifier
                    .clip(RoundedCornerShape(5.dp))
                    .background(catColor.copy(alpha = 0.14f))
                    .padding(horizontal = 6.dp, vertical = 2.dp),
            )
            Text(
                text = summary,
                color = colors.fg2,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (running) {
                CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 1.8.dp, color = colors.accent)
            } else {
                if (durMs != null && durMs > 0) {
                    Text(formatDuration(durMs), color = colors.fg3, fontSize = 10.5.sp, fontFamily = FontFamily.Monospace)
                }
                Icon(
                    if (isError) Icons.Outlined.ErrorOutline else Icons.Outlined.CheckCircleOutline,
                    contentDescription = null,
                    tint = if (isError) colors.err else colors.ok,
                    modifier = Modifier.size(15.dp),
                )
            }
        }

        AnimatedVisibility(visible = expanded) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 10.dp, end = 10.dp, bottom = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                HorizontalDivider(color = colors.line, thickness = 0.5.dp)

                if (!todoItems.isNullOrEmpty()) {
                    todoItems.forEach { t ->
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            val icon = when (t.status) {
                                "completed" -> Icons.Outlined.CheckCircle
                                "in_progress" -> Icons.Outlined.PlayCircleOutline
                                "cancelled" -> Icons.Outlined.Cancel
                                else -> Icons.Outlined.RadioButtonUnchecked
                            }
                            val tint = when (t.status) {
                                "completed" -> colors.ok
                                "in_progress" -> colors.accent
                                "cancelled" -> colors.fg3
                                else -> colors.fg2
                            }
                            Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(14.dp))
                            Text(
                                t.content,
                                color = if (t.status == "completed") colors.fg3 else colors.fg,
                                fontSize = 12.sp,
                                textDecoration = if (t.status == "completed") TextDecoration.LineThrough else null,
                            )
                        }
                    }
                } else if (args != null && args.isNotEmpty()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .background(colors.surface2)
                            .padding(8.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        args.entries.take(8).forEach { (k, v) ->
                            val vStr = (v as? JsonPrimitive)?.contentOrNull ?: v.toString()
                            Text(
                                text = "$k: ${vStr.take(240)}",
                                color = colors.fg2,
                                fontFamily = FontFamily.Monospace,
                                fontSize = (prefs.codeFontSize - 1f).sp,
                                lineHeight = 16.sp,
                            )
                        }
                    }
                }

                if (outputText.isNotBlank()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .background(colors.bg)
                            .border(1.dp, colors.line, RoundedCornerShape(8.dp))
                            .padding(8.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("输出", color = colors.fg3, fontSize = 10.5.sp)
                            Text(
                                "复制",
                                color = colors.accent,
                                fontSize = 11.sp,
                                modifier = Modifier.clickable {
                                    clipboard.setText(AnnotatedString(outputText))
                                    onCopy("工具输出已复制")
                                },
                            )
                        }
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = stripAnsi(outputText).take(3000),
                            color = if (isError) colors.err else colors.fg2,
                            fontFamily = FontFamily.Monospace,
                            fontSize = (prefs.codeFontSize - 1f).sp,
                            lineHeight = 16.sp,
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun OutputFileCards(
    files: List<OutputFileRef>,
    onOpen: (OutputFileRef) -> Unit,
) {
    if (files.isEmpty()) return
    val colors = LocalFriesColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(top = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        files.forEach { f ->
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.surface)
                    .border(1.dp, colors.line, RoundedCornerShape(10.dp))
                    .clickable { onOpen(f) }
                    .padding(horizontal = 10.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(Icons.Outlined.Description, contentDescription = null, tint = colors.accent, modifier = Modifier.size(16.dp))
                Column {
                    Text(f.name, color = colors.fg, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1)
                    Text(f.ext.uppercase(), color = colors.fg3, fontSize = 10.sp, fontFamily = FontFamily.Monospace)
                }
            }
        }
    }
}

@Composable
fun TodoPanel(
    todos: List<TodoItem>,
) {
    if (todos.isEmpty() || todos.all { it.status == "completed" || it.status == "cancelled" }) return
    val colors = LocalFriesColors.current
    var expanded by remember { mutableStateOf(false) }
    val doneCount = todos.count { it.status == "completed" }
    val active = todos.firstOrNull { it.status == "in_progress" }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(colors.surface)
            .border(1.dp, colors.line, RoundedCornerShape(12.dp)),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable { expanded = !expanded }
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(Icons.Outlined.Checklist, contentDescription = null, tint = colors.ok, modifier = Modifier.size(16.dp))
            Text(
                "任务进度 $doneCount/${todos.size}" + if (active != null) " · ${active.activeForm ?: active.content}" else "",
                color = colors.fg,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Icon(
                if (expanded) Icons.Outlined.ExpandMore else Icons.Outlined.ExpandLess,
                contentDescription = null,
                tint = colors.fg3,
                modifier = Modifier.size(16.dp),
            )
        }
        AnimatedVisibility(visible = expanded) {
            Column(
                modifier = Modifier.padding(start = 12.dp, end = 12.dp, bottom = 10.dp),
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                todos.forEach { t ->
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        val tint = when (t.status) {
                            "completed" -> colors.ok
                            "in_progress" -> colors.accent
                            "cancelled" -> colors.fg3
                            else -> colors.fg2
                        }
                        Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(tint))
                        Text(
                            t.content,
                            color = if (t.status == "completed") colors.fg3 else colors.fg,
                            fontSize = 12.sp,
                            textDecoration = if (t.status == "completed") TextDecoration.LineThrough else null,
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun UiDialogsDeck(
    reqs: List<UiReq>,
    onAnswer: (UiReq, Map<String, JsonElement>) -> Unit,
) {
    if (reqs.isEmpty()) return
    val colors = LocalFriesColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        reqs.forEach { req ->
            var inputVal by remember(req.id) { mutableStateOf(req.prefill.orEmpty()) }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.warn.copy(alpha = 0.1f))
                    .border(1.dp, colors.warn.copy(alpha = 0.5f), RoundedCornerShape(12.dp))
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(Icons.Outlined.GppMaybe, contentDescription = null, tint = colors.warn, modifier = Modifier.size(17.dp))
                    Text(
                        stripAnsi(req.title ?: "等待你的确认"),
                        color = colors.fg,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 13.5.sp,
                        modifier = Modifier.weight(1f),
                    )
                }
                if (!req.message.isNullOrBlank()) {
                    Text(stripAnsi(req.message), color = colors.fg2, fontSize = 12.5.sp, lineHeight = 18.sp)
                }

                when (req.method) {
                    "confirm" -> {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = { onAnswer(req, mapOf("confirmed" to JsonPrimitive(true))) },
                                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                                modifier = Modifier.height(36.dp),
                            ) { Text("确认", fontSize = 12.5.sp) }
                            OutlinedButton(
                                onClick = { onAnswer(req, mapOf("confirmed" to JsonPrimitive(false))) },
                                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                                modifier = Modifier.height(36.dp),
                            ) { Text("否", fontSize = 12.5.sp) }
                            TextButton(
                                onClick = { onAnswer(req, mapOf("cancelled" to JsonPrimitive(true))) },
                                modifier = Modifier.height(36.dp),
                            ) { Text("取消", color = colors.err, fontSize = 12.5.sp) }
                        }
                    }
                    "select" -> {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            req.options.orEmpty().forEachIndexed { idx, rawOpt ->
                                OutlinedButton(
                                    onClick = { onAnswer(req, mapOf("value" to JsonPrimitive(rawOpt))) },
                                    modifier = Modifier.fillMaxWidth(),
                                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                                ) {
                                    Text(
                                        "${idx + 1}. ${stripAnsi(rawOpt)}",
                                        color = colors.fg,
                                        fontSize = 12.5.sp,
                                        modifier = Modifier.fillMaxWidth(),
                                    )
                                }
                            }
                            TextButton(
                                onClick = { onAnswer(req, mapOf("cancelled" to JsonPrimitive(true))) },
                                modifier = Modifier.align(Alignment.End),
                            ) { Text("取消", color = colors.err, fontSize = 12.sp) }
                        }
                    }
                    "input", "editor" -> {
                        OutlinedTextField(
                            value = inputVal,
                            onValueChange = { inputVal = it },
                            placeholder = { Text(req.placeholder ?: "请输入内容…") },
                            minLines = if (req.method == "editor") 3 else 1,
                            maxLines = if (req.method == "editor") 6 else 2,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = { onAnswer(req, mapOf("value" to JsonPrimitive(inputVal))) },
                                modifier = Modifier.height(36.dp),
                            ) { Text("提交", fontSize = 12.5.sp) }
                            TextButton(
                                onClick = { onAnswer(req, mapOf("cancelled" to JsonPrimitive(true))) },
                                modifier = Modifier.height(36.dp),
                            ) { Text("取消", color = colors.err, fontSize = 12.5.sp) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun ContextMeterPill(
    contextTokens: Long?,
    contextWindow: Int?,
) {
    val colors = LocalFriesColors.current
    if (contextTokens == null || contextWindow == null || contextWindow <= 0) return
    val ratio = (contextTokens.toFloat() / contextWindow.toFloat()).coerceIn(0f, 1f)
    val pct = (ratio * 100f)
    val ringColor = when {
        ratio >= 0.90f -> colors.err
        ratio >= 0.75f -> colors.warn
        else -> colors.accent
    }
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(colors.surface2)
            .padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Canvas(modifier = Modifier.size(14.dp)) {
            drawCircle(color = colors.line, style = Stroke(width = 2.dp.toPx()))
            drawArc(
                color = ringColor,
                startAngle = -90f,
                sweepAngle = 360f * ratio,
                useCenter = false,
                style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round),
            )
        }
        Text(
            "${String.format("%.0f", pct)}%",
            color = ringColor,
            fontSize = 11.sp,
            fontFamily = FontFamily.Monospace,
            fontWeight = FontWeight.Medium,
        )
    }
}
