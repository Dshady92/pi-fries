package com.fries.pidesk.ui.screens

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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.fries.pidesk.data.*
import com.fries.pidesk.ui.components.MarkdownView
import com.fries.pidesk.ui.components.UiDialogsDeck
import com.fries.pidesk.ui.theme.LocalFriesColors
import com.fries.pidesk.vm.FriesUiState
import com.fries.pidesk.vm.FriesViewModel
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Composable
fun TeamsScreen(
    state: FriesUiState,
    vm: FriesViewModel,
) {
    val active = state.activeTeam
    if (active != null) {
        TeamDetailScreen(team = active, state = state, vm = vm)
    } else {
        TeamListScreen(state = state, vm = vm)
    }
}

@Composable
private fun TeamListScreen(state: FriesUiState, vm: FriesViewModel) {
    val colors = LocalFriesColors.current
    var showCreate by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) { vm.loadTeams() }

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
                Text("Agent Teams", color = colors.fg, fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                IconButton(onClick = { vm.loadTeams() }) {
                    if (state.loadingTeams) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                    } else {
                        Icon(Icons.Outlined.Refresh, contentDescription = "刷新", tint = colors.fg2)
                    }
                }
            }
        },
        floatingActionButton = {
            FloatingActionButton(
                onClick = { showCreate = true },
                containerColor = colors.accent,
                contentColor = colors.onAccent,
                shape = RoundedCornerShape(16.dp),
            ) {
                Icon(Icons.Outlined.GroupAdd, contentDescription = "创建团队")
            }
        },
    ) { pad ->
        if (state.teams.isEmpty() && !state.loadingTeams) {
            Column(
                modifier = Modifier.fillMaxSize().padding(pad).padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Icon(Icons.Outlined.Groups, contentDescription = null, tint = colors.fg3, modifier = Modifier.size(44.dp))
                Spacer(Modifier.height(10.dp))
                Text("暂无多 Agent 团队", color = colors.fg, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(6.dp))
                Text("可创建并行协作团队，统一调度多引擎成员与任务板", color = colors.fg3, fontSize = 13.sp)
                Spacer(Modifier.height(16.dp))
                Button(onClick = { showCreate = true }) { Text("创建团队") }
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize().padding(pad),
                contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = 6.dp, bottom = 92.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items(state.teams, key = { it.id }) { t ->
                    val stateColor = teamStateColor(t.state, colors.ok, colors.warn, colors.err, colors.accent, colors.fg3)
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(colors.surface)
                            .border(1.dp, colors.line, RoundedCornerShape(14.dp))
                            .clickable { vm.openTeam(t.id) }
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(t.name, color = colors.fg, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                            Text(
                                teamStateLabel(t.state),
                                color = stateColor,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(stateColor.copy(alpha = 0.14f))
                                    .padding(horizontal = 8.dp, vertical = 2.dp),
                            )
                        }
                        if (t.goal.isNotBlank()) {
                            Text(t.goal, color = colors.fg2, fontSize = 12.5.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("${t.memberCount} 成员", color = colors.fg3, fontSize = 11.5.sp)
                            if (t.runningCount > 0) Text("${t.runningCount} 运行中", color = colors.ok, fontSize = 11.5.sp)
                            if (t.taskTotal > 0) Text("任务 ${t.taskDone}/${t.taskTotal}", color = colors.accent, fontSize = 11.5.sp)
                            Spacer(Modifier.weight(1f))
                            Text(projectName(t.cwd), color = colors.fg3, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                        }
                    }
                }
            }
        }
    }

    if (showCreate) {
        CreateTeamDialog(state = state, vm = vm, onDismiss = { showCreate = false })
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TeamDetailScreen(
    team: TeamSnapshot,
    state: FriesUiState,
    vm: FriesViewModel,
) {
    val colors = LocalFriesColors.current
    var tabIdx by remember { mutableStateOf(0) }
    var msgTarget by remember { mutableStateOf("all") }
    var msgText by remember { mutableStateOf("") }
    var newTaskSubject by remember { mutableStateOf("") }
    var confirmDelete by remember { mutableStateOf(false) }

    val teamMemberFiles = remember(team.members) {
        team.members.mapNotNull { it.sessionFile?.lowercase() }.toSet()
    }
    val teamUiReqs = remember(state.uiReqs, teamMemberFiles) {
        state.uiReqs.filter { it.file in teamMemberFiles }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.bg)
            .imePadding(),
    ) {
        // Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.surface)
                .statusBarsPadding()
                .padding(horizontal = 6.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = { vm.closeTeamDetail() }) {
                Icon(Icons.Outlined.ArrowBackIosNew, contentDescription = "返回", tint = colors.fg2, modifier = Modifier.size(18.dp))
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(team.name, color = colors.fg, fontSize = 15.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text("${projectName(team.cwd)} · ${teamStateLabel(team.state)}", color = colors.fg3, fontSize = 11.5.sp)
            }
            IconButton(onClick = { vm.openTeam(team.id) }) {
                Icon(Icons.Outlined.Refresh, contentDescription = "刷新", tint = colors.fg2)
            }
            IconButton(onClick = { confirmDelete = true }) {
                Icon(Icons.Outlined.DeleteOutline, contentDescription = "删除", tint = colors.err)
            }
        }

        // Control Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.surface)
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (team.state == "draft" || team.state == "review_pending") {
                Button(
                    onClick = { vm.launchTeam(team.id) },
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                    modifier = Modifier.height(32.dp),
                ) { Text("批准并启动", fontSize = 12.sp) }
            }
            if (team.runningCount > 0) {
                FilledTonalButton(
                    onClick = { vm.pauseTeam(team.id) },
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                    modifier = Modifier.height(32.dp),
                ) { Text("全部暂停", fontSize = 12.sp) }
            }
            if (team.state == "paused" || team.members.any { it.status in setOf("paused", "stopped", "failed", "pending") }) {
                OutlinedButton(
                    onClick = { vm.resumeTeam(team.id) },
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                    modifier = Modifier.height(32.dp),
                ) { Text("恢复 / 重试", fontSize = 12.sp) }
            }
            // Permission mode chips
            listOf("bypass", "auto", "default", "plan").forEach { pm ->
                FilterChip(
                    selected = team.permissionMode == pm,
                    onClick = { vm.updateTeamPermission(team.id, pm) },
                    label = { Text(pm, fontSize = 11.sp, fontFamily = FontFamily.Monospace) },
                    modifier = Modifier.height(28.dp),
                )
            }
        }

        // Inline Team UI Approvals
        UiDialogsDeck(reqs = teamUiReqs, onAnswer = { r, p -> vm.answerUiReq(r, p) })

        // 3 Mobile Tabs
        TabRow(selectedTabIndex = tabIdx, containerColor = colors.bg, contentColor = colors.accent) {
            Tab(selected = tabIdx == 0, onClick = { tabIdx = 0 }, text = { Text("成员(${team.members.size})", fontSize = 12.5.sp) })
            Tab(selected = tabIdx == 1, onClick = { tabIdx = 1 }, text = { Text("任务(${team.taskDone}/${team.taskTotal})", fontSize = 12.5.sp) })
            Tab(selected = tabIdx == 2, onClick = { tabIdx = 2 }, text = { Text("消息(${team.messages.size})", fontSize = 12.5.sp) })
        }

        when (tabIdx) {
            0 -> {
                LazyColumn(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (team.goal.isNotBlank()) {
                        item {
                            Text(
                                team.goal,
                                color = colors.fg2,
                                fontSize = 13.sp,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(colors.surface)
                                    .padding(10.dp),
                            )
                        }
                    }
                    items(team.members, key = { it.id }) { m ->
                        val stColor = teamStateColor(m.status, colors.ok, colors.warn, colors.err, colors.accent, colors.fg3)
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(colors.surface)
                                .border(1.dp, colors.line, RoundedCornerShape(12.dp))
                                .padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Box(modifier = Modifier.size(9.dp).clip(CircleShape).background(stColor))
                                Text(m.name, color = colors.fg, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, modifier = Modifier.weight(1f))
                                Text(backendShortLabel(m.backend), color = colors.accent, fontSize = 10.5.sp, fontFamily = FontFamily.Monospace)
                                Text(m.status, color = stColor, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                            }
                            if (m.role.isNotBlank()) Text(m.role, color = colors.fg3, fontSize = 12.sp)
                            if (!m.worktreeBranch.isNullOrBlank()) {
                                Text("分支：${m.worktreeBranch}", color = colors.accent, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                            }
                            if (!m.error.isNullOrBlank()) {
                                Text(m.error, color = colors.err, fontSize = 11.5.sp, maxLines = 3)
                            } else if (!m.lastSummary.isNullOrBlank()) {
                                Text(m.lastSummary, color = colors.fg2, fontSize = 12.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(
                                    onClick = { vm.inspectTeamMember(team.id, m) },
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp),
                                    modifier = Modifier.height(30.dp),
                                ) { Text("查看记录", fontSize = 11.5.sp) }
                                if (m.status in setOf("pending", "stopped", "paused", "failed")) {
                                    FilledTonalButton(
                                        onClick = { vm.resumeTeam(team.id, memberId = m.id) },
                                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp),
                                        modifier = Modifier.height(30.dp),
                                    ) { Text("启动/重试", fontSize = 11.5.sp) }
                                }
                                if (!m.sessionFile.isNullOrBlank()) {
                                    TextButton(
                                        onClick = {
                                            val sess = state.sessions.firstOrNull { it.file.equals(m.sessionFile, true) }
                                                ?: SessionSummary(id = m.id, file = m.sessionFile, cwd = m.cwd ?: team.cwd, title = "${team.name} · ${m.name}", backend = m.backend)
                                            vm.openSession(sess)
                                        },
                                        modifier = Modifier.height(30.dp),
                                    ) { Text("主聊天打开", fontSize = 11.5.sp) }
                                }
                            }
                        }
                    }
                }
            }
            1 -> {
                Column(modifier = Modifier.weight(1f).fillMaxWidth()) {
                    LazyColumn(
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                        contentPadding = PaddingValues(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        items(team.tasks, key = { it.id }) { task ->
                            val isDone = task.status == "completed"
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(colors.surface)
                                    .border(1.dp, colors.line, RoundedCornerShape(10.dp))
                                    .clickable {
                                        vm.upsertTeamTask(team.id, taskId = task.id, status = if (isDone) "pending" else "completed")
                                    }
                                    .padding(10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Icon(
                                    if (isDone) Icons.Outlined.CheckCircle else Icons.Outlined.RadioButtonUnchecked,
                                    contentDescription = null,
                                    tint = if (isDone) colors.ok else colors.fg3,
                                    modifier = Modifier.size(18.dp),
                                )
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        task.subject,
                                        color = if (isDone) colors.fg3 else colors.fg,
                                        fontSize = 13.5.sp,
                                        textDecoration = if (isDone) TextDecoration.LineThrough else null,
                                    )
                                    if (!task.result.isNullOrBlank()) {
                                        Text(task.result, color = colors.fg2, fontSize = 11.5.sp, maxLines = 2)
                                    }
                                }
                                if (!task.ownerId.isNullOrBlank()) {
                                    val ownerName = team.members.firstOrNull { it.id == task.ownerId }?.name ?: task.ownerId
                                    Text(ownerName, color = colors.accent, fontSize = 11.sp)
                                }
                            }
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth().background(colors.surface).padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedTextField(
                            value = newTaskSubject,
                            onValueChange = { newTaskSubject = it },
                            placeholder = { Text("添加新任务…", fontSize = 13.sp) },
                            singleLine = true,
                            modifier = Modifier.weight(1f),
                        )
                        Button(
                            onClick = {
                                val s = newTaskSubject.trim()
                                if (s.isNotEmpty()) {
                                    newTaskSubject = ""
                                    vm.upsertTeamTask(team.id, subject = s)
                                }
                            },
                            enabled = newTaskSubject.isNotBlank(),
                        ) { Text("添加") }
                    }
                }
            }
            2 -> {
                Column(modifier = Modifier.weight(1f).fillMaxWidth()) {
                    LazyColumn(
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                        contentPadding = PaddingValues(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        items(team.messages, key = { it.id }) { m ->
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(colors.surface)
                                    .border(1.dp, colors.line, RoundedCornerShape(10.dp))
                                    .padding(10.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text("${m.from} → ${m.to}", color = colors.accent, fontSize = 11.5.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold)
                                MarkdownView(m.text, onCopyCode = { vm.toast(it, "info") })
                            }
                        }
                    }
                    // Target selector + composer
                    Row(
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 10.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        FilterChip(selected = msgTarget == "all", onClick = { msgTarget = "all" }, label = { Text("@all", fontSize = 11.5.sp) })
                        team.members.forEach { m ->
                            FilterChip(selected = msgTarget == m.id, onClick = { msgTarget = m.id }, label = { Text("@${m.name}", fontSize = 11.5.sp) })
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth().background(colors.surface).padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedTextField(
                            value = msgText,
                            onValueChange = { msgText = it },
                            placeholder = { Text("发送指令给团队成员…", fontSize = 13.sp) },
                            maxLines = 3,
                            modifier = Modifier.weight(1f),
                        )
                        FilledIconButton(
                            onClick = {
                                val t = msgText
                                msgText = ""
                                vm.sendTeamMessage(team.id, msgTarget, t)
                            },
                            enabled = msgText.isNotBlank(),
                            colors = IconButtonDefaults.filledIconButtonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) { Icon(Icons.Outlined.Send, contentDescription = "发送") }
                    }
                }
            }
        }
    }

    // Member Transcript Inspector Sheet
    state.memberTranscript?.let { (member, msgs) ->
        ModalBottomSheet(
            onDismissRequest = { vm.closeMemberTranscript() },
            containerColor = colors.bg,
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        ) {
            Column(modifier = Modifier.fillMaxWidth().fillMaxHeight(0.82f).navigationBarsPadding().padding(14.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("${member.name} · 执行记录", color = colors.fg, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, modifier = Modifier.weight(1f))
                    if (state.memberTranscriptRunning) {
                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.ok)
                    }
                }
                Spacer(Modifier.height(10.dp))
                LazyColumn(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    items(msgs.size) { idx ->
                        val m = msgs[idx]
                        val txt = m.plainText()
                        if (txt.isNotBlank()) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(if (m.role == "user") colors.userBg else colors.surface)
                                    .padding(10.dp),
                            ) {
                                Text(m.role, color = colors.fg3, fontSize = 10.sp, fontFamily = FontFamily.Monospace)
                                MarkdownView(txt, onCopyCode = { vm.toast(it, "info") })
                            }
                        }
                    }
                }
            }
        }
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("删除团队？") },
            text = { Text("确定要删除「${team.name}」吗？") },
            confirmButton = {
                TextButton(onClick = { confirmDelete = false; vm.deleteTeam(team.id) }) { Text("删除", color = colors.err) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text("取消") } },
        )
    }
}

