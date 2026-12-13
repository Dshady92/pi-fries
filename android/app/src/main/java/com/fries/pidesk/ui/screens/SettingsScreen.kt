package com.fries.pidesk.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.fries.pidesk.ui.theme.AccentSwatches
import com.fries.pidesk.ui.theme.LocalFriesColors
import com.fries.pidesk.ui.theme.ThemePresets
import com.fries.pidesk.vm.FriesUiState
import com.fries.pidesk.vm.FriesViewModel
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

@Composable
fun SettingsScreen(
    state: FriesUiState,
    vm: FriesViewModel,
) {
    val colors = LocalFriesColors.current
    var section by remember { mutableStateOf(0) } // 0:外观 1:设备 2:后端 3:MCP 4:模型

    LaunchedEffect(section) {
        when (section) {
            1 -> vm.loadDevices()
            2 -> vm.loadBackendsConfig()
            3 -> vm.loadMcpConfig()
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.bg),
    ) {
        // Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.bg)
                .statusBarsPadding()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("设置", color = colors.fg, fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            TextButton(onClick = { vm.disconnectToLogin() }) {
                Icon(Icons.Outlined.SwapHoriz, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text("切换主机", fontSize = 12.5.sp)
            }
        }

        // Scrollable Section Chips
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 14.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            listOf("外观与交互", "已配对设备", "后端引擎", "MCP 服务", "模型管理").forEachIndexed { idx, label ->
                FilterChip(
                    selected = section == idx,
                    onClick = { section = idx },
                    label = { Text(label, fontSize = 12.5.sp) },
                )
            }
        }

        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            when (section) {
                0 -> AppearanceSection(state = state, vm = vm)
                1 -> DevicesSection(state = state, vm = vm)
                2 -> BackendsSection(state = state, vm = vm)
                3 -> McpSection(state = state, vm = vm)
                4 -> ModelsSection(state = state, vm = vm)
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun AppearanceSection(state: FriesUiState, vm: FriesViewModel) {
    val colors = LocalFriesColors.current
    val prefs = state.prefs

    // Active Connection Info
    SettingsCard("当前主机") {
        Text(state.activeProfile?.name ?: "-", color = colors.fg, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
        Text(state.activeProfile?.baseUrl ?: "-", color = colors.fg3, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
        Text(
            if (state.wsConnected) "● WebSocket 实时通道已连接" else "● WebSocket 重连中…",
            color = if (state.wsConnected) colors.ok else colors.warn,
            fontSize = 12.sp,
        )
    }

    // Theme Presets
    SettingsCard("主题风格") {
        Row(
            modifier = Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FilterChip(
                selected = prefs.themeId == "system",
                onClick = { vm.updatePrefs { it.copy(themeId = "system") } },
                label = { Text("跟随系统", fontSize = 12.sp) },
            )
            ThemePresets.forEach { preset ->
                FilterChip(
                    selected = prefs.themeId == preset.id,
                    onClick = { vm.updatePrefs { it.copy(themeId = preset.id) } },
                    label = { Text(preset.label, fontSize = 12.sp) },
                )
            }
        }

        Spacer(Modifier.height(6.dp))
        Text("强调色", color = colors.fg2, fontSize = 12.5.sp)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
            AccentSwatches.forEach { (hex, label) ->
                val selected = prefs.accentHex == hex
                val swatchColor = if (hex.isBlank()) colors.accent else Color(0xFF000000L or hex.substring(1).toLong(16))
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.clickable { vm.updatePrefs { it.copy(accentHex = hex) } },
                ) {
                    Box(
                        modifier = Modifier
                            .size(28.dp)
                            .clip(CircleShape)
                            .background(swatchColor)
                            .border(if (selected) 2.5.dp else 1.dp, if (selected) colors.fg else colors.line, CircleShape),
                    )
                    Text(label, color = colors.fg3, fontSize = 10.sp)
                }
            }
        }
    }

    // Typography & Interaction
    SettingsCard("排版与提醒") {
        Text("正文字号：${prefs.bodyFontSize.toInt()}sp", color = colors.fg2, fontSize = 12.5.sp)
        Slider(
            value = prefs.bodyFontSize,
            onValueChange = { vm.updatePrefs { p -> p.copy(bodyFontSize = it) } },
            valueRange = 12f..18f,
            steps = 5,
        )
        Text("代码字号：${prefs.codeFontSize.toInt()}sp", color = colors.fg2, fontSize = 12.5.sp)
        Slider(
            value = prefs.codeFontSize,
            onValueChange = { vm.updatePrefs { p -> p.copy(codeFontSize = it) } },
            valueRange = 11f..16f,
            steps = 4,
        )
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            Text("紧凑消息间距", color = colors.fg, fontSize = 13.5.sp, modifier = Modifier.weight(1f))
            Switch(
                checked = prefs.compactDensity,
                onCheckedChange = { vm.updatePrefs { p -> p.copy(compactDensity = it) } },
            )
        }
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            Text("待审批 / 完成时震动提醒", color = colors.fg, fontSize = 13.5.sp, modifier = Modifier.weight(1f))
            Switch(
                checked = prefs.vibrateOnAttention,
                onCheckedChange = { vm.updatePrefs { p -> p.copy(vibrateOnAttention = it) } },
            )
        }
    }
}

@Composable
private fun DevicesSection(state: FriesUiState, vm: FriesViewModel) {
    val colors = LocalFriesColors.current
    val dev = state.devicesRes

    SettingsCard("配对新设备") {
        if (dev?.pairCode != null) {
            Text(
                dev.pairCode.code,
                color = colors.accent,
                fontSize = 28.sp,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.Bold,
                letterSpacing = 6.sp,
            )
            Text("5 分钟内有效", color = colors.fg3, fontSize = 11.5.sp)
        }
        Button(onClick = { vm.generatePairCode() }) {
            Text("生成一次性 6 位配对码")
        }
    }

    if (!dev?.pending.isNullOrEmpty()) {
        SettingsCard("待审批请求") {
            dev!!.pending.forEach { pr ->
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(pr.name, color = colors.fg, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
                        Text(pr.ip, color = colors.fg3, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                    }
                    TextButton(onClick = { vm.approveIncomingPair(pr, false) }) { Text("拒绝", color = colors.err) }
                    FilledTonalButton(onClick = { vm.approveIncomingPair(pr, true) }) { Text("批准") }
                }
            }
        }
    }

    SettingsCard("已配对设备 (${dev?.devices?.size ?: 0})") {
        if (dev?.devices.isNullOrEmpty()) {
            Text("暂无已配对设备", color = colors.fg3, fontSize = 12.5.sp)
        }
        dev?.devices.orEmpty().forEach { d ->
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(d.name, color = colors.fg, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
                    Text(d.ip, color = colors.fg3, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                }
                TextButton(onClick = { vm.revokeDevice(d.id) }) { Text("吊销", color = colors.err, fontSize = 12.sp) }
            }
        }
    }
}

@Composable
private fun BackendsSection(state: FriesUiState, vm: FriesViewModel) {
    val colors = LocalFriesColors.current
    val cfg = state.backendsConfig
    var showAdd by remember { mutableStateOf(false) }

    SettingsCard("内置与已探测引擎") {
        state.backends.forEach { b ->
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("${b.name} (${b.shortName})", color = colors.fg, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
                    Text(b.id, color = colors.fg3, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                }
                Text(
                    if (b.available) "可用" else "未安装",
                    color = if (b.available) colors.ok else colors.fg3,
                    fontSize = 11.5.sp,
                )
            }
        }
    }

    SettingsCard("自定义 ACP 引擎 (${cfg?.custom?.size ?: 0})") {
        cfg?.custom.orEmpty().forEachIndexed { idx, obj ->
            val id = obj["id"]?.jsonPrimitive?.contentOrNull ?: "custom_$idx"
            val name = obj["name"]?.jsonPrimitive?.contentOrNull ?: id
            val cmd = obj["command"]?.jsonPrimitive?.contentOrNull.orEmpty()
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(name, color = colors.fg, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
                    Text(cmd, color = colors.fg3, fontSize = 11.sp, fontFamily = FontFamily.Monospace, maxLines = 1)
                }
                IconButton(onClick = {
                    val next = cfg!!.custom.toMutableList().apply { removeAt(idx) }
                    vm.saveBackendsConfig(next)
                }) {
                    Icon(Icons.Outlined.DeleteOutline, contentDescription = "删除", tint = colors.err, modifier = Modifier.size(18.dp))
                }
            }
        }
        OutlinedButton(onClick = { showAdd = true }) { Text("+ 添加自定义 ACP 后端") }
    }

    if (showAdd) {
        var id by remember { mutableStateOf("") }
        var name by remember { mutableStateOf("") }
        var shortName by remember { mutableStateOf("") }
        var command by remember { mutableStateOf("") }
        var argsStr by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showAdd = false },
            title = { Text("添加自定义 ACP 引擎") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = id, onValueChange = { id = it }, label = { Text("ID (如 my-agent)") }, singleLine = true)
                    OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("显示名称") }, singleLine = true)
                    OutlinedTextField(value = shortName, onValueChange = { shortName = it }, label = { Text("短标签 (如 MY)") }, singleLine = true)
                    OutlinedTextField(value = command, onValueChange = { command = it }, label = { Text("可执行命令") }, singleLine = true)
                    OutlinedTextField(value = argsStr, onValueChange = { argsStr = it }, label = { Text("参数（空格分隔）") }, singleLine = true)
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val newObj = buildJsonObject {
                            put("id", id.trim())
                            put("name", name.trim().ifBlank { id.trim() })
                            put("short_name", shortName.trim().ifBlank { id.take(3).uppercase() })
                            put("type", "acp")
                            put("command", command.trim())
                            put("args", JsonArray(argsStr.trim().split(Regex("\\s+")).filter { it.isNotBlank() }.map { JsonPrimitive(it) }))
                        }
                        vm.saveBackendsConfig(cfg?.custom.orEmpty() + newObj)
                        showAdd = false
                    },
                    enabled = id.isNotBlank() && command.isNotBlank(),
                ) { Text("保存") }
            },
            dismissButton = { TextButton(onClick = { showAdd = false }) { Text("取消") } },
        )
    }
}

