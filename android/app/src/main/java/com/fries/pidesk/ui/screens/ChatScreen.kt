package com.fries.pidesk.ui.screens

import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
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
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.compose.rememberAsyncImagePainter
import com.fries.pidesk.data.*
import com.fries.pidesk.ui.components.*
import com.fries.pidesk.ui.theme.LocalFriesColors
import com.fries.pidesk.ui.theme.LocalFriesPrefs
import com.fries.pidesk.ui.theme.backendBadgeColor
import com.fries.pidesk.vm.FriesUiState
import com.fries.pidesk.vm.FriesViewModel
import com.fries.pidesk.vm.MainTab
import com.fries.pidesk.vm.WorkspaceTab
import kotlinx.coroutines.launch
import java.util.UUID

@Composable
private fun ActivityGrid() {
    val accent = LocalFriesColors.current.accent
    val cycle = rememberInfiniteTransition(label = "activity")
    val phase by cycle.animateFloat(
        initialValue = 0f,
        targetValue = 1400f,
        animationSpec = infiniteRepeatable(tween(1400, easing = LinearEasing)),
        label = "diagonal wave",
    )
    Canvas(Modifier.size(16.dp)) {
        val unit = size.width / 16
        val time = phase
        for (row in 0..2) for (col in 0..2) {
            val t = ((time + (row + col) * 100) % 1400) / 350
            val pulse = (1f - kotlin.math.abs(t - 1f)).coerceAtLeast(0f)
            val side = unit * (2.88f + 1.12f * pulse)
            drawRoundRect(
                color = accent,
                topLeft = Offset((2 + col * 6) * unit - side / 2, (2 + row * 6) * unit - side / 2),
                size = Size(side, side),
                cornerRadius = CornerRadius(unit),
                alpha = .35f + .65f * pulse,
            )
        }
    }
}

