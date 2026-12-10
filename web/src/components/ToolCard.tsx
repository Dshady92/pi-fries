import { Fragment, useState } from "react";
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  FileCode2,
  FilePenLine,
  Globe,
  ListTodo,
  Loader2,
  Search,
  Terminal,
  Wrench,
  XCircle,
} from "lucide-react";
import type { LiveTool, PiMessage } from "../types";
import { argsSummary, textOf } from "../lib/format";
import { extractTodosFromTool, isTodoToolCall, isTodoToolName } from "../lib/todos";
import { TodoStatusIcon } from "./TodoPanel";

function fmtDur(ms?: number) {
  if (ms == null) return "";
  return ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : Math.round(ms) + "ms";
}

function toolStyle(name: string) {
  const n = (name || "").toLowerCase();
  if (isTodoToolName(n)) {
    return { cls: "cat-todo", icon: <ListTodo size={11} /> };
  }
  if (/subagent|agent|swarm|workflow/.test(n)) {
    return { cls: "cat-agent", icon: <Bot size={11} /> };
  }
  if (/schedule|timer|task/.test(n)) {
    return { cls: "cat-todo", icon: <Clock size={11} /> };
  }
  if (/bash|exec|shell|cmd|run|terminal/.test(n)) {
    return { cls: "cat-exec", icon: <Terminal size={11} /> };
  }
  if (/edit|write|patch|replace|create|delete|rm/.test(n)) {
    return { cls: "cat-edit", icon: <FilePenLine size={11} /> };
  }
  if (/read|view|cat|open|file|ls|dir/.test(n)) {
    return { cls: "cat-read", icon: <FileCode2 size={11} /> };
  }
  if (/grep|search|find|glob|rg|query/.test(n)) {
    return { cls: "cat-search", icon: <Search size={11} /> };
  }
  if (/web|http|fetch|url|browser|curl/.test(n)) {
    return { cls: "cat-web", icon: <Globe size={11} /> };
  }
  return { cls: "", icon: <Wrench size={11} /> };
}

/** 把类似 "File C:/.../SKILL.md" 这类带参数的 ACP 标题规整为短徽章名 + 摘要，对齐 pi 工具卡 */
function normalizeToolDisplay(rawName: string, args?: Record<string, unknown>): { badge: string; summary: string } {
  const name = (rawName || "tool").trim();
  const baseSummary = argsSummary(args);
  // 识别子 Agent 调用（兼容新事件及历史落盘中被标为 bash 的 invoke_subagent）
  const isSubagentArgs =
    !!args &&
    (typeof args.TypeName === "string" || typeof args.typeName === "string") &&
    (typeof args.Role === "string" || typeof args.Prompt === "string" || typeof args.prompt === "string");
  if (isSubagentArgs || /subagent/i.test(name)) {
    const role = typeof args?.Role === "string" ? args.Role.trim() : "";
    const prompt =
      typeof args?.Prompt === "string"
        ? args.Prompt.trim()
        : typeof args?.prompt === "string"
          ? args.prompt.trim()
          : "";
    const firstPromptLine = prompt.split("\n").find((l) => l.trim())?.trim() || "";
    const sum = role && firstPromptLine ? `${role} · ${firstPromptLine}` : role || firstPromptLine || baseSummary;
    return { badge: "subagent", summary: sum.slice(0, 200) };
  }
  if (!name.includes(" ") && name.length <= 22) {
    return { badge: name, summary: baseSummary };
  }
  const low = name.toLowerCase();
  let badge = "tool";
  if (/^(file|read|view|cat|open)\b/.test(low)) badge = "read";
  else if (/^(edit|write|patch|replace|create|delete)\b/.test(low)) badge = "edit";
  else if (/^(run|exec|bash|shell|cmd|command)\b/.test(low)) badge = "bash";
  else if (/^(search|grep|find|glob)\b/.test(low)) badge = "search";
  else if (/^(web|fetch|http|curl|browser)\b/.test(low)) badge = "fetch";
  else badge = name.split(/\s+/)[0].slice(0, 16).toLowerCase() || "tool";
  const rest = name.replace(/^\S+\s*/, "").trim();
  return { badge, summary: baseSummary || rest || name };
}

