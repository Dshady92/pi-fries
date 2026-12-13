package com.fries.pidesk.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

@Serializable
data class ServerProfile(
    val id: String,
    val name: String,
    val baseUrl: String,
    val token: String = "",
)

@Serializable
data class AppPrefs(
    val themeId: String = "system",
    val accentHex: String = "",
    val bodyFontSize: Float = 14f,
    val codeFontSize: Float = 12.5f,
    val compactDensity: Boolean = false,
    val vibrateOnAttention: Boolean = true,
    val deviceName: String = "",
    val hiddenModels: Map<String, List<String>> = emptyMap(),
)

@Serializable
data class PairStatusRes(
    val authorized: Boolean = false,
    val loopback: Boolean = false,
)

@Serializable
data class DeviceInfo(
    val id: String = "",
    val name: String = "",
    val ip: String = "",
    val createdAt: Long = 0L,
)

@Serializable
data class PairCodeInfo(
    val code: String = "",
    val expiresAt: Long = 0L,
)

@Serializable
data class PairReq(
    val id: String = "",
    val name: String = "",
    val ip: String = "",
    val createdAt: Long = 0L,
)

@Serializable
data class DevicesRes(
    val devices: List<DeviceInfo> = emptyList(),
    val pairCode: PairCodeInfo? = null,
    val pending: List<PairReq> = emptyList(),
)

@Serializable
data class BackendCapabilities(
    val warmStandby: Boolean = false,
    val steer: Boolean = false,
    val followUp: Boolean = false,
    val thinkingLevels: Boolean = false,
    val slashCommands: Boolean = false,
    val images: Boolean = false,
    val diskHistory: Boolean = false,
    val modelPicker: Boolean = false,
)

@Serializable
data class BackendInfo(
    val id: String = "pi",
    val name: String = "Pi",
    val shortName: String = "PI",
    val kind: String = "pi",
    val available: Boolean = true,
    val capabilities: BackendCapabilities = BackendCapabilities(),
)

@Serializable
data class SessionSummary(
    val id: String = "",
    val file: String = "",
    val cwd: String = "",
    val title: String = "",
    @SerialName("mtime_ms") val mtimeMs: Long = 0L,
    val size: Long = 0L,
    val running: Boolean = false,
    val side: Boolean = false,
    val backend: String? = null,
    @SerialName("parent_session") val parentSession: String? = null,
    val isDraft: Boolean = false,
    val useWorktree: Boolean = false,
    val worktreeName: String = "",
)

@Serializable
data class ModelRef(
    val provider: String = "",
    val id: String = "",
    val contextWindow: Int? = null,
)

@Serializable
data class ModelInfo(
    val provider: String = "",
    val id: String = "",
    val name: String? = null,
    val contextWindow: Int? = null,
    val reasoning: Boolean? = null,
)

@Serializable
data class AcpModeOption(
    val id: String = "",
    val name: String? = null,
    val description: String? = null,
)

@Serializable
data class SessionState(
    val model: ModelRef? = null,
    val thinkingLevel: String? = null,
    val mode: String? = null,
    val modes: List<AcpModeOption>? = null,
    val sessionFile: String? = null,
    val sessionId: String? = null,
)

@Serializable
data class MessageCounts(
    val user: Int = 0,
    val assistant: Int = 0,
    @SerialName("tool_calls") val toolCalls: Int = 0,
    @SerialName("tool_results") val toolResults: Int = 0,
    val total: Int = 0,
)

@Serializable
data class TokenCounts(
    val input: Long = 0L,
    val output: Long = 0L,
    @SerialName("cache_read") val cacheRead: Long = 0L,
    @SerialName("cache_write") val cacheWrite: Long = 0L,
    val total: Long = 0L,
)

@Serializable
data class SessionStats(
    val messages: MessageCounts? = null,
    val tokens: TokenCounts? = null,
    val cost: Double? = null,
    @SerialName("cache_hit_rate") val cacheHitRate: Double? = null,
    @SerialName("active_ms") val activeMs: Long? = null,
    @SerialName("context_tokens") val contextTokens: Long? = null,
)

