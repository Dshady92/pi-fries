package com.fries.pidesk.vm

import android.app.Application
import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.fries.pidesk.data.*
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.util.UUID

class FriesViewModel(app: Application) : AndroidViewModel(app) {
    val api = FriesApi()
    private val prefsStore = PrefsStore(app)
    private val ws = FriesWsClient(api, viewModelScope)

    private val _state = MutableStateFlow(FriesUiState())
    val state: StateFlow<FriesUiState> = _state.asStateFlow()

    private var pairPollJob: Job? = null
    private var periodicRefreshJob: Job? = null
    private var teamDebounceJob: Job? = null
    private var lastToastId = 0L

    private val dialogMethods = setOf("select", "confirm", "input", "editor")

    init {
        val profiles = prefsStore.loadProfiles()
        val activeId = prefsStore.loadActiveProfileId() ?: profiles.firstOrNull()?.id.orEmpty()
        val prefs = prefsStore.loadPrefs()
        _state.update {
            it.copy(
                profiles = profiles,
                activeProfileId = activeId,
                prefs = prefs,
            )
        }

        // Collect WebSocket connectivity & events
        viewModelScope.launch {
            ws.connected.collect { conn ->
                _state.update { it.copy(wsConnected = conn) }
            }
        }
        viewModelScope.launch {
            ws.events.collect { ev -> handleWsEvent(ev) }
        }

        // Auto-attempt connection if we have a saved server profile with token (or check loopback/trusted subnet)
        val active = profiles.firstOrNull { it.id == activeId } ?: profiles.firstOrNull()
        if (active != null && active.baseUrl.isNotBlank() && active.token.isNotBlank()) {
            connectProfile(active)
        }
    }

    override fun onCleared() {
        super.onCleared()
        ws.stop()
        pairPollJob?.cancel()
        periodicRefreshJob?.cancel()
    }

    // ---- Toasts & Haptics ----
    fun toast(text: String, kind: String = "info") {
        val id = ++lastToastId
        _state.update { it.copy(toasts = (it.toasts + ToastItem(id, text, kind)).takeLast(4)) }
        viewModelScope.launch {
            delay(3600)
            _state.update { s -> s.copy(toasts = s.toasts.filterNot { it.id == id }) }
        }
    }

    fun dismissToast(id: Long) {
        _state.update { s -> s.copy(toasts = s.toasts.filterNot { it.id == id }) }
    }

