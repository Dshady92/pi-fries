package com.fries.pidesk.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.fries.pidesk.data.*
import com.fries.pidesk.ui.theme.LocalFriesColors
import com.fries.pidesk.ui.theme.backendBadgeColor
import com.fries.pidesk.vm.FriesUiState
import com.fries.pidesk.vm.FriesViewModel
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

private data class ProjectGroup(
    val key: String,
    val cwd: String,
    val pinned: Boolean,
    val sessions: List<SessionSummary>,
    val latestMs: Long,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SessionsScreen(
    state: FriesUiState,
    vm: FriesViewModel,
) {
    val colors = LocalFriesColors.current
    var query by remember { mutableStateOf("") }
    var expandedGroups by remember { mutableStateOf<Set<String>>(emptySet()) }
    var collapsedGroups by remember { mutableStateOf<Set<String>>(emptySet()) }
    var showArchived by remember { mutableStateOf(false) }
    var showAddProject by remember { mutableStateOf(false) }
    var renameTarget by remember { mutableStateOf<SessionSummary?>(null) }
    var menuTarget by remember { mutableStateOf<SessionSummary?>(null) }

    val waitFiles = remember(state.uiReqs) { state.uiReqs.map { it.file.lowercase() }.toSet() }

    val (groups, archivedList) = remember(state.sessions, state.projects, state.archived, query) {
        val q = query.trim().lowercase()
        val arch = mutableListOf<SessionSummary>()
        val map = linkedMapOf<String, Pair<String, MutableList<SessionSummary>>>()
        val pinnedKeys = mutableSetOf<String>()

        state.projects.forEach { p ->
            val k = normCwd(p)
            pinnedKeys += k
            map.putIfAbsent(k, p to mutableListOf())
        }

        state.sessions.forEach { s ->
            val fl = s.file.lowercase()
            val matches = q.isEmpty() ||
                s.title.lowercase().contains(q) ||
                projectName(s.cwd).lowercase().contains(q) ||
                s.cwd.lowercase().contains(q)
            if (!matches) return@forEach
            if (fl in state.archived) {
                arch += s
            } else {
                val k = normCwd(s.cwd)
                val entry = map.getOrPut(k) { s.cwd to mutableListOf() }
                entry.second += s
            }
        }

        val grpList = map.entries
            .filter { (k, pair) -> pair.second.isNotEmpty() || (k in pinnedKeys && q.isEmpty()) }
            .map { (k, pair) ->
                val sorted = pair.second.sortedByDescending { it.mtimeMs }
                ProjectGroup(
                    key = k,
                    cwd = pair.first,
                    pinned = k in pinnedKeys,
                    sessions = sorted,
                    latestMs = sorted.firstOrNull()?.mtimeMs ?: 0L,
                )
            }
            .sortedByDescending { it.latestMs }
        grpList to arch.sortedByDescending { it.mtimeMs }
    }

    Scaffold(
        containerColor = colors.bg,
        topBar = {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.bg)
                    .statusBarsPadding()
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Fries", color = colors.fg, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                        Box(
                            modifier = Modifier
                                .size(8.dp)
                                .clip(CircleShape)
                                .background(if (state.wsConnected) colors.ok else colors.warn),
                        )
                    }
                    Text(
                        state.activeProfile?.name ?: state.activeProfile?.baseUrl.orEmpty(),
                        color = colors.fg3,
                        fontSize = 11.5.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                IconButton(onClick = { showAddProject = true }) {
                    Icon(Icons.Outlined.CreateNewFolder, contentDescription = "添加项目", tint = colors.fg2)
                }
                IconButton(onClick = { vm.loadAll() }) {
                    if (state.loadingSessions) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.accent)
                    } else {
                        Icon(Icons.Outlined.Refresh, contentDescription = "刷新", tint = colors.fg2)
                    }
                }
            }
        },
        floatingActionButton = {
            val defaultCwd = state.current?.cwd ?: groups.firstOrNull()?.cwd ?: state.projects.firstOrNull()
            if (!defaultCwd.isNullOrBlank()) {
                FloatingActionButton(
                    onClick = { vm.startDraftSession(defaultCwd) },
                    containerColor = colors.accent,
                    contentColor = colors.onAccent,
                    shape = RoundedCornerShape(16.dp),
                ) {
                    Icon(Icons.Outlined.EditNote, contentDescription = "新建会话")
                }
            }
        },
    ) { pad ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(pad),
            contentPadding = PaddingValues(start = 14.dp, end = 14.dp, bottom = 92.dp, top = 4.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            // Search Bar
            item(key = "search") {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    placeholder = { Text("搜索会话标题或项目…", fontSize = 13.5.sp) },
                    leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null, modifier = Modifier.size(18.dp)) },
                    trailingIcon = if (query.isNotEmpty()) {
                        {
                            IconButton(onClick = { query = "" }) {
                                Icon(Icons.Outlined.Close, contentDescription = "清空", modifier = Modifier.size(16.dp))
                            }
                        }
                    } else null,
                    singleLine = true,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            // Attention Inbox
            val unreadDone = state.sessions.filter {
                val fl = it.file.lowercase()
                fl in state.doneFiles && fl !in state.archived
            }
            val attentionTeams = state.teams.filter { it.state == "review_pending" || it.state == "failed" }
            if (state.uiReqs.isNotEmpty() || state.pairReqs.isNotEmpty() || attentionTeams.isNotEmpty() || unreadDone.isNotEmpty()) {
                item(key = "attention") {
                    AttentionInboxCard(
                        state = state,
                        unreadDone = unreadDone,
                        attentionTeams = attentionTeams,
                        vm = vm,
                    )
                }
            }

            // Empty state
            if (groups.isEmpty() && !state.loadingSessions) {
                item(key = "empty") {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 48.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(Icons.Outlined.Forum, contentDescription = null, tint = colors.fg3, modifier = Modifier.size(36.dp))
                        Text("暂无项目或会话", color = colors.fg2, fontSize = 14.sp)
                        OutlinedButton(onClick = { showAddProject = true }) {
                            Icon(Icons.Outlined.CreateNewFolder, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("添加工作目录")
                        }
                    }
                }
            }

            // Project Groups
            items(groups, key = { "grp_${it.key}" }) { group ->
                val isCollapsed = group.key in collapsedGroups && query.isBlank()
                val isExpanded = group.key in expandedGroups || query.isNotBlank()
                val visibleSessions = if (isCollapsed) emptyList()
                else if (isExpanded) group.sessions
                else group.sessions.take(5)

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(colors.surface)
                        .border(1.dp, colors.line, RoundedCornerShape(14.dp)),
                ) {
                    // Group Header
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                collapsedGroups = if (group.key in collapsedGroups) collapsedGroups - group.key else collapsedGroups + group.key
                            }
                            .padding(start = 12.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            if (isCollapsed) Icons.Outlined.ChevronRight else Icons.Outlined.ExpandMore,
                            contentDescription = null,
                            tint = colors.fg3,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(Modifier.width(4.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                projectName(group.cwd),
                                color = colors.fg,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 14.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                displayCwd(group.cwd),
                                color = colors.fg3,
                                fontSize = 11.sp,
                                fontFamily = FontFamily.Monospace,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        IconButton(
                            onClick = { vm.startDraftSession(group.cwd, useWorktree = true) },
                            modifier = Modifier.size(34.dp),
                        ) {
                            Icon(Icons.Outlined.AccountTree, contentDescription = "Worktree 新会话", tint = colors.fg2, modifier = Modifier.size(17.dp))
                        }
                        IconButton(
                            onClick = { vm.startDraftSession(group.cwd) },
                            modifier = Modifier.size(34.dp),
                        ) {
                            Icon(Icons.Outlined.Add, contentDescription = "新会话", tint = colors.accent, modifier = Modifier.size(19.dp))
                        }
                        if (group.pinned && group.sessions.isEmpty()) {
                            IconButton(
                                onClick = { vm.removeProject(group.cwd) },
                                modifier = Modifier.size(34.dp),
                            ) {
                                Icon(Icons.Outlined.Close, contentDescription = "移除项目", tint = colors.fg3, modifier = Modifier.size(16.dp))
                            }
                        }
                    }

                    // Session Rows
                    visibleSessions.forEach { sess ->
                        HorizontalDivider(color = colors.line.copy(alpha = 0.6f), thickness = 0.5.dp)
                        val fl = sess.file.lowercase()
                        val isCur = state.current?.file?.equals(sess.file, true) == true
                        val waiting = fl in waitFiles
                        val isDone = fl in state.doneFiles
                        SessionRowItem(
                            session = sess,
                            isCurrent = isCur,
                            waiting = waiting,
                            isDone = isDone,
                            showBackend = state.backends.size > 1 || (sess.backend != null && sess.backend != "pi"),
                            onClick = { vm.openSession(sess) },
                            onMore = { menuTarget = sess },
                        )
                    }

                    if (!isCollapsed && !isExpanded && group.sessions.size > 5) {
                        HorizontalDivider(color = colors.line.copy(alpha = 0.6f), thickness = 0.5.dp)
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { expandedGroups = expandedGroups + group.key }
                                .padding(vertical = 9.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text("展开更多 · ${group.sessions.size - 5}", color = colors.accent, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                        }
                    }
                }
            }

            // Archived Section
            if (archivedList.isNotEmpty()) {
                item(key = "archived_toggle") {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(colors.surface)
                            .border(1.dp, colors.line, RoundedCornerShape(14.dp)),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { showArchived = !showArchived }
                                .padding(horizontal = 14.dp, vertical = 11.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Outlined.Inventory2, contentDescription = null, tint = colors.fg3, modifier = Modifier.size(17.dp))
                            Spacer(Modifier.width(8.dp))
                            Text("已归档 (${archivedList.size})", color = colors.fg2, fontSize = 13.5.sp, modifier = Modifier.weight(1f))
                            Icon(
                                if (showArchived) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                                contentDescription = null,
                                tint = colors.fg3,
                            )
                        }
                        if (showArchived) {
                            archivedList.forEach { sess ->
                                HorizontalDivider(color = colors.line.copy(alpha = 0.6f), thickness = 0.5.dp)
                                SessionRowItem(
                                    session = sess,
                                    isCurrent = state.current?.file?.equals(sess.file, true) == true,
                                    waiting = false,
                                    isDone = false,
                                    showBackend = state.backends.size > 1 || (sess.backend != null && sess.backend != "pi"),
                                    onClick = { vm.openSession(sess) },
                                    onMore = { menuTarget = sess },
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    // Session Action Bottom Sheet
    menuTarget?.let { target ->
        val isArch = target.file.lowercase() in state.archived
        ModalBottomSheet(
            onDismissRequest = { menuTarget = null },
            containerColor = colors.surface,
        ) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).navigationBarsPadding()) {
                Text(
                    target.title.ifBlank { target.id.take(8) },
                    color = colors.fg,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 15.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(bottom = 12.dp),
                )
                ListItem(
                    headlineContent = { Text("重命名会话") },
                    leadingContent = { Icon(Icons.Outlined.DriveFileRenameOutline, contentDescription = null) },
                    modifier = Modifier.clickable {
                        menuTarget = null
                        renameTarget = target
                    },
                )
                ListItem(
                    headlineContent = { Text(if (isArch) "取消归档" else "归档会话") },
                    leadingContent = { Icon(if (isArch) Icons.Outlined.Unarchive else Icons.Outlined.Archive, contentDescription = null) },
                    modifier = Modifier.clickable {
                        menuTarget = null
                        vm.toggleArchive(target)
                    },
                )
                Spacer(Modifier.height(12.dp))
            }
        }
    }

    // Rename Dialog
    renameTarget?.let { target ->
        var text by remember(target.file) { mutableStateOf(target.title) }
        AlertDialog(
            onDismissRequest = { renameTarget = null },
            title = { Text("重命名会话") },
            text = {
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it.take(120) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    vm.renameSession(target, text)
                    renameTarget = null
                }) { Text("保存") }
            },
            dismissButton = {
                TextButton(onClick = { renameTarget = null }) { Text("取消") }
            },
        )
    }

    // Add Project Dialog with Remote Server Directory Browser
    if (showAddProject) {
        AddProjectDialog(
            vm = vm,
            onDismiss = { showAddProject = false },
        )
    }
}

