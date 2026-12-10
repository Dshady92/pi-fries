// 图片附件处理：支持粘贴（Ctrl+V）、拖拽、文件/相册选择
// 小截图保留原图无损编码；超大图片（> 2048px 或 > 1.5MB）自动缩放压缩，避免阻塞网络与模型上下文

export interface ImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  /** 纯 base64（不含 data:...;base64, 前缀），与 pi RPC ImageContent 一致 */
  data: string;
  previewUrl: string;
  size: number;
}

export const MAX_ATTACH_IMAGES = 8;
const MAX_DIM = 2048;
const RAW_PASSTHROUGH_BYTES = 1.5 * 1024 * 1024;
const DIRECT_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

let imgSeq = 0;

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

function loadImg(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("无法解析该图片格式"));
    img.src = url;
  });
}

function splitDataUrl(dataUrl: string, fallbackMime: string): { mimeType: string; data: string } {
  const m = dataUrl.match(/^data:([^;]+);base64,([\s\S]*)$/);
  if (m) return { mimeType: m[1], data: m[2] };
  const idx = dataUrl.indexOf(",");
  return { mimeType: fallbackMime || "image/png", data: idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl };
}

export async function processImageFile(file: File): Promise<ImageAttachment> {
  const rawMime = (file.type || "").toLowerCase();
  if (!rawMime.startsWith("image/") && !/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name)) {
    throw new Error(`不支持的非图片文件：${file.name || rawMime || "未知格式"}`);
  }

  const rawUrl = await readAsDataUrl(file);
  const name = file.name || `image-${Date.now()}.png`;

  // 小于 1.5MB 的 GIF 动图或常规小图：先读尺寸，若 <= 2048px 直接无损直传
  let img: HTMLImageElement | null = null;
  try {
    img = await loadImg(rawUrl);
  } catch {
    img = null;
  }

  if (
    rawMime === "image/gif" ||
    (DIRECT_MIMES.has(rawMime) &&
      file.size <= RAW_PASSTHROUGH_BYTES &&
      (!img || (img.naturalWidth <= MAX_DIM && img.naturalHeight <= MAX_DIM)))
  ) {
    const { mimeType, data } = splitDataUrl(rawUrl, rawMime || "image/png");
    return {
      id: `img_${Date.now()}_${++imgSeq}`,
      name,
      mimeType,
      data,
      previewUrl: rawUrl,
      size: Math.round((data.length * 3) / 4),
    };
  }

  // 大图或非标准格式：Canvas 缩放 + 压缩
  if (!img) {
    const { mimeType, data } = splitDataUrl(rawUrl, "image/png");
    return {
      id: `img_${Date.now()}_${++imgSeq}`,
      name,
      mimeType,
      data,
      previewUrl: rawUrl,
      size: Math.round((data.length * 3) / 4),
    };
  }

  const w0 = img.naturalWidth || img.width;
  const h0 = img.naturalHeight || img.height;
  const scale = Math.min(1, MAX_DIM / Math.max(w0, h0, 1));
  const w = Math.max(1, Math.round(w0 * scale));
  const h = Math.max(1, Math.round(h0 * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    const { mimeType, data } = splitDataUrl(rawUrl, rawMime || "image/png");
    return {
      id: `img_${Date.now()}_${++imgSeq}`,
      name,
      mimeType,
      data,
      previewUrl: rawUrl,
      size: Math.round((data.length * 3) / 4),
    };
  }

  // PNG 截图小尺寸保留清晰度；超大图转 JPEG 控制体积
  const keepPng = rawMime === "image/png" && w * h <= 1600 * 1600 && file.size <= 2.5 * 1024 * 1024;
  if (!keepPng) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(img, 0, 0, w, h);

  let outUrl = keepPng ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.86);
  if (outUrl.length > 3.2 * 1024 * 1024) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    outUrl = canvas.toDataURL("image/jpeg", 0.78);
  }
  const { mimeType, data } = splitDataUrl(outUrl, keepPng ? "image/png" : "image/jpeg");
  return {
    id: `img_${Date.now()}_${++imgSeq}`,
    name,
    mimeType,
    data,
    previewUrl: outUrl,
    size: Math.round((data.length * 3) / 4),
  };
}

export async function collectImageFiles(
  files: FileList | File[],
  existingCount: number
): Promise<{ items: ImageAttachment[]; skipped: number; errors: string[] }> {
  const list = Array.from(files).filter(
    (f) => (f.type || "").toLowerCase().startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(f.name)
  );
  const remain = Math.max(0, MAX_ATTACH_IMAGES - existingCount);
  const take = list.slice(0, remain);
  const skipped = Math.max(0, list.length - take.length);
  const items: ImageAttachment[] = [];
  const errors: string[] = [];
  for (const f of take) {
    try {
      items.push(await processImageFile(f));
    } catch (e) {
      errors.push((e as Error).message || "图片处理失败");
    }
  }
  return { items, skipped, errors };
}

export function extractClipboardImages(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const out: File[] = [];
  if (dt.items) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === "file" && item.type.toLowerCase().startsWith("image/")) {
        const f = item.getAsFile();
        if (f) out.push(f);
      }
    }
  }
  if (!out.length && dt.files) {
    for (const f of Array.from(dt.files)) {
      if ((f.type || "").toLowerCase().startsWith("image/")) out.push(f);
    }
  }
  return out;
}

export function toRpcImages(images: ImageAttachment[]): { type: "image"; data: string; mimeType: string }[] {
  return images.map((img) => ({
    type: "image" as const,
    data: img.data,
    mimeType: img.mimeType,
  }));
}

export function buildUserContent(
  text: string,
  images: ImageAttachment[]
): string | ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] {
  if (!images.length) return text;
  const blocks: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] = [];
  if (text.trim()) blocks.push({ type: "text", text });
  for (const img of images) {
    blocks.push({ type: "image", data: img.data, mimeType: img.mimeType });
  }
  return blocks;
}
