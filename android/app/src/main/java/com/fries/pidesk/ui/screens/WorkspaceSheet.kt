package com.fries.pidesk.ui.screens

import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.fries.pidesk.data.*
import com.fries.pidesk.ui.components.MarkdownView
import com.fries.pidesk.ui.theme.LocalFriesColors
import com.fries.pidesk.ui.theme.LocalFriesPrefs
import com.fries.pidesk.vm.*
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WorkspaceSheet(
    state: FriesUiState,
    vm: FriesViewModel,
) {
    if (!state.workspaceOpen) return
    val colors = LocalFriesColors.current
    val cwd = vm.effectiveWorkspaceCwd()

    ModalBottomSheet(
        onDismissRequest = { vm.closeWorkspace() },
        containerColor = colors.bg,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.90f)
                .navigationBarsPadding(),
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(projectName(cwd), color = colors.fg, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    Text(
                        displayCwd(cwd) + (state.gitStatus?.branch?.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""),
                        color = colors.fg3,
                        fontSize = 11.5.sp,
                        fontFamily = FontFamily.Monospace,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                IconButton(onClick = { vm.refreshWorkspaceData() }) {
                    Icon(Icons.Outlined.Refresh, contentDescription = "刷新", tint = colors.fg2)
                }
                IconButton(onClick = { vm.closeWorkspace() }) {
                    Icon(Icons.Outlined.Close, contentDescription = "关闭", tint = colors.fg2)
                }
            }

            // 4 Tabs
            TabRow(
                selectedTabIndex = state.workspaceTab.ordinal,
                containerColor = colors.bg,
                contentColor = colors.accent,
            ) {
                Tab(
                    selected = state.workspaceTab == WorkspaceTab.FILES,
                    onClick = { vm.setWorkspaceTab(WorkspaceTab.FILES) },
                    text = { Text("文件", fontSize = 12.5.sp) },
                )
                val diffN = state.gitStatus?.files?.size ?: 0
                Tab(
                    selected = state.workspaceTab == WorkspaceTab.DIFF,
                    onClick = { vm.setWorkspaceTab(WorkspaceTab.DIFF) },
                    text = { Text(if (diffN > 0) "变更($diffN)" else "变更", fontSize = 12.5.sp) },
                )
                Tab(
                    selected = state.workspaceTab == WorkspaceTab.ACTIVITY,
                    onClick = { vm.setWorkspaceTab(WorkspaceTab.ACTIVITY) },
                    text = { Text("活动", fontSize = 12.5.sp) },
                )
                Tab(
                    selected = state.workspaceTab == WorkspaceTab.INFO,
                    onClick = { vm.setWorkspaceTab(WorkspaceTab.INFO) },
                    text = { Text("详情", fontSize = 12.5.sp) },
                )
            }

            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                when (state.workspaceTab) {
                    WorkspaceTab.FILES -> FilesTabContent(state = state, cwd = cwd, vm = vm)
                    WorkspaceTab.DIFF -> DiffTabContent(state = state, cwd = cwd, vm = vm)
                    WorkspaceTab.ACTIVITY -> ActivityTabContent(state = state, vm = vm)
                    WorkspaceTab.INFO -> InfoTabContent(state = state, vm = vm)
                }
            }
        }
    }
}

