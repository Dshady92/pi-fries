package com.fries.pidesk.data

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import java.util.Locale
import kotlin.math.abs

fun toSlash(p: String?): String = (p ?: "").replace('\\', '/')

fun normCwd(p: String?): String = toSlash(p).trimEnd('/').lowercase(Locale.ROOT)

fun projectName(cwd: String?): String {
    val clean = toSlash(cwd).trimEnd('/')
    val parts = clean.split('/').filter { it.isNotEmpty() }
    return parts.lastOrNull() ?: clean.ifEmpty { "未命名项目" }
}

fun displayCwd(cwd: String?): String {
    val clean = toSlash(cwd)
    return clean.replace(Regex("^[A-Za-z]:/Users/[^/]+"), "~")
        .replace(Regex("^/home/[^/]+"), "~")
        .replace(Regex("^/Users/[^/]+"), "~")
}

private val ANSI_RE = Regex("\u001B\\[[0-9;]*[A-Za-z]")
fun stripAnsi(s: String?): String = (s ?: "").replace(ANSI_RE, "")

fun relTime(ms: Long): String {
    if (ms <= 0L) return ""
    val diff = (System.currentTimeMillis() - ms).coerceAtLeast(0L)
    val sec = diff / 1000
    return when {
        sec < 60 -> "刚刚"
        sec < 3600 -> "${sec / 60} 分钟前"
        sec < 86400 -> "${sec / 3600} 小时前"
        sec < 86400 * 30 -> "${sec / 86400} 天前"
        else -> "${sec / (86400 * 30)} 月前"
    }
}

fun formatDuration(ms: Long?): String {
    if (ms == null || ms < 0) return ""
    return when {
        ms < 1000 -> "${ms}ms"
        ms < 60_000 -> String.format(Locale.US, "%.1fs", ms / 1000.0)
        else -> "${ms / 60_000}m ${(ms % 60_000) / 1000}s"
    }
}

fun formatTokens(n: Long?): String {
    val v = n ?: return "0"
    return when {
        v >= 1_000_000 -> String.format(Locale.US, "%.1fM", v / 1_000_000.0)
        v >= 1_000 -> String.format(Locale.US, "%.1fK", v / 1_000.0)
        else -> v.toString()
    }
}

fun formatContextWindow(n: Int?): String {
    if (n == null || n <= 0) return ""
    return when {
        n >= 1_000_000 -> "${n / 1_000_000}M"
        n >= 1_000 -> "${n / 1_000}K"
        else -> n.toString()
    }
}

fun backendShortLabel(backendId: String?): String {
    val id = (backendId ?: "pi").lowercase(Locale.ROOT)
    return when {
        id == "pi" -> "PI"
        id.contains("agy") -> "AGY"
        id.contains("codex") || id.contains("cdx") -> "CDX"
        id.contains("opencode") || id.contains("oc") -> "OC"
        id.contains("gemini") || id.contains("gm") -> "GM"
        else -> id.removePrefix("acp:").take(3).uppercase(Locale.ROOT)
    }
}

// ---- Tool categorization & 1-line summary ----
enum class ToolCategory { EXEC, READ, EDIT, SEARCH, WEB, TODO, AGENT, OTHER }

fun categorizeTool(name: String): ToolCategory {
    val n = name.lowercase(Locale.ROOT)
    return when {
        n.contains("bash") || n.contains("exec") || n.contains("shell") || n.contains("command") || n.contains("terminal") -> ToolCategory.EXEC
        n.contains("todo") || n.contains("step") || n.contains("task_list") -> ToolCategory.TODO
        n.contains("read") || n.contains("view") || n.contains("cat") || n.contains("list_dir") || n.contains("ls") -> ToolCategory.READ
        n.contains("edit") || n.contains("write") || n.contains("patch") || n.contains("create") || n.contains("replace") -> ToolCategory.EDIT
        n.contains("grep") || n.contains("search") || n.contains("find") || n.contains("glob") -> ToolCategory.SEARCH
        n.contains("web") || n.contains("fetch") || n.contains("http") || n.contains("url") -> ToolCategory.WEB
        n.contains("agent") || n.contains("subagent") || n.contains("swarm") || n.contains("team") -> ToolCategory.AGENT
        else -> ToolCategory.OTHER
    }
}

fun summarizeToolArgs(name: String, args: JsonObject?): String {
    if (args == null) return ""
    val keys = listOf("CommandLine", "command", "cmd", "Path", "path", "file_path", "filePath", "query", "pattern", "url", "Role", "Prompt", "Description", "subject")
    for (k in keys) {
        val v = (args[k] as? JsonPrimitive)?.contentOrNull?.trim()
        if (!v.isNullOrEmpty()) {
            return v.lineSequence().firstOrNull()?.take(110).orEmpty()
        }
    }
    return args.entries.firstOrNull()?.let { (k, v) ->
        val s = (v as? JsonPrimitive)?.contentOrNull ?: v.toString()
        "$k: ${s.take(80)}"
    }.orEmpty()
}