@Serializable
data class PiMessage(
    val role: String = "",
    val content: JsonElement? = null,
    val customType: String? = null,
    val display: Boolean? = null,
    val timestamp: JsonElement? = null,
    val model: String? = null,
    val provider: String? = null,
    val toolCallId: String? = null,
    val toolName: String? = null,
    val details: JsonObject? = null,
    val isError: Boolean? = null,
    val durationMs: Long? = null,
    val stopReason: String? = null,
    val errorMessage: String? = null,
    val usage: JsonObject? = null,
    // client-only flags
    val localOnly: Boolean = false,
    val isSteer: Boolean = false,
)

data class ParsedContentBlock(
    val type: String,
    val text: String = "",
    val thinking: String = "",
    val imageData: String? = null,
    val imageMimeType: String? = null,
    val imageUrl: String? = null,
    val toolCallId: String = "",
    val toolName: String = "",
    val arguments: JsonObject? = null,
)

fun PiMessage.parsedBlocks(): List<ParsedContentBlock> {
    val c = content ?: return emptyList()
    if (c is JsonPrimitive) {
        val s = c.contentOrNull.orEmpty()
        return if (s.isEmpty()) emptyList() else listOf(ParsedContentBlock(type = "text", text = s))
    }
    if (c is JsonArray) {
        return c.mapNotNull { el ->
            val obj = el as? JsonObject ?: return@mapNotNull null
            val type = obj["type"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            when (type) {
                "text" -> ParsedContentBlock(
                    type = "text",
                    text = obj["text"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                )
                "thinking" -> ParsedContentBlock(
                    type = "thinking",
                    thinking = obj["thinking"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                )
                "image" -> ParsedContentBlock(
                    type = "image",
                    imageData = obj["data"]?.jsonPrimitive?.contentOrNull,
                    imageMimeType = obj["mimeType"]?.jsonPrimitive?.contentOrNull,
                    imageUrl = obj["url"]?.jsonPrimitive?.contentOrNull,
                )
                "toolCall" -> ParsedContentBlock(
                    type = "toolCall",
                    toolCallId = obj["id"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    toolName = obj["name"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    arguments = obj["arguments"] as? JsonObject,
                )
                else -> null
            }
        }
    }
    return emptyList()
}

fun PiMessage.plainText(): String {
    return parsedBlocks()
        .filter { it.type == "text" }
        .joinToString("\n") { it.text }
}

data class LiveTool(
    val id: String,
    val name: String,
    val out: String = "",
    val running: Boolean = true,
    val isError: Boolean = false,
    val durationMs: Long? = null,
    val args: JsonObject? = null,
)

@Serializable
data class TodoItem(
    val id: String = "",
    val content: String = "",
    val status: String = "pending", // pending | in_progress | completed | cancelled
    val activeForm: String? = null,
    val priority: String? = null,
)

@Serializable
data class UiReq(
    val id: String = "",
    val file: String = "",
    val src: String = "",
    val cwd: String = "",
    val method: String = "confirm",
    val title: String? = null,
    val message: String? = null,
    val options: List<String>? = null,
    val placeholder: String? = null,
    val prefill: String? = null,
    val createdAt: Long? = null,
)

@Serializable
data class SlashCommand(
    val name: String = "",
    val description: String? = null,
    val source: String? = null,
)

@Serializable
data class WorktreeEntry(
    val path: String = "",
    val branch: String = "",
    val head: String = "",
    val detached: Boolean = false,
    val main: Boolean = false,
    val managed: Boolean = false,
    val dirtyCount: Int = 0,
    val ahead: Int = 0,
    val behind: Int = 0,
)

@Serializable
data class WorktreeListResult(
    val repo: Boolean = false,
    val mainRoot: String = "",
    val mainBranch: String = "",
    val worktrees: List<WorktreeEntry> = emptyList(),
)

@Serializable
data class FileEntry(
    val name: String = "",
    val dir: Boolean = false,
    val size: Long = 0L,
    val ignored: Boolean = false,
)

@Serializable
data class FileReadResult(
    val path: String = "",
    val size: Long = 0L,
    val binary: Boolean = false,
    val truncated: Boolean = false,
    val text: String = "",
)

@Serializable
data class GitStatusResult(
    val repo: Boolean = false,
    val root: String = "",
    val branch: String = "",
    val files: Map<String, String> = emptyMap(),
    val truncated: Boolean = false,
)

@Serializable
data class DirEntry(
    val name: String = "",
    val path: String = "",
)

@Serializable
data class ProjectDirsResult(
    val path: String = "",
    val parent: String? = null,
    val dirs: List<DirEntry> = emptyList(),
)

@Serializable
data class SideChatEntry(
    val file: String = "",
    val title: String? = null,
    val createdAt: Long? = null,
    val lastAt: Long? = null,
    val status: String? = null,
)

@Serializable
data class ActivitySnapshot(
    val running: List<String> = emptyList(),
    val spawning: List<String> = emptyList(),
    @SerialName("active_cwds") val activeCwds: Map<String, String> = emptyMap(),
)

data class TraceItem(
    val id: String,
    val file: String,
    val title: String,
    val startedAt: Long,
    val endedAt: Long? = null,
    val status: String = "running", // running | done | error
    val model: String? = null,
    val toolCount: Int = 0,
)

@Serializable
data class TeamModelRef(
    val provider: String = "",
    val id: String = "",
)

@Serializable
data class TeamMember(
    val id: String = "",
    val name: String = "",
    val role: String = "",
    val backend: String = "pi",
    val model: TeamModelRef? = null,
    val prompt: String = "",
    val sessionFile: String? = null,
    val status: String = "pending",
    val error: String? = null,
    val startedAt: Long? = null,
    val finishedAt: Long? = null,
    val lastSummary: String? = null,
    val workspaceMode: String? = null,
    val cwd: String? = null,
    val worktreeBranch: String? = null,
    val nativeConversationId: String? = null,
)

@Serializable
data class TeamTask(
    val id: String = "",
    val subject: String = "",
    val description: String = "",
    val ownerId: String? = null,
    val status: String = "pending",
    val dependencies: List<String> = emptyList(),
    val result: String? = null,
    val updatedAt: Long = 0L,
)

@Serializable
data class TeamMessage(
    val id: String = "",
    val seq: Int = 0,
    val from: String = "",
    val to: String = "",
    val kind: String = "",
    val text: String = "",
    val timestamp: Long = 0L,
)

@Serializable
data class TeamSummary(
    val id: String = "",
    val name: String = "",
    val goal: String = "",
    val cwd: String = "",
    val source: String = "fries",
    val state: String = "draft",
    val leadFile: String? = null,
    val permissionMode: String? = null,
    val memberCount: Int = 0,
    val runningCount: Int = 0,
    val taskTotal: Int = 0,
    val taskDone: Int = 0,
    val backends: List<String> = emptyList(),
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
)

@Serializable
data class TeamSnapshot(
    val id: String = "",
    val name: String = "",
    val goal: String = "",
    val cwd: String = "",
    val source: String = "fries",
    val state: String = "draft",
    val leadFile: String? = null,
    val permissionMode: String? = null,
    val members: List<TeamMember> = emptyList(),
    val tasks: List<TeamTask> = emptyList(),
    val messages: List<TeamMessage> = emptyList(),
    val runningCount: Int = 0,
    val taskDone: Int = 0,
    val taskTotal: Int = 0,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
)

@Serializable
data class BuiltinBackendConfig(
    val id: String = "",
    val name: String = "",
    @SerialName("short_name") val shortName: String = "",
    val type: String = "acp",
    val command: String = "",
    val args: List<String> = emptyList(),
    val available: Boolean = false,
)

@Serializable
data class CustomBackendConfig(
    val id: String = "",
    val name: String = "",
    @SerialName("short_name") val shortName: String = "",
    val type: String = "acp",
    val command: String = "",
    val args: List<String> = emptyList(),
    val enabled: Boolean = true,
)

@Serializable
data class BackendsConfigRes(
    val path: String = "",
    val builtin: List<BuiltinBackendConfig> = emptyList(),
    val custom: List<JsonObject> = emptyList(),
    val effective: List<BackendInfo> = emptyList(),
)

@Serializable
data class McpConfigRes(
    val path: String = "",
    val servers: Map<String, JsonObject> = emptyMap(),
    val disabled: Map<String, JsonObject> = emptyMap(),
)

data class AttachedImage(
    val id: String,
    val base64: String,
    val mimeType: String,
    val previewBytes: ByteArray,
)

data class QueuedPrompt(
    val id: String,
    val text: String,
    val mode: String, // steer | follow_up
)

data class OutputFileRef(
    val path: String,
    val name: String,
    val ext: String,
    val fromWriteTool: Boolean,
)

data class ToastItem(
    val id: Long,
    val text: String,
    val kind: String = "info", // info | ok | warn | err
)
