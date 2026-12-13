package com.fries.pidesk.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.fries.pidesk.data.plainText
import com.fries.pidesk.ui.components.MarkdownView
import com.fries.pidesk.ui.theme.LocalFriesColors
import com.fries.pidesk.vm.FriesUiState
import com.fries.pidesk.vm.FriesViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SideChatSheet(
    state: FriesUiState,
    vm: FriesViewModel,
) {
    if (!state.sideChat.open) return
    val colors = LocalFriesColors.current
    val sc = state.sideChat
    var input by remember { mutableStateOf("") }

    ModalBottomSheet(
        onDismissRequest = { vm.closeSideChatSheet() },
        containerColor = colors.bg,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.86f)
                .navigationBarsPadding()
                .imePadding(),
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Outlined.QuestionAnswer, contentDescription = null, tint = colors.accent, modifier = Modifier.size(19.dp))
                Spacer(Modifier.width(8.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text("侧聊 SideChat", color = colors.fg, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    Text("自动携带主会话最近上下文，不污染主记录", color = colors.fg3, fontSize = 11.sp)
                }
                IconButton(onClick = { vm.startNewSideChat() }) {
                    Icon(Icons.Outlined.Add, contentDescription = "新建侧聊", tint = colors.accent)
                }
                IconButton(onClick = { vm.closeSideChatSheet() }) {
                    Icon(Icons.Outlined.Close, contentDescription = "关闭", tint = colors.fg2)
                }
            }

            // Switcher Chips
            if (sc.chats.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(horizontal = 14.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    sc.chats.forEach { c ->
                        val active = c.file.equals(sc.activeFile, true)
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(if (active) colors.accent.copy(alpha = 0.16f) else colors.surface)
                                .border(1.dp, if (active) colors.accent else colors.line, RoundedCornerShape(999.dp))
                                .clickable { vm.selectSideChat(c.file) }
                                .padding(start = 10.dp, end = 6.dp, top = 5.dp, bottom = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text(
                                c.title?.ifBlank { "侧聊" } ?: "侧聊",
                                color = if (active) colors.accent else colors.fg2,
                                fontSize = 12.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.widthIn(max = 120.dp),
                            )
                            Icon(
                                Icons.Outlined.Close,
                                contentDescription = "删除",
                                tint = colors.fg3,
                                modifier = Modifier.size(14.dp).clickable { vm.deleteSideChat(c.file) },
                            )
                        }
                    }
                }
            }
            HorizontalDivider(color = colors.line, thickness = 0.5.dp)

            // Messages
            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                if (sc.loading) {
                    CircularProgressIndicator(modifier = Modifier.align(Alignment.Center), color = colors.accent)
                } else if (sc.messages.isEmpty()) {
                    Column(
                        modifier = Modifier.align(Alignment.Center).padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text("随时在这里旁路提问", color = colors.fg2, fontSize = 14.sp)
                        Spacer(Modifier.height(4.dp))
                        Text("首条消息会自动带上主会话最近 12 条消息作为背景", color = colors.fg3, fontSize = 12.sp)
                    }
                } else {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(14.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        items(sc.messages.size) { idx ->
                            val m = sc.messages[idx]
                            val txt = m.plainText()
                            if (txt.isBlank()) return@items
                            if (m.role == "user") {
                                Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                                    Text(
                                        txt,
                                        color = colors.fg,
                                        fontSize = 13.5.sp,
                                        modifier = Modifier
                                            .widthIn(max = 280.dp)
                                            .clip(RoundedCornerShape(14.dp))
                                            .background(colors.userBg)
                                            .padding(horizontal = 12.dp, vertical = 8.dp),
                                    )
                                }
                            } else if (m.role == "assistant") {
                                MarkdownView(txt, onCopyCode = { vm.toast(it, "info") })
                            }
                        }
                        if (sc.pendingText.isNotBlank()) {
                            item {
                                Text(sc.pendingText, color = colors.fg3, fontSize = 12.sp)
                            }
                        }
                    }
                }
            }

            // Input
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.surface)
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(
                    value = input,
                    onValueChange = { input = it },
                    placeholder = { Text("在侧聊中提问…", fontSize = 13.5.sp) },
                    maxLines = 4,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.weight(1f),
                )
                if (sc.running) {
                    FilledIconButton(
                        onClick = { vm.abortSideChat() },
                        colors = IconButtonDefaults.filledIconButtonColors(containerColor = colors.err.copy(alpha = 0.2f), contentColor = colors.err),
                    ) {
                        Icon(Icons.Outlined.Stop, contentDescription = "停止")
                    }
                } else {
                    FilledIconButton(
                        onClick = {
                            val t = input
                            input = ""
                            vm.sendSideChatPrompt(t)
                        },
                        enabled = input.isNotBlank(),
                        colors = IconButtonDefaults.filledIconButtonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) {
                        Icon(Icons.Outlined.ArrowUpward, contentDescription = "发送")
                    }
                }
            }
        }
    }
}
