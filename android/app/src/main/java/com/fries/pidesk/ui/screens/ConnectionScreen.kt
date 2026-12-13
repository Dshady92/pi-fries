package com.fries.pidesk.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.fries.pidesk.data.ServerProfile
import com.fries.pidesk.ui.theme.LocalFriesColors
import com.fries.pidesk.vm.FriesUiState
import com.fries.pidesk.vm.FriesViewModel
import java.util.UUID

@Composable
fun ConnectionScreen(
    state: FriesUiState,
    vm: FriesViewModel,
) {
    val colors = LocalFriesColors.current
    val active = state.activeProfile
    var name by remember(active?.id) { mutableStateOf(active?.name ?: "我的主机") }
    var baseUrl by remember(active?.id) { mutableStateOf(active?.baseUrl ?: "http://192.168.1.100:7788") }
    var token by remember(active?.id) { mutableStateOf(active?.token ?: "") }
    var deviceName by remember(state.prefs.deviceName) { mutableStateOf(state.prefs.deviceName) }
    var pairCode by remember { mutableStateOf("") }
    var showTokenInput by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.bg)
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        // Brand Header
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(
                modifier = Modifier
                    .size(46.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.accent.copy(alpha = 0.16f))
                    .border(1.dp, colors.accent.copy(alpha = 0.4f), RoundedCornerShape(14.dp)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Outlined.Terminal, contentDescription = null, tint = colors.accent, modifier = Modifier.size(26.dp))
            }
            Column {
                Text("Fries", color = colors.fg, fontSize = 24.sp, fontWeight = FontWeight.Bold)
                Text("本地优先多会话 Agent 控制面", color = colors.fg3, fontSize = 12.5.sp)
            }
        }

        // If Pairing Needed, show Pairing Card prominently
        if (state.pair.needPair) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(colors.surface)
                    .border(1.dp, colors.accent.copy(alpha = 0.45f), RoundedCornerShape(16.dp))
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Outlined.Devices, contentDescription = null, tint = colors.accent, modifier = Modifier.size(20.dp))
                    Text("设备配对", color = colors.fg, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                }
                Text(
                    "目标主机 ${active?.baseUrl.orEmpty()} 需要授权本设备。配对一次后将自动保存凭证。",
                    color = colors.fg2,
                    fontSize = 13.sp,
                )

                OutlinedTextField(
                    value = deviceName,
                    onValueChange = {
                        deviceName = it
                        vm.updatePrefs { p -> p.copy(deviceName = it) }
                    },
                    label = { Text("本机名称") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )

                // Method A: One-Tap Approval
                if (state.pair.pendingRequestId != null) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(colors.accent.copy(alpha = 0.12f))
                            .padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.accent)
                        Column(modifier = Modifier.weight(1f)) {
                            Text("等待桌面端批准…", color = colors.fg, fontWeight = FontWeight.SemiBold, fontSize = 13.5.sp)
                            Text("请在电脑 Fries 窗口点击「允许永久配对」", color = colors.fg2, fontSize = 12.sp)
                        }
                        TextButton(onClick = { vm.cancelPairRequest() }) {
                            Text("取消", color = colors.err)
                        }
                    }
                } else {
                    Button(
                        onClick = { vm.startOneTapPairRequest() },
                        enabled = !state.pair.pairingBusy,
                        modifier = Modifier.fillMaxWidth().height(46.dp),
                        shape = RoundedCornerShape(12.dp),
                    ) {
                        Icon(Icons.Outlined.NotificationsActive, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text("一键请求桌面端批准")
                    }
                }

                HorizontalDivider(color = colors.line)

                // Method B: 6-Digit Pairing Code
                Text("或输入桌面端生成的 6 位配对码", color = colors.fg2, fontSize = 12.5.sp)
                OutlinedTextField(
                    value = pairCode,
                    onValueChange = { raw ->
                        val digits = raw.filter { it.isDigit() }.take(6)
                        pairCode = digits
                        if (digits.length == 6) {
                            vm.submitPairCode(digits)
                        }
                    },
                    label = { Text("6 位配对码") },
                    placeholder = { Text("例如 482910") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    textStyle = LocalTextStyle.current.copy(
                        fontFamily = FontFamily.Monospace,
                        letterSpacing = 6.sp,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )

                TextButton(
                    onClick = { vm.disconnectToLogin() },
                    modifier = Modifier.align(Alignment.End),
                ) {
                    Text("更换服务器地址", color = colors.fg2)
                }
            }
        } else {
            // Saved Server Profiles
            if (state.profiles.isNotEmpty()) {
                Text("已保存的主机", color = colors.fg2, fontSize = 12.5.sp, fontWeight = FontWeight.Medium)
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    state.profiles.forEach { prof ->
                        val selected = prof.id == state.activeProfileId
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(if (selected) colors.surface2 else colors.surface)
                                .border(
                                    1.dp,
                                    if (selected) colors.accent else colors.line,
                                    RoundedCornerShape(12.dp),
                                )
                                .clickable { vm.selectProfile(prof.id) }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(9.dp)
                                    .clip(CircleShape)
                                    .background(if (prof.token.isNotBlank()) colors.ok else colors.fg3),
                            )
                            Spacer(Modifier.width(10.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(prof.name, color = colors.fg, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                                Text(
                                    prof.baseUrl,
                                    color = colors.fg3,
                                    fontSize = 12.sp,
                                    fontFamily = FontFamily.Monospace,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            if (state.profiles.size > 1) {
                                IconButton(onClick = { vm.deleteProfile(prof.id) }) {
                                    Icon(Icons.Outlined.DeleteOutline, contentDescription = "删除", tint = colors.fg3, modifier = Modifier.size(18.dp))
                                }
                            }
                        }
                    }
                }
            }

            // Server Editor Card
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(colors.surface)
                    .border(1.dp, colors.line, RoundedCornerShape(16.dp))
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("连接配置", color = colors.fg, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    TextButton(onClick = {
                        val id = UUID.randomUUID().toString()
                        val newProf = ServerProfile(id = id, name = "新主机", baseUrl = "http://192.168.1.100:7788")
                        vm.saveProfile(newProf)
                    }) {
                        Icon(Icons.Outlined.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("新增主机")
                    }
                }

                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text("备注名称") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = baseUrl,
                    onValueChange = { baseUrl = it },
                    label = { Text("Host 地址（局域网 / EasyTier）") },
                    placeholder = { Text("http://192.168.1.100:7788") },
                    singleLine = true,
                    textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace),
                    modifier = Modifier.fillMaxWidth(),
                )

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { showTokenInput = !showTokenInput }
                        .padding(vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        if (showTokenInput) "▾ 收起手动 Token（通常自动配对即可）" else "▸ 手动填写 Token（可选）",
                        color = colors.fg3,
                        fontSize = 12.sp,
                    )
                }
                if (showTokenInput) {
                    OutlinedTextField(
                        value = token,
                        onValueChange = { token = it },
                        label = { Text("配对 Token") },
                        singleLine = true,
                        textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                Button(
                    onClick = {
                        vm.connectProfile(
                            ServerProfile(
                                id = active?.id ?: UUID.randomUUID().toString(),
                                name = name.trim().ifBlank { "Fries 主机" },
                                baseUrl = baseUrl.trim(),
                                token = token.trim(),
                            )
                        )
                    },
                    enabled = !state.pair.checking && baseUrl.isNotBlank(),
                    modifier = Modifier.fillMaxWidth().height(48.dp),
                    shape = RoundedCornerShape(12.dp),
                ) {
                    if (state.pair.checking) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.onAccent)
                        Spacer(Modifier.width(8.dp))
                        Text("正在连接…")
                    } else {
                        Icon(Icons.Outlined.Link, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text("连接主机")
                    }
                }
            }
        }

        if (state.pair.error.isNotBlank()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.err.copy(alpha = 0.14f))
                    .border(1.dp, colors.err.copy(alpha = 0.4f), RoundedCornerShape(10.dp))
                    .padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(Icons.Outlined.ErrorOutline, contentDescription = null, tint = colors.err, modifier = Modifier.size(18.dp))
                Text(state.pair.error, color = colors.err, fontSize = 12.5.sp)
            }
        }

        Text(
            "提示：请确保桌面端 pi-desk-host 已监听局域网或虚拟网地址（如 --host 0.0.0.0 --port 7788）。",
            color = colors.fg3,
            fontSize = 11.5.sp,
            lineHeight = 17.sp,
        )
    }
}