// ---- Todo extraction (faithful port of web/src/lib/todos.ts) ----
private val TODO_TOOL_RE = Regex("^(todo|todowrite|todo_write|update_steps|write_todos|manage_todos|task_list)$", RegexOption.IGNORE_CASE)

fun isTodoTool(name: String, args: JsonObject?): Boolean {
    if (TODO_TOOL_RE.matches(name.trim())) return true
    if (args != null) {
        val arr = (args["steps"] as? JsonArray) ?: (args["todos"] as? JsonArray)
        if (arr != null && arr.isNotEmpty()) {
            val first = arr.firstOrNull() as? JsonObject
            if (first != null && first.containsKey("status") &&
                (first.containsKey("title") || first.containsKey("content") || first.containsKey("subject"))
            ) {
                return true
            }
        }
    }
    return false
}

private fun normTodoStatus(raw: String?): String? {
    val s = (raw ?: "").trim().lowercase(Locale.ROOT)
    return when (s) {
        "completed", "done", "x", "complete" -> "completed"
        "in_progress", "in-progress", "running", "active", "working" -> "in_progress"
        "cancelled", "canceled", "skipped", "failed" -> "cancelled"
        "deleted" -> null
        else -> "pending"
    }
}

private fun parseTodoArray(arr: JsonArray): List<TodoItem> {
    val out = mutableListOf<TodoItem>()
    arr.forEachIndexed { idx, el ->
        val obj = el as? JsonObject ?: return@forEachIndexed
        val content = obj["content"]?.jsonPrimitive?.contentOrNull
            ?: obj["title"]?.jsonPrimitive?.contentOrNull
            ?: obj["subject"]?.jsonPrimitive?.contentOrNull
            ?: obj["description"]?.jsonPrimitive?.contentOrNull
            ?: return@forEachIndexed
        val st = normTodoStatus(obj["status"]?.jsonPrimitive?.contentOrNull) ?: return@forEachIndexed
        out += TodoItem(
            id = obj["id"]?.jsonPrimitive?.contentOrNull ?: "t_$idx",
            content = content,
            status = st,
            activeForm = obj["activeForm"]?.jsonPrimitive?.contentOrNull,
            priority = obj["priority"]?.jsonPrimitive?.contentOrNull,
        )
    }
    return out
}

private fun parsePlanMarkdown(text: String): List<TodoItem>? {
    if (!text.contains("Plan:") && !text.contains("- [")) return null
    val lines = text.lines()
    val items = mutableListOf<TodoItem>()
    val re = Regex("^\\s*[-*]\\s+\\[([^\\]]+)\\]\\s+(.+)$")
    lines.forEachIndexed { i, line ->
        val m = re.matchEntire(line) ?: return@forEachIndexed
        val rawStatus = m.groupValues[1].trim()
        val body = m.groupValues[2].trim()
        val status = when (rawStatus.lowercase(Locale.ROOT)) {
            "x", "done", "completed" -> "completed"
            "in_progress", "in-progress", "~", "/" -> "in_progress"
            "-", "cancelled", "skipped" -> "cancelled"
            else -> "pending"
        }
        items += TodoItem(id = "md_$i", content = body, status = status)
    }
    return if (items.isEmpty()) null else items
}

fun extractTodosFromTool(name: String, args: JsonObject?, resultDetails: JsonObject?, resultText: String?): List<TodoItem>? {
    if (!isTodoTool(name, args)) return null
    if (resultDetails != null) {
        if (resultDetails["action"]?.jsonPrimitive?.contentOrNull == "clear") return emptyList()
        val arr = (resultDetails["tasks"] as? JsonArray)
            ?: (resultDetails["todos"] as? JsonArray)
            ?: (resultDetails["steps"] as? JsonArray)
        if (arr != null) return parseTodoArray(arr)
    }
    if (!resultText.isNullOrBlank()) {
        parsePlanMarkdown(resultText)?.let { return it }
    }
    if (args != null) {
        if (args["action"]?.jsonPrimitive?.contentOrNull == "clear") return emptyList()
        val arr = (args["steps"] as? JsonArray)
            ?: (args["todos"] as? JsonArray)
            ?: if (args["action"]?.jsonPrimitive?.contentOrNull == "create") args["tasks"] as? JsonArray else null
        if (arr != null) return parseTodoArray(arr)
    }
    return null
}

