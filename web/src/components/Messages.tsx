import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Brain,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  CornerDownRight,
  GitFork,
  Link2,
  Loader2,
} from "lucide-react";
import type { ContentBlock, LiveTool, PiMessage } from "../types";
import { blocksOf, fmtDurCN, parseSessionRefs, stripAnsi, stripSideChatPrefix, textOf, tsOf } from "../lib/format";
import { useStore } from "../store";
import { Markdown } from "./Markdown";
import { OutputFileCards } from "./OutputFileCards";
import { ToolCard } from "./ToolCard";
import { ImageLightbox } from "./ImageLightbox";
import { extractRunOutputFiles } from "../lib/outputs";

type Item =
  | { kind: "user"; key: string; m: PiMessage; absIdx: number }
  | { kind: "custom"; key: string; m: PiMessage }
  | { kind: "run"; key: string; msgs: { m: PiMessage; absIdx: number }[]; startTs: number | null };

// 一条用户消息之后的所有助手/工具消息算作一轮；扩展 custom 消息独立渲染
function groupRuns(list: PiMessage[], baseOffset = 0): Item[] {
  const out: Item[] = [];
  let run: Extract<Item, { kind: "run" }> | null = null;
  let lastUserTs: number | null = null;
  list.forEach((m, i) => {
    const absIdx = baseOffset + i;
    if (m.role === "user") {
      if (run) out.push(run);
      run = null;
      lastUserTs = tsOf(m);
      out.push({ kind: "user", key: "u" + absIdx, m, absIdx });
    } else if (m.role === "custom") {
      if (m.display === false) return;
      if (run) out.push(run);
      run = null;
      out.push({ kind: "custom", key: "c" + absIdx, m });
    } else if (m.role === "assistant" || m.role === "toolResult") {
      if (!run) run = { kind: "run", key: "r" + absIdx, msgs: [], startTs: lastUserTs };
      run.msgs.push({ m, absIdx });
    }
  });
  if (run) out.push(run);
  return out;
}

interface Ctx {
  cwd?: string;
  results: Map<string, PiMessage>;
  callIds: Set<string>;
  liveTools: Record<string, LiveTool>;
  onZoomImg: (src: string) => void;
  onFork?: (absIdx: number) => void;
  onOpenRef?: (file: string) => void;
}

function CopyButton({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  if (!text.trim()) return null;
  return (
    <button
      type="button"
      className={"msg-copy-btn" + (copied ? " copied" : "")}
      title="复制内容"
      onClick={() => {
        navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          })
          .catch(() => {});
      }}
    >
      {copied ? <Check size={12} /> : <Copy size={12} />}
      {label && <span>{copied ? "已复制" : label}</span>}
    </button>
  );
}

export function MessageList({
  messages,
  baseOffset = 0,
  live = false,
  liveTools = {},
  pending = null,
}: {
  messages: PiMessage[];
  baseOffset?: number;
  live?: boolean;
  liveTools?: Record<string, LiveTool>;
  pending?: string | null;
}) {
  const [zoomSrc, setZoomSrc] = useState<string | null>(null);
  const closeZoom = useCallback(() => setZoomSrc(null), []);
  const forkSession = useStore((s) => s.forkSession);
  const openSessionByFile = useStore((s) => s.openSessionByFile);
  const currentCwd = useStore((s) => s.current?.cwd);
  const canFork = useStore((s) => !!s.current && !s.current._draft && !!s.current.file);

  const ctx = useMemo<Ctx>(() => {
    const results = new Map<string, PiMessage>();
    const callIds = new Set<string>();
    for (const m of messages) {
      if (m.role === "toolResult" && m.toolCallId) results.set(m.toolCallId, m);
      if (m.role === "assistant" && Array.isArray(m.content)) {
        for (const c of m.content) if (c && c.type === "toolCall" && c.id) callIds.add(c.id);
      }
    }
    return {
      cwd: currentCwd,
      results,
      callIds,
      liveTools,
      onZoomImg: setZoomSrc,
      onFork: canFork ? (absIdx: number) => void forkSession(absIdx) : undefined,
      onOpenRef: (file: string) => void openSessionByFile(file),
    };
  }, [currentCwd, messages, liveTools, canFork, forkSession, openSessionByFile]);
  const items = useMemo(() => groupRuns(messages, baseOffset), [messages, baseOffset]);
  const lastIdx = items.length - 1;
  // 若最后一轮的助手消息已经在流式输出可见正文，隐藏「正在生成 / 正在思考」胶囊，防止与回答重叠
  const lastItem = lastIdx >= 0 ? items[lastIdx] : null;
  const streamingTextVisible =
    live &&
    lastItem?.kind === "run" &&
    lastItem.msgs.length > 0 &&
    (() => {
      const tail = lastItem.msgs[lastItem.msgs.length - 1].m;
      return tail.role === "assistant" && !!textOf(tail.content).trim();
    })();
  const showPending =
    !!pending && !(streamingTextVisible && (pending === "正在生成" || pending === "正在思考"));
  return (
    <div className="chat-col">
      {items.map((it, i) => {
        if (it.kind === "user")
          return (
            <UserMessage
              key={it.key}
              turnKey={it.key}
              m={it.m}
              absIdx={it.absIdx}
              onZoomImg={setZoomSrc}
              onFork={ctx.onFork}
              onOpenRef={ctx.onOpenRef}
            />
          );
        if (it.kind === "custom") return <CustomMessage key={it.key} m={it.m} />;
        // 正在跑的那一轮展开显示；跑完换 key 重新挂载，自动收起
        const isLive = live && i === lastIdx;
        return <Run key={it.key + (isLive ? "-live" : "")} msgs={it.msgs} startTs={it.startTs} ctx={ctx} live={isLive} />;
      })}
      {showPending && (
        <div className="pending-row" role="status">
          <span className="pending-grid" aria-hidden="true">
            {Array.from({ length: 9 }, (_, i) => <i key={i} />)}
          </span>
          <span key={pending} className="pending-text">{pending}</span>
        </div>
      )}
      <ImageLightbox src={zoomSrc} onClose={closeZoom} />
    </div>
  );
}

