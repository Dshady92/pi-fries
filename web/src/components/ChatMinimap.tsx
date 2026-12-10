import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { PiMessage } from "../types";
import { blocksOf, stripSideChatPrefix, textOf } from "../lib/format";

interface TurnItem {
  key: string;
  index: number;
  prompt: string;
  reply: string;
  toolCount: number;
  live: boolean;
}

/** 轻量剥离 Markdown 符号，得到干净的单行摘要文本 */
function plainPreview(src: string, maxLen = 220): string {
  if (!src) return "";
  const cleaned = src
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```[^\n]*\n?/g, " ").replace(/```/g, " "))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*[-*+>][ \t]+/gm, "")
    .replace(/\|/g, " ")
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) + "…" : cleaned;
}

function extractTurns(messages: PiMessage[], running: boolean, baseOffset = 0): TurnItem[] {
  const out: TurnItem[] = [];
  let cur: {
    key: string;
    prompt: string;
    lastReply: string;
    fallbackReply: string;
    toolCount: number;
  } | null = null;

  messages.forEach((m, i) => {
    if (m.role === "user") {
      if (cur) {
        out.push({
          key: cur.key,
          index: out.length + 1,
          prompt: cur.prompt,
          reply: cur.lastReply || cur.fallbackReply,
          toolCount: cur.toolCount,
          live: false,
        });
      }
      const raw = stripSideChatPrefix(textOf(m.content)).replace(/\s+/g, " ").trim();
      const hasImg = blocksOf(m.content).some((b) => b.type === "image");
      cur = {
        key: "u" + (baseOffset + i),
        prompt: raw || (hasImg ? "[图片消息]" : "(空消息)"),
        lastReply: "",
        fallbackReply: "",
        toolCount: 0,
      };
    } else if (m.role === "assistant" && cur) {
      const t = textOf(m.content).trim();
      if (t) {
        const preview = plainPreview(t);
        cur.lastReply = preview;
        if (!cur.fallbackReply) cur.fallbackReply = preview;
      }
      if (Array.isArray(m.content)) {
        for (const c of m.content) {
          if (c && c.type === "toolCall") cur.toolCount++;
        }
      }
    }
  });

  if (cur) {
    const c = cur as {
      key: string;
      prompt: string;
      lastReply: string;
      fallbackReply: string;
      toolCount: number;
    };
    out.push({
      key: c.key,
      index: out.length + 1,
      prompt: c.prompt,
      reply: c.lastReply || c.fallbackReply,
      toolCount: c.toolCount,
      live: running,
    });
  }
  return out;
}

