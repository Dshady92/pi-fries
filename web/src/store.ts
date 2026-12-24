import { create } from "zustand";
import { api, ApiError, onUnauthorized, setToken } from "./api";
import { textOf, ctxTokensOf, ctxPercentOf, projectKey, projectName, stripAnsi, blocksOf, userPromptText } from "./lib/format";
import { buildUserContent, toRpcImages, type ImageAttachment } from "./lib/images";
import { dispatchAttentionNotify } from "./lib/notify";
import { invalidateCommandCache } from "./components/CmdPalette";
import { extractTodosFromMessages, extractTodosFromTool, isTodoToolCall, isTodoToolName, normalizeTodoList } from "./lib/todos";
import type {
  BackendInfo,
  CreateWorktreeResult,
  LiveTool,
  ModelInfo,
  PiMessage,
  SessionState,
  SessionStats,
  SessionSummary,
  Toast,
  TodoItem,
  UiReq,
} from "./types";

const DIALOGS = new Set(["select", "confirm", "input", "editor"]);
let toastSeq = 0;

// localStorage 键与旧前端一致，两套界面共用同一份折叠/未读状态
const K_COLLAPSED = "pd-collapsed-groups";
const K_EXPANDED = "pd-expanded-groups";
const K_DONE = "pd-done-unseen";

const lc = (s: string) => String(s || "").toLowerCase();

function loadSet(key: string): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(key) || "[]");
    return new Set(Array.isArray(v) ? v.map(String) : []);
  } catch {
    return new Set();
  }
}

function saveSet(key: string, s: Set<string>) {
  try {
    localStorage.setItem(key, JSON.stringify([...s]));
  } catch {
    // 存储满或被禁用时忽略
  }
}

export interface QueuedItem {
  id: number;
  mode: "steer" | "follow_up";
  text: string;
  imageCount: number;
}

interface State {
  sessions: SessionSummary[];
  /** 用户手动新增/固定的项目文件夹路径 */
  projects: string[];
  loadingSessions: boolean;
  archived: Set<string>;
  showArchived: boolean;
  collapsed: Set<string>;
  expanded: Set<string>;
  done: Set<string>;
  search: string;
  current: SessionSummary | null;
  messages: PiMessage[];
  total: number;
  /** 已加载消息在会话文件中的起始索引（> 0 表示上面还有更早的历史消息） */
  historyStart: number;
  loadingOlder: boolean;
  opening: boolean;
  error: string | null;
  /** 当前会话的模型与思考档（来自 /open） */
  sstate: SessionState | null;
  /** 当前会话是否在跑 */
  running: boolean;
  /** 底部等待行的文案；null 表示不显示 */
  pending: string | null;
  liveTools: Record<string, LiveTool>;
  /** 运行中已提交给 pi、等待模型消费的引导/后续消息队列（模型收到后自动移入上方对话） */
  queued: QueuedItem[];
  /** 当前会话的统计（来自 /open） */
  stats: SessionStats | null;
  models: ModelInfo[];
  modelsBackend: string;
  modelsLoading: boolean;
  backends: BackendInfo[];
  defaultBackend: string;
  setDraftBackend: (backend: string) => void;
  setDraftWorktree: (enabled: boolean, name?: string) => void;
  /** 所有会话待回答的扩展对话框，按 file 归属 */
  uiReqs: UiReq[];
  toasts: Toast[];
  /** 当前会话扩展的 setStatus 内容 */
  statuses: Record<string, string>;
  /** 当前会话的任务清单（兼容 Pi todo / ACP plan） */
  todos: TodoItem[];
  infoOpen: boolean;
  infoTab: "info" | "diff" | "activity" | "teams";
  /** 请求与轮次活动追踪日志（按时间倒序，最多 120 条） */
  traces: TraceItem[];
  /** 每次轮次结束自增，驱动右侧 Diff 面板自动刷新 */
  diffRefreshTick: number;
  /** 每次 Worktree 变更自增，驱动文件树与 Diff 面板刷新 */
  worktreeTick: number;
  bumpWorktreeTick: () => void;
  dismissDone: (file: string) => void;
  clearAllDone: () => void;
  /** 非本机设备尚未配对时显示配对页 */
  needPair: boolean;
  /** 配对完成后自增，用于触发 WS 重连 */
  authVersion: number;
  /** 电脑端收到的手机一键配对审批请求 */
  pairReqs: { id: string; name: string; ip: string; createdAt: number }[];
  setNeedPair: (v: boolean) => void;
  completePairing: (token: string) => void;
  approvePair: (id: string, allow: boolean) => Promise<void>;
  loadModels: () => Promise<void>;
  setModel: (provider: string, id: string) => void;
  setThinking: (level: string) => void;
  setMode: (mode: string) => void;
  answerUi: (id: string, payload: Record<string, unknown>) => Promise<void>;
  toast: (text: string, kind?: string) => void;
  dismissToast: (id: number) => void;
  setInfoOpen: (v: boolean) => void;
  setInfoTab: (tab: "info" | "diff" | "activity" | "teams") => void;
  openInfoTab: (tab: "info" | "diff" | "activity" | "teams") => void;
  clearTraces: () => void;
  refreshBackends: () => Promise<void>;
  loadAll: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  openSession: (s: SessionSummary) => Promise<void>;
  openSessionByFile: (file: string) => Promise<void>;
  forkSession: (upToIndex?: number, title?: string) => Promise<void>;
  startNewSession: (cwd: string, opts?: { worktree?: boolean; worktreeName?: string }) => void;
  addProject: (cwd: string, create?: boolean) => Promise<{ ok: boolean; cwd?: string; notFound?: boolean; error?: string }>;
  removeProject: (cwd: string) => Promise<void>;
  loadOlder: (limit?: number) => Promise<number>;
  toggleGroup: (key: string) => void;
  expandGroup: (key: string) => void;
  setShowArchived: (v: boolean) => void;
  toggleArchive: (file: string) => Promise<void>;
  archiveFiles: (files: string[], archived: boolean) => Promise<boolean>;
  renameSession: (s: SessionSummary, name: string) => Promise<boolean>;
  setSearch: (q: string) => void;
  handleEvent: (ev: PiEvent) => void;
  send: (text: string, images?: ImageAttachment[], mode?: "prompt" | "steer" | "follow_up") => Promise<void>;
  recallQueued: () => Promise<string | null>;
  abort: () => Promise<void>;
}

export interface TraceItem {
  id: string;
  file: string;
  title: string;
  backend: string;
  cwd: string;
  model?: string;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  status: "running" | "done" | "error";
  toolCalls: number;
  lastTool?: string;
  error?: string;
}

let traceSeq = 0;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PiEvent = Record<string, any>;

async function fetchSessions(): Promise<SessionSummary[]> {
  const d = await api<{ sessions: SessionSummary[] }>("/sessions");
  // 侧聊不属于主会话列表
  return (d.sessions || []).filter((s) => !s.side);
}

// 正在流式的助手消息游标与草稿（随会话隔离，切换会话不串台、不丢失）
interface StreamCursor {
  streamIdx: number;
  pendingDraft: PiMessage | null;
}

interface SessionRuntime extends StreamCursor {
  messages: PiMessage[];
  total: number;
  historyStart: number;
  sstate: SessionState | null;
  stats: SessionStats | null;
  running: boolean;
  pending: string | null;
  liveTools: Record<string, LiveTool>;
  queued: QueuedItem[];
  statuses: Record<string, string>;
  todos: TodoItem[];
  error: string | null;
  /** 最近一次与磁盘同步时的文件指纹，用于切回时做 <1ms 条件校验 */
  mtimeMs?: number;
  size?: number;
}

const MAX_WARM_IDLE = 20;
const bg = new Map<string, SessionRuntime>();
const draftTimers = new Map<string, ReturnType<typeof setTimeout>>();
let activeCursor: StreamCursor = { streamIdx: -1, pendingDraft: null };
let activeMeta: { mtimeMs?: number; size?: number } = {};