@Composable
private fun McpSection(state: FriesUiState, vm: FriesViewModel) {
    val colors = LocalFriesColors.current
    val mcp = state.mcpConfig
    var showAdd by remember { mutableStateOf(false) }

    SettingsCard("已启用 MCP 服务 (${mcp?.servers?.size ?: 0})") {
        if (mcp?.servers.isNullOrEmpty()) Text("暂无已启用服务", color = colors.fg3, fontSize = 12.5.sp)
        mcp?.servers.orEmpty().forEach { (key, obj) ->
            val detail = obj["command"]?.jsonPrimitive?.contentOrNull ?: obj["url"]?.jsonPrimitive?.contentOrNull.orEmpty()
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(key, color = colors.fg, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
                    Text(detail, color = colors.fg3, fontSize = 11.sp, fontFamily = FontFamily.Monospace, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Switch(
                    checked = true,
                    onCheckedChange = {
                        val nextActive = mcp!!.servers.toMutableMap().apply { remove(key) }
                        val nextDis = mcp.disabled.toMutableMap().apply { put(key, obj) }
                        vm.saveMcpConfig(nextActive, nextDis)
                    },
                )
            }
        }
        OutlinedButton(onClick = { showAdd = true }) { Text("+ 添加 MCP 服务器") }
    }

    if (!mcp?.disabled.isNullOrEmpty()) {
        SettingsCard("已禁用 MCP 服务 (${mcp!!.disabled.size})") {
            mcp.disabled.forEach { (key, obj) ->
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Text(key, color = colors.fg3, fontSize = 13.5.sp, modifier = Modifier.weight(1f))
                    Switch(
                        checked = false,
                        onCheckedChange = {
                            val nextDis = mcp.disabled.toMutableMap().apply { remove(key) }
                            val nextActive = mcp.servers.toMutableMap().apply { put(key, obj) }
                            vm.saveMcpConfig(nextActive, nextDis)
                        },
                    )
                }
            }
        }
    }

    if (showAdd) {
        var name by remember { mutableStateOf("") }
        var isHttp by remember { mutableStateOf(false) }
        var commandOrUrl by remember { mutableStateOf("") }
        var argsStr by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showAdd = false },
            title = { Text("添加 MCP 服务器") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("服务名称") }, singleLine = true)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(selected = !isHttp, onClick = { isHttp = false }, label = { Text("STDIO") })
                        FilterChip(selected = isHttp, onClick = { isHttp = true }, label = { Text("HTTP / SSE") })
                    }
                    OutlinedTextField(
                        value = commandOrUrl,
                        onValueChange = { commandOrUrl = it },
                        label = { Text(if (isHttp) "URL" else "Command") },
                        singleLine = true,
                    )
                    if (!isHttp) {
                        OutlinedTextField(value = argsStr, onValueChange = { argsStr = it }, label = { Text("Args（空格分隔）") }, singleLine = true)
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val obj = if (isHttp) {
                            buildJsonObject { put("url", commandOrUrl.trim()) }
                        } else {
                            buildJsonObject {
                                put("command", commandOrUrl.trim())
                                put("args", JsonArray(argsStr.trim().split(Regex("\\s+")).filter { it.isNotBlank() }.map { JsonPrimitive(it) }))
                            }
                        }
                        val nextActive = mcp?.servers.orEmpty().toMutableMap().apply { put(name.trim(), obj) }
                        vm.saveMcpConfig(nextActive, mcp?.disabled.orEmpty())
                        showAdd = false
                    },
                    enabled = name.isNotBlank() && commandOrUrl.isNotBlank(),
                ) { Text("添加") }
            },
            dismissButton = { TextButton(onClick = { showAdd = false }) { Text("取消") } },
        )
    }
}