@Composable
private fun FilesTabContent(state: FriesUiState, cwd: String, vm: FriesViewModel) {
    val colors = LocalFriesColors.current
    val scope = rememberCoroutineScope()
    var relPath by remember(cwd) { mutableStateOf("") }
    var entries by remember(cwd) { mutableStateOf<List<FileEntry>>(emptyList()) }
    var loading by remember { mutableStateOf(false) }
    var showIgnored by remember { mutableStateOf(false) }
    var onlyChanged by remember { mutableStateOf(false) }
    var showCreateWt by remember { mutableStateOf(false) }

    LaunchedEffect(cwd, relPath) {
        if (cwd.isBlank()) return@LaunchedEffect
        loading = true
        runCatching { vm.api.listFiles(cwd, relPath) }
            .onSuccess { entries = it }
            .onFailure { vm.toast("读取目录失败：${it.message}", "err") }
        loading = false
    }

    val gitFiles = state.gitStatus?.files.orEmpty()
    val filtered = remember(entries, relPath, showIgnored, onlyChanged, gitFiles) {
        entries.filter { e ->
            if (!showIgnored && e.ignored) return@filter false
            if (onlyChanged) {
                val fullRel = if (relPath.isBlank()) e.name else "$relPath/${e.name}"
                if (e.dir) gitFiles.keys.any { it.startsWith("$fullRel/") }
                else gitFiles.containsKey(fullRel)
            } else true
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        // Worktree Switcher Bar
        val wtList = state.worktrees?.worktrees.orEmpty()
        if (wtList.size > 1 || state.worktrees?.repo == true) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                wtList.forEach { wt ->
                    val active = normCwd(wt.path) == normCwd(cwd)
                    FilterChip(
                        selected = active,
                        onClick = { vm.setWorkspaceCwdOverride(wt.path) },
                        label = {
                            Text(
                                (if (wt.main) "主分支 " else "") + wt.branch.ifBlank { wt.head.take(7) },
                                fontSize = 11.5.sp,
                                fontFamily = FontFamily.Monospace,
                            )
                        },
                    )
                }
                AssistChip(
                    onClick = { showCreateWt = true },
                    label = { Text("+ Worktree", fontSize = 11.5.sp) },
                )
            }
        }

        // Path & Filter Toolbar
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (relPath.isNotBlank()) {
                FilledTonalButton(
                    onClick = { relPath = relPath.substringBeforeLast('/', "") },
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp),
                    modifier = Modifier.height(30.dp),
                ) { Text("↑ 上级", fontSize = 11.5.sp) }
            }
            Text(
                "/" + relPath,
                color = colors.fg2,
                fontSize = 12.sp,
                fontFamily = FontFamily.Monospace,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            FilterChip(
                selected = onlyChanged,
                onClick = { onlyChanged = !onlyChanged },
                label = { Text("仅变更", fontSize = 11.sp) },
                modifier = Modifier.height(28.dp),
            )
            FilterChip(
                selected = showIgnored,
                onClick = { showIgnored = !showIgnored },
                label = { Text("忽略项", fontSize = 11.sp) },
                modifier = Modifier.height(28.dp),
            )
        }

        if (loading) LinearProgressIndicator(modifier = Modifier.fillMaxWidth())

        LazyColumn(modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
            items(filtered, key = { it.name }) { entry ->
                val fullRel = if (relPath.isBlank()) entry.name else "$relPath/${entry.name}"
                val gitCode = if (entry.dir) {
                    if (gitFiles.keys.any { it.startsWith("$fullRel/") }) "•" else null
                } else gitFiles[fullRel]

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable {
                            if (entry.dir) {
                                relPath = fullRel
                            } else {
                                val prefer = if (gitCode != null && gitCode != "??") "diff" else null
                                vm.openFileViewer(cwd, fullRel, prefer)
                            }
                        }
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Icon(
                        if (entry.dir) Icons.Outlined.Folder else Icons.Outlined.Description,
                        contentDescription = null,
                        tint = if (entry.dir) colors.accent else colors.fg3,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        entry.name,
                        color = if (entry.ignored) colors.fg3 else colors.fg,
                        fontSize = 13.5.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (!gitCode.isNullOrBlank()) {
                        val badgeColor = when {
                            gitCode.contains("D") -> colors.err
                            gitCode.contains("A") || gitCode == "??" -> colors.ok
                            else -> colors.warn
                        }
                        Text(
                            gitCode,
                            color = badgeColor,
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
                HorizontalDivider(color = colors.line.copy(alpha = 0.5f), thickness = 0.5.dp)
            }
        }
    }

    if (showCreateWt) {
        var name by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showCreateWt = false },
            title = { Text("新建 Git Worktree") },
            text = {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text("分支后缀（可选）") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                Button(onClick = {
                    showCreateWt = false
                    vm.createWorktreeAndSwitch(cwd, name.trim().ifBlank { null })
                }) { Text("创建并开启新会话") }
            },
            dismissButton = {
                TextButton(onClick = { showCreateWt = false }) { Text("取消") }
            },
        )
    }
}