private val THINKING_LEVELS = listOf("off", "minimal", "low", "medium", "high", "xhigh", "max")
private val DEFAULT_ACP_MODES = listOf(
    AcpModeOption("default", "默认"),
    AcpModeOption("accept-edits", "自动接受编辑"),
    AcpModeOption("auto", "全自动"),
    AcpModeOption("plan", "仅规划"),
    AcpModeOption("read-only", "只读"),
    AcpModeOption("workspace-write", "工作区写入"),
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatScreen(
    state: FriesUiState,
    vm: FriesViewModel,
) {
    val colors = LocalFriesColors.current
    val prefs = LocalFriesPrefs.current
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()

    val cur = state.current
    if (cur == null) {
        EmptyChatPlaceholder(state = state, vm = vm)
        return
    }

    val currentBackendInfo = remember(state.backends, cur.backend) {
        state.backends.firstOrNull { it.id == (cur.backend ?: "pi") } ?: BackendInfo()
    }
    val curUiReqs = remember(state.uiReqs, cur.file) {
        if (cur.isDraft) emptyList()
        else state.uiReqs.filter { it.file.equals(cur.file, true) }
    }
    val chatItems = remember(state.messages, state.running) {
        groupRuns(state.messages, state.running)
    }

    // Track if user is near bottom for stickiness
    val isNearBottom by remember {
        derivedStateOf {
            val layout = listState.layoutInfo
            val lastVisible = layout.visibleItemsInfo.lastOrNull()?.index ?: 0
            layout.totalItemsCount == 0 || lastVisible >= layout.totalItemsCount - 2
        }
    }

    LaunchedEffect(cur.file, chatItems.size, state.running, state.pendingStatus) {
        if (isNearBottom && chatItems.isNotEmpty()) {
            listState.scrollToItem(listState.layoutInfo.totalItemsCount.coerceAtLeast(1) - 1)
        }
    }

    // Pickers modal state
    var showModelSheet by remember { mutableStateOf(false) }
    var showThinkingSheet by remember { mutableStateOf(false) }
    var showModeSheet by remember { mutableStateOf(false) }
    var showBackendSheet by remember { mutableStateOf(false) }
    var showWorktreeDialog by remember { mutableStateOf(false) }

    // Android Photo Picker for image attachments
    val photoPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia(),
    ) { uri ->
        if (uri != null) {
            runCatching {
                val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: return@runCatching
                val mime = context.contentResolver.getType(uri) ?: "image/jpeg"
                val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                vm.addDraftImage(AttachedImage(UUID.randomUUID().toString(), b64, mime, bytes))
            }.onFailure { vm.toast("读取图片失败：${it.message}", "err") }
        }
    }

    // Slash command matching
    val draft = state.currentDraft
    val slashMatches = remember(draft.text, state.commands) {
        val t = draft.text
        if (t.startsWith("/") && !t.contains(" ") && !t.contains("\n")) {
            val q = t.removePrefix("/").lowercase()
            state.commands.filter { q.isEmpty() || it.name.lowercase().contains(q) }.take(12)
        } else emptyList()
    }

    val diffCount = state.gitStatus?.files?.size ?: 0

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.bg)
            .imePadding(),
    ) {
        // ---- Top App Bar ----
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.surface)
                .statusBarsPadding()
                .padding(horizontal = 6.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = { vm.setTab(MainTab.SESSIONS) }) {
                Icon(Icons.Outlined.ArrowBackIosNew, contentDescription = "会话列表", tint = colors.fg2, modifier = Modifier.size(18.dp))
            }
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = if (cur.isDraft) "新会话" else cur.title.ifBlank { cur.id.take(8) },
                        color = colors.fg,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 15.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (state.running) {
                        Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(colors.ok))
                    }
                }
                Text(
                    text = projectName(cur.cwd) + if (cur.useWorktree) " · Worktree" else "",
                    color = colors.fg3,
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (!cur.isDraft) {
                IconButton(onClick = { vm.openSideChatSheet() }) {
                    Icon(Icons.Outlined.QuestionAnswer, contentDescription = "侧聊", tint = colors.fg2, modifier = Modifier.size(20.dp))
                }
            }
            BadgedBox(
                badge = {
                    if (diffCount > 0) {
                        Badge(containerColor = colors.accent, contentColor = colors.onAccent) {
                            Text(diffCount.coerceAtMost(99).toString(), fontSize = 9.sp)
                        }
                    }
                },
            ) {
                IconButton(onClick = { vm.openWorkspace(WorkspaceTab.FILES) }) {
                    Icon(Icons.Outlined.FolderOpen, contentDescription = "文件与变更", tint = colors.fg2, modifier = Modifier.size(20.dp))
                }
            }
            IconButton(onClick = { vm.startDraftSession(cur.cwd) }) {
                Icon(Icons.Outlined.EditNote, contentDescription = "新建会话", tint = colors.fg2, modifier = Modifier.size(20.dp))
            }
        }
        HorizontalDivider(color = colors.line, thickness = 0.5.dp)

        // ---- Message Area ----
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            if (state.openingSession) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = colors.accent)
                }
            } else if (chatItems.isEmpty()) {
                Column(
                    modifier = Modifier.fillMaxSize().padding(28.dp),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(Icons.Outlined.AutoAwesome, contentDescription = null, tint = colors.accent, modifier = Modifier.size(34.dp))
                    Spacer(Modifier.height(10.dp))
                    Text(
                        projectName(cur.cwd),
                        color = colors.fg,
                        fontSize = 17.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        displayCwd(cur.cwd),
                        color = colors.fg3,
                        fontSize = 12.sp,
                        fontFamily = FontFamily.Monospace,
                    )
                    Spacer(Modifier.height(16.dp))
                    Text("输入消息或 / 指令开始对话", color = colors.fg2, fontSize = 13.sp)
                }
            } else {
                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(if (prefs.compactDensity) 10.dp else 16.dp),
                ) {
                    // Load Older Banner
                    if (state.historyStart > 0) {
                        item(key = "load_older") {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.Center,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                if (state.loadingOlder) {
                                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                                } else {
                                    OutlinedButton(
                                        onClick = { vm.loadOlderMessages(80) },
                                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                                        modifier = Modifier.height(32.dp),
                                    ) {
                                        Text("加载更早消息 (${state.historyStart} 条未加载)", fontSize = 11.5.sp)
                                    }
                                }
                            }
                        }
                    }

                    items(chatItems, key = { item ->
                        when (item) {
                            is ChatItem.UserMsg -> "u_${item.index}"
                            is ChatItem.CustomMsg -> "c_${item.index}"
                            is ChatItem.AssistantRun -> item.key
                        }
                    }) { item ->
                        when (item) {
                            is ChatItem.UserMsg -> UserMessageBubble(
                                msg = item.msg,
                                canFork = !cur.isDraft && !item.msg.localOnly,
                                onCopy = {
                                    clipboard.setText(AnnotatedString(item.msg.plainText()))
                                    vm.toast("已复制", "info")
                                },
                                onFork = { vm.forkFromMessage(item.index) },
                                onImageClick = { vm.setLightboxImage(it) },
                                mediaUrl = { vm.api.mediaUrl(it, cur.cwd) },
                            )
                            is ChatItem.CustomMsg -> {
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(colors.surface)
                                        .border(1.dp, colors.line, RoundedCornerShape(10.dp))
                                        .padding(10.dp),
                                ) {
                                    if (!item.msg.customType.isNullOrBlank()) {
                                        Text(item.msg.customType, color = colors.accent, fontSize = 10.5.sp, fontFamily = FontFamily.Monospace)
                                        Spacer(Modifier.height(4.dp))
                                    }
                                    Text(item.msg.plainText(), color = colors.fg2, fontSize = 12.5.sp, fontFamily = FontFamily.Monospace)
                                }
                            }
                            is ChatItem.AssistantRun -> AssistantRunView(
                                run = item,
                                liveTools = state.liveTools,
                                cwd = cur.cwd,
                                onCopy = { vm.toast(it, "info") },
                                onOpenFile = { f -> vm.openFileViewer(cur.cwd, f.path) },
                                onImageClick = { vm.setLightboxImage(it) },
                                mediaUrl = { vm.api.mediaUrl(it, cur.cwd) },
                            )
                        }
                    }

                    if (state.pendingStatus.isNotBlank()) {
                        item(key = "pending_status") {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                modifier = Modifier.padding(vertical = 4.dp),
                            ) {
                                ActivityGrid()
                                Crossfade(state.pendingStatus, animationSpec = tween(180), label = "status") {
                                    Text(it, color = colors.fg2, fontSize = 12.5.sp)
                                }
                            }
                        }
                    }
                }
            }

            // Floating Scroll-to-Bottom Pill
            if (!isNearBottom && chatItems.isNotEmpty()) {
                FilledTonalButton(
                    onClick = {
                        scope.launch {
                            listState.animateScrollToItem(listState.layoutInfo.totalItemsCount.coerceAtLeast(1) - 1)
                        }
                    },
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 10.dp)
                        .height(34.dp),
                    shape = RoundedCornerShape(999.dp),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 4.dp),
                ) {
                    if (state.running) {
                        Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(colors.ok))
                        Spacer(Modifier.width(6.dp))
                    }
                    Icon(Icons.Outlined.ArrowDownward, contentDescription = null, modifier = Modifier.size(14.dp))
                    Spacer(Modifier.width(4.dp))
                    Text(if (state.running) "查看最新输出" else "回到底部", fontSize = 12.sp)
                }
            }
        }

        // ---- Docked Overlays above Composer ----
        TodoPanel(todos = state.todos)
        UiDialogsDeck(reqs = curUiReqs, onAnswer = { r, p -> vm.answerUiReq(r, p) })

        // Queued Messages Bar
        if (state.queued.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 4.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.warn.copy(alpha = 0.1f))
                    .border(1.dp, colors.warn.copy(alpha = 0.4f), RoundedCornerShape(10.dp))
                    .padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "排队中 (${state.queued.size})：${state.queued.first().text.take(40)}",
                    color = colors.fg,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                TextButton(
                    onClick = { vm.recallQueuedMessages() },
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                    modifier = Modifier.height(28.dp),
                ) {
                    Text("移回输入框", color = colors.warn, fontSize = 11.5.sp)
                }
            }
        }

        // Slash Command Autocomplete Popup
        if (slashMatches.isNotEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 4.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.surface)
                    .border(1.dp, colors.lineStrong, RoundedCornerShape(12.dp))
                    .heightIn(max = 200.dp),
            ) {
                LazyColumn {
                    items(slashMatches) { cmd ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { vm.updateDraftText("/${cmd.name} ") }
                                .padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text("/${cmd.name}", color = colors.accent, fontFamily = FontFamily.Monospace, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                            Text(
                                cmd.description.orEmpty(),
                                color = colors.fg3,
                                fontSize = 11.5.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            if (!cmd.source.isNullOrBlank()) {
                                Text(cmd.source, color = colors.fg3, fontSize = 10.sp)
                            }
                        }
                    }
                }
            }
        }

        // ---- Composer ----
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.surface)
                .border(0.5.dp, colors.line)
                .padding(horizontal = 10.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            // Attached Images Preview Strip
            if (draft.images.isNotEmpty()) {
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    draft.images.forEach { img ->
                        Box(modifier = Modifier.size(56.dp)) {
                            Image(
                                painter = rememberAsyncImagePainter(img.previewBytes),
                                contentDescription = null,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .fillMaxSize()
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable { vm.setLightboxImage(img.previewBytes) },
                            )
                            Box(
                                modifier = Modifier
                                    .align(Alignment.TopEnd)
                                    .size(18.dp)
                                    .clip(CircleShape)
                                    .background(colors.bg.copy(alpha = 0.85f))
                                    .clickable { vm.removeDraftImage(img.id) },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Outlined.Close, contentDescription = "移除", tint = colors.fg, modifier = Modifier.size(12.dp))
                            }
                        }
                    }
                }
            }

            // Input Row
            Row(
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(
                    value = draft.text,
                    onValueChange = { vm.updateDraftText(it) },
                    placeholder = {
                        Text(
                            if (state.running && currentBackendInfo.capabilities.steer) "输入引导消息 (Steer)" else "输入消息，或 / 调用指令",
                            fontSize = 13.5.sp,
                        )
                    },
                    maxLines = 5,
                    shape = RoundedCornerShape(14.dp),
                    modifier = Modifier.weight(1f),
                )

                if (state.running) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        FilledIconButton(
                            onClick = { vm.abortCurrent() },
                            colors = IconButtonDefaults.filledIconButtonColors(containerColor = colors.err.copy(alpha = 0.2f), contentColor = colors.err),
                            modifier = Modifier.size(40.dp),
                        ) {
                            Icon(Icons.Outlined.Stop, contentDescription = "停止")
                        }
                        AnimatedVisibility(visible = draft.text.isNotBlank()) {
                            FilledIconButton(
                                onClick = {
                                    val m = if (currentBackendInfo.capabilities.steer) "steer" else "prompt"
                                    vm.sendCurrentPrompt(m)
                                },
                                colors = IconButtonDefaults.filledIconButtonColors(containerColor = colors.warn, contentColor = colors.onAccent),
                                modifier = Modifier.size(40.dp),
                            ) {
                                Icon(Icons.Outlined.Bolt, contentDescription = "引导")
                            }
                        }
                    }
                } else {
                    val ready = draft.text.isNotBlank() || draft.images.isNotEmpty()
                    val sendScale by animateFloatAsState(
                        if (ready) 1f else .82f,
                        animationSpec = spring(dampingRatio = .6f, stiffness = 500f),
                        label = "send ready",
                    )
                    FilledIconButton(
                        onClick = { vm.sendCurrentPrompt("prompt") },
                        enabled = ready,
                        colors = IconButtonDefaults.filledIconButtonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        modifier = Modifier.size(44.dp),
                    ) {
                        Icon(
                            Icons.Outlined.ArrowUpward, contentDescription = "发送",
                            modifier = Modifier.graphicsLayer { scaleX = sendScale; scaleY = sendScale },
                        )
                    }
                }
            }

            // Bottom Compact Picker Pill Bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                // Attach image
                IconButton(
                    onClick = {
                        photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    },
                    modifier = Modifier.size(30.dp),
                ) {
                    Icon(Icons.Outlined.Image, contentDescription = "图片", tint = colors.fg2, modifier = Modifier.size(18.dp))
                }

                // Quick '/'
                IconButton(
                    onClick = { if (!draft.text.startsWith("/")) vm.updateDraftText("/") },
                    modifier = Modifier.size(30.dp),
                ) {
                    Text("/", color = colors.fg2, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                }

                // Follow-up button when running & supported
                if (state.running && currentBackendInfo.capabilities.followUp && draft.text.isNotBlank()) {
                    ComposerChip(
                        label = "后续发送",
                        highlight = true,
                        onClick = { vm.sendCurrentPrompt("follow_up") },
                    )
                }

                // Backend Picker (interactive on draft, badge otherwise)
                if (state.backends.size > 1 || (cur.backend != null && cur.backend != "pi")) {
                    val bColor = backendBadgeColor(cur.backend, colors.isDark)
                    ComposerChip(
                        label = backendShortLabel(cur.backend),
                        accentColor = bColor,
                        onClick = { if (cur.isDraft) showBackendSheet = true },
                    )
                }

                // Worktree toggle on draft
                if (cur.isDraft) {
                    ComposerChip(
                        label = if (cur.useWorktree) "Worktree: 开" else "Worktree",
                        highlight = cur.useWorktree,
                        onClick = { showWorktreeDialog = true },
                    )
                }

                // Model Picker
                val modelLabel = state.sessionState.model?.id?.substringAfterLast('/') ?: "模型"
                ComposerChip(
                    label = modelLabel.take(22),
                    onClick = { showModelSheet = true },
                )

                // Thinking Level Picker
                if (currentBackendInfo.capabilities.thinkingLevels || (cur.backend ?: "pi") == "pi") {
                    ComposerChip(
                        label = "思考:${state.sessionState.thinkingLevel ?: "auto"}",
                        onClick = { showThinkingSheet = true },
                    )
                }

                // ACP Permission Mode Picker
                if ((cur.backend ?: "").startsWith("acp:") || cur.file.startsWith("acp://")) {
                    ComposerChip(
                        label = "权限:${state.sessionState.mode ?: "default"}",
                        onClick = { showModeSheet = true },
                    )
                }

                // Context Meter
                ContextMeterPill(
                    contextTokens = state.sessionStats?.contextTokens,
                    contextWindow = state.sessionState.model?.contextWindow,
                )

                // Extension status pills
                state.statuses.values.forEach { st ->
                    Text(
                        st,
                        color = colors.fg3,
                        fontSize = 10.5.sp,
                        maxLines = 1,
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(colors.surface2)
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
            }
        }
    }

    // ---- Picker Bottom Sheets ----
    if (showModelSheet) {
        ModelPickerSheet(
            models = state.models,
            current = state.sessionState.model,
            hiddenIds = state.prefs.hiddenModels[cur.backend ?: "pi"].orEmpty().toSet(),
            onSelect = { m ->
                vm.selectModel(m)
                showModelSheet = false
            },
            onRefresh = { vm.refreshModelsForBackend(cur.backend ?: "pi") },
            onDismiss = { showModelSheet = false },
        )
    }

    if (showThinkingSheet) {
        ModalBottomSheet(onDismissRequest = { showThinkingSheet = false }, containerColor = colors.surface) {
            Column(modifier = Modifier.padding(16.dp).navigationBarsPadding()) {
                Text("思考深度", color = colors.fg, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, modifier = Modifier.padding(bottom = 8.dp))
                THINKING_LEVELS.forEach { lvl ->
                    val selected = state.sessionState.thinkingLevel == lvl
                    ListItem(
                        headlineContent = { Text(lvl, fontFamily = FontFamily.Monospace) },
                        trailingContent = if (selected) {
                            { Icon(Icons.Outlined.Check, contentDescription = null, tint = colors.accent) }
                        } else null,
                        modifier = Modifier.clickable {
                            vm.selectThinking(lvl)
                            showThinkingSheet = false
                        },
                    )
                }
            }
        }
    }

    if (showModeSheet) {
        val modes = state.sessionState.modes?.takeIf { it.isNotEmpty() } ?: DEFAULT_ACP_MODES
        ModalBottomSheet(onDismissRequest = { showModeSheet = false }, containerColor = colors.surface) {
            Column(modifier = Modifier.padding(16.dp).navigationBarsPadding()) {
                Text("权限模式", color = colors.fg, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, modifier = Modifier.padding(bottom = 8.dp))
                modes.forEach { opt ->
                    val selected = state.sessionState.mode == opt.id
                    ListItem(
                        headlineContent = { Text(opt.name ?: opt.id) },
                        supportingContent = opt.description?.let { { Text(it, fontSize = 12.sp) } },
                        trailingContent = if (selected) {
                            { Icon(Icons.Outlined.Check, contentDescription = null, tint = colors.accent) }
                        } else null,
                        modifier = Modifier.clickable {
                            vm.selectAcpMode(opt.id)
                            showModeSheet = false
                        },
                    )
                }
            }
        }
    }

    if (showBackendSheet) {
        ModalBottomSheet(onDismissRequest = { showBackendSheet = false }, containerColor = colors.surface) {
            Column(modifier = Modifier.padding(16.dp).navigationBarsPadding()) {
                Text("选择后端引擎", color = colors.fg, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, modifier = Modifier.padding(bottom = 8.dp))
                state.backends.forEach { b ->
                    val selected = (cur.backend ?: "pi") == b.id
                    ListItem(
                        headlineContent = { Text("${b.name} (${b.shortName})") },
                        supportingContent = { Text(if (b.available) "可用" else "未检测到", color = if (b.available) colors.ok else colors.fg3, fontSize = 12.sp) },
                        trailingContent = if (selected) {
                            { Icon(Icons.Outlined.Check, contentDescription = null, tint = colors.accent) }
                        } else null,
                        modifier = Modifier.clickable(enabled = b.available) {
                            vm.updateDraftOptions(backend = b.id)
                            showBackendSheet = false
                        },
                    )
                }
            }
        }
    }

    if (showWorktreeDialog) {
        var enabled by remember(cur.useWorktree) { mutableStateOf(cur.useWorktree) }
        var branchName by remember(cur.worktreeName) { mutableStateOf(cur.worktreeName) }
        AlertDialog(
            onDismissRequest = { showWorktreeDialog = false },
            title = { Text("Git Worktree 隔离") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Switch(checked = enabled, onCheckedChange = { enabled = it })
                        Spacer(Modifier.width(10.dp))
                        Text("发送首条消息时自动创建独立 Worktree", fontSize = 13.sp)
                    }
                    if (enabled) {
                        OutlinedTextField(
                            value = branchName,
                            onValueChange = { branchName = it },
                            label = { Text("分支后缀名（可选）") },
                            placeholder = { Text("例如 feat-login") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    vm.updateDraftOptions(useWorktree = enabled, worktreeName = branchName.trim())
                    showWorktreeDialog = false
                }) { Text("确定") }
            },
            dismissButton = {
                TextButton(onClick = { showWorktreeDialog = false }) { Text("取消") }
            },
        )
    }
}

