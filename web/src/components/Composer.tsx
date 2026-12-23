import { ContextMeter } from "./ContextMeter";
import { TodoPanel } from "./TodoPanel";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ImageLightbox } from "./ImageLightbox";
import { CmdPalette, cmdQueryOf, useCommandList } from "./CmdPalette";
import { ArrowUp, Brain, Check, ChevronDown, CornerDownRight, Cpu, GitBranchPlus, ImagePlus, Link2, Loader2, Search, Shield, SlidersHorizontal, Square, Terminal, Undo2, X } from "lucide-react";
import { api } from "../api";
import { formatSessionRefBlock, parseExtensionStatus, parseSessionRefs, projectKey, projectName, relTime } from "../lib/format";
import { buildSubagentIndex, normSessionPath } from "../lib/subagents";
import { insertTextAtSelection, inspectClipboardPaste } from "../lib/clipboard";
import { collectImageFiles, MAX_ATTACH_IMAGES, type ImageAttachment } from "../lib/images";
import { modelVisibilityKey, useSettings } from "../settings";
import { useStore } from "../store";
import type { ModelInfo, SessionSummary } from "../types";

const MAX_REF_SESSIONS = 4;

/** 光标前若刚输入了 `@xxx`（在行首或空白后），返回触发范围与搜索词 */
function atRefQueryOf(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = before.match(/(?:^|\s)@([^\s@]{0,40})$/);
  if (!m) return null;
  const query = m[1] || "";
  const start = caret - query.length - 1;
  return { start, query };
}

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

const LEVEL_META: Record<string, { label: string; bars: number }> = {
  off: { label: "关闭", bars: 0 },
  minimal: { label: "极简", bars: 1 },
  low: { label: "低", bars: 2 },
  medium: { label: "中", bars: 3 },
  high: { label: "高", bars: 4 },
  xhigh: { label: "超高", bars: 5 },
  max: { label: "最大", bars: 5 },
};

function fmtWin(n?: number): string {
  if (!n) return "";
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0) + "M";
  if (n >= 1000) return Math.round(n / 1000) + "K";
  return String(n);
}

// 输入区：空闲时「发送」；运行中变成「引导」+「停止」；输入 / 弹出命令面板
export type ComposerHandle = { appendPrompt: (prompt: string) => void };

