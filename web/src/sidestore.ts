import { create } from "zustand";
import { api } from "./api";
import { blocksOf, stripSideChatPrefix, textOf, userPromptText } from "./lib/format";
import { buildUserContent, toRpcImages, type ImageAttachment } from "./lib/images";
import { useStore } from "./store";
import type { LiveTool, PiMessage, SessionSummary } from "./types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PiEvent = Record<string, any>;

const lc = (s: string) => String(s || "").toLowerCase();
const NL = String.fromCharCode(10);

export interface SideChat {
  file: string;
  title?: string;
  createdAt?: number;
  lastAt?: number;
  status?: string;
}

/** 右侧文件查看器正在看的文件 */
export interface Viewing {
  cwd: string;
  path: string;
  mode: "file" | "diff" | "md" | "preview";
}

// 侧聊第一条消息带上主对话最近 12 条作为背景（格式与旧前端一致，stripSideChatPrefix 能剥掉）
function ctxPrefix(msgs: PiMessage[]): string {
  const lines: string[] = [];
  for (const m of msgs.slice(-12)) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const t = stripSideChatPrefix(textOf(m.content)).trim();
    if (t) lines.push((m.role === "user" ? "用户：" : "助手：") + t.slice(0, 600));
  }
  if (!lines.length) return "";
  return "[主对话上下文，仅作背景]" + NL + lines.join(NL) + NL + "[以上是背景，下面是侧聊里的新问题]" + NL;
}

interface SideState {
  open: boolean;
  /** 侧聊所属的主会话 */
  parent: SessionSummary | null;
  chats: SideChat[];
  /** 当前侧聊的会话文件；null 表示还没建（第一次发消息时才建） */
  file: string | null;
  messages: PiMessage[];
  running: boolean;
  pending: string | null;
  liveTools: Record<string, LiveTool>;
  /** 背景上下文是否已经发过 */
  ctxSent: boolean;
  loading: boolean;
  viewing: Viewing | null;
  setOpen: (v: boolean) => void;
  attach: (p: SessionSummary) => Promise<void>;
  loadChats: () => Promise<void>;
  openChat: (file: string | null) => Promise<void>;
  removeChat: (file: string) => Promise<void>;
  send: (text: string, images?: ImageAttachment[]) => Promise<void>;
  abort: () => Promise<void>;
  handleEvent: (ev: PiEvent) => void;
  view: (v: Viewing) => void;
  closeView: () => void;
}

let streamIdx = -1;