@Composable
private fun DiffTabContent(state: FriesUiState, cwd: String, vm: FriesViewModel) {
    val colors = LocalFriesColors.current
    val scope = rememberCoroutineScope()
    val git = state.gitStatus
    val files = remember(git) { git?.files?.entries?.sortedBy { it.key }.orEmpty() }
    var expandedPath by remember { mutableStateOf<String?>(null) }
    var diffCache by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var confirmRevertPath by remember { mutableStateOf<String?>(null) }
    var confirmRevertAll by remember { mutableStateOf(false) }
    var showMergeDialog by remember { mutableStateOf(false) }

    val currentWt = state.worktrees?.worktrees?.firstOrNull { normCwd(it.path) == normCwd(cwd) && !it.main }

    Column(modifier = Modifier.fillMaxSize()) {
        // Isolated Worktree Banner
        if (currentWt != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 6.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.accent.copy(alpha = 0.12f))
                    .border(1.dp, colors.accent.copy(alpha = 0.4f), RoundedCornerShape(10.dp))
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("隔离 Worktree：${currentWt.branch}", color = colors.fg, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                    Text("领先 ${currentWt.ahead} · 脏文件 ${currentWt.dirtyCount}", color = colors.fg3, fontSize = 11.sp)
                }
                FilledTonalButton(
                    onClick = { showMergeDialog = true },
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    modifier = Modifier.height(32.dp),
                ) { Text("合并 / 清理", fontSize = 11.5.sp) }
            }
        }

        if (git == null || !git.repo) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("当前目录不是 Git 仓库", color = colors.fg3, fontSize = 13.5.sp)
            }
            return
        }

        if (files.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("工作区干净，暂无未提交变更", color = colors.fg3, fontSize = 13.5.sp)
            }
            return
        }

        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("${files.size} 个变更文件", color = colors.fg2, fontSize = 12.5.sp, modifier = Modifier.weight(1f))
            TextButton(onClick = { confirmRevertAll = true }) {
                Text("全部回滚", color = colors.err, fontSize = 12.sp)
            }
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(files, key = { it.key }) { (path, code) ->
                val isExpanded = expandedPath == path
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
                            .clickable {
                                if (isExpanded) {
                                    expandedPath = null
                                } else {
                                    expandedPath = path
                                    if (!diffCache.containsKey(path)) {
                                        scope.launch {
                                            val d = runCatching { vm.api.readDiff(cwd, path) }.getOrDefault("")
                                            diffCache = diffCache + (path to d)
                                        }
                                    }
                                }
                            }
                            .padding(horizontal = 10.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        val badgeColor = when {
                            code.contains("D") -> colors.err
                            code.contains("A") || code == "??" -> colors.ok
                            else -> colors.warn
                        }
                        Text(
                            code,
                            color = badgeColor,
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            path,
                            color = colors.fg,
                            fontSize = 12.5.sp,
                            fontFamily = FontFamily.Monospace,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        IconButton(
                            onClick = { vm.openFileViewer(cwd, path, "file") },
                            modifier = Modifier.size(28.dp),
                        ) {
                            Icon(Icons.Outlined.OpenInNew, contentDescription = "查看全文", tint = colors.fg3, modifier = Modifier.size(15.dp))
                        }
                        IconButton(
                            onClick = { confirmRevertPath = path },
                            modifier = Modifier.size(28.dp),
                        ) {
                            Icon(Icons.Outlined.Undo, contentDescription = "回滚", tint = colors.err, modifier = Modifier.size(16.dp))
                        }
                    }

                    AnimatedVisibility(visible = isExpanded) {
                        val diffText = diffCache[path]
                        if (diffText == null) {
                            LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                        } else if (diffText.isBlank()) {
                            Text("（无文本差异或为新文件）", color = colors.fg3, fontSize = 11.5.sp, modifier = Modifier.padding(10.dp))
                        } else {
                            UnifiedDiffBlock(diffText)
                        }
                    }
                }
            }
        }
    }

    confirmRevertPath?.let { p ->
        AlertDialog(
            onDismissRequest = { confirmRevertPath = null },
            title = { Text("确认回滚文件？") },
            text = { Text("将撤销 $p 的未提交修改（未跟踪文件将被删除）。此操作不可恢复。") },
            confirmButton = {
                TextButton(onClick = {
                    vm.revertGitFile(cwd, path = p)
                    confirmRevertPath = null
                }) { Text("回滚", color = colors.err) }
            },
            dismissButton = { TextButton(onClick = { confirmRevertPath = null }) { Text("取消") } },
        )
    }

    if (confirmRevertAll) {
        AlertDialog(
            onDismissRequest = { confirmRevertAll = false },
            title = { Text("回滚全部已跟踪变更？") },
            text = { Text("将撤销工作区所有已跟踪文件的修改。此操作不可恢复。") },
            confirmButton = {
                TextButton(onClick = {
                    vm.revertGitFile(cwd, all = true)
                    confirmRevertAll = false
                }) { Text("全部回滚", color = colors.err) }
            },
            dismissButton = { TextButton(onClick = { confirmRevertAll = false }) { Text("取消") } },
        )
    }

    if (showMergeDialog && currentWt != null) {
        var squash by remember { mutableStateOf(false) }
        var autoCommit by remember { mutableStateOf(true) }
        var cleanup by remember { mutableStateOf(true) }
        val mainRoot = state.worktrees?.mainRoot ?: cwd
        AlertDialog(
            onDismissRequest = { showMergeDialog = false },
            title = { Text("合并 / 清理 Worktree") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("分支：${currentWt.branch}", fontFamily = FontFamily.Monospace, fontSize = 12.sp)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = squash, onCheckedChange = { squash = it })
                        Text("Squash 压缩合并", fontSize = 13.sp)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = autoCommit, onCheckedChange = { autoCommit = it })
                        Text("自动提交未保存变更", fontSize = 13.sp)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = cleanup, onCheckedChange = { cleanup = it })
                        Text("合并后删除 Worktree 与分支", fontSize = 13.sp)
                    }
                }
            },
            confirmButton = {
                Button(onClick = {
                    showMergeDialog = false
                    vm.mergeWorktree(mainRoot, currentWt.path, if (squash) "squash" else "merge", autoCommit, cleanup)
                }) { Text("合并") }
            },
            dismissButton = {
                Row {
                    TextButton(onClick = {
                        showMergeDialog = false
                        vm.removeWorktree(mainRoot, currentWt.path, true)
                    }) { Text("仅删除", color = colors.err) }
                    TextButton(onClick = { showMergeDialog = false }) { Text("取消") }
                }
            },
        )
    }
}