function CustomMessage({ m }: { m: PiMessage }) {
  const text = stripAnsi(textOf(m.content));
  if (!text) return null;
  const tag = m.customType || "扩展输出";
  return (
    <div className="msg-custom">
      <div className="msg-custom-head">
        <span className="msg-custom-tag">{tag}</span>
        <span className="ml-auto">
          <CopyButton text={text} label="复制" />
        </span>
      </div>
      <pre className="msg-custom-body">{text}</pre>
    </div>
  );
}

function imgSrc(c: Extract<ContentBlock, { type: "image" }>): string {
  return c.url || `data:${c.mimeType || "image/png"};base64,${c.data || ""}`;
}

function UserMessage({
  m,
  turnKey,
  absIdx,
  onZoomImg,
  onFork,
  onOpenRef,
}: {
  m: PiMessage;
  turnKey?: string;
  absIdx: number;
  onZoomImg: (src: string) => void;
  onFork?: (absIdx: number) => void;
  onOpenRef?: (file: string) => void;
}) {
  const { refs, body: text } = parseSessionRefs(stripSideChatPrefix(textOf(m.content)));
  const imgs = blocksOf(m.content).filter((c) => c.type === "image") as Extract<ContentBlock, { type: "image" }>[];
  return (
    <div data-turn-key={turnKey} className={"msg-u" + (m._steer ? " steer" : "")}>
      {m._steer && (
        <div className="steer-tag">
          <CornerDownRight size={11} />
          <span>引导</span>
        </div>
      )}
      {refs.length > 0 && (
        <div className="msg-refs">
          {refs.map((r, i) => (
            <button
              key={i}
              type="button"
              className="msg-ref-chip"
              title={r.file ? `跳转到引用会话：${r.title}` : r.title}
              disabled={!r.file || !onOpenRef}
              onClick={() => r.file && onOpenRef?.(r.file)}
            >
              <Link2 size={11} />
              <span>{r.title}</span>
            </button>
          ))}
        </div>
      )}
      {imgs.length > 0 && (
        <div className="msg-u-imgs">
          {imgs.map((c, i) => {
            const src = imgSrc(c);
            return <img key={i} className="img-u" src={src} alt="" onClick={() => onZoomImg(src)} />;
          })}
        </div>
      )}
      {text.trim() && (
        <div className="bubble-u-wrap">
          <div className="msg-u-acts">
            {onFork && !m._local && (
              <button
                type="button"
                className="msg-copy-btn"
                title="从此处分叉出新会话"
                onClick={() => onFork(absIdx)}
              >
                <GitFork size={12} />
              </button>
            )}
            <CopyButton text={text} />
          </div>
          <div className="bubble-u">{text}</div>
        </div>
      )}
    </div>
  );
}

function toolCallsIn(m: PiMessage): number {
  if (m.role !== "assistant" || !Array.isArray(m.content)) return 0;
  return m.content.filter((c) => c && c.type === "toolCall").length;
}