export const useSide = create<SideState>((set, get) => {
  const toast = (t: string, k = "error") => useStore.getState().toast(t, k);

  function put(m: PiMessage, phase: "start" | "end" = "start") {
    const msgs = get().messages.slice();
    if (m.role === "user") {
      // pi 回推的是带背景前缀的全文，剥掉前缀再和本地那条合并；
      // message_start 和 message_end 各推一次，两次都要合并
      const t = userPromptText(m.content).trim();
      const imgCount = blocksOf(m.content).filter((b) => b.type === "image").length;
      for (let i = msgs.length - 1; i >= 0; i--) {
        const x = msgs[i];
        if (!x._local && !x._echo) continue;
        const xt = userPromptText(x.content).trim();
        const xImgCount = blocksOf(x.content).filter((b) => b.type === "image").length;
        if (xt === t && (t !== "" || xImgCount === imgCount)) {
          msgs[i] = phase === "end" ? m : { ...m, _echo: true };
          set({ messages: msgs });
          return;
        }
      }
    } else if (m.role === "toolResult" && m.toolCallId) {
      const i = msgs.findIndex((x) => x.role === "toolResult" && x.toolCallId === m.toolCallId);
      if (i >= 0) {
        msgs[i] = m;
        set({ messages: msgs });
        return;
      }
    } else if (m.role !== "user" && m.role !== "toolResult" && m.role !== "assistant") {
      // 扩展 custom 等非流式消息同样会依次推送 message_start 和 message_end，需合并去重
      if (phase === "start") {
        msgs.push({ ...m, _echo: true });
        set({ messages: msgs });
        return;
      }
      const t = textOf(m.content);
      for (let i = msgs.length - 1; i >= 0; i--) {
        const x = msgs[i];
        if (!x._echo || x.role !== m.role) continue;
        if (
          (x.customType || "") === (m.customType || "") &&
          ((m.timestamp != null && x.timestamp === m.timestamp) || textOf(x.content) === t)
        ) {
          msgs[i] = m;
          set({ messages: msgs });
          return;
        }
      }
    }
    msgs.push(m);
    set({ messages: msgs });
  }

  function finish() {
    streamIdx = -1;
    set({ running: false, pending: null });
    get().loadChats();
  }

  return {
    open: localStorage.getItem("pd-next-side") === "1",
    parent: null,
    chats: [],
    file: null,
    messages: [],
    running: false,
    pending: null,
    liveTools: {},
    ctxSent: false,
    loading: false,
    viewing: null,

    setOpen(v) {
      localStorage.setItem("pd-next-side", v ? "1" : "0");
      set({ open: v });
    },

    // 主会话切换时换一套侧聊：默认打开最近的一个
    async attach(p) {
      if (get().parent?.file === p.file) return;
      streamIdx = -1;
      set({ parent: p, chats: [], file: null, messages: [], running: false, pending: null, liveTools: {}, ctxSent: false });
      await get().loadChats();
      if (get().parent?.file !== p.file) return;
      const first = get().chats[0];
      await get().openChat(first ? first.file : null);
    },

    async loadChats() {
      const p = get().parent;
      if (!p) return;
      try {
        const d = await api<{ chats?: SideChat[] }>("/sidechats?parent=" + encodeURIComponent(p.file));
        if (get().parent?.file === p.file) set({ chats: d.chats || [] });
      } catch {
        // 列表拿不到不影响聊天
      }
    },

    async openChat(file) {
      streamIdx = -1;
      set({ file, messages: [], running: false, pending: null, liveTools: {}, ctxSent: !!file });
      if (!file) return;
      set({ loading: true });
      try {
        const d = await api<{ messages?: PiMessage[] }>("/open", { file });
        if (get().file === file) set({ messages: d.messages || [] });
      } catch {
        // pi 新建会话是懒落盘的，刚建的侧聊文件可能还不存在，按空会话处理
      } finally {
        if (get().file === file) set({ loading: false });
      }
    },

    async removeChat(file) {
      try {
        await api("/sidechat/delete", { file, purge: false });
      } catch (e) {
        toast("删除侧聊失败：" + (e as Error).message);
        return;
      }
      if (lc(get().file || "") === lc(file)) await get().openChat(null);
      await get().loadChats();
    },

    async send(text, images = []) {
      const p = get().parent;
      const body = text.trim();
      if (!p || (!body && images.length === 0)) return;
      const rpcImages = toRpcImages(images);
      const localContent = buildUserContent(body, images);
      let file = get().file;
      const running = get().running;
      set({
        messages: [...get().messages, { role: "user", content: localContent, _local: true, _steer: running }],
        running: true,
        pending: file ? (running ? get().pending : "正在思考") : "正在建立侧聊会话",
      });
      try {
        if (!file) {
          // 侧聊用独立的 pi 进程建会话，不会打断主会话正在跑的那一轮
          const r = await api<{ state?: { sessionFile?: string } }>("/new", { cwd: p.cwd, isolate: p.file });
          file = r.state?.sessionFile || null;
          if (!file) throw new Error("没有拿到侧聊会话文件");
          if (get().parent?.file !== p.file) return;
          set({ file, pending: "正在思考" });
        }
        const prefix = get().ctxSent ? "" : ctxPrefix(useStore.getState().messages);
        set({ ctxSent: true });
        const mode = running ? "steer" : "prompt";
        const req: Record<string, unknown> = { cwd: p.cwd, file, text: prefix + body, images: rpcImages, mode };
        // 和主会话用同一个模型（引导不带）
        const st = useStore.getState().sstate;
        if (mode === "prompt" && st?.model?.id) {
          req.model = { provider: st.model.provider, model: st.model.id };
          if (st.thinkingLevel) req.thinking = st.thinkingLevel;
        }
        await api("/prompt", req);
        get().loadChats();
      } catch (e) {
        set({ running: false, pending: null });
        toast("侧聊发送失败：" + (e as Error).message);
      }
    },

    async abort() {
      const p = get().parent;
      const file = get().file;
      if (!p || !file) return;
      try {
        await api("/abort", { cwd: p.cwd, file });
      } catch (e) {
        toast("停止失败：" + (e as Error).message);
      }
      finish();
    },

    handleEvent(ev) {
      const file = get().file;
      if (!file) return;
      const t = String(ev.type || "");
      const f = ev.file ? lc(ev.file) : "";
      if (t === "host_spawning") {
        if (String(ev.key || "") === "sess:" + lc(file)) set({ pending: "正在打开 pi（首次需加载扩展，约 15–25 秒）" });
        return;
      }
      // 只认带 file 且是当前侧聊的事件
      if (!f || f !== lc(file)) return;
      switch (t) {
        case "agent_start":
          set({ running: true, pending: get().pending || "正在思考" });
          break;
        case "message_start": {
          const m = ev.message as PiMessage | undefined;
          if (!m) break;
          if (m.role === "assistant") {
            const msgs = get().messages.map((x) => (x._steer ? { ...x, _steer: false } : x));
            msgs.push({ ...m, content: Array.isArray(m.content) ? m.content : [] });
            streamIdx = msgs.length - 1;
            set({ messages: msgs, pending: "正在生成" });
          } else {
            put(m);
          }
          break;
        }
        case "message_update": {
          const m = ev.message as PiMessage | undefined;
          const d = ev.assistantMessageEvent || {};
          const hasText = !!m && !!textOf(m.content).trim();
          let nextPending = get().pending;
          if (d.type === "text_delta" || hasText) nextPending = null;
          else if (d.type === "thinking_delta") nextPending = "正在思考";
          if (m && streamIdx >= 0 && streamIdx < get().messages.length) {
            const msgs = get().messages.slice();
            msgs[streamIdx] = m;
            set({ messages: msgs, pending: nextPending });
          } else if (nextPending !== get().pending) {
            set({ pending: nextPending });
          }
          break;
        }
        case "message_end": {
          const m = ev.message as PiMessage | undefined;
          if (!m) break;
          if (m.role === "assistant" && streamIdx >= 0 && streamIdx < get().messages.length) {
            const msgs = get().messages.slice();
            msgs[streamIdx] = m;
            streamIdx = -1;
            set({ messages: msgs, pending: get().running ? "正在思考" : null });
          } else {
            put(m, "end");
          }
          break;
        }
        case "tool_execution_start": {
          const id = String(ev.toolCallId || "");
          if (!id) break;
          set({
            liveTools: { ...get().liveTools, [id]: { name: ev.toolName, out: "", running: true } },
            pending: `正在执行 ${ev.toolName || "工具"}`,
          });
          break;
        }
        case "tool_execution_update": {
          const id = String(ev.toolCallId || "");
          const lt = get().liveTools[id];
          if (!lt) break;
          set({ liveTools: { ...get().liveTools, [id]: { ...lt, out: textOf(ev.partialResult?.content ?? ev.partialResult ?? "") } } });
          break;
        }
        case "tool_execution_end": {
          const id = String(ev.toolCallId || "");
          if (!id) break;
          const lt = get().liveTools[id] || { name: ev.toolName, out: "", running: false };
          const content = ev.result?.content ?? "";
          set({
            liveTools: {
              ...get().liveTools,
              [id]: { ...lt, out: textOf(content), running: false, isError: !!ev.isError, durationMs: ev.durationMs },
            },
            pending: "正在思考",
          });
          put({ role: "toolResult", toolCallId: id, content, isError: !!ev.isError, durationMs: ev.durationMs });
          break;
        }
        case "agent_end":
          if (!ev.willRetry) finish();
          break;
        case "agent_settled":
        case "host_pi_exited":
          finish();
          break;
      }
    },

    view(v) {
      set({ viewing: v });
    },

    closeView() {
      set({ viewing: null });
    },
  };
});