@Composable
private fun SessionRowItem(
    session: SessionSummary,
    isCurrent: Boolean,
    waiting: Boolean,
    isDone: Boolean,
    showBackend: Boolean,
    onClick: () -> Unit,
    onMore: () -> Unit,
) {
    val colors = LocalFriesColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(if (isCurrent) colors.accent.copy(alpha = 0.1f) else colors.surface)
            .clickable(onClick = onClick)
            .padding(start = 14.dp, end = 4.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // Status dot
        val dotColor = when {
            waiting -> colors.warn
            session.running -> colors.ok
            isDone -> colors.accent
            else -> colors.lineStrong
        }
        Box(
            modifier = Modifier
                .size(if (waiting || session.running || isDone) 9.dp else 6.dp)
                .clip(CircleShape)
                .background(dotColor),
        )
        Spacer(Modifier.width(10.dp))
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    session.title.ifBlank { session.id.take(8) },
                    color = colors.fg,
                    fontSize = 13.5.sp,
                    fontWeight = if (isCurrent) FontWeight.SemiBold else FontWeight.Normal,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (showBackend) {
                    val bColor = backendBadgeColor(session.backend, colors.isDark)
                    Text(
                        backendShortLabel(session.backend),
                        color = bColor,
                        fontSize = 9.5.sp,
                        fontFamily = FontFamily.Monospace,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier
                            .clip(RoundedCornerShape(4.dp))
                            .background(bColor.copy(alpha = 0.14f))
                            .padding(horizontal = 4.dp, vertical = 1.dp),
                    )
                }
            }
            Text(
                buildString {
                    append(relTime(session.mtimeMs))
                    if (waiting) append(" · 待你确认")
                    else if (session.running) append(" · 运行中")
                    else if (isDone) append(" · 已完成")
                },
                color = if (waiting) colors.warn else if (session.running) colors.ok else colors.fg3,
                fontSize = 11.sp,
            )
        }
        IconButton(onClick = onMore, modifier = Modifier.size(34.dp)) {
            Icon(Icons.Outlined.MoreVert, contentDescription = "更多", tint = colors.fg3, modifier = Modifier.size(18.dp))
        }
    }
}

