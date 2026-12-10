// 与 host 通信：支持 1 年期设备 Cookie + localStorage 持久化凭证，首次配对后永久免输 token
const TOKEN_KEY = "pd-token";

let currentToken: string = (() => {
  try {
    const u = new URL(location.href);
    const q = u.searchParams.get("token");
    if (q) {
      localStorage.setItem(TOKEN_KEY, q);
      // 保存后清理地址栏中的 ?token=，方便添加到主屏幕或收藏干净网址
      u.searchParams.delete("token");
      history.replaceState(null, "", u.pathname + u.search + u.hash);
      return q;
    }
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
})();

const unauthListeners = new Set<() => void>();

export function getToken(): string {
  return currentToken;
}

export function setToken(t: string) {
  currentToken = t.trim();
  try {
    if (currentToken) localStorage.setItem(TOKEN_KEY, currentToken);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // 忽略存储限制
  }
}

export function clearToken() {
  setToken("");
}

export function onUnauthorized(cb: () => void): () => void {
  unauthListeners.add(cb);
  return () => unauthListeners.delete(cb);
}

export class ApiError extends Error {
  status: number;
  needPair?: boolean;
  constructor(message: string, status: number, needPair?: boolean) {
    super(message);
    this.status = status;
    this.needPair = needPair;
  }
}

function withToken(path: string): string {
  if (!currentToken) return path;
  return path + (path.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(currentToken);
}

export async function api<T = unknown>(path: string, body?: unknown): Promise<T> {
  const init: RequestInit = {
    credentials: "same-origin",
    ...(body === undefined
      ? {}
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  };
  const r = await fetch(withToken("/api" + path), init);
  const txt = await r.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let data: any = null;
  try {
    data = txt ? JSON.parse(txt) : null;
  } catch {
    data = { raw: txt };
  }
  if (!r.ok) {
    if (r.status === 401 && !path.startsWith("/pair/")) {
      unauthListeners.forEach((fn) => fn());
    }
    throw new ApiError((data && (data.error || data.raw)) || "HTTP " + r.status, r.status, !!data?.needPair);
  }
  return data as T;
}

export function wsUrl(): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return withToken(proto + "//" + location.host + "/ws");
}

/** 将本地图片路径（支持 file:///D:/...、file://localhost/...、~/...、D:\... 或相对路径）转为受鉴权的 /api/media URL */
export function mediaUrl(localPath: string, cwd?: string): string {
  let clean = (localPath || "").trim().replace(/^<|>$/g, "");
  if (/^file:\/\/localhost\//i.test(clean)) clean = clean.replace(/^file:\/\/localhost\//i, "");
  else if (/^file:\/\/\//i.test(clean)) clean = clean.replace(/^file:\/\/\//i, "");
  else if (/^file:\/\//i.test(clean)) clean = clean.replace(/^file:\/\//i, "");
  try {
    clean = decodeURIComponent(clean);
  } catch {
    /* keep raw */
  }
  const qs = "path=" + encodeURIComponent(clean) + (cwd ? "&cwd=" + encodeURIComponent(cwd) : "");
  return withToken("/api/media?" + qs);
}

/** 将 PDF / HTML 等本地文档路径转为受鉴权的 /api/doc-preview URL（供 iframe 预览） */
export function docPreviewUrl(localPath: string, cwd?: string): string {
  let clean = (localPath || "").trim().replace(/^<|>$/g, "");
  if (/^file:\/\/localhost\//i.test(clean)) clean = clean.replace(/^file:\/\/localhost\//i, "");
  else if (/^file:\/\/\//i.test(clean)) clean = clean.replace(/^file:\/\/\//i, "");
  else if (/^file:\/\//i.test(clean)) clean = clean.replace(/^file:\/\//i, "");
  try {
    clean = decodeURIComponent(clean);
  } catch {
    /* keep raw */
  }
  const qs = "path=" + encodeURIComponent(clean) + (cwd ? "&cwd=" + encodeURIComponent(cwd) : "");
  return withToken("/api/doc-preview?" + qs);
}