export function ChatMinimap({
  messages,
  baseOffset = 0,
  running,
  scroller,
  onJump,
}: {
  messages: PiMessage[];
  baseOffset?: number;
  running: boolean;
  scroller: RefObject<HTMLDivElement | null>;
  onJump?: (isLast: boolean) => void;
}) {
  const turns = useMemo(() => extractTurns(messages, running, baseOffset), [messages, running, baseOffset]);
  const trackRef = useRef<HTMLDivElement>(null);
  const [hoverFloat, setHoverFloat] = useState<number | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [visibleSet, setVisibleSet] = useState<Set<number>>(() => new Set());
  const [primaryIdx, setPrimaryIdx] = useState<number>(-1);
  const lastScrubIdx = useRef<number>(-1);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // 根据滚动位置计算当前视口可见的轮次集合与主活跃轮次
  const syncViewport = useCallback(() => {
    const el = scroller.current;
    if (!el || turns.length < 2) return;
    const nodes = Array.from(el.querySelectorAll<HTMLElement>("[data-turn-key]"));
    if (!nodes.length) return;

    const top = el.scrollTop;
    const vh = el.clientHeight;
    const bottom = top + vh;
    const focusY = top + Math.min(vh * 0.36, 220);

    const vis = new Set<number>();
    let best = -1;
    let bestDist = Infinity;

    for (let i = 0; i < nodes.length; i++) {
      const start = nodes[i].offsetTop;
      const end = i + 1 < nodes.length ? nodes[i + 1].offsetTop : el.scrollHeight;
      if (end > top + 24 && start < bottom - 24) {
        vis.add(i);
      }
      // 距离阅读焦点线最近的轮次作为主高亮
      const dist = focusY >= start && focusY <= end ? 0 : Math.min(Math.abs(focusY - start), Math.abs(focusY - end));
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }

    // 滚动到最底部时确保最后一轮被点亮
    if (el.scrollHeight - bottom < 36 && nodes.length > 0) {
      best = nodes.length - 1;
      vis.add(best);
    }

    setPrimaryIdx(best);
    setVisibleSet((prev) => {
      if (prev.size === vis.size && [...vis].every((x) => prev.has(x))) return prev;
      return vis;
    });
  }, [scroller, turns.length]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        syncViewport();
      });
    };
    syncViewport();
    el.addEventListener("scroll", schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", schedule);
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [scroller, syncViewport, messages]);

  useEffect(() => () => clearTimeout(flashTimer.current), []);

  const jumpTo = useCallback(
    (idx: number, instant = false) => {
      const el = scroller.current;
      const t = turns[idx];
      if (!el || !t) return;
      const target = el.querySelector<HTMLElement>(`[data-turn-key="${t.key}"]`);
      if (!target) return;
      const isLast = idx === turns.length - 1;
      onJump?.(isLast);
      const dest = Math.max(0, target.offsetTop - 22);
      el.scrollTo({ top: dest, behavior: instant ? "auto" : "smooth" });

      if (!instant) {
        el.querySelectorAll(".turn-flash").forEach((n) => n.classList.remove("turn-flash"));
        target.classList.add("turn-flash");
        clearTimeout(flashTimer.current);
        flashTimer.current = setTimeout(() => target.classList.remove("turn-flash"), 950);
      }
    },
    [scroller, turns, onJump]
  );

  // 至少 2 轮对话时展示时间轴导览条
  if (turns.length < 2) return null;

  // 根据轮次数量自适应刻度间距，确保超长对话也完整收在可视高度内
  const pitch = Math.min(9.5, Math.max(4.5, 390 / Math.max(turns.length, 1)));
  const hoveredIdx = hoverFloat != null ? Math.max(0, Math.min(turns.length - 1, Math.round(hoverFloat))) : null;
  const hoveredTurn = hoveredIdx != null ? turns[hoveredIdx] : null;

  const updatePointer = (clientY: number, doScrub: boolean) => {
    const track = trackRef.current;
    if (!track) return;
    const r = track.getBoundingClientRect();
    const rel = clientY - r.top;
    const f = Math.max(0, Math.min(turns.length - 1, rel / pitch - 0.5));
    setHoverFloat(f);
    if (doScrub) {
      const idx = Math.round(f);
      if (idx !== lastScrubIdx.current) {
        lastScrubIdx.current = idx;
        jumpTo(idx, true);
      }
    }
  };

  // 计算浮窗垂直位置，跟随当前悬停刻度并钳位在轨道范围内
  const trackHeight = turns.length * pitch;
  const rawCardY = hoveredIdx != null ? hoveredIdx * pitch + pitch / 2 : 0;
  const cardTop = Math.max(-40, Math.min(trackHeight + 40, rawCardY));

  return (
    <nav className={"turn-rail" + (hoverFloat != null ? " hovering" : "") + (scrubbing ? " scrubbing" : "")} aria-label="对话进度导航">
      <div
        ref={trackRef}
        className="turn-rail-track"
        style={{ height: trackHeight }}
        onPointerEnter={(e) => updatePointer(e.clientY, false)}
        onPointerMove={(e) => updatePointer(e.clientY, scrubbing)}
        onPointerLeave={() => {
          if (!scrubbing) setHoverFloat(null);
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          setScrubbing(true);
          const track = trackRef.current;
          if (!track) return;
          const r = track.getBoundingClientRect();
          const f = Math.max(0, Math.min(turns.length - 1, (e.clientY - r.top) / pitch - 0.5));
          const idx = Math.round(f);
          setHoverFloat(f);
          lastScrubIdx.current = idx;
          jumpTo(idx, false);
        }}
        onPointerUp={(e) => {
          if (!scrubbing) return;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          setScrubbing(false);
          lastScrubIdx.current = -1;
        }}
        onPointerCancel={() => {
          setScrubbing(false);
          setHoverFloat(null);
          lastScrubIdx.current = -1;
        }}
      >
        {turns.map((t, i) => {
          const isPrimary = i === primaryIdx;
          const isVisible = visibleSet.has(i);
          const isHovered = i === hoveredIdx;
          const dist = hoverFloat != null ? Math.abs(i - hoverFloat) : 99;
          const wave = hoverFloat != null ? Math.exp(-(dist * dist) / 3.4) : 0;

          const baseW = isPrimary ? 19 : isVisible ? 15 : 10;
          const width = Math.round(baseW + wave * 20);
          const opacity = isPrimary
            ? 1
            : isVisible
              ? 0.85
              : Math.min(0.92, 0.24 + wave * 0.66);

          return (
            <div
              key={t.key}
              className={
                "turn-tick-row" +
                (isPrimary ? " primary" : "") +
                (isVisible ? " visible" : "") +
                (isHovered ? " hovered" : "") +
                (t.live ? " live" : "")
              }
              style={{ height: pitch }}
            >
              <span
                className="turn-tick-bar"
                style={{
                  width,
                  opacity,
                }}
              />
            </div>
          );
        })}
      </div>

      {hoveredTurn && (
        <div
          className="turn-preview"
          style={{ top: cardTop }}
          role="tooltip"
        >
          <div className="turn-preview-head">
            <div className="turn-preview-prompt">{hoveredTurn.prompt}</div>
            {hoveredTurn.live && (
              <span className="turn-preview-live" title="生成中">
                <span className="eq-bars" aria-hidden>
                  <i />
                  <i />
                  <i />
                </span>
              </span>
            )}
          </div>
          <div className="turn-preview-reply">
            {hoveredTurn.reply
              ? hoveredTurn.reply
              : hoveredTurn.live
                ? "正在思考并生成回复…"
                : hoveredTurn.toolCount > 0
                  ? `执行了 ${hoveredTurn.toolCount} 次工具调用`
                  : "暂无文本回复"}
          </div>
          <div className="turn-preview-foot">
            <span>第 {hoveredTurn.index} / {turns.length} 轮</span>
            {hoveredTurn.toolCount > 0 && <span>· {hoveredTurn.toolCount} 次工具</span>}
            <span className="ml-auto">点击或拖动跳转</span>
          </div>
        </div>
      )}
    </nav>
  );
}