@Composable
private fun CreateTeamDialog(state: FriesUiState, vm: FriesViewModel, onDismiss: () -> Unit) {
    val defaultCwd = state.current?.cwd ?: state.projects.firstOrNull() ?: "."
    var name by remember { mutableStateOf("全栈协作团队") }
    var cwd by remember { mutableStateOf(defaultCwd) }
    var goal by remember { mutableStateOf("") }
    var permMode by remember { mutableStateOf("auto") }
    var isolateWorktrees by remember { mutableStateOf(true) }
    var autoLaunch by remember { mutableStateOf(true) }
    var preset by remember { mutableStateOf(0) } // 0: Fullstack, 1: Dual Review, 2: Parallel Research

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("创建 Agent Team") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
                    listOf("全栈协作", "双模型审查", "并行调研").forEachIndexed { idx, label ->
                        FilterChip(
                            selected = preset == idx,
                            onClick = {
                                preset = idx
                                name = label
                            },
                            label = { Text(label, fontSize = 11.5.sp) },
                        )
                    }
                }
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("团队名称") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = cwd, onValueChange = { cwd = it }, label = { Text("工作目录") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = goal, onValueChange = { goal = it }, label = { Text("团队目标") }, minLines = 2, maxLines = 4, modifier = Modifier.fillMaxWidth())
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = isolateWorktrees, onCheckedChange = { isolateWorktrees = it })
                    Text("全员 Worktree 隔离", fontSize = 13.sp)
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = autoLaunch, onCheckedChange = { autoLaunch = it })
                    Text("创建后立即启动", fontSize = 13.sp)
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    val members = when (preset) {
                        1 -> listOf(
                            buildJsonObject { put("name", "reviewer-a"); put("role", "代码审查"); put("backend", "pi"); put("prompt", goal) },
                            buildJsonObject { put("name", "reviewer-b"); put("role", "安全与性能审查"); put("backend", "pi"); put("prompt", goal) },
                        )
                        2 -> listOf(
                            buildJsonObject { put("name", "researcher-1"); put("role", "方案调研 A"); put("backend", "pi"); put("prompt", goal) },
                            buildJsonObject { put("name", "researcher-2"); put("role", "方案调研 B"); put("backend", "pi"); put("prompt", goal) },
                        )
                        else -> listOf(
                            buildJsonObject { put("name", "architect"); put("role", "后端与架构"); put("backend", "pi"); put("prompt", goal) },
                            buildJsonObject { put("name", "frontend"); put("role", "前端与交互"); put("backend", "pi"); put("prompt", goal) },
                        )
                    }
                    val body = buildJsonObject {
                        put("name", name.trim())
                        put("cwd", cwd.trim())
                        put("goal", goal.trim())
                        put("permissionMode", permMode)
                        put("isolateWorktrees", isolateWorktrees)
                        put("autoLaunch", autoLaunch)
                        put("members", JsonArray(members))
                    }
                    vm.createTeam(body, onDone = onDismiss)
                },
                enabled = name.isNotBlank() && cwd.isNotBlank(),
            ) { Text("创建") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

private fun teamStateLabel(s: String): String = when (s) {
    "running" -> "运行中"
    "review_pending" -> "待审批"
    "draft" -> "草稿"
    "paused" -> "已暂停"
    "completed" -> "已完成"
    "failed" -> "失败"
    else -> "空闲"
}

private fun teamStateColor(s: String, ok: Color, warn: Color, err: Color, accent: Color, muted: Color): Color = when (s) {
    "running" -> ok
    "review_pending", "paused" -> warn
    "failed" -> err
    "completed" -> accent
    else -> muted
}
