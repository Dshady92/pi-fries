import { Marked } from "marked";
import hljs from "highlight.js/lib/common";
import { mediaUrl } from "../api";

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const IMG_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg|ico|avif)$/i;

export function isLocalFilePath(href: string): boolean {
  const v = (href || "").trim().replace(/^<|>$/g, "");
  return (
    /^file:\/\//i.test(v) ||
    /^[a-zA-Z]:[\\/]/.test(v) ||
    /^~[\\/]/.test(v) ||
    /^\/(Users|home|tmp|var|mnt|opt|etc|Volumes)\//.test(v)
  );
}

export function isImagePath(path: string): boolean {
  return IMG_EXT_RE.test((path || "").split(/[?#]/)[0]);
}

/** 将 Markdown 链接中的本地绝对路径（file://、盘符、~/、/Users/...）或相对文件路径规范化；外部链接返回 null */
export function parseLocalLinkPath(rawHref: string, cwd?: string): string | null {
  const v = (rawHref || "").trim().replace(/^<|>$/g, "");
  if (!v || v.startsWith("#") || v.startsWith("/api/") || v.startsWith("//")) return null;
  if (/^(https?|mailto|tel|data|blob|javascript|vbscript):/i.test(v)) return null;

  const normalize = (input: string) => {
    let s = input.split(/[?#]/)[0];
    if (/^file:\/\/localhost\//i.test(s)) s = s.replace(/^file:\/\/localhost\//i, "");
    else if (/^file:\/\/\//i.test(s)) s = s.replace(/^file:\/\/\//i, "");
    else if (/^file:\/\//i.test(s)) s = s.replace(/^file:\/\//i, "");
    try {
      s = decodeURIComponent(s);
    } catch {
      /* keep raw */
    }
    return s.replace(/^\/([a-zA-Z]:[\\/])/, "$1");
  };

  if (isLocalFilePath(v)) {
    const clean = normalize(v);
    return clean || null;
  }
  // 排除其他自定义协议（如 vscode://、ftp://），仅在有 cwd 时把相对路径当作本地文件
  if (cwd && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(v)) {
    const clean = normalize(v);
    return clean || null;
  }
  return null;
}

function isRelativeImagePath(href: string): boolean {
  const v = (href || "").trim().replace(/^<|>$/g, "");
  if (!v || /^(https?|data|blob|mailto|javascript|vbscript|file):/i.test(v) || v.startsWith("/") || v.startsWith("#")) {
    return false;
  }
  return IMG_EXT_RE.test(v.split(/[?#]/)[0]);
}

let activeRenderCwd: string | undefined;

// 只放行普通链接和图片 data URL，拦掉 javascript: 等脚本协议
function safeHref(href: string): string {
  const v = (href || "").trim().replace(/^<|>$/g, "");
  if (/^data:image\//i.test(v)) return v;
  if (/^(javascript|vbscript|data):/i.test(v)) return "#";
  if (isLocalFilePath(v) && IMG_EXT_RE.test(v.split(/[?#]/)[0])) return mediaUrl(v);
  if (activeRenderCwd && isRelativeImagePath(v)) return mediaUrl(v, activeRenderCwd);
  return v;
}

function resolveImgSrc(href: string): string {
  const v = (href || "").trim().replace(/^<|>$/g, "");
  if (/^data:image\//i.test(v) || /^https?:\/\//i.test(v) || v.startsWith("/api/")) return v;
  if (isLocalFilePath(v)) return mediaUrl(v);
  if (activeRenderCwd && isRelativeImagePath(v)) return mediaUrl(v, activeRenderCwd);
  return safeHref(v);
}

const md = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    // 模型输出里的原始 HTML 一律按文本显示，避免注入
    html(token) {
      return escapeHtml(token.text);
    },
    code(token) {
      const lang = (token.lang || "").trim().split(" ")[0].toLowerCase();
      const body =
        lang && hljs.getLanguage(lang)
          ? hljs.highlight(token.text, { language: lang, ignoreIllegals: true }).value
          : escapeHtml(token.text);
      return (
        `<div class="code"><div class="code-head">` +
        `<span class="code-lang"><span class="code-dots"><i></i><i></i><i></i></span>${escapeHtml(lang || "text")}</span>` +
        `<button type="button" class="code-copy">复制</button></div>` +
        `<pre><code class="hljs">${body}</code></pre></div>`
      );
    },
    image(token) {
      const src = resolveImgSrc(token.href);
      const alt = escapeHtml(token.text || "");
      const title = token.title ? ` title="${escapeHtml(token.title)}"` : "";
      return `<img class="md-img" src="${escapeHtml(src)}" alt="${alt}"${title} loading="lazy" />`;
    },
    link(token) {
      const text = this.parser.parseInline(token.tokens);
      const title = token.title ? ` title="${escapeHtml(token.title)}"` : "";
      return `<a href="${escapeHtml(safeHref(token.href))}"${title} target="_blank" rel="noopener noreferrer">${text}</a>`;
    },
  },
});

export function renderMarkdown(src: string, cwd?: string): string {
  activeRenderCwd = cwd;
  try {
    return md.parse(src || "", { async: false }) as string;
  } finally {
    activeRenderCwd = undefined;
  }
}

/**
 * 从助手回复文本中提取被链接/行内代码/裸路径提及的本地图片路径（排除已用 ![...](...) 显式渲染的图片），
 * 让模型说「已保存到 C:\projects\google_screenshot.png」或输出 `file:///...` 时能自动在对话框里直接预览截图。
 */
export function extractLocalImagePaths(src: string): string[] {
  if (!src) return [];
  const norm = (p: string) => {
    let s = p.trim().replace(/^<|>$/g, "");
    if (/^file:\/\/localhost\//i.test(s)) s = s.replace(/^file:\/\/localhost\//i, "");
    else if (/^file:\/\/\//i.test(s)) s = s.replace(/^file:\/\/\//i, "");
    else if (/^file:\/\//i.test(s)) s = s.replace(/^file:\/\//i, "");
    try {
      s = decodeURIComponent(s);
    } catch {
      /* ignore */
    }
    return s.replace(/\\/g, "/").replace(/^\/([a-zA-Z]:\/)/, "$1");
  };

  // 已通过 ![alt](path) 渲染的图片不再重复附加
  const alreadyEmbedded = new Set<string>();
  const mdImgRe = /!\[[^\]]*\]\((?:<([^>\r\n]+)>|([^)\r\n]+))\)/g;
  let m: RegExpExecArray | null;
  while ((m = mdImgRe.exec(src))) {
    const raw = (m[1] || m[2] || "").trim().split(/\s+"/)[0];
    if (raw) alreadyEmbedded.add(norm(raw).toLowerCase());
  }

  const seen = new Set<string>();
  const out: string[] = [];
  const add = (raw: string) => {
    const clean = raw.trim().replace(/^["'`(<]+|["'`)>,.;:!?]+$/g, "");
    if (!clean || !isLocalFilePath(clean)) return;
    const noQuery = clean.split(/[?#]/)[0];
    if (!IMG_EXT_RE.test(noQuery)) return;
    const key = norm(noQuery).toLowerCase();
    if (alreadyEmbedded.has(key) || seen.has(key)) return;
    seen.add(key);
    out.push(norm(noQuery));
  };

  // 1) Markdown 链接：[foo.png](file:///C:/projects/foo.png) 或 [foo.png](<D:/my dir/foo.png>)
  const linkRe = /(?<!!)\[[^\]]*\]\((?:<([^>\r\n]+)>|([^)\r\n]+))\)/g;
  while ((m = linkRe.exec(src))) {
    const raw = (m[1] || m[2] || "").trim().split(/\s+"/)[0];
    if (raw) add(raw);
  }

  // 2) 行内代码：`C:\projects\google_screenshot.png`
  const codeRe = /`([^`\r\n]+)`/g;
  while ((m = codeRe.exec(src))) add(m[1]);

  // 3) 裸 file:// URL 或裸本地图片路径（跳过围栏代码块）
  const plain = src.replace(/```[\s\S]*?```/g, "");
  const fileUriRe = /file:\/\/\/?[^\s"'`<>()[\]]+\.(?:png|jpe?g|webp|gif|bmp|svg|ico|avif)(?:[?#][^\s"'`<>()[\]]*)?/gi;
  while ((m = fileUriRe.exec(plain))) add(m[0]);

  const winPathRe = /(?:^|[\s:：('"（【])([a-zA-Z]:[\\/][^\r\n"'`<>|*?]+?\.(?:png|jpe?g|webp|gif|bmp|svg|ico|avif))(?=[\s.,;:!?)'"）】]|$)/gi;
  while ((m = winPathRe.exec(plain))) add(m[1]);

  return out.slice(0, 8);
}
