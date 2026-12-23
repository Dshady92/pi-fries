import type { ContentBlock, PiMessage } from "../types";

// 不在源码里写反斜杠字面量（历史上被脚本转义吞掉过）
const BS = String.fromCharCode(92);

export function textOf(content: PiMessage["content"] | undefined): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c) => !!c && c.type === "text")
    .map((c) => (c as { text?: string }).text || "")
    .join("");
}

export function blocksOf(content: PiMessage["content"] | undefined): ContentBlock[] {
  if (Array.isArray(content)) return content.filter(Boolean);
  if (typeof content === "string" && content) return [{ type: "text", text: content }];
  return [];
}

export function tsOf(m: PiMessage): number | null {
  const t = m.timestamp;
  if (t == null) return null;
  const n = typeof t === "number" ? t : Date.parse(t);
  return Number.isFinite(n) ? n : null;
}

export function fmtDurCN(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return r ? `${m} 分 ${r} 秒` : `${m} 分`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return mm ? `${h} 小时 ${mm} 分` : `${h} 小时`;
}

export function relTime(ms: number): string {
  const d = Date.now() - ms;
  if (d < 60_000) return "刚刚";
  if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分钟`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} 小时`;
  if (d < 30 * 86_400_000) return `${Math.floor(d / 86_400_000)} 天`;
  const dt = new Date(ms);
  return `${dt.getMonth() + 1}/${dt.getDate()}`;
}

// 工具卡收起时显示的一行摘要：优先取常见参数
export function argsSummary(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const a = args as Record<string, unknown>;
  for (const k of ["command", "file_path", "path", "pattern", "url", "query", "prompt", "description"]) {
    const v = a[k];
    if (typeof v === "string" && v.trim()) return firstLine(v);
  }
  const first = Object.values(a).find((v) => typeof v === "string") as string | undefined;
  return first ? firstLine(first) : JSON.stringify(a).slice(0, 160);
}

function firstLine(s: string): string {
  const line = s.split("\n").find((l) => l.trim());
  return (line ?? s).trim().slice(0, 200);
}

export function projectKey(cwd: string): string {
  return (cwd || "(未知项目)").toLowerCase();
}

export function projectName(cwd: string): string {
  if (!cwd) return "(未知项目)";
  const parts = cwd.split(BS).join("/").split("/").filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

export function displayCwd(cwd: string): string {
  if (!cwd) return "";
  return /^[a-z]:/.test(cwd) ? cwd[0].toUpperCase() + cwd.slice(1) : cwd;
}

// 侧聊注入的主对话上下文前缀，显示时剥掉
export function stripSideChatPrefix(t: string): string {
  const mark = "新问题]";
  const i = t.indexOf(mark);
  if (t.startsWith("[主对话上下文") && i >= 0) return t.slice(i + mark.length).trim();
  return t;
}

/** Pi 回传和保存的是展开后的技能正文。展示和匹配本地消息时还原命令，保留原始 content。 */
export function userPromptText(content: PiMessage["content"]): string {
  const text = stripSideChatPrefix(textOf(content));
  if (text.startsWith("/skill:")) {
    // Pi 展开前会去掉参数首尾的空白。
    return text.replace(/^(\/skill:\S+) \s+/, "$1 ");
  }
  const skill = /^<skill name="([^"\s]+)" location="[^"\r\n]+">\r?\nReferences are relative to [^\r\n]+\r?\n[\s\S]*?\r?\n<\/skill>(?:\r?\n\r?\n([\s\S]*))?$/.exec(text);
  if (!skill) return text;
  const args = skill[2]?.trim();
  return "/skill:" + skill[1] + (args ? " " + args : "");
}

export interface ParsedSessionRef {
  title: string;
  file: string;
}

/** 构造注入给模型的跨会话引用块（与后端 strip_injected_prefixes 对齐） */
export function formatSessionRefBlock(ref: { title: string; file: string; digest: string }): string {
  const safeTitle = (ref.title || "未命名会话").replace(/[\r\n\]|]+/g, " ").trim();
  const safeFile = (ref.file || "").replace(/[\r\n\]]+/g, "").trim();
  const body = (ref.digest || "").trim() || "(该会话暂无可摘录的对话文本)";
  return `[引用会话: ${safeTitle} | file=${safeFile}]\n${body}\n[/引用会话]`;
}

