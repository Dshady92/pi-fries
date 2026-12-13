package com.fries.pidesk.vm

import com.fries.pidesk.data.*
import kotlinx.serialization.json.JsonObject

enum class MainTab { SESSIONS, CHAT, TEAMS, SETTINGS }

enum class WorkspaceTab { FILES, DIFF, ACTIVITY, INFO }

data class SessionDraftInput(
    val text: String = "",
    val images: List<AttachedImage> = emptyList(),
)

data class FileViewerState(
    val cwd: String,
    val path: String,
    val mode: String, // file | diff | md | preview
    val loading: Boolean = true,
    val content: String = "",
    val diffText: String = "",
    val binary: Boolean = false,
    val truncated: Boolean = false,
    val error: String? = null,
)

data class PairFlowState(
    val checking: Boolean = false,
    val needPair: Boolean = false,
    val connected: Boolean = false,
    val error: String = "",
    val pendingRequestId: String? = null,
    val pairingBusy: Boolean = false,
)

data class SideChatState(
    val open: Boolean = false,
    val parentFile: String = "",
    val chats: List<SideChatEntry> = emptyList(),
    val activeFile: String = "",
    val messages: List<PiMessage> = emptyList(),
    val liveTools: Map<String, LiveTool> = emptyMap(),
    val running: Boolean = false,
    val loading: Boolean = false,
    val pendingText: String = "",
)

data class FriesUiState(
    // Navigation
    val tab: MainTab = MainTab.SESSIONS,
    // Connection & Profiles
    val profiles: List<ServerProfile> = emptyList(),
    val activeProfileId: String = "",
    val pair: PairFlowState = PairFlowState(),
    val wsConnected: Boolean = false,
    // Preferences
    val prefs: AppPrefs = AppPrefs(),
    // Core lists
    val backends: List<BackendInfo> = emptyList(),
    val sessions: List<SessionSummary> = emptyList(),
    val archived: Set<String> = emptySet(),
    val projects: List<String> = emptyList(),
    val loadingSessions: Boolean = false,
    // Active Session & Chat
    val current: SessionSummary? = null,
    val messages: List<PiMessage> = emptyList(),
    val historyStart: Int = 0,
    val totalMessages: Int = 0,
    val loadingOlder: Boolean = false,
    val openingSession: Boolean = false,
    val running: Boolean = false,
    val pendingStatus: String = "",
    val sessionState: SessionState = SessionState(),
    val sessionStats: SessionStats? = null,
    val liveTools: Map<String, LiveTool> = emptyMap(),
    val todos: List<TodoItem> = emptyList(),
    val queued: List<QueuedPrompt> = emptyList(),
    val statuses: Map<String, String> = emptyMap(),
    val models: List<ModelInfo> = emptyList(),
    val commands: List<SlashCommand> = emptyList(),
    val drafts: Map<String, SessionDraftInput> = emptyMap(),
    // Global Attention
    val uiReqs: List<UiReq> = emptyList(),
    val pairReqs: List<PairReq> = emptyList(),
    val doneFiles: Set<String> = emptySet(),
    // SideChat
    val sideChat: SideChatState = SideChatState(),
    // Workspace (Files / Diff / Activity / Info)
    val workspaceOpen: Boolean = false,
    val workspaceTab: WorkspaceTab = WorkspaceTab.FILES,
    val workspaceCwdOverride: String? = null,
    val gitStatus: GitStatusResult? = null,
    val worktrees: WorktreeListResult? = null,
    val fileViewer: FileViewerState? = null,
    val activity: ActivitySnapshot? = null,
    val traces: List<TraceItem> = emptyList(),
    // Teams
    val teams: List<TeamSummary> = emptyList(),
    val activeTeam: TeamSnapshot? = null,
    val loadingTeams: Boolean = false,
    val memberTranscript: Pair<TeamMember, List<PiMessage>>? = null,
    val memberTranscriptRunning: Boolean = false,
    // Settings data
    val devicesRes: DevicesRes? = null,
    val mcpConfig: McpConfigRes? = null,
    val backendsConfig: BackendsConfigRes? = null,
    // Global Toasts & Image Lightbox
    val toasts: List<ToastItem> = emptyList(),
    val lightboxImage: Any? = null, // URL string or ByteArray
) {
    val activeProfile: ServerProfile?
        get() = profiles.firstOrNull { it.id == activeProfileId } ?: profiles.firstOrNull()

    val currentDraftKey: String
        get() = current?.let { if (it.isDraft) "draft:${it.cwd}" else it.file.lowercase() } ?: ""

    val currentDraft: SessionDraftInput
        get() = drafts[currentDraftKey] ?: SessionDraftInput()

    val attentionCount: Int
        get() {
            val activeSessionFiles = sessions.map { it.file.lowercase() }.toSet()
            val unseenDone = doneFiles.count { it !in archived && it in activeSessionFiles }
            val pendingTeams = teams.count { it.state == "review_pending" || it.state == "failed" }
            return uiReqs.size + pairReqs.size + pendingTeams + unseenDone
        }
}