    private fun vibrateAttention(urgent: Boolean) {
        if (!_state.value.prefs.vibrateOnAttention) return
        runCatching {
            val ctx = getApplication<Application>()
            val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                (ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                ctx.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            } ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val pattern = if (urgent) longArrayOf(0, 90, 60, 110) else longArrayOf(0, 70)
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, -1))
            } else {
                @Suppress("DEPRECATION")
                vibrator.vibrate(if (urgent) 180L else 70L)
            }
        }
    }

    // ---- Navigation & UI state ----
    fun setTab(tab: MainTab) = _state.update { it.copy(tab = tab) }

    fun setLightboxImage(img: Any?) = _state.update { it.copy(lightboxImage = img) }

    fun updatePrefs(transform: (AppPrefs) -> AppPrefs) {
        val next = transform(_state.value.prefs)
        prefsStore.savePrefs(next)
        _state.update { it.copy(prefs = next) }
    }

    // ---- Server Profiles & Pairing ----
    fun saveProfile(profile: ServerProfile) {
        val updated = prefsStore.upsertProfile(profile)
        _state.update { it.copy(profiles = updated, activeProfileId = profile.id.ifBlank { updated.first().id }) }
    }

    fun deleteProfile(id: String) {
        val updated = prefsStore.deleteProfile(id)
        val nextId = updated.firstOrNull()?.id.orEmpty()
        _state.update { it.copy(profiles = updated, activeProfileId = nextId) }
    }

    fun selectProfile(id: String) {
        prefsStore.saveActiveProfileId(id)
        _state.update { it.copy(activeProfileId = id) }
    }

    fun disconnectToLogin() {
        ws.stop()
        periodicRefreshJob?.cancel()
        pairPollJob?.cancel()
        _state.update {
            it.copy(
                pair = PairFlowState(connected = false, needPair = false),
                wsConnected = false,
            )
        }
    }

    fun connectProfile(profile: ServerProfile) {
        val clean = profile.copy(
            id = profile.id.ifBlank { UUID.randomUUID().toString() },
            baseUrl = profile.baseUrl.trim().trimEnd('/'),
            token = profile.token.trim(),
        )
        val updated = prefsStore.upsertProfile(clean)
        api.configure(clean.baseUrl, clean.token)
        _state.update {
            it.copy(
                profiles = updated,
                activeProfileId = clean.id,
                pair = PairFlowState(checking = true),
            )
        }
        viewModelScope.launch {
            try {
                val status = api.pairStatus()
                if (status.authorized || status.loopback) {
                    onConnectedSuccessfully()
                } else {
                    _state.update {
                        it.copy(pair = PairFlowState(checking = false, needPair = true, connected = false))
                    }
                }
            } catch (e: Exception) {
                _state.update {
                    it.copy(
                        pair = PairFlowState(
                            checking = false,
                            needPair = false,
                            connected = false,
                            error = "连接失败：${e.message ?: "无法访问服务器"}",
                        )
                    )
                }
            }
        }
    }

    fun submitPairCode(code: String) {
        val digits = code.filter { it.isDigit() }
        if (digits.length != 6) return
        val deviceName = _state.value.prefs.deviceName.ifBlank { "${Build.MODEL} · Fries" }
        _state.update { it.copy(pair = it.pair.copy(pairingBusy = true, error = "")) }
        viewModelScope.launch {
            try {
                val token = api.pairWithCode(digits, deviceName)
                if (token.isBlank()) throw Exception("服务器未返回 token")
                completePairingWithToken(token)
            } catch (e: Exception) {
                _state.update {
                    it.copy(pair = it.pair.copy(pairingBusy = false, error = e.message ?: "配对码无效或已过期"))
                }
            }
        }
    }

    fun startOneTapPairRequest() {
        val deviceName = _state.value.prefs.deviceName.ifBlank { "${Build.MODEL} · Fries" }
        pairPollJob?.cancel()
        _state.update { it.copy(pair = it.pair.copy(pairingBusy = true, error = "")) }
        viewModelScope.launch {
            try {
                val reqId = api.startPairRequest(deviceName)
                _state.update { it.copy(pair = it.pair.copy(pairingBusy = false, pendingRequestId = reqId)) }
                pairPollJob = launch {
                    while (true) {
                        delay(1500)
                        try {
                            val (status, token) = api.pollPairRequest(reqId)
                            when (status) {
                                "approved" -> {
                                    if (!token.isNullOrBlank()) completePairingWithToken(token)
                                    return@launch
                                }
                                "denied" -> {
                                    _state.update {
                                        it.copy(pair = it.pair.copy(pendingRequestId = null, error = "桌面端已拒绝此次配对请求"))
                                    }
                                    return@launch
                                }
                                "expired" -> {
                                    _state.update {
                                        it.copy(pair = it.pair.copy(pendingRequestId = null, error = "配对请求已超时，请重试"))
                                    }
                                    return@launch
                                }
                            }
                        } catch (_: Exception) {
                            // transient network glitch; keep polling
                        }
                    }
                }
            } catch (e: Exception) {
                _state.update {
                    it.copy(pair = it.pair.copy(pairingBusy = false, error = e.message ?: "发起配对请求失败"))
                }
            }
        }
    }

    fun cancelPairRequest() {
        pairPollJob?.cancel()
        _state.update { it.copy(pair = it.pair.copy(pendingRequestId = null, pairingBusy = false)) }
    }

    private suspend fun completePairingWithToken(token: String) {
        pairPollJob?.cancel()
        val cur = _state.value.activeProfile ?: return
        val saved = cur.copy(token = token)
        val updated = prefsStore.upsertProfile(saved)
        api.configure(saved.baseUrl, token)
        _state.update { it.copy(profiles = updated, activeProfileId = saved.id) }
        toast("设备配对成功", "ok")
        onConnectedSuccessfully()
    }

    private suspend fun onConnectedSuccessfully() {
        _state.update { it.copy(pair = PairFlowState(connected = true, needPair = false)) }
        ws.start()
        loadAll()
        periodicRefreshJob?.cancel()
        periodicRefreshJob = viewModelScope.launch {
            while (true) {
                delay(20_000)
                if (_state.value.pair.connected) {
                    refreshSessionsQuietly()
                }
            }
        }
    }

    // ---- Load Core Data ----
    fun loadAll() {
        viewModelScope.launch {
            _state.update { it.copy(loadingSessions = true) }
            try {
                val backends = runCatching { api.listBackends() }.getOrDefault(emptyList())
                val sessions = api.listSessions().filterNot { it.side }
                val archived = runCatching { api.listArchived() }.getOrDefault(emptySet())
                val projects = runCatching { api.listProjects() }.getOrDefault(emptyList())
                val (uiReqs, pairReqs) = runCatching { api.getAttention() }.getOrDefault(emptyList<UiReq>() to emptyList())
                val teams = runCatching { api.listTeams() }.getOrDefault(emptyList())
                _state.update {
                    it.copy(
                        backends = backends,
                        sessions = sessions,
                        archived = archived,
                        projects = projects,
                        uiReqs = uiReqs,
                        pairReqs = pairReqs,
                        teams = teams,
                        loadingSessions = false,
                    )
                }
            } catch (e: ApiException) {
                _state.update { it.copy(loadingSessions = false) }
                if (e.needPair) {
                    ws.stop()
                    _state.update { it.copy(pair = PairFlowState(needPair = true, connected = false, error = "凭证失效，请重新配对")) }
                } else {
                    toast("加载失败：${e.message}", "err")
                }
            } catch (e: Exception) {
                _state.update { it.copy(loadingSessions = false) }
                toast("加载失败：${e.message}", "err")
            }
        }
    }

    private suspend fun refreshSessionsQuietly() {
        runCatching {
            val sessions = api.listSessions().filterNot { it.side }
            val archived = api.listArchived()
            val projects = api.listProjects()
            _state.update { it.copy(sessions = sessions, archived = archived, projects = projects) }
        }
    }

    // ---- Projects & Sessions Management ----
    fun addProject(cwd: String, create: Boolean = false, onDone: () -> Unit = {}) {
        viewModelScope.launch {
            try {
                val projects = api.addProject(cwd.trim(), create)
                _state.update { it.copy(projects = projects) }
                toast("已添加项目：${projectName(cwd)}", "ok")
                onDone()
            } catch (e: ApiException) {
                if (e.notFound && !create) {
                    toast("目录不存在，可勾选“自动创建目录”", "warn")
                } else {
                    toast("添加项目失败：${e.message}", "err")
                }
            } catch (e: Exception) {
                toast("添加项目失败：${e.message}", "err")
            }
        }
    }

    fun removeProject(cwd: String) {
        viewModelScope.launch {
            try {
                val projects = api.removeProject(cwd)
                _state.update { it.copy(projects = projects) }
                toast("已移除项目", "info")
            } catch (e: Exception) {
                toast("移除失败：${e.message}", "err")
            }
        }
    }

    fun renameSession(session: SessionSummary, newName: String) {
        val clean = newName.trim().take(120)
        if (clean.isEmpty()) return
        viewModelScope.launch {
            try {
                api.renameSession(session.cwd, session.file, clean)
                _state.update { s ->
                    val updatedSessions = s.sessions.map {
                        if (it.file.equals(session.file, true)) it.copy(title = clean) else it
                    }
                    val updatedCur = if (s.current?.file.equals(session.file, true)) {
                        s.current?.copy(title = clean)
                    } else s.current
                    s.copy(sessions = updatedSessions, current = updatedCur)
                }
                toast("已重命名", "ok")
            } catch (e: Exception) {
                toast("重命名失败：${e.message}", "err")
            }
        }
    }

    fun toggleArchive(session: SessionSummary) {
        val key = session.file.lowercase()
        val willArchive = key !in _state.value.archived
        viewModelScope.launch {
            try {
                api.setArchive(session.file, willArchive)
                _state.update { s ->
                    val next = if (willArchive) s.archived + key else s.archived - key
                    s.copy(archived = next, doneFiles = s.doneFiles - key)
                }
                toast(if (willArchive) "已归档" else "已取消归档", "info")
            } catch (e: Exception) {
                toast("操作失败：${e.message}", "err")
            }
        }
    }

    fun startDraftSession(cwd: String, backendId: String? = null, useWorktree: Boolean = false) {
        val chosenBackend = backendId
            ?: _state.value.backends.firstOrNull { it.available }?.id
            ?: "pi"
        val draft = SessionSummary(
            id = "draft_${System.currentTimeMillis()}",
            file = "",
            cwd = cwd,
            title = "新会话",
            mtimeMs = System.currentTimeMillis(),
            backend = chosenBackend,
            isDraft = true,
            useWorktree = useWorktree,
        )
        _state.update {
            it.copy(
                tab = MainTab.CHAT,
                current = draft,
                messages = emptyList(),
                historyStart = 0,
                totalMessages = 0,
                running = false,
                pendingStatus = "",
                sessionState = SessionState(),
                sessionStats = null,
                liveTools = emptyMap(),
                todos = emptyList(),
                queued = emptyList(),
                statuses = emptyMap(),
                workspaceCwdOverride = null,
                sideChat = SideChatState(),
            )
        }
        loadModelsAndCommands(cwd, chosenBackend)
    }

    fun updateDraftOptions(backend: String? = null, useWorktree: Boolean? = null, worktreeName: String? = null) {
        val cur = _state.value.current ?: return
        if (!cur.isDraft) return
        val next = cur.copy(
            backend = backend ?: cur.backend,
            useWorktree = useWorktree ?: cur.useWorktree,
            worktreeName = worktreeName ?: cur.worktreeName,
        )
        _state.update { it.copy(current = next) }
        if (backend != null && backend != cur.backend) {
            loadModelsAndCommands(next.cwd, backend)
        }
    }

    fun openSession(session: SessionSummary) {
        val fl = session.file.lowercase()
        _state.update {
            it.copy(
                tab = MainTab.CHAT,
                current = session,
                openingSession = true,
                messages = emptyList(),
                liveTools = emptyMap(),
                queued = emptyList(),
                statuses = emptyMap(),
                pendingStatus = "",
                doneFiles = it.doneFiles - fl,
                workspaceCwdOverride = null,
                sideChat = SideChatState(),
            )
        }
        viewModelScope.launch {
            try {
                val res = api.openSession(session.file, limit = 80)
                val resolvedSession = res.session ?: session
                val todos = res.todos.ifEmpty { extractTodosFromMessages(res.messages) }
                _state.update {
                    it.copy(
                        current = resolvedSession,
                        messages = res.messages,
                        historyStart = res.start,
                        totalMessages = res.total,
                        sessionState = res.state ?: SessionState(),
                        sessionStats = res.stats,
                        todos = todos,
                        running = res.running,
                        pendingStatus = if (res.spawning) "正在启动引擎…" else "",
                        openingSession = false,
                    )
                }
                loadModelsAndCommands(resolvedSession.cwd, resolvedSession.backend ?: "pi")
            } catch (e: Exception) {
                _state.update { it.copy(openingSession = false) }
                toast("打开会话失败：${e.message}", "err")
            }
        }
    }

    fun loadOlderMessages(limit: Int = 80) {
        val cur = _state.value.current ?: return
        if (cur.isDraft || _state.value.loadingOlder || _state.value.historyStart <= 0) return
        val before = _state.value.historyStart
        _state.update { it.copy(loadingOlder = true) }
        viewModelScope.launch {
            try {
                val res = api.openSession(cur.file, before = before, limit = limit)
                _state.update {
                    it.copy(
                        messages = res.messages + it.messages,
                        historyStart = res.start,
                        totalMessages = res.total,
                        loadingOlder = false,
                    )
                }
            } catch (e: Exception) {
                _state.update { it.copy(loadingOlder = false) }
                toast("加载历史失败：${e.message}", "err")
            }
        }
    }

    fun forkFromMessage(indexInLoaded: Int) {
        val cur = _state.value.current ?: return
        if (cur.isDraft) return
        val absoluteIndex = _state.value.historyStart + indexInLoaded
        viewModelScope.launch {
            try {
                val forked = api.forkSession(cur.file, upToIndex = absoluteIndex)
                if (forked != null) {
                    toast("已创建分支会话", "ok")
                    refreshSessionsQuietly()
                    openSession(forked)
                }
            } catch (e: Exception) {
                toast("分叉失败：${e.message}", "err")
            }
        }
    }

    private fun loadModelsAndCommands(cwd: String, backend: String) {
        viewModelScope.launch {
            runCatching {
                val models = api.listModels(cwd, backend)
                _state.update { it.copy(models = models) }
            }
        }
        viewModelScope.launch {
            runCatching {
                val cmds = api.listCommands(cwd, backend)
                val withBuiltin = if (backend == "pi" && cmds.none { it.name == "reload" }) {
                    listOf(SlashCommand("reload", "重载 Pi 扩展与技能", "内置")) + cmds
                } else cmds
                _state.update { it.copy(commands = withBuiltin) }
            }
        }
    }

    // ---- Draft Input & Images ----
    fun updateDraftText(text: String) {
        val key = _state.value.currentDraftKey
        if (key.isEmpty()) return
        _state.update { s ->
            val prev = s.drafts[key] ?: SessionDraftInput()
            s.copy(drafts = s.drafts + (key to prev.copy(text = text)))
        }
    }

    fun addDraftImage(img: AttachedImage) {
        val key = _state.value.currentDraftKey
        if (key.isEmpty()) return
        _state.update { s ->
            val prev = s.drafts[key] ?: SessionDraftInput()
            if (prev.images.size >= 6) return@update s
            s.copy(drafts = s.drafts + (key to prev.copy(images = prev.images + img)))
        }
    }

    fun removeDraftImage(id: String) {
        val key = _state.value.currentDraftKey
        if (key.isEmpty()) return
        _state.update { s ->
            val prev = s.drafts[key] ?: SessionDraftInput()
            s.copy(drafts = s.drafts + (key to prev.copy(images = prev.images.filterNot { it.id == id })))
        }
    }

    // ---- Send Prompt / Steer / FollowUp / Abort / Model / Thinking / Mode ----
    fun sendCurrentPrompt(mode: String = "prompt") {
        val s = _state.value
        val cur = s.current ?: return
        val draft = s.currentDraft
        val text = draft.text.trim()
        if (text.isEmpty() && draft.images.isEmpty()) return

        val key = s.currentDraftKey
        _state.update { it.copy(drafts = it.drafts + (key to SessionDraftInput())) }

        viewModelScope.launch {
            try {
                var target = cur
                // Materialize draft session on first send
                if (target.isDraft) {
                    var targetCwd = target.cwd
                    if (target.useWorktree) {
                        _state.update { it.copy(pendingStatus = "正在创建 Git Worktree…") }
                        val wt = api.createWorktree(target.cwd, target.worktreeName.ifBlank { null })
                        targetCwd = wt.path
                    }
                    _state.update { it.copy(pendingStatus = "正在初始化会话…") }
                    val created = api.createNewSession(targetCwd, target.backend)
                    val newFile = created.sessionFile.orEmpty()
                    target = target.copy(
                        id = created.sessionId ?: target.id,
                        file = newFile,
                        cwd = targetCwd,
                        title = text.lineSequence().firstOrNull()?.take(48) ?: "新会话",
                        isDraft = false,
                        running = true,
                    )
                    _state.update {
                        it.copy(
                            current = target,
                            sessionState = it.sessionState.copy(
                                model = it.sessionState.model ?: created.model,
                                thinkingLevel = it.sessionState.thinkingLevel ?: created.thinkingLevel,
                                mode = it.sessionState.mode ?: created.mode,
                                modes = created.modes ?: it.sessionState.modes,
                            ),
                        )
                    }
                    // Apply chosen ACP mode/model before first prompt
                    if (newFile.startsWith("acp://")) {
                        val st = _state.value.sessionState
                        if (!st.mode.isNullOrBlank()) {
                            runCatching { api.setMode(targetCwd, newFile, st.mode) }
                        }
                        if (st.model != null && st.model.provider.isNotBlank() && st.model.id.isNotBlank()) {
                            runCatching { api.setModel(targetCwd, newFile, st.model.provider, st.model.id) }
                        }
                    }
                }

                // Optimistic UI update
                if (mode == "steer" || mode == "follow_up") {
                    val q = QueuedPrompt(UUID.randomUUID().toString(), text, mode)
                    _state.update { it.copy(queued = it.queued + q) }
                } else {
                    val optimistic = PiMessage(
                        role = "user",
                        content = JsonPrimitive(text),
                        localOnly = true,
                    )
                    _state.update {
                        it.copy(
                            messages = it.messages + optimistic,
                            running = true,
                            pendingStatus = "思考中…",
                        )
                    }
                }

                val st = _state.value.sessionState
                val res = api.sendPrompt(
                    cwd = target.cwd,
                    file = target.file.ifBlank { null },
                    text = text,
                    images = draft.images,
                    mode = mode,
                    model = if (mode == "prompt") st.model else null,
                    thinking = if (mode == "prompt") st.thinkingLevel else null,
                )
                val disp = res["disposition"]?.jsonPrimitive?.contentOrNull
                if (disp == "handled") {
                    val msg = res["message"]?.jsonPrimitive?.contentOrNull
                    _state.update { state ->
                        state.copy(
                            messages = state.messages.filterNot { it.localOnly },
                            running = false,
                            pendingStatus = "",
                        )
                    }
                    if (!msg.isNullOrBlank()) toast(msg, "info")
                }
                refreshSessionsQuietly()
            } catch (e: Exception) {
                _state.update {
                    it.copy(
                        running = false,
                        pendingStatus = "",
                        drafts = it.drafts + (key to draft),
                    )
                }
                toast("发送失败：${e.message}", "err")
            }
        }
    }

    fun abortCurrent() {
        val cur = _state.value.current ?: return
        if (cur.isDraft) return
        viewModelScope.launch {
            runCatching { api.abort(cur.cwd, cur.file) }
            _state.update { it.copy(running = false, pendingStatus = "", queued = emptyList()) }
            toast("已发送停止信号", "info")
        }
    }

    fun recallQueuedMessages() {
        val cur = _state.value.current ?: return
        val queued = _state.value.queued
        if (queued.isEmpty()) return
        val merged = queued.joinToString("\n\n") { it.text }
        viewModelScope.launch {
            runCatching { api.clearQueue(cur.cwd, cur.file) }
            val key = _state.value.currentDraftKey
            val prevText = _state.value.currentDraft.text
            val combined = if (prevText.isBlank()) merged else "$merged\n$prevText"
            _state.update { s ->
                val d = s.drafts[key] ?: SessionDraftInput()
                s.copy(queued = emptyList(), drafts = s.drafts + (key to d.copy(text = combined)))
            }
        }
    }

    fun selectModel(model: ModelInfo) {
        val cur = _state.value.current ?: return
        val ref = ModelRef(model.provider, model.id, model.contextWindow)
        _state.update { it.copy(sessionState = it.sessionState.copy(model = ref)) }
        if (!cur.isDraft) {
            viewModelScope.launch {
                runCatching { api.setModel(cur.cwd, cur.file, model.provider, model.id) }
                    .onFailure { toast("切换模型失败：${it.message}", "err") }
            }
        }
    }

    fun selectThinking(level: String) {
        val cur = _state.value.current ?: return
        _state.update { it.copy(sessionState = it.sessionState.copy(thinkingLevel = level)) }
        if (!cur.isDraft) {
            viewModelScope.launch {
                runCatching { api.setThinking(cur.cwd, cur.file, level) }
                    .onFailure { toast("切换思考档位失败：${it.message}", "err") }
            }
        }
    }

    fun selectAcpMode(mode: String) {
        val cur = _state.value.current ?: return
        _state.update { it.copy(sessionState = it.sessionState.copy(mode = mode)) }
        if (!cur.isDraft && cur.file.startsWith("acp://")) {
            viewModelScope.launch {
                runCatching { api.setMode(cur.cwd, cur.file, mode) }
                    .onFailure { toast("切换权限模式失败：${it.message}", "err") }
            }
        }
    }

    // ---- Global Attention: UI Dialogs & Pair Requests ----
    fun answerUiReq(req: UiReq, payload: Map<String, JsonElement>) {
        _state.update { it.copy(uiReqs = it.uiReqs.filterNot { r -> r.id == req.id }) }
        viewModelScope.launch {
            runCatching { api.answerUi(req, payload) }
                .onFailure { toast("回复失败：${it.message}", "err") }
        }
    }

    fun approveIncomingPair(req: PairReq, allow: Boolean) {
        _state.update { it.copy(pairReqs = it.pairReqs.filterNot { r -> r.id == req.id }) }
        viewModelScope.launch {
            runCatching { api.approvePairRequest(req.id, allow) }
                .onSuccess { toast(if (allow) "已批准 ${req.name}" else "已拒绝 ${req.name}", if (allow) "ok" else "info") }
                .onFailure { toast("审批失败：${it.message}", "err") }
        }
    }

    fun dismissDone(file: String) {
        _state.update { it.copy(doneFiles = it.doneFiles - file.lowercase()) }
    }

    fun clearAllDone() {
        _state.update { it.copy(doneFiles = emptySet()) }
    }

    // ---- SideChat ----
    fun openSideChatSheet() {
        val cur = _state.value.current ?: return
        if (cur.isDraft) {
            toast("请先发出第一条消息后再使用侧聊", "warn")
            return
        }
        _state.update { it.copy(sideChat = it.sideChat.copy(open = true, parentFile = cur.file, loading = true)) }
        viewModelScope.launch {
            try {
                val chats = api.listSideChats(cur.file)
                _state.update { it.copy(sideChat = it.sideChat.copy(chats = chats, loading = false)) }
                val first = chats.firstOrNull()
                if (first != null) {
                    selectSideChat(first.file)
                } else {
                    _state.update { it.copy(sideChat = it.sideChat.copy(activeFile = "", messages = emptyList())) }
                }
            } catch (e: Exception) {
                _state.update { it.copy(sideChat = it.sideChat.copy(loading = false)) }
                toast("加载侧聊失败：${e.message}", "err")
            }
        }
    }

    fun closeSideChatSheet() {
        _state.update { it.copy(sideChat = it.sideChat.copy(open = false)) }
    }

    fun selectSideChat(file: String) {
        _state.update { it.copy(sideChat = it.sideChat.copy(activeFile = file, loading = true, liveTools = emptyMap())) }
        viewModelScope.launch {
            try {
                val res = api.openSession(file, limit = 80)
                _state.update {
                    it.copy(
                        sideChat = it.sideChat.copy(
                            messages = res.messages,
                            running = res.running,
                            loading = false,
                        )
                    )
                }
            } catch (e: Exception) {
                _state.update { it.copy(sideChat = it.sideChat.copy(loading = false)) }
                toast("打开侧聊失败：${e.message}", "err")
            }
        }
    }

    fun startNewSideChat() {
        _state.update {
            it.copy(sideChat = it.sideChat.copy(activeFile = "", messages = emptyList(), liveTools = emptyMap(), running = false))
        }
    }

    fun deleteSideChat(file: String) {
        viewModelScope.launch {
            runCatching { api.deleteSideChat(file) }
            val nextChats = _state.value.sideChat.chats.filterNot { it.file.equals(file, true) }
            _state.update { s ->
                val isCurrent = s.sideChat.activeFile.equals(file, true)
                s.copy(
                    sideChat = s.sideChat.copy(
                        chats = nextChats,
                        activeFile = if (isCurrent) nextChats.firstOrNull()?.file.orEmpty() else s.sideChat.activeFile,
                        messages = if (isCurrent) emptyList() else s.sideChat.messages,
                    )
                )
            }
        }
    }

    fun sendSideChatPrompt(text: String) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        val cur = _state.value.current ?: return
        if (cur.isDraft) return

        viewModelScope.launch {
            try {
                var sideFile = _state.value.sideChat.activeFile
                var finalPrompt = clean
                if (sideFile.isBlank()) {
                    val created = api.createNewSession(cur.cwd, backend = "pi", isolate = cur.file)
                    sideFile = created.sessionFile.orEmpty()
                    api.registerSideChat(cur.file, sideFile, clean.take(40))
                    val recentContext = _state.value.messages.takeLast(12).joinToString("\n") { m ->
                        val t = m.plainText().take(400)
                        if (t.isBlank()) "" else "[${m.role}]: $t"
                    }.trim()
                    if (recentContext.isNotBlank()) {
                        finalPrompt = "以下是主会话最近上下文（仅供参考）：\n$recentContext\n\n---\n用户问题：$clean"
                    }
                    val chats = runCatching { api.listSideChats(cur.file) }.getOrDefault(_state.value.sideChat.chats)
                    _state.update { it.copy(sideChat = it.sideChat.copy(activeFile = sideFile, chats = chats)) }
                }
                val optimistic = PiMessage(role = "user", content = JsonPrimitive(clean), localOnly = true)
                _state.update {
                    it.copy(
                        sideChat = it.sideChat.copy(
                            messages = it.sideChat.messages + optimistic,
                            running = true,
                            pendingText = "思考中…",
                        )
                    )
                }
                val mode = if (_state.value.sideChat.running && _state.value.sideChat.messages.size > 1) "steer" else "prompt"
                api.sendPrompt(cwd = cur.cwd, file = sideFile, text = finalPrompt, mode = mode)
            } catch (e: Exception) {
                _state.update { it.copy(sideChat = it.sideChat.copy(running = false, pendingText = "")) }
                toast("侧聊发送失败：${e.message}", "err")
            }
        }
    }

    fun abortSideChat() {
        val cur = _state.value.current ?: return
        val sideFile = _state.value.sideChat.activeFile
        if (sideFile.isBlank()) return
        viewModelScope.launch {
            runCatching { api.abort(cur.cwd, sideFile) }
            _state.update { it.copy(sideChat = it.sideChat.copy(running = false, pendingText = "")) }
        }
    }

    // ---- Workspace: Files, Diff, Worktrees, Activity, FileViewer ----
    fun openWorkspace(tab: WorkspaceTab) {
        _state.update { it.copy(workspaceOpen = true, workspaceTab = tab) }
        refreshWorkspaceData()
    }

    fun closeWorkspace() {
        _state.update { it.copy(workspaceOpen = false) }
    }

    fun setWorkspaceTab(tab: WorkspaceTab) {
        _state.update { it.copy(workspaceTab = tab) }
        if (tab == WorkspaceTab.DIFF || tab == WorkspaceTab.FILES) refreshGitAndWorktrees()
        if (tab == WorkspaceTab.ACTIVITY) refreshActivity()
    }

    fun setWorkspaceCwdOverride(cwd: String?) {
        _state.update { it.copy(workspaceCwdOverride = cwd) }
        refreshGitAndWorktrees()
    }

    fun effectiveWorkspaceCwd(): String =
        _state.value.workspaceCwdOverride ?: _state.value.current?.cwd ?: _state.value.projects.firstOrNull().orEmpty()

    fun refreshWorkspaceData() {
        refreshGitAndWorktrees()
        refreshActivity()
    }

    fun refreshGitAndWorktrees() {
        val cwd = effectiveWorkspaceCwd()
        if (cwd.isBlank()) return
        viewModelScope.launch {
            runCatching { api.gitStatus(cwd) }.onSuccess { g -> _state.update { it.copy(gitStatus = g) } }
            runCatching { api.listWorktrees(cwd) }.onSuccess { w -> _state.update { it.copy(worktrees = w) } }
        }
    }

    fun refreshActivity() {
        viewModelScope.launch {
            runCatching { api.getActivity() }.onSuccess { a -> _state.update { it.copy(activity = a) } }
        }
    }

    fun revertGitFile(cwd: String, path: String? = null, all: Boolean = false) {
        viewModelScope.launch {
            try {
                api.gitRevert(cwd, path, all)
                toast(if (all) "已回滚全部已跟踪变更" else "已回滚 $path", "ok")
                refreshGitAndWorktrees()
            } catch (e: Exception) {
                toast("回滚失败：${e.message}", "err")
            }
        }
    }

    fun createWorktreeAndSwitch(cwd: String, name: String?) {
        viewModelScope.launch {
            try {
                val wt = api.createWorktree(cwd, name)
                toast("已创建 Worktree：${wt.branch}", "ok")
                refreshGitAndWorktrees()
                startDraftSession(wt.path)
                closeWorkspace()
            } catch (e: Exception) {
                toast("创建 Worktree 失败：${e.message}", "err")
            }
        }
    }

    fun mergeWorktree(cwd: String, worktreePath: String, mode: String, autoCommit: Boolean, cleanup: Boolean) {
        viewModelScope.launch {
            try {
                api.mergeWorktree(cwd, worktreePath, mode, autoCommit, cleanup)
                toast("Worktree 合并成功", "ok")
                refreshGitAndWorktrees()
            } catch (e: Exception) {
                toast("合并失败：${e.message}", "err")
            }
        }
    }

    fun removeWorktree(cwd: String, worktreePath: String, deleteBranch: Boolean = true) {
        viewModelScope.launch {
            try {
                api.removeWorktree(cwd, worktreePath, deleteBranch)
                toast("已删除 Worktree", "info")
                refreshGitAndWorktrees()
            } catch (e: Exception) {
                toast("删除 Worktree 失败：${e.message}", "err")
            }
        }
    }

    fun openFileViewer(cwd: String, path: String, preferMode: String? = null) {
        val ext = path.substringAfterLast('.', "").lowercase()
        val mode = preferMode ?: when (ext) {
            "pdf", "html", "htm", "svg" -> "preview"
            "md", "markdown" -> "md"
            else -> "file"
        }
        _state.update {
            it.copy(fileViewer = FileViewerState(cwd = cwd, path = path, mode = mode, loading = mode != "preview"))
        }
        if (mode == "preview") return
        viewModelScope.launch {
            try {
                if (mode == "diff") {
                    val diff = api.readDiff(cwd, path)
                    _state.update { s ->
                        s.copy(fileViewer = s.fileViewer?.copy(loading = false, diffText = diff))
                    }
                } else {
                    val res = api.readFile(cwd, path)
                    _state.update { s ->
                        s.copy(
                            fileViewer = s.fileViewer?.copy(
                                loading = false,
                                content = res.text,
                                binary = res.binary,
                                truncated = res.truncated,
                            )
                        )
                    }
                }
            } catch (e: Exception) {
                _state.update { s ->
                    s.copy(fileViewer = s.fileViewer?.copy(loading = false, error = e.message))
                }
            }
        }
    }

    fun switchFileViewerMode(mode: String) {
        val fv = _state.value.fileViewer ?: return
        openFileViewer(fv.cwd, fv.path, preferMode = mode)
    }

    fun closeFileViewer() = _state.update { it.copy(fileViewer = null) }

    // ---- Teams ----
    fun loadTeams() {
        viewModelScope.launch {
            _state.update { it.copy(loadingTeams = true) }
            runCatching { api.listTeams() }
                .onSuccess { list -> _state.update { it.copy(teams = list, loadingTeams = false) } }
                .onFailure { _state.update { it.copy(loadingTeams = false) } }
        }
    }

    fun openTeam(id: String) {
        _state.update { it.copy(tab = MainTab.TEAMS) }
        viewModelScope.launch {
            runCatching { api.getTeam(id) }
                .onSuccess { snap -> _state.update { it.copy(activeTeam = snap) } }
                .onFailure { toast("加载团队失败：${it.message}", "err") }
        }
    }

    fun closeTeamDetail() = _state.update { it.copy(activeTeam = null, memberTranscript = null) }

    fun createTeam(body: JsonObject, onDone: () -> Unit = {}) {
        viewModelScope.launch {
            try {
                val snap = api.createTeam(body)
                loadTeams()
                if (snap != null) _state.update { it.copy(activeTeam = snap) }
                toast("团队已创建", "ok")
                onDone()
            } catch (e: Exception) {
                toast("创建团队失败：${e.message}", "err")
            }
        }
    }

    fun launchTeam(id: String, memberId: String? = null) {
        viewModelScope.launch {
            runCatching { api.launchTeam(id, memberId) }
                .onSuccess { snap ->
                    if (snap != null) _state.update { it.copy(activeTeam = snap) }
                    loadTeams()
                    toast("已启动", "ok")
                }
                .onFailure { toast("启动失败：${it.message}", "err") }
        }
    }

    fun pauseTeam(id: String) {
        viewModelScope.launch {
            runCatching { api.pauseTeam(id) }
                .onSuccess {
                    openTeam(id)
                    loadTeams()
                    toast("已暂停团队", "info")
                }
                .onFailure { toast("暂停失败：${it.message}", "err") }
        }
    }

    fun resumeTeam(id: String, memberId: String? = null, prompt: String? = null) {
        viewModelScope.launch {
            runCatching { api.resumeTeam(id, memberId, prompt) }
                .onSuccess {
                    openTeam(id)
                    loadTeams()
                    toast("已恢复运行", "ok")
                }
                .onFailure { toast("恢复失败：${it.message}", "err") }
        }
    }

    fun updateTeamPermission(id: String, permMode: String) {
        viewModelScope.launch {
            runCatching { api.updateTeam(id, buildJsonObject { put("permissionMode", permMode) }) }
                .onSuccess { snap -> if (snap != null) _state.update { it.copy(activeTeam = snap) } }
                .onFailure { toast("更新权限模式失败：${it.message}", "err") }
        }
    }

    fun sendTeamMessage(id: String, to: String, text: String) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        viewModelScope.launch {
            runCatching { api.sendTeamMessage(id, to, clean) }
                .onSuccess { openTeam(id) }
                .onFailure { toast("发送团队消息失败：${it.message}", "err") }
        }
    }

    fun upsertTeamTask(id: String, taskId: String? = null, subject: String? = null, ownerId: String? = null, status: String? = null) {
        viewModelScope.launch {
            runCatching { api.upsertTeamTask(id, taskId, subject, null, ownerId, status) }
                .onSuccess { snap -> if (snap != null) _state.update { it.copy(activeTeam = snap) } }
                .onFailure { toast("更新任务失败：${it.message}", "err") }
        }
    }

    fun deleteTeam(id: String) {
        viewModelScope.launch {
            runCatching { api.deleteTeam(id) }
                .onSuccess {
                    _state.update { it.copy(activeTeam = null, memberTranscript = null) }
                    loadTeams()
                    toast("已删除团队", "info")
                }
                .onFailure { toast("删除失败：${it.message}", "err") }
        }
    }

    fun inspectTeamMember(teamId: String, member: TeamMember) {
        viewModelScope.launch {
            runCatching { api.getTeamMemberTranscript(teamId, member.id) }
                .onSuccess { (msgs, running) ->
                    _state.update { it.copy(memberTranscript = member to msgs, memberTranscriptRunning = running) }
                }
                .onFailure { toast("加载成员记录失败：${it.message}", "err") }
        }
    }

    fun closeMemberTranscript() = _state.update { it.copy(memberTranscript = null) }

    // ---- Settings Data (Devices, MCP, Backends, Models) ----
    fun loadDevices() {
        viewModelScope.launch {
            runCatching { api.listDevices() }.onSuccess { d -> _state.update { it.copy(devicesRes = d) } }
        }
    }

    fun generatePairCode() {
        viewModelScope.launch {
            runCatching { api.createPairCode() }
                .onSuccess { loadDevices() }
                .onFailure { toast("生成配对码失败：${it.message}", "err") }
        }
    }

    fun revokeDevice(id: String) {
        viewModelScope.launch {
            runCatching { api.revokeDevice(id) }
                .onSuccess {
                    loadDevices()
                    toast("已吊销设备凭证", "info")
                }
                .onFailure { toast("吊销失败：${it.message}", "err") }
        }
    }

    fun loadMcpConfig() {
        viewModelScope.launch {
            runCatching { api.getMcpConfig() }.onSuccess { c -> _state.update { it.copy(mcpConfig = c) } }
        }
    }

    fun saveMcpConfig(servers: Map<String, JsonObject>, disabled: Map<String, JsonObject>) {
        viewModelScope.launch {
            runCatching { api.saveMcpConfig(servers, disabled) }
                .onSuccess {
                    loadMcpConfig()
                    toast("MCP 配置已保存", "ok")
                }
                .onFailure { toast("保存 MCP 失败：${it.message}", "err") }
        }
    }

    fun loadBackendsConfig() {
        viewModelScope.launch {
            runCatching { api.getBackendsConfig() }.onSuccess { c -> _state.update { it.copy(backendsConfig = c) } }
        }
    }

    fun saveBackendsConfig(customBackends: List<JsonObject>) {
        viewModelScope.launch {
            runCatching { api.saveBackendsConfig(customBackends) }
                .onSuccess {
                    loadBackendsConfig()
                    viewModelScope.launch {
                        runCatching { api.listBackends() }.onSuccess { b -> _state.update { it.copy(backends = b) } }
                    }
                    toast("后端配置已保存", "ok")
                }
                .onFailure { toast("保存后端失败：${it.message}", "err") }
        }
    }

    fun refreshModelsForBackend(backendId: String) {
        val cwd = _state.value.current?.cwd ?: _state.value.projects.firstOrNull() ?: "."
        viewModelScope.launch {
            runCatching { api.listModels(cwd, backendId, refresh = true) }
                .onSuccess { list ->
                    _state.update { it.copy(models = list) }
                    toast("已刷新 ${list.size} 个模型", "ok")
                }
                .onFailure { toast("刷新模型失败：${it.message}", "err") }
        }
    }

    // ---- WebSocket Live Event Engine ----
    private fun handleWsEvent(ev: JsonObject) {
        val type = ev["type"]?.jsonPrimitive?.contentOrNull ?: return
        val evFileRaw = ev["file"]?.jsonPrimitive?.contentOrNull.orEmpty()
        val evFile = evFileRaw.lowercase()
        val evCwd = ev["cwd"]?.jsonPrimitive?.contentOrNull.orEmpty()

        // 1. Global attention & system events
        when (type) {
            "extension_ui_request" -> {
                val method = ev["method"]?.jsonPrimitive?.contentOrNull.orEmpty()
                if (method in dialogMethods) {
                    val id = ev["id"]?.jsonPrimitive?.contentOrNull ?: return
                    val req = UiReq(
                        id = id,
                        file = evFile,
                        src = evFileRaw,
                        cwd = evCwd,
                        method = method,
                        title = ev["title"]?.jsonPrimitive?.contentOrNull,
                        message = ev["message"]?.jsonPrimitive?.contentOrNull,
                        options = (ev["options"] as? JsonArray)?.mapNotNull { it.jsonPrimitive.contentOrNull },
                        placeholder = ev["placeholder"]?.jsonPrimitive?.contentOrNull,
                        prefill = ev["prefill"]?.jsonPrimitive?.contentOrNull,
                        createdAt = System.currentTimeMillis(),
                    )
                    _state.update { s ->
                        if (s.uiReqs.any { it.id == id }) s else s.copy(uiReqs = s.uiReqs + req)
                    }
                    vibrateAttention(urgent = true)
                    toast("待确认：${stripAnsi(req.title ?: req.method)}", "warn")
                } else if (method == "notify") {
                    val msg = ev["message"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    val nType = ev["notifyType"]?.jsonPrimitive?.contentOrNull ?: "info"
                    if (msg.isNotBlank()) toast(stripAnsi(msg).take(140), nType)
                } else if (method == "setStatus") {
                    val sk = ev["statusKey"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    val st = ev["statusText"]?.jsonPrimitive?.contentOrNull
                    val curFile = _state.value.current?.file?.lowercase().orEmpty()
                    if (sk.isNotBlank() && (evFile.isEmpty() || evFile == curFile)) {
                        _state.update { s ->
                            val next = s.statuses.toMutableMap()
                            if (st.isNullOrBlank()) next.remove(sk) else next[sk] = stripAnsi(st)
                            s.copy(statuses = next)
                        }
                    }
                }
                return
            }
            "extension_ui_resolved" -> {
                val id = ev["id"]?.jsonPrimitive?.contentOrNull ?: return
                _state.update { s -> s.copy(uiReqs = s.uiReqs.filterNot { it.id == id }) }
                return
            }
            "pair_request" -> {
                val reqObj = ev["request"] as? JsonObject ?: return
                val req = runCatching { api.json.decodeFromJsonElement<PairReq>(reqObj) }.getOrNull() ?: return
                _state.update { s ->
                    if (s.pairReqs.any { it.id == req.id }) s else s.copy(pairReqs = s.pairReqs + req)
                }
                vibrateAttention(urgent = true)
                toast("新设备配对请求：${req.name}", "warn")
                return
            }
            "pair_resolved" -> {
                val id = ev["id"]?.jsonPrimitive?.contentOrNull ?: return
                _state.update { s -> s.copy(pairReqs = s.pairReqs.filterNot { it.id == id }) }
                return
            }
            "devices_changed" -> {
                if (_state.value.devicesRes != null) loadDevices()
                return
            }
            "team_update" -> {
                val teamId = ev["teamId"]?.jsonPrimitive?.contentOrNull
                teamDebounceJob?.cancel()
                teamDebounceJob = viewModelScope.launch {
                    delay(350)
                    loadTeams()
                    val activeId = _state.value.activeTeam?.id
                    if (!activeId.isNullOrBlank() && (teamId == null || teamId == activeId)) {
                        runCatching { api.getTeam(activeId) }.onSuccess { snap ->
                            if (snap != null) _state.update { it.copy(activeTeam = snap) }
                        }
                    }
                }
                return
            }
            "host_lagged" -> {
                val cur = _state.value.current
                if (cur != null && !cur.isDraft) openSession(cur)
                return
            }
        }

        // 2. Global running/done session indicators & trace tracking
        if (evFile.isNotBlank()) {
            when (type) {
                "agent_start" -> {
                    _state.update { s ->
                        val title = s.sessions.firstOrNull { it.file.equals(evFile, true) }?.title
                            ?: s.current?.takeIf { it.file.equals(evFile, true) }?.title
                            ?: "运行中会话"
                        val trace = TraceItem(
                            id = "${evFile}_${System.currentTimeMillis()}",
                            file = evFileRaw,
                            title = title,
                            startedAt = System.currentTimeMillis(),
                            status = "running",
                            model = s.sessionState.model?.id,
                        )
                        s.copy(
                            sessions = s.sessions.map { if (it.file.equals(evFile, true)) it.copy(running = true) else it },
                            traces = (listOf(trace) + s.traces).take(40),
                        )
                    }
                }
                "agent_settled", "agent_end" -> {
                    val willRetry = ev["willRetry"]?.jsonPrimitive?.booleanOrNull == true
                    if (!willRetry) {
                        val curFile = _state.value.current?.file?.lowercase().orEmpty()
                        val isBg = curFile != evFile || _state.value.tab != MainTab.CHAT
                        _state.update { s ->
                            val nextDone = if (isBg && s.sessions.any { it.file.equals(evFile, true) }) {
                                s.doneFiles + evFile
                            } else s.doneFiles
                            s.copy(
                                sessions = s.sessions.map { if (it.file.equals(evFile, true)) it.copy(running = false) else it },
                                uiReqs = s.uiReqs.filterNot { it.file == evFile },
                                doneFiles = nextDone,
                                traces = s.traces.map { tr ->
                                    if (tr.file.equals(evFile, true) && tr.status == "running") {
                                        tr.copy(status = "done", endedAt = System.currentTimeMillis())
                                    } else tr
                                },
                            )
                        }
                        if (isBg) vibrateAttention(urgent = false)
                    }
                }
                "host_pi_exited" -> {
                    _state.update { s ->
                        s.copy(
                            sessions = s.sessions.map { if (it.file.equals(evFile, true)) it.copy(running = false) else it },
                            traces = s.traces.map { tr ->
                                if (tr.file.equals(evFile, true) && tr.status == "running") {
                                    tr.copy(status = "error", endedAt = System.currentTimeMillis())
                                } else tr
                            },
                        )
                    }
                }
            }
        }

        // 3. Route to SideChat if matches active sidechat file
        val sideFile = _state.value.sideChat.activeFile.lowercase()
        if (sideFile.isNotBlank() && evFile == sideFile) {
            applyStreamEventToSideChat(type, ev)
            return
        }

        // 4. Route to Active Main Session
        val cur = _state.value.current ?: return
        val curFile = cur.file.lowercase()
        val matchesCurrent = (evFile.isNotBlank() && curFile.isNotBlank() && evFile == curFile) ||
            (evFile.isBlank() && evCwd.isNotBlank() && normCwd(evCwd) == normCwd(cur.cwd))
        if (!matchesCurrent) return

        applyStreamEventToMainChat(type, ev)
    }

    private fun applyStreamEventToMainChat(type: String, ev: JsonObject) {
        when (type) {
            "host_spawning" -> {
                _state.update { it.copy(pendingStatus = "正在启动引擎…") }
            }
            "agent_start" -> {
                _state.update { it.copy(running = true, pendingStatus = "思考中…") }
            }
            "message_start" -> {
                val msgObj = ev["message"] as? JsonObject ?: return
                val msg = runCatching { api.json.decodeFromJsonElement<PiMessage>(msgObj) }.getOrNull() ?: return
                _state.update { s ->
                    if (msg.role == "user") {
                        // Replace local optimistic message or pop from queued
                        val idx = s.messages.indexOfLast { it.localOnly && it.role == "user" }
                        val nextMsgs = if (idx >= 0) {
                            s.messages.toMutableList().apply { this[idx] = msg }
                        } else {
                            s.messages + msg
                        }
                        val nextQueued = if (s.queued.isNotEmpty()) s.queued.drop(1) else s.queued
                        s.copy(messages = nextMsgs, queued = nextQueued)
                    } else if (msg.role == "assistant") {
                        s.copy(messages = s.messages + msg, running = true, pendingStatus = "")
                    } else {
                        s
                    }
                }
            }
            "message_update" -> {
                val msgObj = ev["message"] as? JsonObject
                val ame = ev["assistantMessageEvent"] as? JsonObject
                _state.update { s ->
                    val list = s.messages.toMutableList()
                    if (msgObj != null) {
                        val parsed = runCatching { api.json.decodeFromJsonElement<PiMessage>(msgObj) }.getOrNull()
                        if (parsed != null) {
                            if (list.isNotEmpty() && list.last().role == "assistant") {
                                list[list.lastIndex] = parsed
                            } else {
                                list.add(parsed)
                            }
                            return@update s.copy(messages = list, pendingStatus = "")
                        }
                    }
                    val delta = ame?.get("delta")?.jsonPrimitive?.contentOrNull
                        ?: ev["delta"]?.jsonPrimitive?.contentOrNull
                    if (!delta.isNullOrEmpty() && list.isNotEmpty() && list.last().role == "assistant") {
                        val last = list.last()
                        val prevText = last.plainText()
                        list[list.lastIndex] = last.copy(content = JsonPrimitive(prevText + delta))
                        s.copy(messages = list, pendingStatus = "")
                    } else s
                }
            }
            "message_end" -> {
                val msgObj = ev["message"] as? JsonObject ?: return
                val msg = runCatching { api.json.decodeFromJsonElement<PiMessage>(msgObj) }.getOrNull() ?: return
                _state.update { s ->
                    val list = s.messages.toMutableList()
                    if (msg.role == "assistant" && list.isNotEmpty() && list.last().role == "assistant") {
                        list[list.lastIndex] = msg
                    } else if (msg.role == "user") {
                        val idx = list.indexOfLast { it.localOnly && it.role == "user" }
                        if (idx >= 0) list[idx] = msg else list.add(msg)
                    } else {
                        list.add(msg)
                    }
                    val newTodos = extractTodosFromMessages(list).ifEmpty { s.todos }
                    // Update context tokens from usage if present
                    val ctxTok = msg.usage?.get("totalTokens")?.jsonPrimitive?.longOrNull
                        ?: msg.usage?.get("input")?.jsonPrimitive?.longOrNull
                    val nextStats = if (ctxTok != null && ctxTok > 0) {
                        (s.sessionStats ?: SessionStats()).copy(contextTokens = ctxTok)
                    } else s.sessionStats
                    s.copy(messages = list, todos = newTodos, sessionStats = nextStats)
                }
            }
            "tool_execution_start" -> {
                val id = ev["toolCallId"]?.jsonPrimitive?.contentOrNull ?: UUID.randomUUID().toString()
                val name = ev["toolName"]?.jsonPrimitive?.contentOrNull ?: "tool"
                val args = ev["args"] as? JsonObject
                _state.update { s ->
                    val nextLive = s.liveTools + (id to LiveTool(id, name, running = true, args = args))
                    val todos = extractTodosFromTool(name, args, null, null) ?: s.todos
                    val nextTraces = s.traces.mapIndexed { idx, tr ->
                        if (idx == 0 && tr.status == "running") tr.copy(toolCount = tr.toolCount + 1) else tr
                    }
                    s.copy(liveTools = nextLive, todos = todos, traces = nextTraces, pendingStatus = "执行 $name…")
                }
            }
            "tool_execution_update" -> {
                val id = ev["toolCallId"]?.jsonPrimitive?.contentOrNull ?: return
                val partial = ev["partialResult"]
                val chunk = when (partial) {
                    is JsonPrimitive -> partial.contentOrNull.orEmpty()
                    is JsonObject -> (partial["content"] as? JsonArray)?.mapNotNull {
                        (it as? JsonObject)?.get("text")?.jsonPrimitive?.contentOrNull
                    }?.joinToString("\n").orEmpty()
                    else -> ""
                }
                if (chunk.isNotEmpty()) {
                    _state.update { s ->
                        val prev = s.liveTools[id] ?: return@update s
                        s.copy(liveTools = s.liveTools + (id to prev.copy(out = chunk)))
                    }
                }
            }
            "tool_execution_end" -> {
                val id = ev["toolCallId"]?.jsonPrimitive?.contentOrNull ?: return
                val name = ev["toolName"]?.jsonPrimitive?.contentOrNull ?: _state.value.liveTools[id]?.name ?: "tool"
                val isErr = ev["isError"]?.jsonPrimitive?.booleanOrNull == true
                val dur = ev["durationMs"]?.jsonPrimitive?.longOrNull
                val resultObj = ev["result"] as? JsonObject
                val contentEl = resultObj?.get("content")
                val detailsObj = resultObj?.get("details") as? JsonObject
                val outText = when (contentEl) {
                    is JsonPrimitive -> contentEl.contentOrNull.orEmpty()
                    is JsonArray -> contentEl.mapNotNull {
                        (it as? JsonObject)?.get("text")?.jsonPrimitive?.contentOrNull
                    }.joinToString("\n")
                    else -> _state.value.liveTools[id]?.out.orEmpty()
                }
                _state.update { s ->
                    val prev = s.liveTools[id]
                    val updatedLive = s.liveTools + (id to LiveTool(
                        id = id,
                        name = name,
                        out = outText,
                        running = false,
                        isError = isErr,
                        durationMs = dur,
                        args = prev?.args,
                    ))
                    val trMsg = PiMessage(
                        role = "toolResult",
                        toolCallId = id,
                        toolName = name,
                        content = contentEl ?: JsonPrimitive(outText),
                        details = detailsObj,
                        isError = isErr,
                        durationMs = dur,
                    )
                    val list = s.messages.toMutableList()
                    val existingIdx = list.indexOfLast { it.role == "toolResult" && it.toolCallId == id }
                    if (existingIdx >= 0) list[existingIdx] = trMsg else list.add(trMsg)
                    val todos = extractTodosFromTool(name, prev?.args, detailsObj, outText) ?: s.todos
                    s.copy(liveTools = updatedLive, messages = list, todos = todos)
                }
            }
            "plan_update" -> {
                val arr = ev["todos"] as? JsonArray ?: return
                val items = arr.mapNotNull { runCatching { api.json.decodeFromJsonElement<TodoItem>(it) }.getOrNull() }
                _state.update { it.copy(todos = items) }
            }
            "agent_end", "agent_settled" -> {
                val willRetry = ev["willRetry"]?.jsonPrimitive?.booleanOrNull == true
                if (!willRetry) {
                    _state.update { it.copy(running = false, pendingStatus = "", queued = emptyList()) }
                    viewModelScope.launch {
                        refreshSessionsQuietly()
                        if (_state.value.workspaceOpen) refreshGitAndWorktrees()
                    }
                }
            }
            "host_pi_exited" -> {
                _state.update { it.copy(running = false, pendingStatus = "") }
            }
        }
    }

    private fun applyStreamEventToSideChat(type: String, ev: JsonObject) {
        when (type) {
            "agent_start" -> _state.update { it.copy(sideChat = it.sideChat.copy(running = true, pendingText = "思考中…")) }
            "message_start" -> {
                val msgObj = ev["message"] as? JsonObject ?: return
                val msg = runCatching { api.json.decodeFromJsonElement<PiMessage>(msgObj) }.getOrNull() ?: return
                _state.update { s ->
                    val list = s.sideChat.messages.toMutableList()
                    if (msg.role == "user") {
                        val idx = list.indexOfLast { it.localOnly && it.role == "user" }
                        if (idx >= 0) list[idx] = msg else list.add(msg)
                    } else if (msg.role == "assistant") {
                        list.add(msg)
                    }
                    s.copy(sideChat = s.sideChat.copy(messages = list, pendingText = ""))
                }
            }
            "message_update" -> {
                val msgObj = ev["message"] as? JsonObject
                val delta = (ev["assistantMessageEvent"] as? JsonObject)?.get("delta")?.jsonPrimitive?.contentOrNull
                    ?: ev["delta"]?.jsonPrimitive?.contentOrNull
                _state.update { s ->
                    val list = s.sideChat.messages.toMutableList()
                    if (msgObj != null) {
                        val parsed = runCatching { api.json.decodeFromJsonElement<PiMessage>(msgObj) }.getOrNull()
                        if (parsed != null) {
                            if (list.isNotEmpty() && list.last().role == "assistant") list[list.lastIndex] = parsed
                            else list.add(parsed)
                            return@update s.copy(sideChat = s.sideChat.copy(messages = list, pendingText = ""))
                        }
                    }
                    if (!delta.isNullOrEmpty() && list.isNotEmpty() && list.last().role == "assistant") {
                        val last = list.last()
                        list[list.lastIndex] = last.copy(content = JsonPrimitive(last.plainText() + delta))
                        s.copy(sideChat = s.sideChat.copy(messages = list, pendingText = ""))
                    } else s
                }
            }
            "message_end" -> {
                val msgObj = ev["message"] as? JsonObject ?: return
                val msg = runCatching { api.json.decodeFromJsonElement<PiMessage>(msgObj) }.getOrNull() ?: return
                _state.update { s ->
                    val list = s.sideChat.messages.toMutableList()
                    if (msg.role == "assistant" && list.isNotEmpty() && list.last().role == "assistant") {
                        list[list.lastIndex] = msg
                    } else if (msg.role != "user") {
                        list.add(msg)
                    }
                    s.copy(sideChat = s.sideChat.copy(messages = list))
                }
            }
            "agent_end", "agent_settled", "host_pi_exited" -> {
                val willRetry = ev["willRetry"]?.jsonPrimitive?.booleanOrNull == true
                if (!willRetry) {
                    _state.update { it.copy(sideChat = it.sideChat.copy(running = false, pendingText = "")) }
                }
            }
        }
    }
}