// 工具卡：收起时一行（分类图标 + 名称 + 参数摘要 + 状态），展开后上面是参数表，下面是输出
export function ToolCard({
  name,
  args,
  result,
  live,
}: {
  name: string;
  args?: Record<string, unknown>;
  result?: PiMessage;
  live?: LiveTool;
}) {
  const [copied, setCopied] = useState(false);
  const out = result ? textOf(result.content) : live?.out || "";
  const err = !!result?.isError || !!live?.isError;
  const runningNow = !!live?.running && !result;
  const finishedOk = !runningNow && !err && (!!result || (live && !live.running));
  const dur = live?.durationMs ?? result?.durationMs;
  const entries = args && typeof args === "object" ? Object.entries(args) : [];
  const { badge: rawBadge, summary: rawSummary } = normalizeToolDisplay(name, args);
  const isTodo = isTodoToolCall(rawBadge, args);
  const badge = isTodo && !isTodoToolName(rawBadge) ? "todo" : rawBadge;
  const style = toolStyle(badge);
  const todoEx = isTodo
    ? extractTodosFromTool(badge, args, {
        content: result ? result.content : live?.out,
        details: result?.details,
      })
    : null;
  const todoSummary = todoEx
    ? todoEx.cleared
      ? "已清空任务清单"
      : (() => {
          const total = todoEx.todos.length;
          const done = todoEx.todos.filter((t) => t.status === "completed").length;
          const active = todoEx.todos.find((t) => t.status === "in_progress");
          if (total === 0) return rawSummary;
          return `${done}/${total}` + (active ? ` · ${active.activeForm || active.content}` : "");
        })()
    : rawSummary;
  const summary = todoSummary || rawSummary;

  return (
    <details className={"tool" + (err ? " err" : "") + (runningNow ? " live" : "")}>
      <summary>
        <span className="tool-chev">
          <ChevronRight size={13} />
        </span>
        <span className={"tool-name " + style.cls}>
          {style.icon}
          <span>{badge}</span>
        </span>
        <span className="tool-args">{summary}</span>
        <span className="tool-meta">
          {runningNow && (
            <span className="tool-state run">
              <Loader2 size={11} className="spin" />
              <span>运行中</span>
            </span>
          )}
          {err && (
            <span className="tool-state err">
              <XCircle size={12} />
              <span>失败</span>
            </span>
          )}
          {finishedOk && (
            <span className="tool-state ok" title="执行完成">
              <CheckCircle2 size={12} />
            </span>
          )}
          {!runningNow && dur != null && <span className="tool-dur">{fmtDur(dur)}</span>}
        </span>
      </summary>
      <div className="tool-body">
        {todoEx && todoEx.todos.length > 0 ? (
          <ul className="tool-todo-list">
            {todoEx.todos.map((item) => (
              <li key={item.id} className={"todo-item st-" + item.status}>
                <TodoStatusIcon status={item.status} size={13} />
                <span className="todo-item-text">
                  {item.status === "in_progress" && item.activeForm ? item.activeForm : item.content}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <>
            {entries.length > 0 && (
              <div className="tool-grid">
                {entries.map(([k, v]) => {
                  const t = typeof v === "string" ? v : JSON.stringify(v, null, 2);
                  const multi = t.includes("\n") || t.length > 80;
                  return (
                    <Fragment key={k}>
                      <div className="ta-k">{k}</div>
                      <div className="ta-v">{multi ? <pre className="ta-pre">{t}</pre> : <span>{t}</span>}</div>
                    </Fragment>
                  );
                })}
              </div>
            )}
            {out && (
              <div className="tool-out-wrap">
                <button
                  type="button"
                  className={"tool-out-copy" + (copied ? " copied" : "")}
                  onClick={() => {
                    navigator.clipboard
                      ?.writeText(out)
                      .then(() => {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1400);
                      })
                      .catch(() => {});
                  }}
                >
                  {copied ? <Check size={11} /> : <Copy size={11} />}
                  <span>{copied ? "已复制" : "复制"}</span>
                </button>
                <pre className="tool-out">{out}</pre>
              </div>
            )}
          </>
        )}
      </div>
    </details>
  );
}