// 有工具调用的一轮折叠成「工作了 X」，只把最后一条有正文的助手消息常显；没有工具调用就直接平铺
function Run({
  msgs,
  startTs,
  ctx,
  live,
}: {
  msgs: { m: PiMessage; absIdx: number }[];
  startTs: number | null;
  ctx: Ctx;
  live: boolean;
}) {
  let finalIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].m.role === "assistant" && textOf(msgs[i].m.content).trim()) {
      finalIdx = i;
      break;
    }
  }
  // 运行中最后一条还在变，不提到折叠外，免得工具卡和正文来回跳
  if (live && finalIdx !== msgs.length - 1) finalIdx = -1;
  let final = finalIdx >= 0 ? msgs[finalIdx] : null;
  let extraWorkFromFinal: { m: PiMessage; absIdx: number } | null = null;
  // 兼容旧版 ACP 单条混合消息（同一条 assistant 里既有 toolCall 又有最终 text）：
  // 自动把 thinking + toolCall 拆进折叠区，只把最终 text 留在折叠外，与 pi 保持一致
  if (final && toolCallsIn(final.m) > 0 && Array.isArray(final.m.content)) {
    const workBlocks = final.m.content.filter((b) => b && (b.type === "thinking" || b.type === "toolCall"));
    const finalBlocks = final.m.content.filter((b) => b && b.type !== "thinking" && b.type !== "toolCall");
    if (workBlocks.length > 0 && finalBlocks.length > 0) {
      extraWorkFromFinal = { m: { ...final.m, content: workBlocks }, absIdx: final.absIdx };
      final = { m: { ...final.m, content: finalBlocks }, absIdx: final.absIdx };
    }
  }
  const work = msgs.filter((_, i) => i !== finalIdx);
  const toolCount =
    work.reduce((n, item) => n + toolCallsIn(item.m), 0) +
    (extraWorkFromFinal ? toolCallsIn(extraWorkFromFinal.m) : 0);

  const tss = msgs.map((item) => tsOf(item.m)).filter((x): x is number => x != null);
  const start = startTs ?? tss[0];
  const end = tss[tss.length - 1];
  const dur =
    start != null && end != null && end > start
      ? end - start
      : msgs.reduce((n, item) => n + (item.m.durationMs || 0), 0);

  const outputs = useMemo(() => (live ? [] : extractRunOutputFiles(msgs, ctx.cwd)), [live, msgs, ctx.cwd]);

  const lastIdx = msgs.length - 1;
  const workNodes = [
    ...msgs.map((item, i) =>
      i === finalIdx ? null : (
        <Msg key={i} m={item.m} absIdx={item.absIdx} compact ctx={ctx} streaming={live && i === lastIdx} />
      ),
    ),
    ...(extraWorkFromFinal
      ? [
          <Msg
            key="final-work"
            m={extraWorkFromFinal.m}
            absIdx={extraWorkFromFinal.absIdx}
            compact
            ctx={ctx}
            streaming={false}
          />,
        ]
      : []),
  ];
  const hasAnyVisible = msgs.some(({ m }) => {
    if (m.role === "toolResult") return !(m.toolCallId && ctx.callIds.has(m.toolCallId));
    if (m.role !== "assistant") return false;
    if (m.stopReason === "error" || !!m.errorMessage) return true;
    return blocksOf(m.content).some(
      (c) =>
        (c.type === "text" && c.text?.trim()) ||
        (c.type === "thinking" && c.thinking?.trim()) ||
        c.type === "toolCall" ||
        c.type === "image",
    );
  });
  if (!hasAnyVisible) return null;

  return (
    <div className="run">
      {toolCount > 0 ? (
        <details className={"run-fold" + (live ? " live" : "")} open={live || undefined}>
          <summary>
            <span className="fold-chev">
              <ChevronRight size={13} />
            </span>
            {live ? (
              <Loader2 size={12} className="spin text-blue-400" />
            ) : (
              <CheckCircle2 size={12} className="text-emerald-400/80" />
            )}
            <span>{live ? "工作中" : dur >= 1000 ? `工作了 ${fmtDurCN(dur)}` : "工作了"}</span>
            <span className="run-count">{toolCount} 次工具调用</span>
          </summary>
          <div className="run-body">{workNodes}</div>
        </details>
      ) : (
        workNodes
      )}
      {final && <Msg m={final.m} absIdx={final.absIdx} ctx={ctx} streaming={live && finalIdx === lastIdx} />}
      {!live && outputs.length > 0 && <OutputFileCards files={outputs} cwd={ctx.cwd} />}
    </div>
  );
}