@Composable
private fun AttentionInboxCard(
    state: FriesUiState,
    unreadDone: List<SessionSummary>,
    attentionTeams: List<TeamSummary>,
    vm: FriesViewModel,
) {
    val colors = LocalFriesColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(colors.warn.copy(alpha = 0.08f))
            .border(1.dp, colors.warn.copy(alpha = 0.35f), RoundedCornerShape(14.dp))
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.NotificationsActive, contentDescription = null, tint = colors.warn, modifier = Modifier.size(17.dp))
            Spacer(Modifier.width(6.dp))
            Text(
                "待处理 (${state.uiReqs.size + state.pairReqs.size + attentionTeams.size + unreadDone.size})",
                color = colors.warn,
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.weight(1f),
            )
            if (unreadDone.isNotEmpty()) {
                Text(
                    "全部已读",
                    color = colors.fg2,
                    fontSize = 11.5.sp,
                    modifier = Modifier.clickable { vm.clearAllDone() }.padding(horizontal = 6.dp, vertical = 2.dp),
                )
            }
        }

        // 1. UI Approval Requests
        state.uiReqs.forEach { req ->
            val owner = state.sessions.firstOrNull { it.file.equals(req.src, true) }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.surface)
                    .clickable { owner?.let { vm.openSession(it) } }
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(stripAnsi(req.title ?: "需要确认"), color = colors.fg, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                if (owner != null) Text(owner.title, color = colors.fg3, fontSize = 11.sp, maxLines = 1)
                if (!req.message.isNullOrBlank()) {
                    Text(stripAnsi(req.message), color = colors.fg2, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (req.method == "confirm") {
                        FilledTonalButton(
                            onClick = { vm.answerUiReq(req, mapOf("confirmed" to JsonPrimitive(true))) },
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                            modifier = Modifier.height(32.dp),
                        ) { Text("批准", fontSize = 12.sp) }
                    } else if (req.method == "select") {
                        req.options.orEmpty().take(2).forEach { opt ->
                            FilledTonalButton(
                                onClick = { vm.answerUiReq(req, mapOf("value" to JsonPrimitive(opt))) },
                                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                modifier = Modifier.height(32.dp),
                            ) { Text(stripAnsi(opt), fontSize = 11.5.sp, maxLines = 1) }
                        }
                    }
                    OutlinedButton(
                        onClick = { vm.answerUiReq(req, mapOf("cancelled" to JsonPrimitive(true))) },
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        modifier = Modifier.height(32.dp),
                    ) { Text("取消", fontSize = 12.sp, color = colors.err) }
                }
            }
        }

        // 2. Incoming Pair Requests
        state.pairReqs.forEach { pr ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.surface)
                    .padding(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("新设备配对：${pr.name}", color = colors.fg, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    Text(pr.ip, color = colors.fg3, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                }
                TextButton(onClick = { vm.approveIncomingPair(pr, false) }) { Text("拒绝", color = colors.err, fontSize = 12.sp) }
                FilledTonalButton(
                    onClick = { vm.approveIncomingPair(pr, true) },
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    modifier = Modifier.height(32.dp),
                ) { Text("批准", fontSize = 12.sp) }
            }
        }

        // 3. Attention Teams
        attentionTeams.forEach { t ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.surface)
                    .clickable { vm.openTeam(t.id) }
                    .padding(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Outlined.Groups, contentDescription = null, tint = colors.accent, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(t.name, color = colors.fg, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                    Text(
                        if (t.state == "review_pending") "等待审批启动" else "运行出错",
                        color = if (t.state == "failed") colors.err else colors.warn,
                        fontSize = 11.sp,
                    )
                }
                Icon(Icons.Outlined.ChevronRight, contentDescription = null, tint = colors.fg3)
            }
        }

        // 4. Unread Done Sessions
        unreadDone.take(5).forEach { s ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.surface)
                    .clickable { vm.openSession(s) }
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(colors.accent))
                Spacer(Modifier.width(8.dp))
                Text(
                    "已完成：${s.title}",
                    color = colors.fg,
                    fontSize = 12.5.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                IconButton(onClick = { vm.dismissDone(s.file) }, modifier = Modifier.size(26.dp)) {
                    Icon(Icons.Outlined.Close, contentDescription = "忽略", tint = colors.fg3, modifier = Modifier.size(14.dp))
                }
            }
        }
    }
}