fun extractTodosFromMessages(messages: List<PiMessage>): List<TodoItem> {
    var latest: List<TodoItem> = emptyList()
    val callArgs = mutableMapOf<String, Pair<String, JsonObject?>>()
    for (m in messages) {
        if (m.role == "assistant") {
            for (b in m.parsedBlocks()) {
                if (b.type == "toolCall") {
                    callArgs[b.toolCallId] = b.toolName to b.arguments
                    extractTodosFromTool(b.toolName, b.arguments, null, null)?.let { latest = it }
                }
            }
        } else if (m.role == "toolResult") {
            val id = m.toolCallId.orEmpty()
            val pair = callArgs[id]
            val tName = m.toolName ?: pair?.first.orEmpty()
            extractTodosFromTool(tName, pair?.second, m.details, m.plainText())?.let { latest = it }
        }
    }
    return latest
}

// ---- Output file extraction (faithful port of web/src/lib/outputs.ts) ----
private val OUTPUT_DOC_EXTS = setOf("md", "pdf", "html", "htm", "docx", "xlsx", "csv", "pptx", "txt", "rtf")
private val PATH_TOKEN_RE = Regex("(?:file://+|[A-Za-z]:[/\\\\]|/)?[^\\s`\"'()<>\\[\\]]+\\.(?:md|pdf|html|htm|docx|xlsx|csv|pptx|txt|rtf)", RegexOption.IGNORE_CASE)

fun extractOutputFiles(runMessages: List<PiMessage>): List<OutputFileRef> {
    val found = linkedMapOf<String, OutputFileRef>()
    fun add(rawPath: String, fromWrite: Boolean) {
        val clean = rawPath.trim().removePrefix("file:///").removePrefix("file://").trim('`', '"', '\'', '(', ')')
        if (clean.length < 3 || clean.startsWith("http://") || clean.startsWith("https://")) return
        val ext = clean.substringAfterLast('.', "").lowercase(Locale.ROOT)
        if (ext !in OUTPUT_DOC_EXTS) return
        val norm = toSlash(clean).lowercase(Locale.ROOT)
        val name = toSlash(clean).substringAfterLast('/')
        val existing = found[norm]
        if (existing == null || (fromWrite && !existing.fromWriteTool)) {
            found[norm] = OutputFileRef(path = clean, name = name, ext = ext, fromWriteTool = fromWrite)
        }
    }

    for (m in runMessages) {
        if (m.role != "assistant") continue
        for (b in m.parsedBlocks()) {
            if (b.type == "toolCall" && categorizeTool(b.toolName) == ToolCategory.EDIT) {
                val p = (b.arguments?.get("Path") ?: b.arguments?.get("path") ?: b.arguments?.get("file_path"))
                    ?.let { (it as? JsonPrimitive)?.contentOrNull }
                if (!p.isNullOrBlank()) add(p, true)
            } else if (b.type == "text") {
                PATH_TOKEN_RE.findAll(b.text).forEach { match -> add(match.value, false) }
            }
        }
    }
    return found.values
        .sortedByDescending { it.fromWriteTool }
        .take(6)
}

// ---- Turn grouping (faithful port of Messages.tsx groupRuns) ----
sealed interface ChatItem {
    data class UserMsg(val index: Int, val msg: PiMessage) : ChatItem
    data class CustomMsg(val index: Int, val msg: PiMessage) : ChatItem
    data class AssistantRun(
        val key: String,
        val messages: List<PiMessage>,
        val toolCount: Int,
        val isLive: Boolean,
    ) : ChatItem
}

fun groupRuns(messages: List<PiMessage>, running: Boolean): List<ChatItem> {
    val items = mutableListOf<ChatItem>()
    val buf = mutableListOf<PiMessage>()
    var runStartIdx = 0

    fun flushRun(isLast: Boolean) {
        if (buf.isEmpty()) return
        var toolCount = 0
        for (m in buf) {
            if (m.role == "assistant") {
                toolCount += m.parsedBlocks().count { it.type == "toolCall" }
            }
        }
        items += ChatItem.AssistantRun(
            key = "run_${runStartIdx}_${buf.size}",
            messages = buf.toList(),
            toolCount = toolCount,
            isLive = isLast && running,
        )
        buf.clear()
    }

    messages.forEachIndexed { idx, m ->
        when (m.role) {
            "user" -> {
                flushRun(false)
                items += ChatItem.UserMsg(idx, m)
            }
            "custom" -> {
                if (m.display != false) {
                    flushRun(false)
                    items += ChatItem.CustomMsg(idx, m)
                }
            }
            else -> {
                if (buf.isEmpty()) runStartIdx = idx
                buf += m
            }
        }
    }
    flushRun(true)
    return items
}

fun isColorLight(argb: Long): Boolean {
    val r = ((argb shr 16) and 0xFF) / 255.0
    val g = ((argb shr 8) and 0xFF) / 255.0
    val b = (argb and 0xFF) / 255.0
    val lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    return abs(lum) > 0.62
}
