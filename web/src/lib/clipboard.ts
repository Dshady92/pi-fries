import { api } from "../api";
import { extractClipboardImages } from "./images";

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

/** 将 file:// URI 转为本地路径 */
export function parseFileUri(raw: string): string | null {
  const s = raw.trim();
  if (!/^file:\/\//i.test(s)) return null;
  let rest = s.replace(/^file:\/\/localhost/i, "").replace(/^file:\/\//i, "");
  try {
    rest = decodeURIComponent(rest);
  } catch {
    // 保留原始字符
  }
  // Windows 盘符形式：/D:/path/to/file -> D:\path\to\file
  if (/^\/[a-zA-Z]:[\\/]/.test(rest)) {
    return rest.slice(1).replace(/\//g, "\\");
  }
  return rest || null;
}

/** 同步提取 DataTransfer 中的 file:// URI 列表（必须在 onPaste 同步阶段调用） */
export function extractUriListPaths(dt: DataTransfer | null): string[] {
  if (!dt) return [];
  const raw = dt.getData("text/uri-list") || "";
  if (!raw.trim()) return [];
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const p = parseFileUri(t);
    if (p) out.push(p);
  }
  return out;
}

/** 同步检查剪贴板中是否包含非图片文件 */
function countNonImageClipboardFiles(dt: DataTransfer | null): number {
  if (!dt) return 0;
  let count = 0;
  if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind !== "file") continue;
      if (item.type && item.type.toLowerCase().startsWith("image/")) continue;
      const f = item.getAsFile();
      if (f && IMAGE_EXT_RE.test(f.name)) continue;
      count++;
    }
    return count;
  }
  if (dt.files && dt.files.length > 0) {
    for (const f of Array.from(dt.files)) {
      if ((f.type || "").toLowerCase().startsWith("image/") || IMAGE_EXT_RE.test(f.name)) continue;
      count++;
    }
  }
  return count;
}

/** 在选区位置插入文本，返回新内容和新的光标位置 */
export function insertTextAtSelection(
  currentText: string,
  start: number,
  end: number,
  insert: string,
): { next: string; caret: number } {
  const s = Math.max(0, Math.min(start, currentText.length));
  const e = Math.max(s, Math.min(end, currentText.length));
  const next = currentText.slice(0, s) + insert + currentText.slice(e);
  return { next, caret: s + insert.length };
}

export interface PastePlan {
  /** 需要作为图片附件添加的图片文件 */
  images: File[];
  /** 是否需要阻止浏览器默认粘贴 */
  preventDefault: boolean;
  /** 异步解析剪贴板中复制的本地文件路径（若无需解析则为 null） */
  resolveFilePaths: (() => Promise<string[]>) | null;
}

/**
 * 统一分析输入框的粘贴事件：
 * - 截图 / 图片文件：按图片附件处理
 * - 复制的本地文件 / 文件夹（无纯文本，或混合复制了非图片文件）：
 *   通过本机 host `/api/clipboard/files` 读取系统剪贴板中的绝对路径，回退到 `text/uri-list`
 */
export function inspectClipboardPaste(dt: DataTransfer | null): PastePlan {
  const images = extractClipboardImages(dt);
  const plainText = dt?.getData("text/plain") || "";
  const uriPaths = extractUriListPaths(dt);
  const nonImageFiles = countNonImageClipboardFiles(dt);

  const hasImages = images.length > 0;
  // 触发文件路径解析的条件：
  // 1. 剪贴板里有非图片文件（如复制了 pdf/ts/zip，或同时复制了图片+普通文件）
  // 2. 没有任何纯文本也没有图片（覆盖 Windows/macOS 复制文件夹或某些应用复制文件时 DataTransfer 为空的情况）
  const shouldResolvePaths = nonImageFiles > 0 || (!hasImages && !plainText);

  if (!shouldResolvePaths) {
    return {
      images,
      preventDefault: hasImages,
      resolveFilePaths: null,
    };
  }

  const resolveFilePaths = async (): Promise<string[]> => {
    let paths: string[] = [];
    try {
      const res = await api<{ paths?: string[] }>("/clipboard/files");
      if (Array.isArray(res?.paths) && res.paths.length > 0) {
        paths = res.paths.filter((p): p is string => typeof p === "string" && p.length > 0);
      }
    } catch {
      // 忽略网络/远程访问错误，尝试回退到 URI 列表
    }
    if (paths.length === 0 && uriPaths.length > 0) {
      paths = uriPaths;
    }
    // 如果本次粘贴已将图片文件作为图片附件添加，则仅插入非图片文件的路径，避免重复
    if (hasImages) {
      paths = paths.filter((p) => !IMAGE_EXT_RE.test(p));
    }
    return paths;
  };

  return {
    images,
    preventDefault: hasImages || nonImageFiles > 0 || uriPaths.length > 0,
    resolveFilePaths,
  };
}