@Composable
fun UnifiedDiffBlock(diffText: String) {
    val colors = LocalFriesColors.current
    val prefs = LocalFriesPrefs.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.bg)
            .horizontalScroll(rememberScrollState())
            .padding(vertical = 6.dp),
    ) {
        diffText.lines().take(500).forEach { line ->
            val (bg, fg) = when {
                line.startsWith("+++") || line.startsWith("---") -> Color.Transparent to colors.fg3
                line.startsWith("@@") -> colors.accent.copy(alpha = 0.12f) to colors.accent
                line.startsWith("+") -> colors.ok.copy(alpha = 0.14f) to colors.ok
                line.startsWith("-") -> colors.err.copy(alpha = 0.14f) to colors.err
                else -> Color.Transparent to colors.fg2
            }
            Text(
                text = line,
                color = fg,
                fontFamily = FontFamily.Monospace,
                fontSize = (prefs.codeFontSize - 1f).sp,
                lineHeight = 16.sp,
                modifier = Modifier
                    .fillMaxWidth()
                    .background(bg)
                    .padding(horizontal = 8.dp, vertical = 1.dp),
            )
        }
    }
}

@Composable
private fun ActivityTabContent(state: FriesUiState, vm: FriesViewModel) {
    val colors = LocalFriesColors.current
    var filter by remember { mutableStateOf("all") }
    val traces = remember(state.traces, filter) {
        if (filter == "all") state.traces else state.traces.filter { it.status == filter }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            val runningCount = state.activity?.running?.size ?: 0
            val spawningCount = state.activity?.spawning?.size ?: 0
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.surface)
                    .border(1.dp, colors.line, RoundedCornerShape(12.dp))
                    .padding(12.dp),
                horizontalArrangement = Arrangement.SpaceAround,
            ) {
                StatPill("运行中会话", runningCount.toString(), colors.ok)
                StatPill("启动中", spawningCount.toString(), colors.warn)
                StatPill("本机追踪", state.traces.size.toString(), colors.accent)
            }
        }

        item {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("all" to "全部", "running" to "运行中", "done" to "已完成", "error" to "出错").forEach { (k, label) ->
                    FilterChip(
                        selected = filter == k,
                        onClick = { filter = k },
                        label = { Text(label, fontSize = 11.5.sp) },
                    )
                }
            }
        }

        if (traces.isEmpty()) {
            item { Text("暂无追踪记录", color = colors.fg3, fontSize = 13.sp) }
        }

        items(traces, key = { it.id }) { tr ->
            val dur = (tr.endedAt ?: System.currentTimeMillis()) - tr.startedAt
            val tint = when (tr.status) {
                "running" -> colors.ok
                "error" -> colors.err
                else -> colors.accent
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.surface)
                    .border(1.dp, colors.line, RoundedCornerShape(10.dp))
                    .clickable {
                        state.sessions.firstOrNull { it.file.equals(tr.file, true) }?.let {
                            vm.closeWorkspace()
                            vm.openSession(it)
                        }
                    }
                    .padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(modifier = Modifier.size(9.dp).clip(CircleShape).background(tint))
                Column(modifier = Modifier.weight(1f)) {
                    Text(tr.title, color = colors.fg, fontSize = 13.5.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(
                        "${tr.model ?: "default"} · ${tr.toolCount} 工具 · ${formatDuration(dur)}",
                        color = colors.fg3,
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                    )
                }
            }
        }
    }
}