function upsertMessage(list: PiMessage[], m: PiMessage, phase: "start" | "end" = "start"): PiMessage[] {
  const msgs = list.slice();
  if (m.role === "user") {
    // pi 对同一条用户消息会推两次（message_start 和 message_end），
    // 两次都要和本地先画的那条合并，否则会多出一条重复气泡（纯图片消息按图片数量匹配）
    const t = userPromptText(m.content).trim();
    const imgCount = blocksOf(m.content).filter((b) => b.type === "image").length;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const x = msgs[i];
      if (!x._local && !x._echo) continue;
      const xt = userPromptText(x.content).trim();
      const xImgCount = blocksOf(x.content).filter((b) => b.type === "image").length;
      if (xt === t && (t !== "" || xImgCount === imgCount)) {
        msgs[i] = phase === "end" ? { ...m, _steer: x._steer } : { ...m, _steer: x._steer, _echo: true };
        return msgs;
      }
    }
    // 从排队队列进入对话的用户消息：message_start 标上 _echo，避免紧随其后的 message_end 重复追加
    if (phase === "start") {
      msgs.push({ ...m, _echo: true });
      return msgs;
    }
  } else if (m.role === "toolResult" && m.toolCallId) {
    const i = msgs.findIndex((x) => x.role === "toolResult" && x.toolCallId === m.toolCallId);
    if (i >= 0) {
      msgs[i] = m;
      return msgs;
    }
  } else if (m.role !== "user" && m.role !== "toolResult" && m.role !== "assistant") {
    // 扩展 custom 等非流式消息同样会依次推送 message_start 和 message_end，
    // 在 start 阶段标上 _echo，避免紧随其后的 message_end 重复追加同一张卡片
    if (phase === "start") {
      msgs.push({ ...m, _echo: true });
      return msgs;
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
        return msgs;
      }
    }
  }
  msgs.push(m);
  return msgs;
}

function flushCursorDraft(rt: SessionRuntime): SessionRuntime {
  if (!rt.pendingDraft || rt.streamIdx < 0 || rt.streamIdx >= rt.messages.length) {
    return rt.pendingDraft ? { ...rt, pendingDraft: null } : rt;
  }
  const msgs = rt.messages.slice();
  msgs[rt.streamIdx] = rt.pendingDraft;
  return { ...rt, messages: msgs, pendingDraft: null };
}

function popMatchedQueued(queued: QueuedItem[], m: PiMessage): QueuedItem[] {
  if (!queued.length || m.role !== "user") return queued;
  const t = userPromptText(m.content).trim();
  const imgCount = blocksOf(m.content).filter((b) => b.type === "image").length;
  const idx = queued.findIndex((q) => userPromptText(q.text).trim() === t && (t !== "" || q.imageCount === imgCount));
  if (idx < 0) return queued;
  return queued.filter((_, i) => i !== idx);
}

let nextQueuedId = 1;

function shouldKeepInBg(rt: SessionRuntime): boolean {
  return (
    rt.running ||
    rt.pending !== null ||
    rt.streamIdx >= 0 ||
    rt.error !== null ||
    rt.queued.length > 0 ||
    rt.messages.some((m) => m._local || m._echo || m._steer)
  );
}

/** 写入后台温缓存并按 LRU 控制空闲条目上限（运行中会话永不淘汰） */
function saveToBg(f: string, rt: SessionRuntime) {
  bg.delete(f);
  bg.set(f, rt);
  let idleCount = 0;
  for (const v of bg.values()) {
    if (!shouldKeepInBg(v)) idleCount++;
  }
  if (idleCount <= MAX_WARM_IDLE) return;
  for (const [k, v] of bg) {
    if (idleCount <= MAX_WARM_IDLE) break;
    if (!shouldKeepInBg(v)) {
      bg.delete(k);
      idleCount--;
    }
  }
}