@Composable
private fun AddProjectDialog(
    vm: FriesViewModel,
    onDismiss: () -> Unit,
) {
    val colors = LocalFriesColors.current
    val scope = rememberCoroutineScope()
    var pathInput by remember { mutableStateOf("") }
    var autoCreate by remember { mutableStateOf(false) }
    var dirResult by remember { mutableStateOf<ProjectDirsResult?>(null) }
    var loadingDirs by remember { mutableStateOf(false) }

    fun browse(p: String?) {
        scope.launch {
            loadingDirs = true
            runCatching { vm.api.listProjectDirs(p) }
                .onSuccess {
                    dirResult = it
                    if (it.path.isNotBlank()) pathInput = it.path
                }
            loadingDirs = false
        }
    }

    LaunchedEffect(Unit) { browse(null) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("添加项目目录") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = pathInput,
                    onValueChange = { pathInput = it },
                    label = { Text("主机绝对路径") },
                    singleLine = true,
                    textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace, fontSize = 12.5.sp),
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = autoCreate, onCheckedChange = { autoCreate = it })
                    Text("若目录不存在则自动创建", fontSize = 12.5.sp, color = colors.fg2)
                }
                HorizontalDivider(color = colors.line)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween, modifier = Modifier.fillMaxWidth()) {
                    Text("浏览主机目录", color = colors.fg3, fontSize = 11.5.sp)
                    if (dirResult?.parent != null) {
                        Text(
                            "↑ 上一级",
                            color = colors.accent,
                            fontSize = 12.sp,
                            modifier = Modifier.clickable { browse(dirResult?.parent) },
                        )
                    }
                }
                if (loadingDirs) {
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                }
                LazyColumn(modifier = Modifier.heightIn(max = 200.dp)) {
                    items(dirResult?.dirs.orEmpty()) { d ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { browse(d.path) }
                                .padding(vertical = 7.dp, horizontal = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Outlined.Folder, contentDescription = null, tint = colors.accent, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(d.name, color = colors.fg, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = { vm.addProject(pathInput, autoCreate, onDone = onDismiss) },
                enabled = pathInput.isNotBlank(),
            ) { Text("添加") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("取消") }
        },
    )
}
