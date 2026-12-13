package com.fries.pidesk

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import coil.compose.AsyncImage
import com.fries.pidesk.data.stripAnsi
import com.fries.pidesk.ui.screens.*
import com.fries.pidesk.ui.theme.FriesTheme
import com.fries.pidesk.ui.theme.LocalFriesColors
import com.fries.pidesk.vm.FriesUiState
import com.fries.pidesk.vm.FriesViewModel
import com.fries.pidesk.vm.MainTab

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            val vm: FriesViewModel = viewModel()
            val state by vm.state.collectAsStateWithLifecycle()
            FriesTheme(prefs = state.prefs) {
                FriesAppRoot(state = state, vm = vm)
            }
        }
    }
}

@Composable
private fun FriesAppRoot(
    state: FriesUiState,
    vm: FriesViewModel,
) {
    val colors = LocalFriesColors.current

    // Smart Android Back gesture handling
    BackHandler(
        enabled = state.lightboxImage != null ||
            state.fileViewer != null ||
            state.workspaceOpen ||
            state.sideChat.open ||
            state.activeTeam != null ||
            (state.pair.connected && state.tab == MainTab.CHAT && state.current != null),
    ) {
        when {
            state.lightboxImage != null -> vm.setLightboxImage(null)
            state.fileViewer != null -> vm.closeFileViewer()
            state.workspaceOpen -> vm.closeWorkspace()
            state.sideChat.open -> vm.closeSideChatSheet()
            state.activeTeam != null -> vm.closeTeamDetail()
            state.tab == MainTab.CHAT -> vm.setTab(MainTab.SESSIONS)
        }
    }

    Box(modifier = Modifier.fillMaxSize().background(colors.bg)) {
        if (!state.pair.connected) {
            ConnectionScreen(state = state, vm = vm)
        } else {
            val hideBottomBar = (state.tab == MainTab.CHAT && state.current != null) || state.activeTeam != null
            Scaffold(
                containerColor = colors.bg,
                bottomBar = {
                    if (!hideBottomBar) {
                        NavigationBar(
                            containerColor = colors.surface,
                            tonalElevation = 0.dp,
                        ) {
                            NavigationBarItem(
                                selected = state.tab == MainTab.SESSIONS,
                                onClick = { vm.setTab(MainTab.SESSIONS) },
                                icon = {
                                    BadgedBox(
                                        badge = {
                                            if (state.attentionCount > 0) {
                                                Badge(containerColor = colors.warn, contentColor = Color(0xFF111113)) {
                                                    Text(state.attentionCount.coerceAtMost(99).toString(), fontSize = 9.sp)
                                                }
                                            }
                                        },
                                    ) {
                                        Icon(Icons.Outlined.Forum, contentDescription = "会话")
                                    }
                                },
                                label = { Text("会话", fontSize = 11.sp) },
                            )
                            NavigationBarItem(
                                selected = state.tab == MainTab.CHAT,
                                onClick = { vm.setTab(MainTab.CHAT) },
                                icon = {
                                    BadgedBox(
                                        badge = {
                                            if (state.running) {
                                                Badge(containerColor = colors.ok)
                                            }
                                        },
                                    ) {
                                        Icon(Icons.Outlined.Chat, contentDescription = "对话")
                                    }
                                },
                                label = { Text("对话", fontSize = 11.sp) },
                            )
                            val runningTeams = state.teams.count { it.runningCount > 0 || it.state == "review_pending" }
                            NavigationBarItem(
                                selected = state.tab == MainTab.TEAMS,
                                onClick = { vm.setTab(MainTab.TEAMS) },
                                icon = {
                                    BadgedBox(
                                        badge = {
                                            if (runningTeams > 0) {
                                                Badge(containerColor = colors.accent, contentColor = colors.onAccent) {
                                                    Text(runningTeams.toString(), fontSize = 9.sp)
                                                }
                                            }
                                        },
                                    ) {
                                        Icon(Icons.Outlined.Groups, contentDescription = "团队")
                                    }
                                },
                                label = { Text("团队", fontSize = 11.sp) },
                            )
                            NavigationBarItem(
                                selected = state.tab == MainTab.SETTINGS,
                                onClick = { vm.setTab(MainTab.SETTINGS) },
                                icon = { Icon(Icons.Outlined.Settings, contentDescription = "设置") },
                                label = { Text("设置", fontSize = 11.sp) },
                            )
                        }
                    }
                },
            ) { innerPad ->
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(bottom = innerPad.calculateBottomPadding()),
                ) {
                    when (state.tab) {
                        MainTab.SESSIONS -> SessionsScreen(state = state, vm = vm)
                        MainTab.CHAT -> ChatScreen(state = state, vm = vm)
                        MainTab.TEAMS -> TeamsScreen(state = state, vm = vm)
                        MainTab.SETTINGS -> SettingsScreen(state = state, vm = vm)
                    }
                }
            }

            // Global Background Approval Floating Banner (when another session needs approval)
            val curFile = state.current?.file?.lowercase().orEmpty()
            val bgReq = state.uiReqs.firstOrNull { state.tab != MainTab.CHAT || !it.file.equals(curFile, true) }
            if (bgReq != null && state.tab != MainTab.SESSIONS) {
                Row(
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .statusBarsPadding()
                        .padding(horizontal = 12.dp, vertical = 54.dp)
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(colors.warn)
                        .clickable {
                            val owner = state.sessions.firstOrNull { it.file.equals(bgReq.src, true) }
                            if (owner != null) vm.openSession(owner) else vm.setTab(MainTab.SESSIONS)
                        }
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(Icons.Outlined.GppMaybe, contentDescription = null, tint = Color(0xFF111113), modifier = Modifier.size(18.dp))
                    Text(
                        "待确认：${stripAnsi(bgReq.title ?: bgReq.method)}",
                        color = Color(0xFF111113),
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Text("前往处理 ›", color = Color(0xFF111113), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }

            // Modal Sheets & Full-Screen Viewers
            SideChatSheet(state = state, vm = vm)
            WorkspaceSheet(state = state, vm = vm)
            FileViewerModal(state = state, vm = vm)
        }

        // Global Toasts Overlay
        if (state.toasts.isNotEmpty()) {
            Column(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .statusBarsPadding()
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                state.toasts.forEach { t ->
                    val borderColor = when (t.kind) {
                        "ok" -> colors.ok
                        "warn" -> colors.warn
                        "err" -> colors.err
                        else -> colors.lineStrong
                    }
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(colors.surface2)
                            .border(1.dp, borderColor.copy(alpha = 0.65f), RoundedCornerShape(999.dp))
                            .clickable { vm.dismissToast(t.id) }
                            .padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(t.text, color = colors.fg, fontSize = 12.5.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }

        // Full-Screen Zoomable Image Lightbox
        state.lightboxImage?.let { img ->
            var scale by remember { mutableStateOf(1f) }
            Dialog(
                onDismissRequest = { vm.setLightboxImage(null) },
                properties = DialogProperties(usePlatformDefaultWidth = false),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(Color.Black.copy(alpha = 0.94f))
                        .pointerInput(Unit) {
                            detectTransformGestures { _, _, zoom, _ ->
                                scale = (scale * zoom).coerceIn(1f, 4f)
                            }
                        }
                        .clickable { vm.setLightboxImage(null) },
                    contentAlignment = Alignment.Center,
                ) {
                    AsyncImage(
                        model = img,
                        contentDescription = null,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier
                            .fillMaxSize()
                            .graphicsLayer(scaleX = scale, scaleY = scale),
                    )
                    IconButton(
                        onClick = { vm.setLightboxImage(null) },
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .statusBarsPadding()
                            .padding(12.dp),
                    ) {
                        Icon(Icons.Outlined.Close, contentDescription = "关闭", tint = Color.White)
                    }
                }
            }
        }
    }
}