@Composable
private fun ComposerChip(
    label: String,
    highlight: Boolean = false,
    accentColor: androidx.compose.ui.graphics.Color? = null,
    onClick: () -> Unit,
) {
    val colors = LocalFriesColors.current
    val fg = accentColor ?: if (highlight) colors.accent else colors.fg2
    val bg = if (highlight) colors.accent.copy(alpha = 0.14f) else colors.surface2
    Text(
        text = label,
        color = fg,
        fontSize = 11.5.sp,
        maxLines = 1,
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(bg)
            .border(0.5.dp, if (highlight) colors.accent.copy(alpha = 0.5f) else colors.line, RoundedCornerShape(999.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 9.dp, vertical = 5.dp),
    )
}

@Composable
private fun UserMessageBubble(
    msg: PiMessage,
    canFork: Boolean,
    onCopy: () -> Unit,
    onFork: () -> Unit,
    onImageClick: (Any) -> Unit,
    mediaUrl: (String) -> String,
) {
    val colors = LocalFriesColors.current
    val prefs = LocalFriesPrefs.current
    var showMenu by remember { mutableStateOf(false) }
    val blocks = remember(msg) { msg.parsedBlocks() }
    val text = remember(blocks) { blocks.filter { it.type == "text" }.joinToString("\n") { it.text } }
    val images = remember(blocks) { blocks.filter { it.type == "image" } }

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.End,
    ) {
        Box {
            Column(
                modifier = Modifier
                    .widthIn(max = 310.dp)
                    .clip(RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomStart = 16.dp, bottomEnd = 5.dp))
                    .background(colors.userBg)
                    .border(
                        1.dp,
                        if (msg.isSteer) colors.warn.copy(alpha = 0.7f) else colors.accent.copy(alpha = 0.2f),
                        RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomStart = 16.dp, bottomEnd = 5.dp),
                    )
                    .clickable { showMenu = true }
                    .padding(horizontal = 12.dp, vertical = 9.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (msg.isSteer) {
                    Text("引导 Steer", color = colors.warn, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                }
                if (images.isNotEmpty()) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        images.forEach { img ->
                            val src: Any? = when {
                                !img.imageUrl.isNullOrBlank() -> if (img.imageUrl.startsWith("http")) img.imageUrl else mediaUrl(img.imageUrl)
                                !img.imageData.isNullOrBlank() -> runCatching { Base64.decode(img.imageData, Base64.DEFAULT) }.getOrNull()
                                else -> null
                            }
                            if (src != null) {
                                AsyncImage(
                                    model = src,
                                    contentDescription = null,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier
                                        .size(64.dp)
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable { onImageClick(src) },
                                )
                            }
                        }
                    }
                }
                if (text.isNotBlank()) {
                    Text(
                        text = text,
                        color = colors.fg,
                        fontSize = prefs.bodyFontSize.sp,
                        lineHeight = (prefs.bodyFontSize * 1.55f).sp,
                    )
                }
            }
            DropdownMenu(expanded = showMenu, onDismissRequest = { showMenu = false }) {
                DropdownMenuItem(
                    text = { Text("复制文本") },
                    leadingIcon = { Icon(Icons.Outlined.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp)) },
                    onClick = { showMenu = false; onCopy() },
                )
                if (canFork) {
                    DropdownMenuItem(
                        text = { Text("从此处分叉新会话") },
                        leadingIcon = { Icon(Icons.Outlined.ForkRight, contentDescription = null, modifier = Modifier.size(16.dp)) },
                        onClick = { showMenu = false; onFork() },
                    )
                }
            }
        }
    }
}

