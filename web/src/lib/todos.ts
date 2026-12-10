import type { PiMessage, TodoItem, TodoStatus } from "../types";
import { blocksOf, textOf } from "./format";

const TODO_TOOL_RE = /^(todo|todowrite|todo_write|update_steps|write_todos|manage_todos|task_list)$/i;

export function isTodoToolName(name?: string | null): boolean {
  const n = String(name || "").trim();
  if (!n) return false;
  return TODO_TOOL_RE.test(n);
}

/** 结构化识别 todo/steps 参数（兼容 agy ACP 将 update_steps 的 kind 报为 execute/bash 的情况） */
export function hasTodoArgsShape(args?: Record<string, unknown>): boolean {
  if (!args || typeof args !== "object") return false;
  const arr = Array.isArray(args.steps) ? args.steps : Array.isArray(args.todos) ? args.todos : null;
  if (!arr || arr.length === 0) return false;
  return arr.some((item) => {
    if (!item || typeof item !== "object") return false;
    const o = item as Record<string, unknown>;
    const hasText =
      typeof o.title === "string" ||
      typeof o.content === "string" ||
      typeof o.subject === "string" ||
      typeof o.description === "string";
    return hasText && typeof o.status === "string";
  });
}

export function isTodoToolCall(name?: string | null, args?: Record<string, unknown>): boolean {
  return isTodoToolName(name) || hasTodoArgsShape(args);
}

export function normalizeTodoStatus(raw: unknown): TodoStatus | "deleted" {
  const s = String(raw ?? "pending").trim().toLowerCase();
  if (s === "deleted") return "deleted";
  if (s === "completed" || s === "done" || s === "x" || s === "complete") return "completed";
  if (s === "in_progress" || s === "in-progress" || s === "running" || s === "active" || s === "working") {
    return "in_progress";
  }
  if (s === "cancelled" || s === "canceled" || s === "skipped" || s === "failed") return "cancelled";
  return "pending";
}

export function normalizeTodoList(raw: unknown): TodoItem[] {
  if (!Array.isArray(raw)) return [];
  const out: TodoItem[] = [];
  raw.forEach((item, idx) => {
    if (!item || typeof item !== "object") return;
    const o = item as Record<string, unknown>;
    const st = normalizeTodoStatus(o.status);
    if (st === "deleted") return;
    const content = String(
      o.content ?? o.subject ?? o.title ?? o.description ?? o.text ?? "",
    ).trim();
    if (!content) return;
    const rawId = o.id;
    const id =
      typeof rawId === "string" && rawId.trim()
        ? rawId.trim()
        : typeof rawId === "number"
          ? String(rawId)
          : String(idx + 1);
    const activeForm = String(o.activeForm ?? o.active_form ?? "").trim() || undefined;
    const priority = String(o.priority ?? "").trim() || undefined;
    out.push({ id, content, status: st, activeForm, priority });
  });
  return out;
}

/**
 * 解析 Pi rpiv-todo-lean 在 RPC 模式下附加到 toolResult.content 的标准文本快照：
 * Plan:
 * - [ ] 待办步骤
 * - [in_progress] 进行中步骤
 * - [x] 已完成步骤
 */
export function parsePlanMarkdown(text: string): TodoItem[] | null {
  if (!text) return null;
  const idx = text.search(/(?:^|\n)Plan:\s*\n/i);
  if (idx < 0) return null;
  const tail = text.slice(idx).replace(/^\s*Plan:\s*\n/i, "");
  const items: TodoItem[] = [];
  let seq = 1;
  for (const rawLine of tail.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      if (items.length > 0) break;
      continue;
    }
    const m = line.match(/^[-*]\s*\[([^\]]*)\]\s+(.+)$/);
    if (!m) {
      if (items.length > 0) break;
      continue;
    }
    const mark = m[1].trim().toLowerCase();
    const content = m[2].trim();
    if (!content) continue;
    let status: TodoStatus = "pending";
    if (mark === "x" || mark === "done" || mark === "completed") status = "completed";
    else if (mark === "in_progress" || mark === "in-progress" || mark === "-" || mark === "~") status = "in_progress";
    else if (mark === "cancelled" || mark === "canceled" || mark === "skipped" || mark === "!") status = "cancelled";
    items.push({ id: String(seq++), content, status });
  }
  return items.length > 0 ? items : null;
}