export const useStore = create<State>((set, get) => {
  let modelRequest = 0;
  let loadingBackend = "";
  function clearDraftTimer(f: string) {
    const t = draftTimers.get(f);
    if (t) {
      clearTimeout(t);
      draftTimers.delete(f);
    }
  }

  function readRuntime(f: string): SessionRuntime | null {
    const cur = get().current;
    if (cur && lc(cur.file) === f) {
      const s = get();
      return {
        messages: s.messages,
        total: s.total,
        historyStart: s.historyStart,
        sstate: s.sstate,
        stats: s.stats,
        running: s.running,
        pending: s.pending,
        liveTools: s.liveTools,
        queued: s.queued,
        statuses: s.statuses,
        todos: s.todos,
        error: s.error,
        streamIdx: activeCursor.streamIdx,
        pendingDraft: activeCursor.pendingDraft,
        mtimeMs: activeMeta.mtimeMs,
        size: activeMeta.size,
      };
    }
    return bg.get(f) ?? null;
  }

  function writeRuntime(f: string, rt: SessionRuntime) {
    const cur = get().current;
    if (cur && lc(cur.file) === f) {
      activeCursor = { streamIdx: rt.streamIdx, pendingDraft: rt.pendingDraft };
      activeMeta = { mtimeMs: rt.mtimeMs, size: rt.size };
      set({
        messages: rt.messages,
        total: rt.total,
        historyStart: rt.historyStart,
        sstate: rt.sstate,
        stats: rt.stats,
        running: rt.running,
        pending: rt.pending,
        liveTools: rt.liveTools,
        queued: rt.queued,
        statuses: rt.statuses,
        todos: rt.todos,
        error: rt.error,
      });
    } else {
      saveToBg(f, rt);
    }
  }

  function flushDraft(f: string) {
    draftTimers.delete(f);
    const rt = readRuntime(f);
    if (!rt || !rt.pendingDraft) return;
    writeRuntime(f, flushCursorDraft(rt));
  }

  function scheduleDraft(f: string) {
    if (draftTimers.has(f)) return;
    draftTimers.set(
      f,
      setTimeout(() => flushDraft(f), 80)
    );
  }

  function setSessionRunning(f: string, running: boolean) {
    const cur = get().current;
    const prevSess = get().sessions.find((s) => lc(s.file) === f);
    const wasRunning = !!prevSess?.running || (!!cur && lc(cur.file) === f && get().running);
    const sessions = get().sessions.map((s) => (lc(s.file) === f ? { ...s, running } : s));
    const patch: Partial<State> = { sessions };
    // 跑完了且不是正在看的会话（或窗口在后台），标成「已完成未查看」并派发通知
    const isUnseen = !cur || lc(cur.file) !== f || document.hidden;
    if (!running && wasRunning && isUnseen) {
      const done = new Set(get().done);
      done.add(f);
      saveSet(K_DONE, done);
      patch.done = done;
      const targetSess = prevSess || (cur && lc(cur.file) === f ? cur : null);
      const sessTitle = targetSess?.title || "后台会话";
      const sessFile = targetSess?.file || f;
      const sessCwd = targetSess?.cwd || "";
      dispatchAttentionNotify({
        kind: "done",
        title: `会话已完成 · ${sessTitle}`,
        body: sessCwd ? `${projectName(sessCwd)} · 点击返回查看结果` : "点击查看最新回复",
        tag: `done-${f}`,
        onClick: () => {
          void get().openSessionByFile(sessFile);
        },
      });
    }
    set(patch);
  }

  function finishSession(f: string) {
    clearDraftTimer(f);
    const rt = readRuntime(f);
    if (rt) {
      const flushed = flushCursorDraft(rt);
      // 跑完后清空文件指纹，下次切回时静默增量同步一次精确统计，但切回首帧仍 0ms 瞬时展示
      writeRuntime(f, {
        ...flushed,
        streamIdx: -1,
        running: false,
        pending: null,
        queued: [],
        mtimeMs: undefined,
        size: undefined,
      });
    }
    setSessionRunning(f, false);
    setTimeout(() => get().refreshSessions(), 600);
  }

  return {
    sessions: [],
    projects: [],
    loadingSessions: false,
    archived: new Set(),
    showArchived: false,
    collapsed: loadSet(K_COLLAPSED),
    expanded: loadSet(K_EXPANDED),
    done: loadSet(K_DONE),
    search: "",
    current: null,
    messages: [],
    total: 0,
    historyStart: 0,
    loadingOlder: false,
    opening: false,
    error: null,
    sstate: null,
    running: false,
    pending: null,
    liveTools: {},
    queued: [],
    stats: null,
    models: [],
    modelsBackend: "",
    modelsLoading: false,
    backends: [],
    defaultBackend: (() => {
      try {
        return localStorage.getItem("pi-desk.defaultBackend") || "pi";
      } catch {
        return "pi";
      }
    })(),

    setDraftBackend(backend) {
      const b = backend || "pi";
      try {
        localStorage.setItem("pi-desk.defaultBackend", b);
      } catch {
        /* ignore */
      }
      const cur = get().current;
      if (cur && cur._draft) {
        set({
          defaultBackend: b,
          current: { ...cur, backend: b },
          sstate: null,
          models: [],
          modelsBackend: "",
        });
        void get().loadModels();
      } else {
        set({ defaultBackend: b });
      }
    },
    setDraftWorktree(enabled, name) {
      const cur = get().current;
      if (!cur || !cur._draft) return;
      set({
        current: {
          ...cur,
          _worktree: enabled,
          _worktreeName: name !== undefined ? name : cur._worktreeName,
        },
      });
    },
    uiReqs: [],
    toasts: [],
    statuses: {},
    todos: [],
    infoOpen: localStorage.getItem("pd-next-info") === "1",
    infoTab: (localStorage.getItem("pd-next-info-tab") as "info" | "diff" | "activity" | "teams") || "diff",
    traces: [],
    diffRefreshTick: 0,
    worktreeTick: 0,
    bumpWorktreeTick() {
      set({ worktreeTick: get().worktreeTick + 1, diffRefreshTick: get().diffRefreshTick + 1 });
    },
    dismissDone(file) {
      const k = lc(file);
      const done = new Set(get().done);
      if (done.delete(k)) {
        saveSet(K_DONE, done);
        set({ done });
      }
    },
    clearAllDone() {
      const empty = new Set<string>();
      saveSet(K_DONE, empty);
      set({ done: empty });
    },
    needPair: false,
    authVersion: 0,
    pairReqs: [],

    setNeedPair(v) {
      set({ needPair: v });
    },

    completePairing(token) {
      setToken(token);
      set({ needPair: false, error: null, authVersion: get().authVersion + 1 });
      get().loadAll();
    },

    async approvePair(id, allow) {
      set({ pairReqs: get().pairReqs.filter((x) => x.id !== id) });
      try {
        await api("/devices/approve", { id, allow });
        get().toast(allow ? "已允许该设备永久配对" : "已拒绝配对请求");
      } catch (e) {
        get().toast("处理配对请求失败：" + (e as Error).message, "error");
      }
    },

    async loadModels() {
      const cur = get().current;
      const targetBackend = cur?.backend || "pi";
      if (!cur || loadingBackend === targetBackend) return;
      if (get().models.length && get().modelsBackend === targetBackend) return;
      const request = ++modelRequest;
      loadingBackend = targetBackend;
      set({ modelsLoading: true });
      try {
        const d = await api<{ models?: ModelInfo[] }>(
          "/models?cwd=" + encodeURIComponent(cur.cwd) + "&backend=" + encodeURIComponent(targetBackend),
        );
        if (modelRequest === request) set({ models: d.models || [], modelsBackend: targetBackend });
      } catch (e) {
        if (modelRequest === request) get().toast("加载模型列表失败：" + (e as Error).message, "error");
      } finally {
        if (modelRequest === request) {
          loadingBackend = "";
          set({ modelsLoading: false });
        }
      }
    },

    // Pi 只改本地选择（避免拉起进程），下一条消息发送时带过去；
    // ACP 会话（如 agy）持久化在本地 JSON，直接写盘 + 同步活跃进程（不冷启动）
    setModel(provider, id) {
      const cur = get().current;
      const st = get().sstate || {};
      const m = get().models.find((x) => x.provider === provider && x.id === id);
      set({ sstate: { ...st, model: { provider, id, contextWindow: m?.contextWindow } } });
      if (cur && !cur._draft && cur.file && cur.file.startsWith("acp://")) {
        void api("/model", { cwd: cur.cwd, file: cur.file, provider, model: id }).catch((e) => {
          if (get().current?.file === cur.file && get().sstate?.model?.id === id) {
            set({ sstate: { ...get().sstate, model: st.model } });
          }
          get().toast("切换模型失败：" + (e as Error).message, "error");
        });
      }
      if (get().running) get().toast("已选择 " + provider + "/" + id + "，当前这一轮结束后，下一条消息生效");
    },

    setThinking(level) {
      set({ sstate: { ...(get().sstate || {}), thinkingLevel: level } });
      if (get().running) get().toast("思考档位改为 " + level + "，下一条消息生效");
    },

    setMode(mode) {
      const cur = get().current;
      const st = get().sstate || {};
      set({ sstate: { ...st, mode } });
      if (cur && !cur._draft && cur.file && cur.file.startsWith("acp://")) {
        void api("/mode", { cwd: cur.cwd, file: cur.file, mode }).catch((e) => {
          if (get().current?.file === cur.file && get().sstate?.mode === mode) {
            set({ sstate: { ...get().sstate, mode: st.mode } });
          }
          get().toast("切换权限模式失败：" + (e as Error).message, "error");
        });
      }
    },

    async answerUi(id, payload) {
      const r = get().uiReqs.find((x) => x.id === id);
      set({ uiReqs: get().uiReqs.filter((x) => x.id !== id) });
      if (!r) return;
      try {
        await api("/ui", { cwd: r.cwd, file: r.src, payload: { type: "extension_ui_response", id, ...payload } });
      } catch (e) {
        get().toast("回答失败：" + (e as Error).message, "error");
      }
    },

    toast(text, kind = "info") {
      const id = ++toastSeq;
      set({ toasts: [...get().toasts, { id, text: String(text).slice(0, 600), kind }].slice(-4) });
      setTimeout(() => get().dismissToast(id), 6000);
    },

    dismissToast(id) {
      set({ toasts: get().toasts.filter((x) => x.id !== id) });
    },

    setInfoOpen(v) {
      localStorage.setItem("pd-next-info", v ? "1" : "0");
      set({ infoOpen: v });
    },

    setInfoTab(tab) {
      localStorage.setItem("pd-next-info-tab", tab);
      set({ infoTab: tab });
    },

    openInfoTab(tab) {
      const { infoOpen, infoTab } = get();
      if (infoOpen && infoTab === tab) {
        localStorage.setItem("pd-next-info", "0");
        set({ infoOpen: false });
      } else {
        localStorage.setItem("pd-next-info", "1");
        localStorage.setItem("pd-next-info-tab", tab);
        set({ infoOpen: true, infoTab: tab });
      }
    },

    clearTraces() {
      set({ traces: get().traces.filter((t) => t.status === "running") });
    },

    async refreshBackends() {
      try {
        const b = await api<{ backends: BackendInfo[] }>("/backends");
        set({ backends: b.backends || [] });
      } catch {
        /* ignore */
      }
    },

    async loadAll() {
      set({ loadingSessions: true });
      try {
        // 归档表、自定义项目列表、可用 CLI 后端与挂起的待处理事项并行读取
        const [a, p, b, att, sessions] = await Promise.all([
          api<{ files: string[] }>("/archived").catch(() => ({ files: [] as string[] })),
          api<{ projects: string[] }>("/projects").catch(() => ({ projects: [] as string[] })),
          api<{ backends: BackendInfo[] }>("/backends").catch(() => ({ backends: [] as BackendInfo[] })),
          api<{
            uiReqs?: Array<Record<string, unknown>>;
            pairReqs?: Array<{ id: string; name: string; ip: string; createdAt: number }>;
          }>("/attention").catch(() => ({ uiReqs: [], pairReqs: [] })),
          fetchSessions(),
        ]);
        const hydratedUi: UiReq[] = (att.uiReqs || [])
          .filter((x) => x && x.id && x.file)
          .map((x) => ({
            id: String(x.id),
            file: lc(String(x.file)),
            src: String(x.file),
            cwd: String(x.cwd || ""),
            method: String(x.method || "confirm"),
            title: x.title ? String(x.title) : undefined,
            message: x.message ? String(x.message) : undefined,
            options: Array.isArray(x.options) ? x.options.map(String) : undefined,
            placeholder: x.placeholder ? String(x.placeholder) : undefined,
            prefill: x.prefill ? String(x.prefill) : undefined,
            createdAt: typeof x.createdAt === "number" ? x.createdAt : Date.now(),
          }));
        const existingIds = new Set(get().uiReqs.map((x) => x.id));
        const mergedUi = [...get().uiReqs, ...hydratedUi.filter((x) => !existingIds.has(x.id))];
        const existingPairIds = new Set(get().pairReqs.map((x) => x.id));
        const mergedPairs = [
          ...get().pairReqs,
          ...(att.pairReqs || []).filter((x) => x?.id && !existingPairIds.has(x.id)),
        ];
        set({
          archived: new Set((a.files || []).map(lc)),
          projects: p.projects || [],
          backends: b.backends || [],
          uiReqs: mergedUi,
          pairReqs: mergedPairs,
          sessions,
          needPair: false,
          error: null,
        });
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          set({ needPair: true, error: null });
        } else {
          set({ error: "加载会话失败：" + (e as Error).message });
        }
      } finally {
        set({ loadingSessions: false });
      }
    },

    async refreshSessions() {
      try {
        const sessions = await fetchSessions();
        const cur = get().current;
        const fresh = cur && cur.file ? sessions.find((s) => s.file === cur.file) : undefined;
        set({ sessions, current: fresh ?? cur });
      } catch {
        // 轮询失败不打扰用户
      }
    },

    async openSession(s) {
      const f = lc(s.file);
      const prev = get().current;
      if (prev && lc(prev.file) === f && !prev._draft) {
        return;
      }
      // 切走前一律把当前会话快照进温缓存（LRU 保留最近 20 个空闲会话 + 全部运行中会话），
      // 切回大文件会话时 0ms 瞬时恢复，无白屏、无重载闪烁
      if (prev && prev.file && !prev._draft && lc(prev.file) !== f && !get().opening) {
        const pf = lc(prev.file);
        clearDraftTimer(pf);
        const prevRt = readRuntime(pf);
        if (prevRt) {
          saveToBg(pf, flushCursorDraft(prevRt));
        }
      }

      const done = new Set(get().done);
      if (done.delete(f)) saveSet(K_DONE, done);
      document.title = (s.title || "Fries") + " · Fries";

      const cached = bg.get(f);
      if (cached) {
        bg.delete(f);
        clearDraftTimer(f);
        const restored = flushCursorDraft(cached);
        activeCursor = { streamIdx: restored.streamIdx, pendingDraft: restored.pendingDraft };
        activeMeta = { mtimeMs: restored.mtimeMs, size: restored.size };
        set({
          current: s,
          opening: false,
          loadingOlder: false,
          messages: restored.messages,
          total: restored.total,
          historyStart: restored.historyStart,
          done,
          error: restored.error,
          sstate: restored.sstate,
          running: restored.running,
          pending: restored.pending,
          liveTools: restored.liveTools,
          queued: restored.queued,
          stats: restored.stats,
          statuses: restored.statuses,
          todos: restored.todos,
        });
        // 后台轻量条件校验：文件未变直接返回 unchanged（零重绘，保留已翻阅的历史页）
        if (!restored.running && !restored.error && !restored.messages.some((m) => m._local)) {
          api<{
            unchanged?: boolean;
            messages?: PiMessage[];
            start?: number;
            total?: number;
            state?: SessionState;
            stats?: SessionStats;
            todos?: unknown[];
            mtimeMs?: number;
            size?: number;
            running?: boolean;
            spawning?: boolean;
          }>("/open", {
            file: s.file,
            ifMtime: restored.mtimeMs,
            ifSize: restored.size,
          })
            .then((d) => {
              if (lc(get().current?.file || "") !== f || get().running || get().messages.some((m) => m._local)) return;
              if (d.unchanged) return;
              const msgs = d.messages || [];
              const tot = d.total ?? msgs.length;
              const start = d.start ?? Math.max(0, tot - msgs.length);
              const serverTodos = Array.isArray(d.todos) ? normalizeTodoList(d.todos) : [];
              const todos = serverTodos.length > 0 ? serverTodos : extractTodosFromMessages(msgs);
              activeMeta = { mtimeMs: d.mtimeMs ?? s.mtime_ms, size: d.size ?? s.size };
              set({
                messages: msgs,
                total: tot,
                historyStart: start,
                sstate: d.state || null,
                stats: d.stats || null,
                todos,
                running: d.running ?? false,
                pending: d.spawning
                  ? "正在打开 pi（首次需加载扩展，约 15–25 秒）"
                  : d.running
                    ? "正在运行"
                    : null,
              });
            })
            .catch(() => {});
        }
        get().loadModels();
        return;
      }

      activeCursor = { streamIdx: -1, pendingDraft: null };
      activeMeta = {};
      set({
        current: s,
        opening: true,
        loadingOlder: false,
        messages: [],
        total: 0,
        historyStart: 0,
        done,
        error: null,
        sstate: null,
        running: !!s.running,
        pending: s.running ? "正在运行" : null,
        liveTools: {},
        queued: [],
        stats: null,
        statuses: {},
        todos: [],
      });
      try {
        const d = await api<{
          messages: PiMessage[];
          start?: number;
          total: number;
          state?: SessionState;
          stats?: SessionStats;
          todos?: unknown[];
          mtimeMs?: number;
          size?: number;
          running?: boolean;
          spawning?: boolean;
        }>("/open", { file: s.file });
        // 切走了就丢弃结果
        if (get().current?.file !== s.file) return;
        const isRunning = d.running ?? !!s.running;
        const pending = d.spawning
          ? "正在打开 pi（首次需加载扩展，约 15–25 秒）"
          : isRunning
            ? "正在运行"
            : null;
        const msgs = d.messages || [];
        const tot = d.total || msgs.length;
        const start = d.start ?? Math.max(0, tot - msgs.length);
        const serverTodos = Array.isArray(d.todos) ? normalizeTodoList(d.todos) : [];
        const todos = serverTodos.length > 0 ? serverTodos : extractTodosFromMessages(msgs);
        activeMeta = { mtimeMs: d.mtimeMs ?? s.mtime_ms, size: d.size ?? s.size };
        set({
          messages: msgs,
          total: tot,
          historyStart: start,
          sstate: d.state || null,
          stats: d.stats || null,
          todos,
          running: isRunning,
          pending,
        });
        // 上下文窗口要从模型列表里查（读缓存，不拉起 pi）
        get().loadModels();
      } catch (e) {
        if (get().current?.file === s.file) set({ error: "打开会话失败：" + (e as Error).message });
      } finally {
        if (get().current?.file === s.file) set({ opening: false });
      }
    },

    async openSessionByFile(file) {
      const target = file.trim();
      if (!target) return;
      const fl = lc(target);
      const hit = get().sessions.find((s) => lc(s.file) === fl);
      if (hit) {
        await get().openSession(hit);
        return;
      }
      // 不在当前列表里（如已归档或刚创建的分叉），刷新一次或构造最小对象打开
      await get().refreshSessions();
      const hit2 = get().sessions.find((s) => lc(s.file) === fl);
      if (hit2) {
        await get().openSession(hit2);
        return;
      }
      await get().openSession({
        id: "",
        file: target,
        cwd: get().current?.cwd || "",
        title: "引用会话",
        mtime_ms: Date.now(),
        size: 0,
      });
    },

    async forkSession(upToIndex, title) {
      const cur = get().current;
      if (!cur || cur._draft || !cur.file) {
        get().toast("当前草稿会话尚未保存，无法分叉", "warning");
        return;
      }
      try {
        const res = await api<{
          ok: boolean;
          session: SessionSummary;
          file: string;
          copiedMessages?: number;
        }>("/fork", {
          file: cur.file,
          ...(upToIndex != null ? { upToIndex } : {}),
          ...(title ? { title } : {}),
        });
        await get().refreshSessions();
        if (res.session) {
          await get().openSession(res.session);
        }
        get().toast(
          `已从此处分叉出新会话${res.copiedMessages != null ? `（保留 ${res.copiedMessages} 条消息）` : ""}`,
          "info",
        );
      } catch (e) {
        get().toast("分叉会话失败：" + (e as Error).message, "error");
      }
    },

    startNewSession(cwd, opts) {
      const clean = cwd.trim();
      if (!clean) return;
      const prev = get().current;
      // 切走前把旧会话快照进温缓存
      if (prev && prev.file && !prev._draft && !get().opening) {
        const pf = lc(prev.file);
        clearDraftTimer(pf);
        const prevRt = readRuntime(pf);
        if (prevRt) {
          saveToBg(pf, flushCursorDraft(prevRt));
        }
      }
      // 展开目标项目分组
      const c = new Set(get().collapsed);
      if (c.delete(projectKey(clean))) saveSet(K_COLLAPSED, c);

      activeCursor = { streamIdx: -1, pendingDraft: null };
      activeMeta = {};
      const draft: SessionSummary = {
        id: "",
        file: "",
        cwd: clean,
        title: opts?.worktree ? "新隔离会话 (Worktree)" : "新会话",
        mtime_ms: Date.now(),
        size: 0,
        backend: get().defaultBackend || "pi",
        _draft: true,
        _worktree: !!opts?.worktree,
        _worktreeName: opts?.worktreeName || "",
      };
      document.title = "新会话 · Fries";
      // 同项目下沿用模型与思考档位，跨项目时仍保留用户偏好或等后端默认
      set({
        current: draft,
        sstate: prev?.backend === draft.backend && draft.backend !== "acp:codex" ? get().sstate : null,
        collapsed: c,
        opening: false,
        loadingOlder: false,
        messages: [],
        total: 0,
        historyStart: 0,
        error: null,
        running: false,
        pending: null,
        liveTools: {},
        queued: [],
        stats: null,
        statuses: {},
        todos: [],
      });
      get().loadModels();
    },

    async addProject(cwd, create = false) {
      try {
        const res = await api<{ ok?: boolean; cwd?: string; projects?: string[] }>("/projects/add", {
          cwd,
          create,
        });
        const added = res.cwd || cwd.trim();
        const c = new Set(get().collapsed);
        if (c.delete(projectKey(added))) saveSet(K_COLLAPSED, c);
        set({
          projects: res.projects || [added, ...get().projects.filter((x) => lc(x) !== lc(added))],
          collapsed: c,
        });
        get().startNewSession(added);
        get().toast("已添加项目：" + added);
        return { ok: true, cwd: added };
      } catch (e) {
        const msg = (e as Error).message || String(e);
        const notFound = msg.includes("不存在");
        return { ok: false, notFound, error: msg };
      }
    },

    async removeProject(cwd) {
      try {
        const res = await api<{ projects?: string[] }>("/projects/remove", { cwd });
        set({
          projects: res.projects || get().projects.filter((x) => lc(x) !== lc(cwd)),
        });
        get().toast("已从侧栏移除空项目");
      } catch (e) {
        get().toast("移除项目失败：" + (e as Error).message, "error");
      }
    },

    async loadOlder(limit = 80) {
      const cur = get().current;
      const before = get().historyStart;
      if (!cur || before <= 0 || get().loadingOlder || get().opening) return 0;
      const file = cur.file;
      set({ loadingOlder: true });
      try {
        const d = await api<{
          messages?: PiMessage[];
          start?: number;
          total?: number;
        }>("/open", { file, before, limit });
        if (get().current?.file !== file) return 0;
        // 旧版后端未重启时会忽略 before 参数且不返回 start
        if (typeof d.start !== "number" || d.start >= before) {
          get().toast("后端服务尚未更新，请重启 Fries 后即可向上加载历史消息", "warning");
          return 0;
        }
        const older = d.messages || [];
        if (!older.length) {
          set({ historyStart: d.start });
          return 0;
        }
        // 如果正在流式生成，同步平移活跃游标索引，避免覆盖错消息
        if (activeCursor.streamIdx >= 0) {
          activeCursor = { ...activeCursor, streamIdx: activeCursor.streamIdx + older.length };
        }
        const merged = [...older, ...get().messages];
        set({
          messages: merged,
          historyStart: d.start,
          total: Math.max(get().total, d.total ?? merged.length),
        });
        return older.length;
      } catch (e) {
        if (get().current?.file === file) {
          get().toast("加载更早消息失败：" + (e as Error).message, "error");
        }
        return 0;
      } finally {
        if (get().current?.file === file) set({ loadingOlder: false });
      }
    },

    toggleGroup(key) {
      const c = new Set(get().collapsed);
      if (!c.delete(key)) c.add(key);
      saveSet(K_COLLAPSED, c);
      set({ collapsed: c });
    },

    expandGroup(key) {
      const e = new Set(get().expanded);
      e.add(key);
      saveSet(K_EXPANDED, e);
      set({ expanded: e });
    },

    setShowArchived(v) {
      set({ showArchived: v });
    },

    async toggleArchive(file) {
      const k = lc(file);
      const prev = get().archived;
      const next = new Set(prev);
      const toArchived = !next.has(k);
      if (toArchived) next.add(k);
      else next.delete(k);
      set({ archived: next });
      try {
        await api("/archive", { file, archived: toArchived });
      } catch (e) {
        set({ archived: prev, error: "归档失败：" + (e as Error).message });
      }
    },

    async archiveFiles(files, archived) {
      const cleaned = files.filter((f) => Boolean(f && f.trim()));
      if (!cleaned.length) return true;
      const prev = get().archived;
      const next = new Set(prev);
      for (const f of cleaned) {
        const k = lc(f);
        if (archived) next.add(k);
        else next.delete(k);
      }
      set({ archived: next });
      try {
        await api("/archive", { files: cleaned, archived });
        return true;
      } catch (e) {
        set({ archived: prev, error: "批量归档失败：" + (e as Error).message });
        return false;
      }
    },

    async renameSession(s, rawName) {
      const name = rawName.trim();
      if (!name || name === (s.title || "").trim()) return false;
      const fl = lc(s.file);
      const prevTitle = s.title;
      // 乐观更新列表和当前会话标题
      set({
        sessions: get().sessions.map((x) => (lc(x.file) === fl ? { ...x, title: name } : x)),
        current: get().current && lc(get().current!.file) === fl ? { ...get().current!, title: name } : get().current,
      });
      if (get().current && lc(get().current!.file) === fl) {
        document.title = name + " · Fries";
      }
      try {
        await api("/rename", { cwd: s.cwd, file: s.file, name });
        get().toast("已重命名会话", "info");
        return true;
      } catch (e) {
        set({
          sessions: get().sessions.map((x) => (lc(x.file) === fl ? { ...x, title: prevTitle } : x)),
          current: get().current && lc(get().current!.file) === fl ? { ...get().current!, title: prevTitle } : get().current,
        });
        if (get().current && lc(get().current!.file) === fl) {
          document.title = (prevTitle || "Fries") + " · Fries";
        }
        get().toast("重命名失败：" + (e as Error).message, "error");
        return false;
      }
    },

    setSearch(q) {
      set({ search: q });
    },

    handleEvent(ev) {
      const t = String(ev.type || "");
      const f = ev.file ? lc(ev.file) : "";
      const cur = get().current;

      // 手机发起的一键配对请求（推送给电脑端审批）
      if (t === "pair_request" && ev.request?.id) {
        const req = {
          id: String(ev.request.id),
          name: String(ev.request.name || "移动设备"),
          ip: String(ev.request.ip || ""),
          createdAt: Number(ev.request.createdAt || Date.now()),
        };
        if (!get().pairReqs.some((x) => x.id === req.id)) {
          set({ pairReqs: [...get().pairReqs, req] });
          dispatchAttentionNotify({
            kind: "pair",
            title: "新设备请求配对",
            body: `${req.name} (${req.ip || "局域网"}) 正在等待你批准`,
            tag: `pair-${req.id}`,
          });
        }
        return;
      }
      if (t === "pair_resolved" && ev.id) {
        set({ pairReqs: get().pairReqs.filter((x) => x.id !== String(ev.id)) });
        return;
      }
      if (t === "extension_ui_resolved" && ev.id) {
        set({ uiReqs: get().uiReqs.filter((x) => x.id !== String(ev.id)) });
        return;
      }
      if (t === "acp_commands_updated") {
        invalidateCommandCache(undefined, ev.backend ? String(ev.backend) : undefined);
        return;
      }

      // 左栏的运行态：所有会话都更新
      if (f && (t === "agent_start" || t === "agent_settled" || (t === "agent_end" && !ev.willRetry))) {
        setSessionRunning(f, t === "agent_start");
        const now = Date.now();
        if (t === "agent_start") {
          const sess = get().sessions.find((x) => lc(x.file) === f) || (cur && lc(cur.file) === f ? cur : null);
          const modelObj = cur && lc(cur.file) === f ? get().sstate?.model : undefined;
          const modelStr = modelObj ? `${modelObj.provider}/${modelObj.id}` : undefined;
          const item: TraceItem = {
            id: `tr-${now}-${++traceSeq}`,
            file: sess?.file || String(ev.file || f),
            title: sess?.title || "(新会话)",
            backend: sess?.backend || String(ev.file || "").match(/^acp:\/\/([^/]+)\//)?.[1] || "pi",
            cwd: sess?.cwd || String(ev.cwd || cur?.cwd || ""),
            model: modelStr,
            startedAt: now,
            status: "running",
            toolCalls: 0,
          };
          // 同一会话发起新一轮前，先把尚未收尾的旧 running 追踪卡片标为已完成，避免并发对话叠出多张一直转圈的卡片
          const settledPrev = get().traces.map((tr) =>
            lc(tr.file) === f && tr.status === "running"
              ? {
                  ...tr,
                  endedAt: now,
                  durationMs: Math.max(0, now - tr.startedAt),
                  status: "done" as const,
                }
              : tr,
          );
          set({ traces: [item, ...settledPrev].slice(0, 120) });
        } else {
          const list = get().traces;
          let changed = false;
          const next = list.map((tr) => {
            if (lc(tr.file) === f && tr.status === "running") {
              changed = true;
              return {
                ...tr,
                endedAt: now,
                durationMs: Math.max(0, now - tr.startedAt),
                status: "done" as const,
              };
            }
            return tr;
          });
          if (changed) {
            set({ traces: next, diffRefreshTick: get().diffRefreshTick + 1 });
          } else {
            set({ diffRefreshTick: get().diffRefreshTick + 1 });
          }
        }
      }
      if (f && t === "tool_execution_start") {
        const list = get().traces;
        const idx = list.findIndex((x) => lc(x.file) === f && x.status === "running");
        if (idx >= 0) {
          const next = list.slice();
          next[idx] = {
            ...next[idx],
            toolCalls: next[idx].toolCalls + 1,
            lastTool: String(ev.toolName || "tool"),
          };
          set({ traces: next });
        }
      }
      if (f && t === "host_pi_exited") {
        const now = Date.now();
        const list = get().traces;
        const idx = list.findIndex((x) => lc(x.file) === f && x.status === "running");
        if (idx >= 0) {
          const next = list.slice();
          const curTr = next[idx];
          next[idx] = {
            ...curTr,
            endedAt: now,
            durationMs: Math.max(0, now - curTr.startedAt),
            status: "error",
            error: "进程异常退出",
          };
          set({ traces: next });
        }
      }

      if (t === "host_spawning") {
        // 当前会话或后台待命会话在冷启动时更新提示
        const key = String(ev.key || "");
        const sf = key.startsWith("sess:") ? lc(key.slice(5)) : "";
        const rt = sf ? readRuntime(sf) : null;
        if (rt) writeRuntime(sf, { ...rt, pending: "正在打开 pi（首次需加载扩展，约 15–25 秒）" });
        return;
      }

      if (t === "extension_ui_request") {
        const method = String(ev.method || "");
        if (DIALOGS.has(method)) {
          // 对话框按会话归属保存，切走再切回还在
          if (!f || get().uiReqs.some((x) => x.id === ev.id)) return;
          const r: UiReq = {
            id: String(ev.id),
            file: f,
            src: String(ev.file),
            cwd: String(ev.cwd || cur?.cwd || ""),
            method,
            title: ev.title,
            message: ev.message,
            options: Array.isArray(ev.options) ? ev.options.map(String) : undefined,
            placeholder: ev.placeholder,
            prefill: ev.prefill,
            createdAt: Date.now(),
          };
          set({ uiReqs: [...get().uiReqs, r] });
          const sessTitle =
            get().sessions.find((x) => lc(x.file) === f)?.title ||
            (cur && lc(cur.file) === f ? cur.title : "") ||
            projectName(r.cwd || "");
          if (!cur || lc(cur.file) !== f) {
            get().toast(`需要确认（${sessTitle || "后台会话"}）：${r.title || method}`, "warning");
          }
          dispatchAttentionNotify({
            kind: "approval",
            title: `需要你的确认 · ${sessTitle || "Fries"}`,
            body: stripAnsi(r.title || r.message || method),
            tag: `ui-${r.id}`,
            onClick: () => {
              void get().openSessionByFile(r.src);
            },
          });
        } else if (method === "notify") {
          const clean = stripAnsi(String(ev.message || ""));
          const ntype = String(ev.notifyType || "info");
          const isLong = clean.includes("\n") || clean.length > 120;
          const rt = f ? readRuntime(f) : null;
          if (isLong && rt && f) {
            const customMsg: PiMessage = {
              role: "custom",
              customType: ntype === "error" ? "错误" : ntype === "warning" ? "提示" : "扩展输出",
              content: clean,
              display: true,
              timestamp: Date.now(),
            };
            writeRuntime(f, {
              ...rt,
              messages: [...rt.messages, customMsg],
              total: rt.total + 1,
            });
          } else if (!cur || !f || f === lc(cur.file)) {
            get().toast(clean, ntype);
          }
        } else if (method === "setStatus") {
          const rt = f ? readRuntime(f) : null;
          if (rt && ev.statusKey) {
            const s = { ...rt.statuses };
            if (ev.statusText) s[String(ev.statusKey)] = String(ev.statusText);
            else delete s[String(ev.statusKey)];
            writeRuntime(f, { ...rt, statuses: s });
          }
        }
        return;
      }

      // 下面都是当前会话或后台跟踪会话的事件；没带 file 的一律不认
      if (!f) return;
      const rt = readRuntime(f);
      if (!rt) return;

      switch (t) {
        case "agent_start":
          writeRuntime(f, { ...rt, running: true, pending: rt.pending || "正在思考" });
          break;
        case "message_start": {
          const m = ev.message as PiMessage | undefined;
          if (!m) break;
          if (m.role === "assistant") {
            // 模型开始处理了，引导标记可以撤掉
            const msgs = rt.messages.map((x) => (x._steer ? { ...x, _steer: false } : x));
            msgs.push({ ...m, content: Array.isArray(m.content) ? m.content : [] });
            writeRuntime(f, { ...rt, messages: msgs, streamIdx: msgs.length - 1, pending: "正在生成" });
          } else {
            const nextQueued = popMatchedQueued(rt.queued, m);
            writeRuntime(f, { ...rt, messages: upsertMessage(rt.messages, m, "start"), queued: nextQueued });
          }
          break;
        }
        case "message_update": {
          if (rt.streamIdx < 0) break;
          const m = ev.message as PiMessage | undefined;
          const d = ev.assistantMessageEvent || {};
          let nextDraft = rt.pendingDraft;
          if (m) {
            nextDraft = m;
          } else if (d.type === "text_delta" || d.type === "thinking_delta") {
            // 没有整条快照时自己拼
            const base = rt.pendingDraft || rt.messages[rt.streamIdx];
            const content = (Array.isArray(base.content) ? base.content : []).slice();
            const i = Number(d.contentIndex || 0);
            const isText = d.type === "text_delta";
            const old = content[i] as { type: string; text?: string; thinking?: string } | undefined;
            content[i] = isText
              ? { type: "text", text: (old?.text || "") + (d.delta || "") }
              : { type: "thinking", thinking: (old?.thinking || "") + (d.delta || "") };
            nextDraft = { ...base, content };
          }
          const hasDraftText = !!nextDraft && !!textOf(nextDraft.content).trim();
          const hasDraftVisible =
            hasDraftText ||
            (!!nextDraft &&
              blocksOf(nextDraft.content).some(
                (b) => (b.type === "thinking" && !!b.thinking?.trim()) || b.type === "toolCall" || b.type === "image",
              ));
          const curStreamMsg = rt.messages[rt.streamIdx];
          const hadVisible =
            !!curStreamMsg &&
            blocksOf(curStreamMsg.content).some(
              (b) =>
                (b.type === "text" && !!b.text?.trim()) ||
                (b.type === "thinking" && !!b.thinking?.trim()) ||
                b.type === "toolCall" ||
                b.type === "image",
            );
          let nextPending = rt.pending;
          if (d.type === "text_delta" || hasDraftText) nextPending = null;
          else if (d.type === "thinking_delta") nextPending = "正在思考";

          // 首次出现可见内容或 toolcall_start 时立刻同步提交，与清除 pending 在同一帧原子切换，避免 80ms 竞态导致残影/重叠
          if ((d.type === "toolcall_start" || (!hadVisible && hasDraftVisible)) && nextDraft) {
            clearDraftTimer(f);
            const msgs = rt.messages.slice();
            msgs[rt.streamIdx] = nextDraft;
            writeRuntime(f, { ...rt, messages: msgs, pendingDraft: null, pending: nextPending });
          } else {
            writeRuntime(f, { ...rt, pendingDraft: nextDraft, pending: nextPending });
            scheduleDraft(f);
          }
          break;
        }
        case "plan_update": {
          const nextTodos = normalizeTodoList(ev.todos);
          writeRuntime(f, { ...rt, todos: nextTodos });
          break;
        }
        case "message_end": {
          const m = ev.message as PiMessage | undefined;
          if (!m) break;
          let nextStats = rt.stats;
          let nextTodos = rt.todos;
          if (m.role === "assistant") {
            const c = ctxTokensOf(m);
            if (c != null) {
              nextStats = { ...(rt.stats || {}), context_tokens: c, context_percent: null };
            } else {
              const p = ctxPercentOf(m);
              if (p != null) {
                nextStats = { ...(rt.stats || {}), context_tokens: null, context_percent: p };
              }
            }
            for (const b of blocksOf(m.content)) {
              if (b.type === "toolCall" && isTodoToolCall(b.name, b.arguments)) {
                const ex = extractTodosFromTool(b.name, b.arguments);
                if (ex) nextTodos = ex.cleared ? [] : ex.todos;
              }
            }
          } else if (m.role === "toolResult") {
            if (isTodoToolName(m.toolName) || m.details?.tasks || m.details?.todos) {
              const ex = extractTodosFromTool(m.toolName, undefined, {
                content: m.content,
                details: m.details,
              });
              if (ex) nextTodos = ex.cleared ? [] : ex.todos;
            }
          }
          if (m.role === "assistant" && rt.streamIdx >= 0) {
            clearDraftTimer(f);
            const msgs = rt.messages.slice();
            msgs[rt.streamIdx] = m;
            writeRuntime(f, {
              ...rt,
              messages: msgs,
              stats: nextStats,
              todos: nextTodos,
              streamIdx: -1,
              pendingDraft: null,
              pending: rt.running ? "正在思考" : null,
            });
          } else {
            const nextQueued = popMatchedQueued(rt.queued, m);
            writeRuntime(f, {
              ...rt,
              messages: upsertMessage(rt.messages, m, "end"),
              queued: nextQueued,
              stats: nextStats,
              todos: nextTodos,
            });
          }
          break;
        }
        case "tool_execution_start": {
          const id = String(ev.toolCallId || "");
          if (!id) break;
          let nextTodos = rt.todos;
          const evArgs = ev.args && typeof ev.args === "object" ? (ev.args as Record<string, unknown>) : undefined;
          if (isTodoToolCall(ev.toolName, evArgs) && evArgs) {
            const ex = extractTodosFromTool(ev.toolName, evArgs);
            if (ex) nextTodos = ex.cleared ? [] : ex.todos;
          }
          writeRuntime(f, {
            ...rt,
            todos: nextTodos,
            liveTools: { ...rt.liveTools, [id]: { name: ev.toolName, out: "", running: true } },
            pending: `正在执行 ${ev.toolName || "工具"}`,
          });
          break;
        }
        case "tool_execution_update": {
          const id = String(ev.toolCallId || "");
          const lt = rt.liveTools[id];
          if (!lt) break;
          const out = textOf(ev.partialResult?.content ?? ev.partialResult ?? "");
          writeRuntime(f, { ...rt, liveTools: { ...rt.liveTools, [id]: { ...lt, out } } });
          break;
        }
        case "tool_execution_end": {
          const id = String(ev.toolCallId || "");
          if (!id) break;
          const lt = rt.liveTools[id] || { name: ev.toolName, out: "", running: false };
          const content = ev.result?.content ?? "";
          const details =
            ev.result?.details && typeof ev.result.details === "object"
              ? (ev.result.details as Record<string, unknown>)
              : undefined;
          const toolName = String(ev.toolName || lt.name || "");
          let nextTodos = rt.todos;
          if (isTodoToolName(toolName) || details?.tasks || details?.todos) {
            const ex = extractTodosFromTool(toolName, undefined, { content, details });
            if (ex) nextTodos = ex.cleared ? [] : ex.todos;
          }
          writeRuntime(f, {
            ...rt,
            todos: nextTodos,
            liveTools: {
              ...rt.liveTools,
              [id]: { ...lt, out: textOf(content), running: false, isError: !!ev.isError, durationMs: ev.durationMs },
            },
            pending: "正在思考",
            // 结果先补一条 toolResult，pi 后面回推的同 id 消息会替换它
            messages: upsertMessage(
              rt.messages,
              {
                role: "toolResult",
                toolCallId: id,
                toolName: toolName || undefined,
                content,
                details,
                isError: !!ev.isError,
                durationMs: ev.durationMs,
              },
              "start"
            ),
          });
          break;
        }
        case "agent_end":
          if (!ev.willRetry) finishSession(f);
          break;
        case "agent_settled":
        case "host_pi_exited":
          finishSession(f);
          break;
      }
    },

    async send(text, images = [], requestedMode) {
      const cur = get().current;
      const body = text.trim();
      if (!cur || (!body && images.length === 0)) return;
      const rpcImages = toRpcImages(images);
      const localContent = buildUserContent(body, images);

      // 草稿会话首次发送：若开启隔离 Worktree 则先创建独立工作目录，再向后端 /new 申请真实会话文件并无缝切入 /prompt
      if (cur._draft || !cur.file) {
        const origDraftCwd = cur.cwd;
        let draftCwd = origDraftCwd;
        const draftBackend = cur.backend || "pi";
        const useWorktree = !!cur._worktree;
        const wtName = (cur._worktreeName || "").trim();
        const st = get().sstate;
        const localUserMsg: PiMessage = { role: "user", content: localContent, _local: true };
        set({
          messages: [localUserMsg],
          total: 1,
          historyStart: 0,
          running: true,
          queued: [],
          pending: useWorktree
            ? "正在创建隔离 Git Worktree"
            : draftBackend.startsWith("acp:")
              ? `正在启动 ${draftBackend.replace("acp:", "")}`
              : "正在创建新会话",
          error: null,
        });
        let file = "";
        let realSession: SessionSummary;
        try {
          if (useWorktree) {
            const wtRes = await api<CreateWorktreeResult>("/worktree/create", {
              cwd: origDraftCwd,
              name: wtName || (body ? body.slice(0, 32) : "session"),
              runSetup: true,
            });
            draftCwd = wtRes.worktree.path;
            get().bumpWorktreeTick();
            const copiedInfo =
              wtRes.copiedFiles && wtRes.copiedFiles.length > 0
                ? ` · 已同步 ${wtRes.copiedFiles.slice(0, 3).join("、")}${wtRes.copiedFiles.length > 3 ? " 等" : ""}`
                : "";
            get().toast(`已创建隔离 Worktree（${wtRes.worktree.branch}）${copiedInfo}`);
            if (wtRes.setupError) {
              get().toast(`Worktree 初始化脚本提示：${wtRes.setupError}`, "warning");
            }
            if (get().current?._draft) {
              set({
                pending: draftBackend.startsWith("acp:")
                  ? `正在启动 ${draftBackend.replace("acp:", "")}`
                  : "正在创建新会话",
              });
            }
          }
          const r = await api<{
            state?: {
              sessionFile?: string;
              sessionId?: string;
              model?: SessionState["model"];
              thinkingLevel?: string;
              mode?: string;
              modes?: SessionState["modes"];
            };
          }>("/new", { cwd: draftCwd, backend: draftBackend });
          file = r?.state?.sessionFile || "";
          if (!file) throw new Error("后端未返回会话文件路径");
          const title = (body ? body.replace(/\s+/g, " ").slice(0, 60) : "") || "图片消息";
          realSession = {
            id: r?.state?.sessionId || "",
            file,
            cwd: draftCwd,
            title,
            mtime_ms: Date.now(),
            size: 0,
            running: true,
            backend: draftBackend,
          };
          const f = lc(file);
          const mergedState: SessionState = {
            model: st?.model?.id ? st.model : r?.state?.model,
            thinkingLevel: st?.thinkingLevel || r?.state?.thinkingLevel,
            mode: st?.mode || r?.state?.mode,
            modes: r?.state?.modes || st?.modes,
          };
          if (draftBackend.startsWith("acp:") && st?.mode && st.mode !== r?.state?.mode) {
            await api("/mode", { cwd: draftCwd, file, mode: st.mode });
          }
          if (draftBackend.startsWith("acp:") && st?.model?.id && st.model.id !== r?.state?.model?.id) {
            await api("/model", {
              cwd: draftCwd,
              file,
              provider: st.model.provider || draftBackend,
              model: st.model.id,
            });
          }
          const nextSessions = [realSession, ...get().sessions.filter((x) => lc(x.file) !== f)];
          const stillOnDraft =
            get().current?._draft &&
            (lc(get().current?.cwd || "") === lc(origDraftCwd) || lc(get().current?.cwd || "") === lc(draftCwd));
          if (stillOnDraft) {
            document.title = title + " · Fries";
            set({
              current: realSession,
              sessions: nextSessions,
              sstate: mergedState,
              pending: "正在思考",
            });
          } else {
            set({ sessions: nextSessions });
            bg.set(f, {
              messages: [localUserMsg],
              total: 1,
              historyStart: 0,
              sstate: mergedState,
              stats: null,
              running: true,
              pending: "正在思考",
              liveTools: {},
              queued: [],
              statuses: {},
              todos: [],
              error: null,
              streamIdx: -1,
              pendingDraft: null,
            });
          }
          const req: Record<string, unknown> = { cwd: draftCwd, file, text: body, images: rpcImages, mode: "prompt" };
          if (mergedState.model?.id) {
            req.model = { provider: mergedState.model.provider, model: mergedState.model.id };
            if (mergedState.thinkingLevel) req.thinking = mergedState.thinkingLevel;
          }
          await api<{ disposition?: string }>("/prompt", req);
          setTimeout(() => get().refreshSessions(), 1200);
        } catch (e) {
          const msg = "创建会话失败：" + (e as Error).message;
          if (file && (get().current?.file === file || bg.has(lc(file)))) {
            const f = lc(file);
            setSessionRunning(f, false);
            const rt = readRuntime(f);
            if (rt) writeRuntime(f, { ...rt, running: false, pending: null, error: msg });
          } else if (get().current?._draft) {
            set({ running: false, pending: null, error: msg });
          }
          get().toast(msg, "error");
        }
        return;
      }

      const f = lc(cur.file);
      const isAcp = cur.file.startsWith("acp://") || (cur.backend || "").startsWith("acp:");
      const running = get().running;
      const mode: "prompt" | "steer" | "follow_up" =
        running && !isAcp
          ? requestedMode === "follow_up"
            ? "follow_up"
            : "steer"
          : "prompt";
      setSessionRunning(f, true);
      let queuedId: number | null = null;
      if (mode === "steer" || mode === "follow_up") {
        // 参照 pi-web：运行中发送引导/后续消息时先进入输入框上方的排队区，
        // 等模型实际收到（pi 推送 message_start）时再显示到上方对话流里
        queuedId = nextQueuedId++;
        const item: QueuedItem = { id: queuedId, mode, text: body, imageCount: images.length };
        set({
          queued: [...get().queued, item],
          error: null,
        });
      } else {
        // ACP 后台任务期间直接发新消息时，先刷新当前流式草稿，避免最后 <80ms 文本闪烁丢失
        if (running && isAcp) {
          flushDraft(f);
        }
        set({
          messages: [...get().messages, { role: "user", content: localContent, _local: true }],
          running: true,
          pending: "正在思考",
          error: null,
        });
      }
      // 懒加载后 pi 进程可能是新起的：把这条会话自己的模型和思考档带过去（引导/排队不带）
      const st = get().sstate;
      const req: Record<string, unknown> = { cwd: cur.cwd, file: cur.file, text: body, images: rpcImages, mode };
      if (mode === "prompt" && st?.model?.id) {
        req.model = { provider: st.model.provider, model: st.model.id };
        if (st.thinkingLevel) req.thinking = st.thinkingLevel;
      }
      try {
        const r = await api<{ disposition?: string; message?: string }>("/prompt", req);
        // 扩展命令（/acp 等）或内置命令（/reload）当场执行、不开新一轮：去掉本地用户气泡，结束运行态
        if (body.startsWith("/") && r?.disposition === "handled") {
          const name = body.slice(1).split(" ")[0];
          const n0 = get().messages.filter((m) => !(m._local && textOf(m.content).trim() === body)).length;
          if (lc(get().current?.file || "") === f) {
            set({
              messages: get().messages.filter((m) => !(m._local && textOf(m.content).trim() === body)),
              running: false,
              pending: null,
            });
          }
          finishSession(f);
          if (name.toLowerCase() === "reload") {
            invalidateCommandCache(cur.cwd, cur.backend || "pi");
            set({ models: [], modelsBackend: "" });
            get().toast(r.message || "已重载 Pi 进程");
          } else if (r.message) {
            get().toast(r.message);
          } else {
            setTimeout(() => {
              if (lc(get().current?.file || "") !== f) return;
              if (get().messages.length <= n0) {
                get().toast("/" + name + " 已执行（无会话输出）");
              }
            }, 1500);
          }
        }
      } catch (e) {
        const msg = "发送失败：" + (e as Error).message;
        if (queuedId != null) {
          const rt = readRuntime(f);
          if (rt) writeRuntime(f, { ...rt, queued: rt.queued.filter((q) => q.id !== queuedId) });
          get().toast(msg, "error");
        } else {
          setSessionRunning(f, false);
          const rt = readRuntime(f);
          if (rt) writeRuntime(f, { ...rt, running: false, pending: null, error: msg });
          if (lc(get().current?.file || "") !== f) get().toast(msg, "error");
        }
      }
    },

    async recallQueued() {
      const cur = get().current;
      const list = get().queued;
      if (!cur || !cur.file || !list.length) return null;
      const f = lc(cur.file);
      try {
        await api("/clear-queue", { cwd: cur.cwd, file: cur.file });
      } catch (e) {
        const err = e as { status?: number; message?: string };
        get().toast(
          err?.status === 404
            ? "撤回接口需要重启 Fries 后端后生效"
            : "撤回排队消息失败：" + (err?.message || String(e)),
          "error",
        );
        return null;
      }
      const recalled = list
        .map((q) => q.text.trim())
        .filter(Boolean)
        .join("\n");
      const rt = readRuntime(f);
      if (rt) writeRuntime(f, { ...rt, queued: [] });
      return recalled;
    },

    async abort() {
      const cur = get().current;
      if (!cur) return;
      const f = lc(cur.file);
      try {
        await api("/abort", { cwd: cur.cwd, file: cur.file });
      } catch (e) {
        set({ error: "停止失败：" + (e as Error).message });
      }
      finishSession(f);
    },
  };
});

onUnauthorized(() => {
  if (!useStore.getState().needPair) {
    useStore.getState().setNeedPair(true);
  }
});