function Msg({
  m,
  absIdx,
  compact,
  ctx,
  streaming,
}: {
  m: PiMessage;
  absIdx: number;
  compact?: boolean;
  ctx: Ctx;
  streaming?: boolean;
}) {
  if (m.role === "toolResult") {
    // 已经并进对应的工具卡，就不再单独显示
    if (m.toolCallId && ctx.callIds.has(m.toolCallId)) return null;
    return <ToolCard name="tool" result={m} />;
  }
  if (m.role !== "assistant") return null;
  const bl = blocksOf(m.content);
  // 正在生成的那一块：最后一个有内容的块
  let lastVis = -1;
  bl.forEach((c, i) => {
    if ((c.type === "text" && c.text?.trim()) || (c.type === "thinking" && c.thinking?.trim()) || c.type === "toolCall" || c.type === "image")
      lastVis = i;
  });
  const isErr = m.stopReason === "error" || !!m.errorMessage;
  const hasVisible = bl.some(
    (c) =>
      (c.type === "text" && c.text?.trim()) ||
      (c.type === "thinking" && c.thinking?.trim()) ||
      c.type === "toolCall" ||
      c.type === "image"
  );
  if (!hasVisible && !isErr) return null;
  const model = [m.provider === "acp:codex" ? "Codex" : m.provider, m.model].filter(Boolean).join(" / ");
  const fullText = textOf(m.content);
  return (
    <div className="msg-a">
      {!compact && (
        <div className={"role-tag" + (streaming ? " live" : "")}>
          <i className="dot" />
          <span>助手</span>
          {model && <span className="mm">{model}</span>}
          {!streaming && fullText.trim() && (
            <span className="ml-auto inline-flex items-center gap-1">
              {ctx.onFork && (
                <button
                  type="button"
                  className="msg-copy-btn"
                  title="从此处分叉出新会话"
                  onClick={() => ctx.onFork?.(absIdx)}
                >
                  <GitFork size={12} />
                  <span>分叉</span>
                </button>
              )}
              <CopyButton text={fullText} label="复制" />
            </span>
          )}
        </div>
      )}
      {bl.map((c, i) => {
        if (c.type === "thinking")
          return c.thinking?.trim() ? <ThinkingBlock key={i} text={c.thinking} active={!!streaming && i === lastVis} /> : null;
        if (c.type === "text")
          return c.text?.trim() ? (
            <Markdown key={i} text={c.text} cwd={ctx.cwd} streaming={!!streaming && i === lastVis} onZoomImg={ctx.onZoomImg} />
          ) : null;
        if (c.type === "image") {
          const src = imgSrc(c);
          return <img key={i} className="img-u" src={src} alt="" onClick={() => ctx.onZoomImg(src)} />;
        }
        if (c.type === "toolCall")
          return (
            <ToolCard
              key={c.id || i}
              name={c.name}
              args={c.arguments}
              result={c.id ? ctx.results.get(c.id) : undefined}
              live={c.id ? ctx.liveTools[c.id] : undefined}
            />
          );
        return null;
      })}
      {isErr && (
        <div className="err-bubble">
          <AlertCircle size={15} className="shrink-0 mt-0.5 text-red-400" />
          <span>{m.errorMessage || "模型返回错误"}</span>
        </div>
      )}
    </div>
  );
}

// 思考块：进行中显示「思考中 3.2s」，结束后「思考了 3.4 秒」。
// 时长只在本页实时观察到时才有；按思考文本记下来，轮次收尾重新挂载后还能显示。
const thinkDur = new Map<string, number>();
const thinkKey = (t: string) => t.length + ":" + t.slice(0, 120);

function fmtThink(ms: number): string {
  return ms < 60_000 ? (ms / 1000).toFixed(1) + " 秒" : fmtDurCN(ms);
}

function ThinkingBlock({ text, active }: { text: string; active: boolean }) {
  const start = useRef<number | null>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const [now, setNow] = useState(() => Date.now());
  const [dur, setDur] = useState<number | null>(() => thinkDur.get(thinkKey(text)) ?? null);

  useEffect(() => {
    if (active) {
      if (start.current == null) start.current = Date.now();
      const t = setInterval(() => setNow(Date.now()), 100);
      return () => clearInterval(t);
    }
    if (start.current != null) {
      const d = Date.now() - start.current;
      start.current = null;
      thinkDur.set(thinkKey(textRef.current), d);
      setDur(d);
    }
  }, [active]);

  // 还在思考时被卸载（轮次收尾换 key），也把时长记下来
  useEffect(
    () => () => {
      if (start.current != null) thinkDur.set(thinkKey(textRef.current), Date.now() - start.current);
    },
    [],
  );

  const elapsed = start.current != null ? Math.max(0, now - start.current) : 0;
  return (
    <details className={"thinking" + (active ? " live" : "")}>
      <summary>
        <span className="think-icon">
          <Brain size={13} />
        </span>
        {active ? (
          <span className="think-live">
            思考中 <span className="think-t">{(elapsed / 1000).toFixed(1)}s</span>
          </span>
        ) : dur != null ? (
          <span>思考了 {fmtThink(dur)}</span>
        ) : (
          <span>思考过程</span>
        )}
        <span className="think-chev">
          <ChevronRight size={13} />
        </span>
      </summary>
      <Markdown text={text} />
    </details>
  );
}