export interface TodoExtraction {
  todos: TodoItem[];
  cleared?: boolean;
}

/**
 * 从单次工具调用（参数 + 执行结果）中提取完整任务列表，兼容：
 * - Pi rpiv-todo / rpiv-todo-lean (`toolName="todo"`, `result.details.tasks` 或 `Plan:\n...`)
 * - Antigravity (`update_steps`, `args.steps`)
 * - Claude Code / OpenCode / Gemini CLI (`TodoWrite` / `todowrite` / `write_todos`, `args.todos`)
 */
export function extractTodosFromTool(
  name?: string | null,
  args?: Record<string, unknown>,
  result?: { content?: unknown; details?: Record<string, unknown> },
): TodoExtraction | null {
  const details = result?.details;
  if (details && typeof details === "object") {
    if (String(details.action || "").toLowerCase() === "clear") {
      return { todos: [], cleared: true };
    }
    if (Array.isArray(details.tasks)) {
      return { todos: normalizeTodoList(details.tasks) };
    }
    if (Array.isArray(details.todos)) {
      return { todos: normalizeTodoList(details.todos) };
    }
    if (Array.isArray(details.steps)) {
      return { todos: normalizeTodoList(details.steps) };
    }
  }

  if (result?.content !== undefined) {
    const txt = textOf(result.content as PiMessage["content"]);
    const parsed = parsePlanMarkdown(txt);
    if (parsed) return { todos: parsed };
  }

  const isTodo = isTodoToolCall(name, args);
  if (args && typeof args === "object") {
    if (isTodo && String(args.action || "").toLowerCase() === "clear") {
      return { todos: [], cleared: true };
    }
    // 全量替换型工具：update_steps({steps}), TodoWrite({todos}), write_todos({todos})
    if (hasTodoArgsShape(args) || isTodoToolName(name)) {
      if (Array.isArray(args.steps)) {
        return { todos: normalizeTodoList(args.steps) };
      }
      if (Array.isArray(args.todos)) {
        return { todos: normalizeTodoList(args.todos) };
      }
    }
    // Pi todo 批量创建：仅在没有 result 时作为临时预览
    if (isTodoToolName(name) && String(args.action || "").toLowerCase() === "create" && Array.isArray(args.tasks)) {
      return { todos: normalizeTodoList(args.tasks) };
    }
  }

  return null;
}

/** 从消息列表中顺序扫描，推导最新的任务列表（用于兜底或旧后端兼容） */
export function extractTodosFromMessages(messages: PiMessage[]): TodoItem[] {
  let latest: TodoItem[] = [];
  const callMeta = new Map<string, { name: string; args?: Record<string, unknown> }>();

  for (const m of messages) {
    if (m.role === "assistant") {
      for (const b of blocksOf(m.content)) {
        if (b.type !== "toolCall") continue;
        if (b.id) callMeta.set(b.id, { name: b.name, args: b.arguments });
        if (isTodoToolCall(b.name, b.arguments)) {
          const ex = extractTodosFromTool(b.name, b.arguments);
          if (ex) latest = ex.cleared ? [] : ex.todos;
        }
      }
    } else if (m.role === "toolResult") {
      const meta = m.toolCallId ? callMeta.get(m.toolCallId) : undefined;
      const toolName = m.toolName || meta?.name;
      if (isTodoToolName(toolName) || m.details?.tasks || m.details?.todos) {
        const ex = extractTodosFromTool(toolName, meta?.args, {
          content: m.content,
          details: m.details,
        });
        if (ex) latest = ex.cleared ? [] : ex.todos;
      }
    }
  }
  return latest;
}