@Composable
private fun InfoTabContent(state: FriesUiState, vm: FriesViewModel) {
    val colors = LocalFriesColors.current
    val clipboard = LocalClipboardManager.current
    val cur = state.current
    val stats = state.sessionStats

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (cur == null) {
            Text("尚未打开会话", color = colors.fg3)
            return
        }

        // Metadata Card
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(colors.surface)
                .border(1.dp, colors.line, RoundedCornerShape(12.dp))
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text("会话元数据", color = colors.fg, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
            CopyableKv("会话 ID", cur.id) { clipboard.setText(AnnotatedString(cur.id)); vm.toast("已复制 ID", "info") }
            CopyableKv("工作目录", cur.cwd) { clipboard.setText(AnnotatedString(cur.cwd)); vm.toast("已复制路径", "info") }
            if (cur.file.isNotBlank()) {
                CopyableKv("会话文件", cur.file) { clipboard.setText(AnnotatedString(cur.file)); vm.toast("已复制文件路径", "info") }
            }
            CopyableKv("模型", state.sessionState.model?.let { "${it.provider}/${it.id}" } ?: "默认") {}
            CopyableKv("思考深度", state.sessionState.thinkingLevel ?: "auto") {}
        }

        // Stats Card
        if (stats != null) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.surface)
                    .border(1.dp, colors.line, RoundedCornerShape(12.dp))
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text("Token 与统计", color = colors.fg, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    StatPill("总消息", (stats.messages?.total ?: 0).toString(), colors.fg)
                    StatPill("工具调用", (stats.messages?.toolCalls ?: 0).toString(), colors.accent)
                    StatPill("总 Token", formatTokens(stats.tokens?.total), colors.ok)
                    StatPill("费用", stats.cost?.let { "$${String.format("%.4f", it)}" } ?: "-", colors.warn)
                }
                HorizontalDivider(color = colors.line)
                Text(
                    "输入 ${formatTokens(stats.tokens?.input)} · 输出 ${formatTokens(stats.tokens?.output)} · 缓存读取 ${formatTokens(stats.tokens?.cacheRead)}",
                    color = colors.fg2,
                    fontSize = 11.5.sp,
                    fontFamily = FontFamily.Monospace,
                )
                stats.cacheHitRate?.let { rate ->
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("缓存命中率：${String.format("%.1f%%", rate * 100)}", color = colors.fg2, fontSize = 12.sp)
                        LinearProgressIndicator(
                            progress = { rate.toFloat().coerceIn(0f, 1f) },
                            modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)),
                            color = colors.ok,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun StatPill(label: String, value: String, color: Color) {
    val colors = LocalFriesColors.current
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, color = color, fontSize = 15.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
        Text(label, color = colors.fg3, fontSize = 10.5.sp)
    }
}

@Composable
private fun CopyableKv(key: String, value: String, onCopy: () -> Unit) {
    val colors = LocalFriesColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onCopy),
    ) {
        Text(key, color = colors.fg3, fontSize = 11.sp)
        Text(value, color = colors.fg, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
    }
}