@Composable
private fun ModelsSection(state: FriesUiState, vm: FriesViewModel) {
    val colors = LocalFriesColors.current
    var backendId by remember { mutableStateOf("pi") }
    var search by remember { mutableStateOf("") }
    val hidden = state.prefs.hiddenModels[backendId].orEmpty().toSet()

    SettingsCard("模型可见性管理") {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
            state.backends.forEach { b ->
                FilterChip(
                    selected = backendId == b.id,
                    onClick = {
                        backendId = b.id
                        vm.refreshModelsForBackend(b.id)
                    },
                    label = { Text(b.shortName, fontSize = 11.5.sp) },
                )
            }
            OutlinedButton(
                onClick = { vm.refreshModelsForBackend(backendId) },
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp),
                modifier = Modifier.height(32.dp),
            ) { Text("刷新列表", fontSize = 11.5.sp) }
        }
        OutlinedTextField(
            value = search,
            onValueChange = { search = it },
            placeholder = { Text("筛选模型…") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        val filtered = state.models.filter {
            search.isBlank() || it.id.lowercase().contains(search.lowercase()) || it.provider.lowercase().contains(search.lowercase())
        }
        filtered.take(60).forEach { m ->
            val key = "${m.provider}/${m.id}"
            val visible = key !in hidden
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(m.id, color = colors.fg, fontSize = 12.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(m.provider, color = colors.fg3, fontSize = 10.5.sp, fontFamily = FontFamily.Monospace)
                }
                Switch(
                    checked = visible,
                    onCheckedChange = { show ->
                        val nextSet = if (show) hidden - key else hidden + key
                        vm.updatePrefs { p -> p.copy(hiddenModels = p.hiddenModels + (backendId to nextSet.toList())) }
                    },
                )
            }
        }
    }
}

@Composable
private fun SettingsCard(title: String, content: @Composable ColumnScope.() -> Unit) {
    val colors = LocalFriesColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(colors.surface)
            .border(1.dp, colors.line, RoundedCornerShape(14.dp))
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(title, color = colors.fg, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
        content()
    }
}
