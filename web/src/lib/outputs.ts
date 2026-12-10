import type { PiMessage } from "../types";
import { blocksOf, textOf } from "./format";

export type OutputFileKind = "markdown" | "pdf" | "html" | "word" | "sheet" | "slide" | "text" | "code";

export interface OutputFile {
  /** 传给后端 /file、/doc-preview、/file/open 的路径 */
  path: string;
  /** 展示用相对路径（若在 cwd 内则去前缀） */
  displayPath: string;
  /** 文件名 */
  name: string;
  /** 扩展名（小写，不含点） */
  ext: string;
  kind: OutputFileKind;
  badge: string;
  /** 是否来自本轮写入/编辑工具（可信度更高） */
  fromTool: boolean;
}

const WRITE_TOOL_RE = /^(write|edit|create|patch|write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content|replace|insert)$/i;
const DOC_EXT_RE = /\.(md|markdown|mdx|pdf|html?|docx?|xlsx?|csv|tsv|pptx?|txt|rtf)$/i;
const IMG_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg|ico|avif)$/i;

function classifyExt(ext: string): { kind: OutputFileKind; badge: string } {
  switch (ext) {
    case "md":
    case "markdown":
    case "mdx":
      return { kind: "markdown", badge: "Markdown" };
    case "pdf":
      return { kind: "pdf", badge: "PDF" };
    case "html":
    case "htm":
      return { kind: "html", badge: "HTML" };
    case "doc":
    case "docx":
    case "rtf":
      return { kind: "word", badge: "Word" };
    case "xls":
    case "xlsx":
    case "csv":
    case "tsv":
      return { kind: "sheet", badge: "表格" };
    case "ppt":
    case "pptx":
      return { kind: "slide", badge: "PPT" };
    case "txt":
      return { kind: "text", badge: "文档" };
    default:
      return { kind: "code", badge: ext ? ext.toUpperCase() : "文件" };
  }
}

function normalizePath(raw: string): string {
  let s = raw.trim().replace(/^["'`(<]+|["'`)>,.;:!?]+$/g, "");
  if (/^file:\/\/localhost\//i.test(s)) s = s.replace(/^file:\/\/localhost\//i, "");
  else if (/^file:\/\/\//i.test(s)) s = s.replace(/^file:\/\/\//i, "");
  else if (/^file:\/\//i.test(s)) s = s.replace(/^file:\/\//i, "");
  s = s.split(/[?#]/)[0];
  try {
    s = decodeURIComponent(s);
  } catch {
    /* ignore */
  }
  return s.replace(/\\/g, "/").replace(/^\/([a-zA-Z]:\/)/, "$1");
}

function toDisplayPath(normPath: string, cwd?: string): string {
  if (!cwd) return normPath;
  const normCwd = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!normCwd) return normPath;
  if (normPath.toLowerCase().startsWith(normCwd.toLowerCase() + "/")) {
    return normPath.slice(normCwd.length + 1);
  }
  return normPath;
}

function isLikelyFilePath(s: string): boolean {
  if (!s || s.length > 320) return false;
  if (/^(https?|mailto|javascript|data|blob):/i.test(s)) return false;
  if (IMG_EXT_RE.test(s)) return false;
  return true;
}

/**
 * 从一轮对话的工具调用与助手正文中提取本轮生成/提及的文档产物，用于渲染可点击的文档卡片。
 * - 工具写入的文档（.md/.pdf/.html/.docx/.xlsx/.pptx/.csv/.txt）优先展示；
 * - 正文中以 Markdown 链接、行内代码或 file:// 提及的文档路径也会收录并去重。
 */
export function extractRunOutputFiles(msgs: { m: PiMessage }[], cwd?: string): OutputFile[] {
  const map = new Map<string, OutputFile>();

  const add = (raw: string, fromTool: boolean, onlyDocs: boolean) => {
    const norm = normalizePath(raw);
    if (!isLikelyFilePath(norm)) return;
    if (onlyDocs && !DOC_EXT_RE.test(norm)) return;
    const parts = norm.split("/");
    const name = parts[parts.length - 1] || norm;
    if (!name || !name.includes(".")) return;
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
    if (!ext || IMG_EXT_RE.test("." + ext)) return;

    const displayPath = toDisplayPath(norm, cwd);
    const key = displayPath.toLowerCase();
    const prev = map.get(key);
    if (prev) {
      if (fromTool && !prev.fromTool) map.set(key, { ...prev, fromTool: true });
      return;
    }
    const { kind, badge } = classifyExt(ext);
    map.set(key, {
      path: displayPath,
      displayPath,
      name,
      ext,
      kind,
      badge,
      fromTool,
    });
  };

  for (const { m } of msgs) {
    if (m.role !== "assistant") continue;
    for (const b of blocksOf(m.content)) {
      if (b.type === "toolCall" && WRITE_TOOL_RE.test(b.name) && b.arguments && typeof b.arguments === "object") {
        const a = b.arguments as Record<string, unknown>;
        const p = a.Path ?? a.path ?? a.file_path ?? a.filePath ?? a.TargetFile ?? a.target_file ?? a.filename;
        if (typeof p === "string" && p.trim()) {
          // 工具写入只对文档类文件出卡片，避免每次改代码都刷屏（代码改动已有 Diff 面板）
          add(p, true, true);
        }
      }
    }
    const txt = textOf(m.content);
    if (!txt) continue;
    let match: RegExpExecArray | null;
    // 1) Markdown 链接：[文档.md](file:///...) 或 [报告.pdf](docs/report.pdf)
    const linkRe = /(?<!!)\[[^\]]*\]\((?:<([^>\r\n]+)>|([^)\r\n]+))\)/g;
    while ((match = linkRe.exec(txt))) {
      const href = (match[1] || match[2] || "").trim().split(/\s+"/)[0];
      if (href) add(href, false, true);
    }
    // 2) 行内代码：`docs/report.md` 或 `C:\projects\report.docx`
    const codeRe = /`([^`\r\n]+)`/g;
    while ((match = codeRe.exec(txt))) {
      const inner = match[1].trim();
      if (/[\\/]/.test(inner) || /^file:\/\//i.test(inner)) {
        add(inner, false, true);
      }
    }
    // 3) 裸 file:// 文档链接
    const plain = txt.replace(/```[\s\S]*?```/g, "");
    const fileUriRe = /file:\/\/\/?[^\s"'`<>()[\]]+\.(?:md|markdown|mdx|pdf|html?|docx?|xlsx?|csv|tsv|pptx?|txt|rtf)(?:[?#][^\s"'`<>()[\]]*)?/gi;
    while ((match = fileUriRe.exec(plain))) {
      add(match[0], false, true);
    }
  }

  return Array.from(map.values())
    .sort((a, b) => Number(b.fromTool) - Number(a.fromTool))
    .slice(0, 6);
}