export function Composer({ ref }: { ref?: React.Ref<ComposerHandle> }) {
  const current = useStore((s) => s.current);
  const sessions = useStore((s) => s.sessions);
  const archived = useStore((s) => s.archived);
  const running = useStore((s) => s.running);
  const liveTools = useStore((s) => s.liveTools);
  const queued = useStore((s) => s.queued);
  const backends = useStore((s) => s.backends);
  const send = useStore((s) => s.send);
  const recallQueued = useStore((s) => s.recallQueued);
  const abort = useStore((s) => s.abort);
  const statuses = useStore((s) => s.statuses);
  const toast = useStore((s) => s.toast);
  const openSessionByFile = useStore((s) => s.openSessionByFile);
  const [text, setText] = useState("");
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const [refs, setRefs] = useState<SessionSummary[]>([]);
  // 按会话隔离输入框草稿：切换会话不串字，切回来还能继续写
  const draftKey = current ? (current.file ? current.file.toLowerCase() : "draft:" + current.cwd.toLowerCase()) : "";
  const draftsRef = useRef<Map<string, { text: string; images: ImageAttachment[]; refs: SessionSummary[] }>>(new Map());
  const prevKeyRef = useRef<string>(draftKey);
  const liveDraftRef = useRef({ text, images, refs });
  liveDraftRef.current = { text, images, refs };

  useEffect(() => {
    const prevKey = prevKeyRef.current;
    if (prevKey === draftKey) return;
    if (prevKey) {
      const cur = liveDraftRef.current;
      if (cur.text || cur.images.length || cur.refs.length) {
        draftsRef.current.set(prevKey, cur);
      } else {
        draftsRef.current.delete(prevKey);
      }
    }
    prevKeyRef.current = draftKey;
    const saved = draftKey ? draftsRef.current.get(draftKey) : undefined;
    setText(saved?.text || "");
    setImages(saved?.images || []);
    setRefs(saved?.refs || []);
    setCaret(saved?.text?.length || 0);
    setPalClosed(true);
    setRefManualOpen(false);
    setRefClosed(true);
  }, [draftKey]);

  const activeBackendId = current?.backend || "pi";
  const activeBackend = backends.find((b) => b.id === activeBackendId);
  const supportsSteer = activeBackend ? activeBackend.capabilities.steer : true;
  const activeToolCount = useMemo(
    () => Object.values(liveTools).filter((t) => t.running).length,
    [liveTools]
  );
  const [refManualOpen, setRefManualOpen] = useState(false);
  const [refClosed, setRefClosed] = useState(false);
  const [refSearch, setRefSearch] = useState("");
  const [refAllProj, setRefAllProj] = useState(false);
  const [refActive, setRefActive] = useState(0);
  const [sendingRefs, setSendingRefs] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [previewImg, setPreviewImg] = useState<string | null>(null);
  const closePreview = useCallback(() => setPreviewImg(null), []);
  const [caret, setCaret] = useState(0);
  const [palClosed, setPalClosed] = useState(false);
  const [active, setActive] = useState(0);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    appendPrompt(prompt) {
      const next = text ? text + "\n" + prompt : prompt;
      setText(next);
      setCaret(next.length);
      ta.current?.focus({ preventScroll: true });
    },
  }), [text]);

  const q = current && !palClosed ? cmdQueryOf(text, caret) : null;
  const pal = useCommandList(current?.cwd, q, activeBackendId);
  const palOpen = q !== null && (pal.loading || !!pal.err || pal.items.length > 0);
  useEffect(() => setActive(0), [q]);

  const atMatch = current && !palOpen && !refClosed ? atRefQueryOf(text, caret) : null;
  const refOpen = !!current && !palOpen && (refManualOpen || atMatch !== null);
  const refQuery = (refManualOpen ? refSearch : atMatch?.query || "").trim().toLowerCase();

  const refCandidates = useMemo(() => {
    if (!refOpen || !current) return [];
    const curFile = (current.file || "").toLowerCase();
    const curProj = projectKey(current.cwd);
    const chosen = new Set(refs.map((r) => r.file.toLowerCase()));
    const subagentFiles = buildSubagentIndex(sessions).subagentFiles;
    const list = sessions.filter((s) => {
      if (!s.file || s.file.toLowerCase() === curFile) return false;
      if (subagentFiles.has(normSessionPath(s.file))) return false;
      if (chosen.has(s.file.toLowerCase())) return false;
      if (archived.has(s.file.toLowerCase())) return false;
      if (!refAllProj && projectKey(s.cwd) !== curProj) return false;
      if (refQuery) {
        const hay = `${s.title || ""} ${projectName(s.cwd)}`.toLowerCase();
        if (!hay.includes(refQuery)) return false;
      }
      return true;
    });
    return list.slice(0, 14);
  }, [refOpen, current, sessions, refs, archived, refAllProj, refQuery]);

  useEffect(() => setRefActive(0), [refQuery, refAllProj, refOpen]);

  const pickRef = (s: SessionSummary) => {
    if (refs.length >= MAX_REF_SESSIONS) {
      toast(`最多同时引用 ${MAX_REF_SESSIONS} 个会话`, "warning");
      return;
    }
    setRefs((prev) => (prev.some((x) => x.file.toLowerCase() === s.file.toLowerCase()) ? prev : [...prev, s]));
    if (atMatch) {
      const next = text.slice(0, atMatch.start) + text.slice(caret);
      setText(next);
      setCaret(atMatch.start);
      requestAnimationFrame(() => {
        const el = ta.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(atMatch.start, atMatch.start);
      });
    }
    setRefManualOpen(false);
    setRefSearch("");
    setRefClosed(true);
  };

  const addImages = async (files: FileList | File[]) => {
    if (!current || !files.length) return;
    const { items, skipped, errors } = await collectImageFiles(files, images.length);
    if (items.length) setImages((prev) => [...prev, ...items].slice(0, MAX_ATTACH_IMAGES));
    if (skipped > 0) toast(`最多同时附带 ${MAX_ATTACH_IMAGES} 张图片，已忽略多余的 ${skipped} 张`, "warning");
    if (errors.length) toast(errors[0], "error");
  };

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    if (!text) {
      el.style.height = "";
      return;
    }
    let width = -1;
    const fit = () => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      el.style.height = "auto";
      el.style.height = Math.min(220, el.scrollHeight) + "px";
    };
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(el);
    return () => resize.disconnect();
  }, [text]);

  const submit = async (overrideMode?: "prompt" | "steer" | "follow_up") => {
    const t = text.trim();
    if ((!t && images.length === 0) || !current || sendingRefs) return;
    const imgs = images;
    const pickedRefs = refs;
    let payload = t;
    if (pickedRefs.length > 0) {
      setSendingRefs(true);
      try {
        const budgetEach = Math.max(1200, Math.floor(6000 / pickedRefs.length));
        const contexts = await Promise.all(
          pickedRefs.map((r) =>
            api<{ digest?: string; session?: { title?: string; file?: string } }>("/session/context", {
              file: r.file,
              limit: 10,
              maxChars: budgetEach,
              maxPerMsg: 700,
            })
              .then((res) =>
                formatSessionRefBlock({
                  title: res.session?.title || r.title || "引用会话",
                  file: res.session?.file || r.file,
                  digest: res.digest || "",
                }),
              )
              .catch(() =>
                formatSessionRefBlock({
                  title: r.title || "引用会话",
                  file: r.file,
                  digest: "(读取该会话摘要失败)",
                }),
              ),
          ),
        );
        payload = contexts.join("\n") + (t ? "\n" + t : "");
      } finally {
        setSendingRefs(false);
      }
    }
    if (draftKey) draftsRef.current.delete(draftKey);
    setText("");
    setImages([]);
    setRefs([]);
    setRefManualOpen(false);
    setCaret(0);
    await send(payload, imgs, overrideMode);
  };

  const pick = (name: string) => {
    const v = "/" + name + " ";
    setText(v);
    setCaret(v.length);
    setPalClosed(true);
    requestAnimationFrame(() => {
      const el = ta.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(v.length, v.length);
    });
  };

  const ready = !!current && (!!text.trim() || images.length > 0);
  const statusItems = useMemo(
    () =>
      Object.entries(statuses)
        .filter(([, v]) => !!v)
        .map(([k, v]) => ({ key: k, ...parseExtensionStatus(v) }))
        .filter((x) => !!x.text),
    [statuses]
  );
  return (
    <div className="composer-wrap" hidden={!current}>
      <TodoPanel />
      {queued.length > 0 && (
        <div className="composer-queue">
          <div className="composer-queue-head">
            <span>已排队 · {queued.length}</span>
            <button
              type="button"
              className="composer-queue-recall"
              title="撤回全部排队消息并放回输入框重新编辑"
              onClick={async () => {
                const recalled = await recallQueued();
                if (recalled == null) return;
                const clean = parseSessionRefs(recalled).body || recalled;
                const next = text.trim() ? clean + "\n" + text : clean;
                setText(next);
                setCaret(next.length);
                requestAnimationFrame(() => {
                  const el = ta.current;
                  if (!el) return;
                  el.focus();
                  el.setSelectionRange(next.length, next.length);
                });
              }}
            >
              <Undo2 size={12} />
              <span>移回输入框</span>
            </button>
          </div>
          <div className="composer-queue-list">
            {queued.map((qItem) => {
              const clean = parseSessionRefs(qItem.text).body || qItem.text;
              return (
                <div key={qItem.id} className="composer-queue-item">
                  <span className={"composer-queue-tag " + (qItem.mode === "steer" ? "steer" : "follow")}>
                    {qItem.mode === "steer" ? "steer" : "follow-up"}
                  </span>
                  <span className="composer-queue-text">
                    {clean || (qItem.imageCount > 0 ? `[${qItem.imageCount} 张图片]` : "")}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div
        className={"composer" + (running ? " running" : "") + (!current ? " disabled" : "") + (dragOver ? " drag-over" : "")}
        onDragOver={(e) => {
          if (!current) return;
          if (Array.from(e.dataTransfer.types || []).includes("Files")) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            if (!dragOver) setDragOver(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
        }}
        onDrop={(e) => {
          setDragOver(false);
          if (!current) return;
          const files = e.dataTransfer?.files;
          if (files && files.length) {
            e.preventDefault();
            void addImages(files);
          }
        }}
      >
        {palOpen && (
          <CmdPalette
            items={pal.items}
            query={q || ""}
            active={Math.min(active, Math.max(0, pal.items.length - 1))}
            loading={pal.loading}
            err={pal.err}
            onPick={pick}
            onHover={setActive}
          />
        )}
        {refOpen && (
          <div className="ref-palette" onMouseDown={(e) => e.preventDefault()}>
            <div className="ref-pal-head">
              <span className="ref-pal-title">
                <Link2 size={12} />
                <span>引用其他会话上下文</span>
              </span>
              <button
                type="button"
                className={"ref-pal-scope" + (refAllProj ? " on" : "")}
                onClick={() => setRefAllProj((v) => !v)}
              >
                {refAllProj ? "全部项目" : "当前项目"}
              </button>
              <button
                type="button"
                className="ref-pal-close"
                title="关闭"
                onClick={() => {
                  setRefManualOpen(false);
                  setRefClosed(true);
                }}
              >
                <X size={12} />
              </button>
            </div>
            {refManualOpen && (
              <div className="ref-pal-search">
                <Search size={12} />
                <input
                  value={refSearch}
                  placeholder="搜索会话标题"
                  autoFocus
                  onMouseDown={(e) => e.stopPropagation()}
                  onChange={(e) => setRefSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setRefManualOpen(false);
                    } else if (e.key === "Enter" && refCandidates.length) {
                      e.preventDefault();
                      pickRef(refCandidates[Math.min(refActive, refCandidates.length - 1)]);
                    }
                  }}
                />
              </div>
            )}
            <div className="ref-pal-list">
              {refCandidates.length === 0 ? (
                <div className="cmd-empty">
                  {refAllProj ? "没有可引用的其他会话" : "当前项目暂无其他会话，点右上角可切换「全部项目」"}
                </div>
              ) : (
                refCandidates.map((s, i) => (
                  <div
                    key={s.file}
                    className={"ref-pal-item" + (i === Math.min(refActive, refCandidates.length - 1) ? " on" : "")}
                    onMouseEnter={() => setRefActive(i)}
                    onClick={() => pickRef(s)}
                  >
                    <span className="ref-pal-name">{s.title || "(无标题)"}</span>
                    {refAllProj && <span className="ref-pal-proj">{projectName(s.cwd)}</span>}
                    <span className="ref-pal-time">{relTime(s.mtime_ms)}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
        {dragOver && <div className="composer-drop-hint">松开以添加图片</div>}
        {refs.length > 0 && (
          <div className="composer-refs">
            {refs.map((r) => (
              <span key={r.file} className="composer-ref-chip" title={`发送时将自动附带该会话最近摘要：${r.title}`}>
                <Link2 size={11} />
                <button
                  type="button"
                  className="composer-ref-link"
                  onClick={() => void openSessionByFile(r.file)}
                >
                  {r.title || "(无标题)"}
                </button>
                <button
                  type="button"
                  className="composer-ref-rm"
                  title="移除引用"
                  onClick={() => setRefs((prev) => prev.filter((x) => x.file !== r.file))}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        {images.length > 0 && (
          <div className="composer-imgs">
            {images.map((img) => (
              <div key={img.id} className="composer-img-chip">
                <img
                  src={img.previewUrl}
                  alt={img.name}
                  title={img.name}
                  onClick={() => setPreviewImg(img.previewUrl)}
                />
                <button
                  type="button"
                  className="composer-img-rm"
                  title="移除图片"
                  aria-label="移除图片"
                  onClick={() => setImages((prev) => prev.filter((x) => x.id !== img.id))}
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="composer-row">
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.length) void addImages(e.target.files);
              e.target.value = "";
            }}
          />
          <textarea
            ref={ta}
            rows={1}
            value={text}
            disabled={!current}
            placeholder={
              !current
                ? "先选择一个会话"
                : running
                  ? supportsSteer
                    ? "引导或排队后续消息"
                    : activeToolCount > 0
                      ? "后台任务运行中，可直接发送消息继续对话"
                      : "可随时发送新消息继续对话"
                  : "输入消息、@ 引用会话、/ 打开命令，或粘贴文件地址/图片"
            }
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart ?? e.target.value.length);
              setPalClosed(false);
              setRefClosed(false);
            }}
            onPaste={(e) => {
              const plan = inspectClipboardPaste(e.clipboardData);
              if (plan.preventDefault) e.preventDefault();
              if (plan.images.length) void addImages(plan.images);
              if (plan.resolveFilePaths) {
                const el = e.currentTarget;
                const start = el.selectionStart ?? text.length;
                const end = el.selectionEnd ?? start;
                const originDraftKey = draftKey;
                void plan.resolveFilePaths().then((paths) => {
                  if (!paths.length || prevKeyRef.current !== originDraftKey) return;
                  const inserted = paths.join("\n");
                  let nextCaret = start + inserted.length;
                  setText((prev) => {
                    const res = insertTextAtSelection(prev, start, end, inserted);
                    nextCaret = res.caret;
                    return res.next;
                  });
                  setCaret(nextCaret);
                  setPalClosed(false);
                  setRefClosed(false);
                  requestAnimationFrame(() => {
                    const node = ta.current;
                    if (!node) return;
                    node.focus();
                    node.setSelectionRange(nextCaret, nextCaret);
                  });
                });
              }
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            onBlur={() => {
              setPalClosed(true);
              setRefClosed(true);
            }}
            onFocus={() => {
              setPalClosed(false);
              setRefClosed(false);
            }}
            onKeyDown={(e) => {
              const n = pal.items.length;
              if (palOpen && n) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActive((x) => (x + 1) % n);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActive((x) => (x - 1 + n) % n);
                  return;
                }
                if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing)) {
                  e.preventDefault();
                  pick(pal.items[Math.min(active, n - 1)].name);
                  return;
                }
              }
              if (palOpen && e.key === "Escape") {
                e.preventDefault();
                setPalClosed(true);
                return;
              }
              if (refOpen && !refManualOpen && refCandidates.length > 0) {
                const rn = refCandidates.length;
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setRefActive((x) => (x + 1) % rn);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setRefActive((x) => (x - 1 + rn) % rn);
                  return;
                }
                if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing)) {
                  e.preventDefault();
                  pickRef(refCandidates[Math.min(refActive, rn - 1)]);
                  return;
                }
              }
              if (refOpen && e.key === "Escape") {
                e.preventDefault();
                setRefManualOpen(false);
                setRefClosed(true);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <div className="composer-acts">
            <button
              type="button"
              className={"btn-attach" + (refManualOpen || refs.length > 0 ? " active" : "")}
              title="引用其他会话上下文（也可直接输入 @）"
              aria-label="引用其他会话"
              disabled={!current || refs.length >= MAX_REF_SESSIONS}
              onClick={() => {
                setRefManualOpen((v) => !v);
                setRefClosed(false);
                setRefSearch("");
              }}
            >
              <Link2 size={15} />
            </button>
            <button
              type="button"
              className="btn-attach"
              title="添加图片（也可直接粘贴或拖入）"
              aria-label="添加图片"
              disabled={!current || images.length >= MAX_ATTACH_IMAGES}
              onClick={() => fileInput.current?.click()}
            >
              <ImagePlus size={15} />
            </button>
            {running && supportsSteer ? (
              <>
                <button
                  type="button"
                  className={"btn-run-act steer" + (ready ? " ready" : "")}
                  title="立即引导（插入当前这一轮，Enter 默认触发）"
                  disabled={!ready || sendingRefs}
                  onClick={() => void submit("steer")}
                >
                  {sendingRefs ? <Loader2 size={13} className="spin" /> : <CornerDownRight size={13} />}
                  <span>引导</span>
                </button>
                <button
                  type="button"
                  className={"btn-run-act follow" + (ready ? " ready" : "")}
                  title="作为后续消息排队，等当前这轮结束后自动发送"
                  disabled={!ready || sendingRefs}
                  onClick={() => void submit("follow_up")}
                >
                  <ArrowUp size={13} />
                  <span>后续消息</span>
                </button>
                <button className="btn-stop" title="停止生成" onClick={() => abort()}>
                  <Square size={12} fill="currentColor" />
                </button>
              </>
            ) : (
              <>
                {running && (
                  <button className="btn-stop" title="停止生成" onClick={() => abort()}>
                    <Square size={12} fill="currentColor" />
                  </button>
                )}
                <button
                  className={"btn-send" + (ready ? " ready" : "")}
                  title="发送"
                  disabled={!ready || sendingRefs}
                  onClick={() => void submit("prompt")}
                >
                  {sendingRefs ? <Loader2 size={14} className="spin" /> : <ArrowUp size={16} />}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
      <ImageLightbox src={previewImg} onClose={closePreview} />
      <div className="composer-hint">
        <Pickers />
        <ContextMeter />
        {statusItems.length > 0 && (
          <span className="hint-statuses">
            {statusItems.map((it) => (
              <span key={it.key} className={"hint-status-pill tone-" + it.tone} title={it.text}>
                <span className={"hint-status-dot" + (it.filled ? " filled" : "")} aria-hidden />
                <span className="hint-status-text">{it.text}</span>
              </span>
            ))}
          </span>
        )}
        {current && !running && statusItems.length === 0 && (
          <span className="composer-kbd-hint">
            <span><kbd>/</kbd> 命令</span>
            <span><kbd>Enter</kbd> 发送</span>
          </span>
        )}
      </div>
    </div>
  );
}

function useClickOutside(ref: React.RefObject<HTMLElement | null>, open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [ref, open, onClose]);
}

// 引擎、模型和思考档位：自定义玻璃拟态上弹选择器，按当前后端能力动态显隐
function Pickers() {
  const current = useStore((s) => s.current);
  const backends = useStore((s) => s.backends);
  const activeBackendId = current?.backend || "pi";
  const activeBackend = backends.find((b) => b.id === activeBackendId);
  const showThinking = activeBackend ? activeBackend.capabilities.thinkingLevels : true;
  const isAcp = activeBackendId.startsWith("acp:");
  return (
    <span className="pickers">
      {backends.length > 1 && <BackendPicker />}
      {current?._draft && <DraftWorktreePicker />}
      <ModelPicker />
      {showThinking && <ThinkingPicker />}
      {isAcp && <ModePicker />}
    </span>
  );
}

function DraftWorktreePicker() {
  const current = useStore((s) => s.current);
  const setDraftWorktree = useStore((s) => s.setDraftWorktree);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useClickOutside(rootRef, open, () => setOpen(false));

  if (!current?._draft) return null;
  const enabled = !!current._worktree;
  const name = current._worktreeName || "";

  return (
    <div className="dpick" ref={rootRef}>
      <button
        type="button"
        className={"dpick-trigger" + (enabled ? " wt-on" : "") + (open ? " open" : "")}
        title={
          enabled
            ? `已开启隔离 Git Worktree${name ? `（${name}）` : ""}：发送首条消息时自动建分支并同步 .worktreeinclude`
            : "开启后，本会话将在独立 Git Worktree 中运行，避免与主工作区冲突"
        }
        onClick={() => {
          if (!enabled) {
            setDraftWorktree(true);
            setOpen(true);
          } else {
            setOpen((v) => !v);
          }
        }}
      >
        <GitBranchPlus size={12} className={"shrink-0 " + (enabled ? "text-emerald-400" : "text-fg-3")} />
        <span className="dpick-label">{enabled ? (name ? `WT · ${name}` : "隔离 Worktree") : "主工作区"}</span>
      </button>
      {open && (
        <div className="dpick-menu wt-draft-menu">
          <div className="dpick-group">会话工作区隔离</div>
          <div className="p-2.5 flex flex-col gap-2">
            <label className="wt-check-row">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setDraftWorktree(e.target.checked)}
              />
              <span>自动创建独立 Git Worktree 分支</span>
            </label>
            {enabled && (
              <input
                className="wt-msg-input"
                value={name}
                onChange={(e) => setDraftWorktree(true, e.target.value)}
                placeholder="分支任务名（可选，如 fix-auth）"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    setOpen(false);
                  }
                }}
              />
            )}
            <div className="text-[10.5px] text-fg-3 leading-relaxed">
              发送首条消息时自动建 Worktree 并同步 <code className="font-mono">.worktreeinclude</code>（默认拷贝 <code className="font-mono">.env*</code>）及可选初始化脚本。
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const DEFAULT_ACP_MODES = [
  { id: "default", name: "询问权限", description: "每次敏感操作前询问" },
  { id: "accept-edits", name: "自动编辑", description: "自动允许修改文件，命令仍询问" },
  { id: "auto", name: "自动审批", description: "自动审批常规工具调用" },
  { id: "plan", name: "仅规划", description: "只读分析与规划，不修改文件" },
];

// 新建前只提供适配器支持的常用模式。创建后使用 Codex 实际返回的权限列表。
const CODEX_DRAFT_MODES = [
  { id: "", name: "Codex 默认", description: "沿用 Codex CLI 的权限设置" },
  { id: "read-only", name: "只读", description: "浏览项目，不修改文件" },
  { id: "workspace-write", name: "工作区写入", description: "允许在当前工作区内编辑文件" },
];

const MODE_LABELS: Record<string, string> = {
  "read-only": "只读",
  "workspace-write": "工作区写入",
  agent: "自动审查",
  "agent-full-access": "完全访问",
  default: "询问权限",
  "accept-edits": "自动编辑",
  auto: "自动审批",
  plan: "仅规划",
};

function ModePicker() {
  const current = useStore((s) => s.current);
  const sstate = useStore((s) => s.sstate);
  const setMode = useStore((s) => s.setMode);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useClickOutside(rootRef, open, () => setOpen(false));

  const options = sstate?.modes && sstate.modes.length > 0 ? sstate.modes :
    current?.backend === "acp:codex" ? CODEX_DRAFT_MODES : DEFAULT_ACP_MODES;
  const curMode = sstate?.mode ?? options[0]?.id ?? "default";
  const curOpt = options.find((o) => o.id === curMode);
  const label = MODE_LABELS[curMode] || curOpt?.name || curMode;

  return (
    <div className="dpick" ref={rootRef}>
      <button
        type="button"
        className={"dpick-trigger" + (open ? " open" : "")}
        disabled={!current}
        title="切换 ACP 权限模式"
        onClick={() => setOpen((v) => !v)}
      >
        <Shield size={12} className="shrink-0 text-amber-400/90" />
        <span className="dpick-label">{label}</span>
        <ChevronDown size={12} className="dpick-chev" />
      </button>
      {open && (
        <div className="dpick-menu mode-menu" role="listbox">
          <div className="dpick-group">ACP 权限模式</div>
          <div className="dpick-list mode-list">
            {options.map((m) => {
              const on = m.id === curMode;
              const title = MODE_LABELS[m.id] || m.name || m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  aria-selected={on}
                  className={"mode-opt" + (on ? " on" : "")}
                  title={m.description || title}
                  onClick={() => {
                    setMode(m.id);
                    setOpen(false);
                  }}
                >
                  <div className="mode-opt-text">
                    <div className="mode-opt-title">{title}</div>
                    {m.description && <div className="mode-opt-desc">{m.description}</div>}
                  </div>
                  <span className={"mode-opt-mark" + (on ? " on" : "")} aria-hidden>
                    {on && <Check size={11} strokeWidth={2.6} />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function BackendPicker() {
  const current = useStore((s) => s.current);
  const backends = useStore((s) => s.backends);
  const defaultBackend = useStore((s) => s.defaultBackend);
  const setDraftBackend = useStore((s) => s.setDraftBackend);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useClickOutside(rootRef, open, () => setOpen(false));

  const isDraft = !!current?._draft;
  const curId = current?.backend || defaultBackend || "pi";
  const curInfo = backends.find((b) => b.id === curId);
  const label = curInfo?.name || curId;

  if (!isDraft) {
    return (
      <span className="dpick-static-badge" title={`当前会话引擎：${label}`}>
        <Terminal size={11} />
        <span>{curInfo?.shortName || curId}</span>
      </span>
    );
  }

  return (
    <div className="dpick" ref={rootRef}>
      <button
        type="button"
        className={"dpick-trigger" + (open ? " open" : "")}
        disabled={!current}
        title="切换新会话使用的 CLI 引擎"
        onClick={() => setOpen((v) => !v)}
      >
        <Terminal size={12} className="shrink-0 text-emerald-400/90" />
        <span className="dpick-label">{label}</span>
        <ChevronDown size={12} className="dpick-chev" />
      </button>
      {open && (
        <div className="dpick-menu narrow" role="listbox">
          <div className="dpick-list">
            <div className="dpick-group">选择 CLI 引擎</div>
            {backends.map((b) => {
              const isAct = b.id === curId;
              return (
                <button
                  type="button"
                  key={b.id}
                  role="option"
                  aria-selected={isAct}
                  className={"dpick-opt" + (isAct ? " active" : "")}
                  onClick={() => {
                    setDraftBackend(b.id);
                    setOpen(false);
                  }}
                >
                  <span className="dpick-opt-name">{b.name}</span>
                  <span className="dpick-opt-tag">{b.kind.toUpperCase()}</span>
                  {isAct && <Check size={13} className="shrink-0 text-blue-400" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function ModelPicker() {
  const current = useStore((s) => s.current);
  const sstate = useStore((s) => s.sstate);
  const allModels = useStore((s) => s.models);
  const modelsBackend = useStore((s) => s.modelsBackend);
  const loading = useStore((s) => s.modelsLoading);
  const loadModels = useStore((s) => s.loadModels);
  const setModel = useStore((s) => s.setModel);
  const hiddenModels = useSettings((s) => s.settings.hiddenModels);
  const openSettingsTab = useSettings((s) => s.openTab);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useClickOutside(rootRef, open, () => setOpen(false));

  useEffect(() => {
    if (open) {
      loadModels();
      setQuery("");
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open, loadModels]);

  const activeBackendId = current?.backend || "pi";
  const models = useMemo(() => modelsBackend === activeBackendId ? allModels : [], [modelsBackend, activeBackendId, allModels]);
  const hiddenSet = useMemo(
    () => new Set(hiddenModels[activeBackendId] || []),
    [hiddenModels, activeBackendId],
  );

  const visibleModels = useMemo(
    () => models.filter((x) => !hiddenSet.has(modelVisibilityKey(x.provider, x.id))),
    [models, hiddenSet],
  );
  const hiddenCount = models.length - visibleModels.length;

  const key = sstate?.model ? sstate.model.provider + "|" + sstate.model.id : "";
  const activeModel = useMemo(
    () => models.find((m) => m.provider + "|" + m.id === key),
    [models, key]
  );

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const m = new Map<string, ModelInfo[]>();
    for (const x of visibleModels) {
      if (q) {
        const hay = `${x.provider} ${x.id} ${x.name || ""}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      if (!m.has(x.provider)) m.set(x.provider, []);
      m.get(x.provider)!.push(x);
    }
    return [...m];
  }, [visibleModels, query]);

  const label = activeModel?.name || activeModel?.id || (sstate?.model ? sstate.model.id : "选择模型");

  return (
    <div className="dpick" ref={rootRef}>
      <button
        type="button"
        className={"dpick-trigger" + (open ? " open" : "")}
        disabled={!current}
        title={key ? key.replace("|", "/") : "选择模型"}
        onClick={() => setOpen((v) => !v)}
      >
        <Cpu size={12} className="shrink-0 text-blue-400/90" />
        <span className="dpick-label">{label}</span>
        <ChevronDown size={12} className="dpick-chev" />
      </button>
      {open && (
        <div className="dpick-menu" role="listbox">
          <div className="dpick-search">
            <Search size={12} />
            <input
              ref={inputRef}
              value={query}
              placeholder="搜索模型或提供商"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && groups.length > 0 && groups[0][1].length > 0) {
                  e.preventDefault();
                  const first = groups[0][1][0];
                  setModel(groups[0][0], first.id);
                  setOpen(false);
                }
              }}
            />
          </div>
          <div className="dpick-list">
            {loading && !models.length && (
              <div className="dpick-empty flex items-center justify-center gap-2">
                <Loader2 size={13} className="spin" />
                正在加载模型列表
              </div>
            )}
            {!loading && models.length > 0 && visibleModels.length === 0 && (
              <div className="dpick-empty">
                当前 CLI 的所有模型均已隐藏，可在下方设置中重新勾选
              </div>
            )}
            {!loading && visibleModels.length > 0 && groups.length === 0 && (
              <div className="dpick-empty">没有匹配的模型</div>
            )}
            {!loading && models.length === 0 && <div className="dpick-empty">暂无可用模型</div>}
            {groups.map(([provider, arr]) => (
              <div key={provider}>
                <div className="dpick-group">{provider}</div>
                {arr.map((m) => {
                  const k = provider + "|" + m.id;
                  const isAct = k === key;
                  const win = fmtWin(m.contextWindow);
                  return (
                    <button
                      type="button"
                      key={k}
                      role="option"
                      aria-selected={isAct}
                      className={"dpick-opt" + (isAct ? " active" : "")}
                      onClick={() => {
                        setModel(provider, m.id);
                        setOpen(false);
                      }}
                    >
                      <span className="dpick-opt-name">{m.name || m.id}</span>
                      {win && <span className="dpick-opt-tag">{win}</span>}
                      {isAct && <Check size={13} className="shrink-0 text-blue-400" />}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="dpick-foot">
            <span className="dpick-foot-info">
              {hiddenCount > 0 ? `已隐藏 ${hiddenCount} 个模型` : `共 ${models.length} 个模型`}
            </span>
            <button
              type="button"
              className="dpick-foot-btn"
              onClick={() => {
                setOpen(false);
                openSettingsTab("models");
              }}
            >
              <SlidersHorizontal size={11} />
              <span>管理显示</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ThinkingPicker() {
  const current = useStore((s) => s.current);
  const sstate = useStore((s) => s.sstate);
  const setThinking = useStore((s) => s.setThinking);

  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useClickOutside(rootRef, open, () => setOpen(false));

  const level = sstate?.thinkingLevel || "";
  const meta = LEVEL_META[level];
  const lvlNum = meta ? meta.bars : 0;
  const allLevels: string[] = level && !(LEVELS as readonly string[]).includes(level) ? [level, ...LEVELS] : [...LEVELS];

  return (
    <div className="dpick" ref={rootRef}>
      <button
        type="button"
        className={"dpick-trigger" + (open ? " open" : "")}
        disabled={!current}
        title="思考档位"
        onClick={() => setOpen((v) => !v)}
      >
        {level ? <i className={"think-dot" + (lvlNum ? " lvl-" + lvlNum : "")} /> : <Brain size={12} className="shrink-0 text-indigo-400/80" />}
        <span className="dpick-label">{level ? `思考 · ${level}` : "思考档位"}</span>
        <ChevronDown size={12} className="dpick-chev" />
      </button>
      {open && (
        <div className="dpick-menu narrow" role="listbox">
          <div className="dpick-list">
            <div className="dpick-group">思考深度</div>
            {allLevels.map((l) => {
              const isAct = l === level;
              const lm = LEVEL_META[l] || { label: l, bars: 3 };
              return (
                <button
                  type="button"
                  key={l}
                  role="option"
                  aria-selected={isAct}
                  className={"dpick-opt" + (isAct ? " active" : "")}
                  onClick={() => {
                    setThinking(l);
                    setOpen(false);
                  }}
                >
                  <span className={"think-bars" + (lm.bars ? " lvl-" + lm.bars : "")} aria-hidden>
                    <i />
                    <i />
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="dpick-opt-name">{l}</span>
                  <span className="dpick-opt-tag">{lm.label}</span>
                  {isAct && <Check size={13} className="shrink-0 text-blue-400" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