@Composable
private fun AssistantRunView(
    run: ChatItem.AssistantRun,
    liveTools: Map<String, LiveTool>,
    cwd: String,
    onCopy: (String) -> Unit,
    onOpenFile: (OutputFileRef) -> Unit,
    onImageClick: (Any) -> Unit,
    mediaUrl: (String) -> String,
) {
    val colors = LocalFriesColors.current
    val resultById = remember(run.messages) {
        run.messages.filter { it.role == "toolResult" && !it.toolCallId.isNullOrBlank() }
            .associateBy { it.toolCallId!! }
    }
    val finalAssistantIdx = remember(run.messages) {
        run.messages.indexOfLast { m ->
            m.role == "assistant" && m.parsedBlocks().any { it.type == "text" && it.text.isNotBlank() }
        }
    }
    val hasFoldable = run.toolCount > 0 && finalAssistantIdx >= 0
    var foldOpen by remember(run.key, run.isLive) { mutableStateOf(run.isLive) }
    val outputFiles = remember(run.messages, run.isLive) {
        if (run.isLive) emptyList() else extractOutputFiles(run.messages)
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (hasFoldable) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.surface.copy(alpha = 0.6f))
                    .border(1.dp, colors.line, RoundedCornerShape(12.dp)),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { foldOpen = !foldOpen }
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (run.isLive) {
                        ActivityGrid()
                    } else {
                        Icon(Icons.Outlined.BuildCircle, contentDescription = null, tint = colors.fg3, modifier = Modifier.size(16.dp))
                    }
                    Text(
                        if (run.isLive) "工作中 (${run.toolCount} 次工具调用)" else "已完成 · ${run.toolCount} 次工具调用",
                        color = colors.fg2,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.weight(1f),
                    )
                    Icon(
                        if (foldOpen) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                        contentDescription = null,
                        tint = colors.fg3,
                        modifier = Modifier.size(16.dp),
                    )
                }
                AnimatedVisibility(visible = foldOpen) {
                    Column(
                        modifier = Modifier.padding(start = 8.dp, end = 8.dp, bottom = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        run.messages.forEachIndexed { idx, msg ->
                            if (msg.role != "assistant") return@forEachIndexed
                            val blocks = msg.parsedBlocks()
                            val isFinal = idx == finalAssistantIdx
                            blocks.forEach { b ->
                                when (b.type) {
                                    "thinking" -> if (b.thinking.isNotBlank()) ThinkingBlock(b.thinking, run.isLive && isFinal)
                                    "toolCall" -> ToolCard(
                                        name = b.toolName,
                                        args = b.arguments,
                                        live = liveTools[b.toolCallId],
                                        result = resultById[b.toolCallId],
                                        onCopy = onCopy,
                                    )
                                    "text" -> if (!isFinal && b.text.isNotBlank()) {
                                        MarkdownView(b.text, onCopyCode = onCopy)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            // Final assistant text outside fold
            val finalMsg = run.messages[finalAssistantIdx]
            val finalText = finalMsg.parsedBlocks().filter { it.type == "text" }.joinToString("\n") { it.text }
            if (finalText.isNotBlank()) {
                MarkdownView(finalText, onCopyCode = onCopy)
            }
            if (finalMsg.stopReason == "error" || !finalMsg.errorMessage.isNullOrBlank()) {
                ErrorBanner(finalMsg.errorMessage ?: "生成中断")
            }
        } else {
            run.messages.forEach { msg ->
                if (msg.role != "assistant") return@forEach
                val blocks = msg.parsedBlocks()
                blocks.forEach { b ->
                    when (b.type) {
                        "thinking" -> if (b.thinking.isNotBlank()) ThinkingBlock(b.thinking, run.isLive)
                        "text" -> if (b.text.isNotBlank()) MarkdownView(b.text, onCopyCode = onCopy)
                        "toolCall" -> ToolCard(
                            name = b.toolName,
                            args = b.arguments,
                            live = liveTools[b.toolCallId],
                            result = resultById[b.toolCallId],
                            onCopy = onCopy,
                        )
                        "image" -> {
                            val src: Any? = when {
                                !b.imageUrl.isNullOrBlank() -> if (b.imageUrl.startsWith("http")) b.imageUrl else mediaUrl(b.imageUrl)
                                !b.imageData.isNullOrBlank() -> runCatching { Base64.decode(b.imageData, Base64.DEFAULT) }.getOrNull()
                                else -> null
                            }
                            if (src != null) {
                                AsyncImage(
                                    model = src,
                                    contentDescription = null,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier
                                        .size(160.dp)
                                        .clip(RoundedCornerShape(10.dp))
                                        .clickable { onImageClick(src) },
                                )
                            }
                        }
                    }
                }
                if (msg.stopReason == "error" || !msg.errorMessage.isNullOrBlank()) {
                    ErrorBanner(msg.errorMessage ?: "生成出错")
                }
            }
        }

        if (outputFiles.isNotEmpty()) {
            OutputFileCards(files = outputFiles, onOpen = onOpenFile)
        }
    }
}

@Composable
private fun ErrorBanner(text: String) {
    val colors = LocalFriesColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(colors.err.copy(alpha = 0.12f))
            .border(1.dp, colors.err.copy(alpha = 0.4f), RoundedCornerShape(8.dp))
            .padding(10.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.ErrorOutline, contentDescription = null, tint = colors.err, modifier = Modifier.size(16.dp))
        Text(text, color = colors.err, fontSize = 12.sp)
    }
}

@Composable
private fun EmptyChatPlaceholder(state: FriesUiState, vm: FriesViewModel) {
    val colors = LocalFriesColors.current
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.bg)
            .statusBarsPadding()
            .padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(Icons.Outlined.ChatBubbleOutline, contentDescription = null, tint = colors.fg3, modifier = Modifier.size(44.dp))
        Spacer(Modifier.height(12.dp))
        Text("尚未打开会话", color = colors.fg, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(6.dp))
        Text("请从会话列表选择一个已有对话，或新建会话", color = colors.fg3, fontSize = 13.sp)
        Spacer(Modifier.height(16.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(onClick = { vm.setTab(MainTab.SESSIONS) }) { Text("查看会话列表") }
            val defaultCwd = state.sessions.firstOrNull()?.cwd ?: state.projects.firstOrNull()
            if (!defaultCwd.isNullOrBlank()) {
                Button(onClick = { vm.startDraftSession(defaultCwd) }) { Text("新建会话") }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ModelPickerSheet(
    models: List<ModelInfo>,
    current: ModelRef?,
    hiddenIds: Set<String>,
    onSelect: (ModelInfo) -> Unit,
    onRefresh: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = LocalFriesColors.current
    var q by remember { mutableStateOf("") }
    val filtered = remember(models, q, hiddenIds) {
        val query = q.trim().lowercase()
        models.filter { m ->
            val key = "${m.provider}/${m.id}"
            key !in hiddenIds && (query.isEmpty() || m.id.lowercase().contains(query) || m.provider.lowercase().contains(query))
        }
    }

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surface) {
        Column(modifier = Modifier.padding(horizontal = 16.dp).navigationBarsPadding()) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Text("选择模型 (${filtered.size})", color = colors.fg, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, modifier = Modifier.weight(1f))
                IconButton(onClick = onRefresh) {
                    Icon(Icons.Outlined.Refresh, contentDescription = "刷新模型", tint = colors.fg2)
                }
            }
            OutlinedTextField(
                value = q,
                onValueChange = { q = it },
                placeholder = { Text("搜索模型或供应商") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
            )
            LazyColumn(modifier = Modifier.heightIn(max = 380.dp)) {
                items(filtered, key = { "${it.provider}/${it.id}" }) { m ->
                    val selected = current?.provider == m.provider && current.id == m.id
                    ListItem(
                        headlineContent = { Text(m.name ?: m.id, fontSize = 13.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        supportingContent = {
                            Text(
                                buildString {
                                    append(m.provider)
                                    val cw = formatContextWindow(m.contextWindow)
                                    if (cw.isNotBlank()) append(" · $cw")
                                },
                                fontSize = 11.5.sp,
                                fontFamily = FontFamily.Monospace,
                            )
                        },
                        trailingContent = if (selected) {
                            { Icon(Icons.Outlined.Check, contentDescription = null, tint = colors.accent) }
                        } else null,
                        modifier = Modifier.clickable { onSelect(m) },
                    )
                }
            }
            Spacer(Modifier.height(12.dp))
        }
    }
}
