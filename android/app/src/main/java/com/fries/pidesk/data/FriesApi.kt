package com.fries.pidesk.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

class ApiException(
    val status: Int,
    override val message: String,
    val needPair: Boolean = false,
    val notFound: Boolean = false,
    val needsCommit: Boolean = false,
) : Exception(message)

class FriesApi {
    val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        coerceInputValues = true
    }

    val okHttp: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .build()

    @Volatile var baseUrl: String = ""
        private set
    @Volatile var token: String = ""
        private set

    fun configure(baseUrl: String, token: String) {
        this.baseUrl = baseUrl.trim().trimEnd('/')
        this.token = token.trim()
    }

    fun isConfigured(): Boolean = baseUrl.isNotBlank()

    fun enc(v: String): String = URLEncoder.encode(v, "UTF-8")

    fun mediaUrl(localPath: String, cwd: String? = null): String {
        var clean = localPath.trim().removePrefix("<").removeSuffix(">")
        clean = clean.replace(Regex("^file://localhost/", RegexOption.IGNORE_CASE), "")
            .replace(Regex("^file:///", RegexOption.IGNORE_CASE), "")
            .replace(Regex("^file://", RegexOption.IGNORE_CASE), "")
        val qs = buildString {
            append("path=").append(enc(clean))
            if (!cwd.isNullOrBlank()) append("&cwd=").append(enc(cwd))
            if (token.isNotBlank()) append("&token=").append(enc(token))
        }
        return "$baseUrl/api/media?$qs"
    }

    fun docPreviewUrl(localPath: String, cwd: String? = null): String {
        var clean = localPath.trim().removePrefix("<").removeSuffix(">")
        clean = clean.replace(Regex("^file://localhost/", RegexOption.IGNORE_CASE), "")
            .replace(Regex("^file:///", RegexOption.IGNORE_CASE), "")
            .replace(Regex("^file://", RegexOption.IGNORE_CASE), "")
        val qs = buildString {
            append("path=").append(enc(clean))
            if (!cwd.isNullOrBlank()) append("&cwd=").append(enc(cwd))
            if (token.isNotBlank()) append("&token=").append(enc(token))
        }
        return "$baseUrl/api/doc-preview?$qs"
    }

    fun wsUrl(): String {
        val wsBase = when {
            baseUrl.startsWith("https://") -> "wss://" + baseUrl.removePrefix("https://")
            baseUrl.startsWith("http://") -> "ws://" + baseUrl.removePrefix("http://")
            else -> "ws://$baseUrl"
        }
        return if (token.isNotBlank()) "$wsBase/ws?token=${enc(token)}" else "$wsBase/ws"
    }

    suspend fun getJson(path: String): JsonObject = request("GET", path, null)

    suspend fun postJson(path: String, body: JsonObject = buildJsonObject {}): JsonObject =
        request("POST", path, body)

    private suspend fun request(method: String, path: String, body: JsonObject?): JsonObject =
        withContext(Dispatchers.IO) {
            if (baseUrl.isBlank()) throw ApiException(0, "未配置服务器地址")
            val url = "$baseUrl/api$path"
            val builder = Request.Builder().url(url)
            if (token.isNotBlank()) {
                builder.header("X-Pi-Desk-Token", token)
            }
            if (method == "POST") {
                val media = "application/json; charset=utf-8".toMediaType()
                builder.post((body?.toString() ?: "{}").toRequestBody(media))
            } else {
                builder.get()
            }
            okHttp.newCall(builder.build()).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                val parsed = runCatching {
                    if (raw.isBlank()) buildJsonObject {} else json.parseToJsonElement(raw).jsonObject
                }.getOrElse {
                    buildJsonObject { put("raw", raw) }
                }
                if (!resp.isSuccessful) {
                    val err = parsed["error"]?.jsonPrimitive?.contentOrNull
                        ?: parsed["raw"]?.jsonPrimitive?.contentOrNull
                        ?: "HTTP ${resp.code}"
                    throw ApiException(
                        status = resp.code,
                        message = err,
                        needPair = parsed["needPair"]?.jsonPrimitive?.booleanOrNull == true || resp.code == 401,
                        notFound = parsed["notFound"]?.jsonPrimitive?.booleanOrNull == true,
                        needsCommit = parsed["needsCommit"]?.jsonPrimitive?.booleanOrNull == true,
                    )
                }
                parsed
            }
        }

    // ---- Pairing ----
    suspend fun pairStatus(): PairStatusRes =
        json.decodeFromJsonElement(getJson("/pair/status"))

    suspend fun pairWithCode(code: String, name: String): String {
        val res = postJson("/pair/code", buildJsonObject {
            put("code", code)
            put("name", name)
        })
        return res["token"]?.jsonPrimitive?.contentOrNull.orEmpty()
    }

    suspend fun startPairRequest(name: String): String {
        val res = postJson("/pair/request", buildJsonObject { put("name", name) })
        return res["id"]?.jsonPrimitive?.contentOrNull.orEmpty()
    }

    suspend fun pollPairRequest(id: String): Pair<String, String?> {
        val res = getJson("/pair/poll?id=${enc(id)}")
        val status = res["status"]?.jsonPrimitive?.contentOrNull ?: "pending"
        val tok = res["token"]?.jsonPrimitive?.contentOrNull
        return status to tok
    }

    // ---- Devices ----
    suspend fun listDevices(): DevicesRes = json.decodeFromJsonElement(getJson("/devices"))
    suspend fun createPairCode(): PairCodeInfo = json.decodeFromJsonElement(postJson("/devices/code"))
    suspend fun approvePairRequest(id: String, allow: Boolean) {
        postJson("/devices/approve", buildJsonObject {
            put("id", id)
            put("allow", allow)
        })
    }

    suspend fun revokeDevice(id: String) {
        postJson("/devices/revoke", buildJsonObject { put("id", id) })
    }

    // ---- Core lists ----
    suspend fun listBackends(): List<BackendInfo> {
        val res = getJson("/backends")
        val arr = res["backends"] as? JsonArray ?: return emptyList()
        return arr.mapNotNull { runCatching { json.decodeFromJsonElement<BackendInfo>(it) }.getOrNull() }
    }

    suspend fun listSessions(): List<SessionSummary> {
        val res = getJson("/sessions")
        val arr = res["sessions"] as? JsonArray ?: return emptyList()
        return arr.mapNotNull { runCatching { json.decodeFromJsonElement<SessionSummary>(it) }.getOrNull() }
    }

    suspend fun listArchived(): Set<String> {
        val res = getJson("/archived")
        val arr = res["files"] as? JsonArray ?: return emptySet()
        return arr.mapNotNull { it.jsonPrimitive.contentOrNull?.lowercase() }.toSet()
    }

    suspend fun listProjects(): List<String> {
        val res = getJson("/projects")
        val arr = res["projects"] as? JsonArray ?: return emptyList()
        return arr.mapNotNull { it.jsonPrimitive.contentOrNull }
    }

    suspend fun addProject(cwd: String, create: Boolean = false): List<String> {
        val res = postJson("/projects/add", buildJsonObject {
            put("cwd", cwd)
            put("create", create)
        })
        val arr = res["projects"] as? JsonArray ?: return emptyList()
        return arr.mapNotNull { it.jsonPrimitive.contentOrNull }
    }

    suspend fun removeProject(cwd: String): List<String> {
        val res = postJson("/projects/remove", buildJsonObject { put("cwd", cwd) })
        val arr = res["projects"] as? JsonArray ?: return emptyList()
        return arr.mapNotNull { it.jsonPrimitive.contentOrNull }
    }

    suspend fun listProjectDirs(path: String? = null): ProjectDirsResult {
        val qs = if (path.isNullOrBlank()) "" else "?path=${enc(path)}"
        return json.decodeFromJsonElement(getJson("/projects/dirs$qs"))
    }

    suspend fun setArchive(file: String, archived: Boolean) {
        postJson("/archive", buildJsonObject {
            put("file", file)
            put("archived", archived)
        })
    }

    suspend fun renameSession(cwd: String, file: String, name: String) {
        postJson("/rename", buildJsonObject {
            put("cwd", cwd)
            put("file", file)
            put("name", name)
        })
    }

    // ---- Session Open / Create / Fork ----
    data class OpenSessionResult(
        val unchanged: Boolean = false,
        val session: SessionSummary? = null,
        val state: SessionState? = null,
        val messages: List<PiMessage> = emptyList(),
        val start: Int = 0,
        val total: Int = 0,
        val hasMore: Boolean = false,
        val stats: SessionStats? = null,
        val todos: List<TodoItem> = emptyList(),
        val running: Boolean = false,
        val spawning: Boolean = false,
        val mtimeMs: Long = 0L,
        val size: Long = 0L,
    )

    suspend fun openSession(
        file: String,
        before: Int? = null,
        limit: Int = 80,
    ): OpenSessionResult {
        val body = buildJsonObject {
            put("file", file)
            put("limit", limit)
            if (before != null) put("before", before)
        }
        val res = postJson("/open", body)
        val unchanged = res["unchanged"]?.jsonPrimitive?.booleanOrNull == true
        val msgs = (res["messages"] as? JsonArray)?.mapNotNull {
            runCatching { json.decodeFromJsonElement<PiMessage>(it) }.getOrNull()
        } ?: emptyList()
        val todos = (res["todos"] as? JsonArray)?.mapNotNull {
            runCatching { json.decodeFromJsonElement<TodoItem>(it) }.getOrNull()
        } ?: emptyList()
        return OpenSessionResult(
            unchanged = unchanged,
            session = res["session"]?.let { runCatching { json.decodeFromJsonElement<SessionSummary>(it) }.getOrNull() },
            state = res["state"]?.let { runCatching { json.decodeFromJsonElement<SessionState>(it) }.getOrNull() },
            messages = msgs,
            start = res["start"]?.jsonPrimitive?.intOrNull ?: 0,
            total = res["total"]?.jsonPrimitive?.intOrNull ?: msgs.size,
            hasMore = res["hasMore"]?.jsonPrimitive?.booleanOrNull ?: ((res["start"]?.jsonPrimitive?.intOrNull ?: 0) > 0),
            stats = res["stats"]?.let { runCatching { json.decodeFromJsonElement<SessionStats>(it) }.getOrNull() },
            todos = todos,
            running = res["running"]?.jsonPrimitive?.booleanOrNull == true,
            spawning = res["spawning"]?.jsonPrimitive?.booleanOrNull == true,
            mtimeMs = res["mtimeMs"]?.jsonPrimitive?.longOrNull ?: 0L,
            size = res["size"]?.jsonPrimitive?.longOrNull ?: 0L,
        )
    }

    suspend fun createNewSession(
        cwd: String,
        backend: String? = null,
        isolate: String? = null,
    ): SessionState {
        val res = postJson("/new", buildJsonObject {
            put("cwd", cwd)
            if (!backend.isNullOrBlank()) put("backend", backend)
            if (!isolate.isNullOrBlank()) put("isolate", isolate)
        })
        val st = res["state"] ?: return SessionState()
        return runCatching { json.decodeFromJsonElement<SessionState>(st) }.getOrDefault(SessionState())
    }

    suspend fun forkSession(file: String, upToIndex: Int? = null, title: String? = null): SessionSummary? {
        val res = postJson("/fork", buildJsonObject {
            put("file", file)
            if (upToIndex != null) put("up_to_index", upToIndex)
            if (!title.isNullOrBlank()) put("title", title)
        })
        return res["session"]?.let { runCatching { json.decodeFromJsonElement<SessionSummary>(it) }.getOrNull() }
    }

    // ---- Chat & Control ----
    suspend fun sendPrompt(
        cwd: String,
        file: String?,
        text: String,
        images: List<AttachedImage> = emptyList(),
        mode: String = "prompt",
        model: ModelRef? = null,
        thinking: String? = null,
    ): JsonObject {
        val body = buildJsonObject {
            put("cwd", cwd)
            if (!file.isNullOrBlank()) put("file", file)
            put("text", text)
            put("mode", mode)
            if (images.isNotEmpty()) {
                put("images", JsonArray(images.map { img ->
                    buildJsonObject {
                        put("type", "image")
                        put("data", img.base64)
                        put("mimeType", img.mimeType)
                    }
                }))
            }
            if (mode == "prompt") {
                if (model != null && model.provider.isNotBlank() && model.id.isNotBlank()) {
                    put("model", buildJsonObject {
                        put("provider", model.provider)
                        put("model", model.id)
                    })
                }
                if (!thinking.isNullOrBlank()) {
                    put("thinking", thinking)
                }
            }
        }
        return postJson("/prompt", body)
    }

    suspend fun abort(cwd: String, file: String?) {
        postJson("/abort", buildJsonObject {
            put("cwd", cwd)
            if (!file.isNullOrBlank()) put("file", file)
        })
    }

    suspend fun clearQueue(cwd: String, file: String?) {
        postJson("/clear-queue", buildJsonObject {
            put("cwd", cwd)
            if (!file.isNullOrBlank()) put("file", file)
        })
    }

    suspend fun listModels(cwd: String, backend: String = "pi", refresh: Boolean = false): List<ModelInfo> {
        val res = getJson("/models?cwd=${enc(cwd)}&backend=${enc(backend)}&refresh=$refresh")
        val arr = res["models"] as? JsonArray ?: return emptyList()
        return arr.mapNotNull { runCatching { json.decodeFromJsonElement<ModelInfo>(it) }.getOrNull() }
    }

    suspend fun setModel(cwd: String, file: String?, provider: String, model: String) {
        postJson("/model", buildJsonObject {
            put("cwd", cwd)
            if (!file.isNullOrBlank()) put("file", file)
            put("provider", provider)
            put("model", model)
        })
    }

    suspend fun setMode(cwd: String, file: String, mode: String) {
        postJson("/mode", buildJsonObject {
            put("cwd", cwd)
            put("file", file)
            put("mode", mode)
        })
    }

    suspend fun setThinking(cwd: String, file: String?, level: String) {
        postJson("/thinking", buildJsonObject {
            put("cwd", cwd)
            if (!file.isNullOrBlank()) put("file", file)
            put("level", level)
        })
    }

    suspend fun listCommands(cwd: String, backend: String = "pi"): List<SlashCommand> {
        val res = getJson("/commands?cwd=${enc(cwd)}&backend=${enc(backend)}")
        val arr = res["commands"] as? JsonArray ?: return emptyList()
        return arr.mapNotNull { runCatching { json.decodeFromJsonElement<SlashCommand>(it) }.getOrNull() }
    }

    suspend fun runSlash(cwd: String, file: String?, command: String): JsonObject =
        postJson("/slash", buildJsonObject {
            put("cwd", cwd)
            if (!file.isNullOrBlank()) put("file", file)
            put("command", command)
        })

    suspend fun answerUi(req: UiReq, payloadFields: Map<String, JsonElement>) {
        postJson("/ui", buildJsonObject {
            put("cwd", req.cwd)
            if (req.src.isNotBlank()) put("file", req.src)
            put("payload", buildJsonObject {
                put("type", "extension_ui_response")
                put("id", req.id)
                payloadFields.forEach { (k, v) -> put(k, v) }
            })
        })
    }

    suspend fun getAttention(): Pair<List<UiReq>, List<PairReq>> {
        val res = getJson("/attention")
        val uiReqs = (res["uiReqs"] as? JsonArray)?.mapNotNull { el ->
            val obj = el as? JsonObject ?: return@mapNotNull null
            val id = obj["id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            val fileRaw = obj["file"]?.jsonPrimitive?.contentOrNull ?: ""
            UiReq(
                id = id,
                file = fileRaw.lowercase(),
                src = fileRaw,
                cwd = obj["cwd"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                method = obj["method"]?.jsonPrimitive?.contentOrNull ?: "confirm",
                title = obj["title"]?.jsonPrimitive?.contentOrNull,
                message = obj["message"]?.jsonPrimitive?.contentOrNull,
                options = (obj["options"] as? JsonArray)?.mapNotNull { it.jsonPrimitive.contentOrNull },
                placeholder = obj["placeholder"]?.jsonPrimitive?.contentOrNull,
                prefill = obj["prefill"]?.jsonPrimitive?.contentOrNull,
                createdAt = obj["createdAt"]?.jsonPrimitive?.longOrNull,
            )
        } ?: emptyList()
        val pairReqs = (res["pairReqs"] as? JsonArray)?.mapNotNull {
            runCatching { json.decodeFromJsonElement<PairReq>(it) }.getOrNull()
        } ?: emptyList()
        return uiReqs to pairReqs
    }

    // ---- Files, Git & Worktrees ----
    suspend fun listFiles(cwd: String, path: String = ""): List<FileEntry> {
        val res = getJson("/files?cwd=${enc(cwd)}&path=${enc(path)}")
        val arr = res["entries"] as? JsonArray ?: return emptyList()
        return arr.mapNotNull { runCatching { json.decodeFromJsonElement<FileEntry>(it) }.getOrNull() }
    }

    suspend fun readFile(cwd: String, path: String): FileReadResult =
        json.decodeFromJsonElement(getJson("/file?cwd=${enc(cwd)}&path=${enc(path)}"))

    suspend fun gitStatus(cwd: String): GitStatusResult =
        json.decodeFromJsonElement(getJson("/git?cwd=${enc(cwd)}"))

    suspend fun readDiff(cwd: String, path: String): String {
        val res = getJson("/diff?cwd=${enc(cwd)}&path=${enc(path)}")
        return res["diff"]?.jsonPrimitive?.contentOrNull.orEmpty()
    }

    suspend fun gitRevert(cwd: String, path: String? = null, all: Boolean = false) {
        postJson("/git/revert", buildJsonObject {
            put("cwd", cwd)
            if (!path.isNullOrBlank()) put("path", path)
            if (all) put("all", true)
        })
    }

    suspend fun listWorktrees(cwd: String): WorktreeListResult =
        json.decodeFromJsonElement(getJson("/worktrees?cwd=${enc(cwd)}"))

    suspend fun createWorktree(cwd: String, name: String? = null): WorktreeEntry {
        val res = postJson("/worktree/create", buildJsonObject {
            put("cwd", cwd)
            if (!name.isNullOrBlank()) put("name", name)
            put("runSetup", true)
        })
        return json.decodeFromJsonElement(res["worktree"]!!)
    }

    suspend fun mergeWorktree(
        cwd: String,
        worktreePath: String,
        mode: String = "merge",
        autoCommit: Boolean = true,
        cleanup: Boolean = true,
    ): JsonObject = postJson("/worktree/merge", buildJsonObject {
        put("cwd", cwd)
        put("worktreePath", worktreePath)
        put("mode", mode)
        put("autoCommit", autoCommit)
        put("cleanup", cleanup)
    })

    suspend fun removeWorktree(cwd: String, worktreePath: String, deleteBranch: Boolean = true, force: Boolean = false) {
        postJson("/worktree/remove", buildJsonObject {
            put("cwd", cwd)
            put("worktreePath", worktreePath)
            put("deleteBranch", deleteBranch)
            put("force", force)
        })
    }

    // ---- SideChat & Activity ----
    suspend fun listSideChats(parentFile: String): List<SideChatEntry> {
        val res = getJson("/sidechats?parent=${enc(parentFile)}")
        val arr = res["chats"] as? JsonArray ?: return emptyList()
        return arr.mapNotNull { runCatching { json.decodeFromJsonElement<SideChatEntry>(it) }.getOrNull() }
    }

    suspend fun registerSideChat(parent: String, file: String, title: String) {
        postJson("/sidechat/register", buildJsonObject {
            put("parent", parent)
            put("file", file)
            put("title", title)
        })
    }

    suspend fun deleteSideChat(file: String) {
        postJson("/sidechat/delete", buildJsonObject {
            put("file", file)
            put("purge", true)
        })
    }

    suspend fun getActivity(): ActivitySnapshot =
        json.decodeFromJsonElement(getJson("/activity"))

    // ---- Teams ----
    suspend fun listTeams(): List<TeamSummary> {
        val res = getJson("/teams")
        val arr = res["teams"] as? JsonArray ?: return emptyList()
        return arr.mapNotNull { runCatching { json.decodeFromJsonElement<TeamSummary>(it) }.getOrNull() }
    }

    suspend fun getTeam(id: String): TeamSnapshot? {
        val res = getJson("/teams/${enc(id)}")
        return res["team"]?.let { runCatching { json.decodeFromJsonElement<TeamSnapshot>(it) }.getOrNull() }
    }

    suspend fun createTeam(body: JsonObject): TeamSnapshot? {
        val res = postJson("/teams", body)
        return res["team"]?.let { runCatching { json.decodeFromJsonElement<TeamSnapshot>(it) }.getOrNull() }
    }

    suspend fun updateTeam(id: String, body: JsonObject): TeamSnapshot? {
        val res = postJson("/teams/${enc(id)}/update", body)
        return res["team"]?.let { runCatching { json.decodeFromJsonElement<TeamSnapshot>(it) }.getOrNull() }
    }

    suspend fun launchTeam(id: String, memberId: String? = null): TeamSnapshot? {
        val res = postJson("/teams/${enc(id)}/launch", buildJsonObject {
            if (!memberId.isNullOrBlank()) put("memberId", memberId)
        })
        return res["team"]?.let { runCatching { json.decodeFromJsonElement<TeamSnapshot>(it) }.getOrNull() }
    }

    suspend fun pauseTeam(id: String) {
        postJson("/teams/${enc(id)}/pause")
    }

    suspend fun resumeTeam(id: String, memberId: String? = null, prompt: String? = null) {
        postJson("/teams/${enc(id)}/resume", buildJsonObject {
            if (!memberId.isNullOrBlank()) put("memberId", memberId)
            if (!prompt.isNullOrBlank()) put("prompt", prompt)
        })
    }

    suspend fun sendTeamMessage(id: String, to: String, text: String) {
        postJson("/teams/${enc(id)}/message", buildJsonObject {
            put("to", to)
            put("text", text)
            put("from", "user")
        })
    }

    suspend fun upsertTeamTask(
        id: String,
        taskId: String? = null,
        subject: String? = null,
        description: String? = null,
        ownerId: String? = null,
        status: String? = null,
    ): TeamSnapshot? {
        val res = postJson("/teams/${enc(id)}/tasks", buildJsonObject {
            if (!taskId.isNullOrBlank()) put("id", taskId)
            if (subject != null) put("subject", subject)
            if (description != null) put("description", description)
            if (ownerId != null) put("ownerId", ownerId)
            if (status != null) put("status", status)
        })
        return res["team"]?.let { runCatching { json.decodeFromJsonElement<TeamSnapshot>(it) }.getOrNull() }
    }

    suspend fun getTeamMemberTranscript(teamId: String, memberId: String): Pair<List<PiMessage>, Boolean> {
        val res = getJson("/teams/${enc(teamId)}/member/${enc(memberId)}/transcript")
        val msgs = (res["messages"] as? JsonArray)?.mapNotNull {
            runCatching { json.decodeFromJsonElement<PiMessage>(it) }.getOrNull()
        } ?: emptyList()
        val running = res["running"]?.jsonPrimitive?.booleanOrNull == true
        return msgs to running
    }

    suspend fun deleteTeam(id: String) {
        postJson("/teams/${enc(id)}/delete")
    }

    // ---- Host Settings: MCP & Backends ----
    suspend fun getMcpConfig(): McpConfigRes = json.decodeFromJsonElement(getJson("/mcp"))

    suspend fun saveMcpConfig(servers: Map<String, JsonObject>, disabled: Map<String, JsonObject>) {
        postJson("/mcp", buildJsonObject {
            put("servers", JsonObject(servers))
            put("disabled", JsonObject(disabled))
        })
    }

    suspend fun getBackendsConfig(): BackendsConfigRes =
        json.decodeFromJsonElement(getJson("/backends/config"))

    suspend fun saveBackendsConfig(backends: List<JsonObject>) {
        postJson("/backends/config", buildJsonObject {
            put("backends", JsonArray(backends))
        })
    }
}

class FriesWsClient(
    private val api: FriesApi,
    private val scope: CoroutineScope,
) {
    private val _events = MutableSharedFlow<JsonObject>(extraBufferCapacity = 256)
    val events: SharedFlow<JsonObject> = _events

    private val _connected = MutableStateFlow(false)
    val connected: StateFlow<Boolean> = _connected

    private var ws: WebSocket? = null
    private var reconnectJob: Job? = null
    private var active = false

    fun start() {
        stop()
        if (!api.isConfigured()) return
        active = true
        connectNow()
    }

    fun stop() {
        active = false
        reconnectJob?.cancel()
        reconnectJob = null
        ws?.close(1000, "client stop")
        ws = null
        _connected.value = false
    }

    private fun connectNow() {
        if (!active || !api.isConfigured()) return
        val reqBuilder = Request.Builder().url(api.wsUrl())
        if (api.token.isNotBlank()) {
            reqBuilder.header("X-Pi-Desk-Token", api.token)
        }
        ws = api.okHttp.newWebSocket(reqBuilder.build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                _connected.value = true
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val obj = runCatching { api.json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
                _events.tryEmit(obj)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                _connected.value = false
                scheduleReconnect()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                _connected.value = false
                scheduleReconnect()
            }
        })
    }

    private fun scheduleReconnect() {
        if (!active) return
        reconnectJob?.cancel()
        reconnectJob = scope.launch {
            delay(2000)
            if (active) connectNow()
        }
    }
}