/** 从用户消息中解析前置的 [引用会话: ...] 块，返回引用列表与纯正文 */
export function parseSessionRefs(raw: string): { refs: ParsedSessionRef[]; body: string } {
  const refs: ParsedSessionRef[] = [];
  let s = raw.trimStart();
  while (s.startsWith("[引用会话:")) {
    const endTag = "[/引用会话]";
    const endIdx = s.indexOf(endTag);
    if (endIdx < 0) break;
    const headEnd = s.indexOf("]");
    if (headEnd < 0 || headEnd > endIdx) break;
    const head = s.slice("[引用会话:".length, headEnd).trim();
    const sep = head.lastIndexOf("| file=");
    if (sep >= 0) {
      refs.push({
        title: head.slice(0, sep).trim(),
        file: head.slice(sep + "| file=".length).trim(),
      });
    } else {
      refs.push({ title: head, file: "" });
    }
    s = s.slice(endIdx + endTag.length).trimStart();
  }
  return { refs, body: s };
}

/** 助手消息的上下文 token（与 pi calculateContextTokens 一致）；中断/出错的回复不算 */
export function ctxTokensOf(m: unknown): number | null {
  const x = m as { usage?: Record<string, number>; stopReason?: string };
  if (!x || !x.usage || x.stopReason === "aborted" || x.stopReason === "error") return null;
  const u = x.usage;
  const t = u.totalTokens || (u.input || 0) + (u.output || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
  return t > 0 ? t : null;
}

/** 部分供应商（如 kiro-subscription）仅在 usage.contextUsagePercentage 上报上下文占比（0~100） */
export function ctxPercentOf(m: unknown): number | null {
  const x = m as { usage?: Record<string, number>; stopReason?: string };
  if (!x || !x.usage || x.stopReason === "aborted" || x.stopReason === "error") return null;
  const p = x.usage.contextUsagePercentage;
  return typeof p === "number" && Number.isFinite(p) && p >= 0 ? p : null;
}

const ANSI_RE = new RegExp(
  "[" +
    String.fromCharCode(27) +
    String.fromCharCode(155) +
    "](?:\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)|\\[[0-?]*[ -/]*[@-~]|[@-Z\\\\-_])",
  "g"
);

/** 剥离终端 ANSI 转义序列（如 pi 扩展通过 setStatus / notify 发来的颜色控制码） */
export function stripAnsi(s: string): string {
  if (!s) return "";
  return s.replace(ANSI_RE, "").trim();
}

export type StatusTone = "ok" | "warn" | "err" | "muted";

/** 从扩展状态文本（含 ANSI 颜色码与状态符号）提取语义色与干净展示文案 */
export function parseExtensionStatus(raw: string): { text: string; tone: StatusTone; filled: boolean } {
  const clean = stripAnsi(raw);
  let tone: StatusTone = "muted";

  // 先尝试识别 24-bit RGB ANSI 颜色（如 \x1b[38;2;r;g;bm）或标准 16 色
  const rgbMatch = raw.match(/\[(?:[^m]*;)?38;2;(\d+);(\d+);(\d+)m/);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    if (spread < 28) tone = "muted";
    else if (g > r + 25 && g >= b) tone = "ok";
    else if (r > g + 35 && r > b + 35) tone = "err";
    else if (r > b + 30 && g > b + 20) tone = "warn";
  } else {
    const sgrMatch = raw.match(/\[(?:[^m]*;)?(3[1-6]|9[1-6])m/);
    if (sgrMatch) {
      const code = Number(sgrMatch[1]);
      if (code === 32 || code === 92) tone = "ok";
      else if (code === 33 || code === 93) tone = "warn";
      else if (code === 31 || code === 91) tone = "err";
    }
  }

  let text = clean;
  let filled = tone !== "muted";
  const lead = clean.match(/^([●◉✓✔○◌✗✕×⚠▲△◆◇•·])\s+/);
  if (lead) {
    const sym = lead[1];
    text = clean.slice(lead[0].length).trim() || clean;
    if (sym === "○" || sym === "◌" || sym === "◇" || sym === "·") {
      filled = false;
      if (tone === "muted") tone = "muted";
    } else if (sym === "●" || sym === "◉" || sym === "✓" || sym === "✔") {
      filled = true;
      if (tone === "muted") tone = "ok";
    } else if (sym === "⚠" || sym === "▲") {
      filled = true;
      if (tone === "muted") tone = "warn";
    } else if (sym === "✗" || sym === "✕" || sym === "×") {
      filled = true;
      if (tone === "muted") tone = "err";
    }
  } else if (/not running|stopped|offline|disabled/i.test(clean)) {
    filled = false;
    tone = "muted";
  } else if (/running|active|connected|ready/i.test(clean)) {
    filled = true;
    if (tone === "muted") tone = "ok";
  }

  return { text, tone, filled };
}