@Composable
fun FileViewerModal(
    state: FriesUiState,
    vm: FriesViewModel,
) {
    val fv = state.fileViewer ?: return
    val colors = LocalFriesColors.current
    val prefs = LocalFriesPrefs.current
    val clipboard = LocalClipboardManager.current

    Dialog(
        onDismissRequest = { vm.closeFileViewer() },
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.bg)
                .statusBarsPadding()
                .navigationBarsPadding(),
        ) {
            // Top bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.surface)
                    .padding(horizontal = 8.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = { vm.closeFileViewer() }) {
                    Icon(Icons.Outlined.Close, contentDescription = "关闭", tint = colors.fg2)
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        toSlash(fv.path).substringAfterLast('/'),
                        color = colors.fg,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 14.5.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(fv.path, color = colors.fg3, fontSize = 10.5.sp, fontFamily = FontFamily.Monospace, maxLines = 1)
                }
                if (fv.content.isNotBlank() || fv.diffText.isNotBlank()) {
                    IconButton(onClick = {
                        clipboard.setText(AnnotatedString(if (fv.mode == "diff") fv.diffText else fv.content))
                        vm.toast("已复制内容", "info")
                    }) {
                        Icon(Icons.Outlined.ContentCopy, contentDescription = "复制", tint = colors.fg2)
                    }
                }
            }

            // Mode switcher chips
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.surface)
                    .padding(horizontal = 12.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                listOf("file" to "源码", "md" to "Markdown", "diff" to "Diff", "preview" to "预览").forEach { (m, label) ->
                    FilterChip(
                        selected = fv.mode == m,
                        onClick = { vm.switchFileViewerMode(m) },
                        label = { Text(label, fontSize = 11.5.sp) },
                        modifier = Modifier.height(30.dp),
                    )
                }
            }
            HorizontalDivider(color = colors.line)

            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                when {
                    fv.loading -> CircularProgressIndicator(modifier = Modifier.align(Alignment.Center), color = colors.accent)
                    fv.error != null -> Text(fv.error, color = colors.err, modifier = Modifier.padding(16.dp))
                    fv.mode == "preview" -> {
                        val url = vm.api.docPreviewUrl(fv.path, fv.cwd)
                        AndroidView(
                            factory = { ctx ->
                                WebView(ctx).apply {
                                    settings.javaScriptEnabled = true
                                    settings.builtInZoomControls = true
                                    settings.displayZoomControls = false
                                    webViewClient = WebViewClient()
                                    loadUrl(url)
                                }
                            },
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                    fv.mode == "diff" -> {
                        Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                            if (fv.diffText.isBlank()) {
                                Text("暂无差异", color = colors.fg3, modifier = Modifier.padding(16.dp))
                            } else {
                                UnifiedDiffBlock(fv.diffText)
                            }
                        }
                    }
                    fv.mode == "md" -> {
                        Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp)) {
                            MarkdownView(fv.content, onCopyCode = { vm.toast(it, "info") })
                        }
                    }
                    fv.binary -> {
                        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            Text("二进制文件，无法以纯文本展示（可切换至「预览」）", color = colors.fg3, fontSize = 13.sp)
                        }
                    }
                    else -> {
                        Column(
                            modifier = Modifier
                                .fillMaxSize()
                                .verticalScroll(rememberScrollState())
                                .horizontalScroll(rememberScrollState())
                                .padding(10.dp),
                        ) {
                            if (fv.truncated) {
                                Text("文件超过 512KB，已截断显示", color = colors.warn, fontSize = 11.5.sp, modifier = Modifier.padding(bottom = 6.dp))
                            }
                            fv.content.lines().forEachIndexed { idx, line ->
                                Row {
                                    Text(
                                        "${idx + 1}".padStart(4),
                                        color = colors.fg3,
                                        fontFamily = FontFamily.Monospace,
                                        fontSize = (prefs.codeFontSize - 1f).sp,
                                    )
                                    Spacer(Modifier.width(10.dp))
                                    Text(
                                        line,
                                        color = colors.fg,
                                        fontFamily = FontFamily.Monospace,
                                        fontSize = prefs.codeFontSize.sp,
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
