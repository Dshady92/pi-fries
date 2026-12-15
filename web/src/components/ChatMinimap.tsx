import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from "react";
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
  const [pointer, setPointer] = useState<{ index: number; strength: number } | null>(null);
  const [viewportHeight, setViewportHeight] = useState(480);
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
    let lastTop = el.scrollTop;
    let lastTime = performance.now();
    let fade: ReturnType<typeof setTimeout>;
    const track = trackRef.current;
    const resetEnergy = () => {
      track?.style.removeProperty("--scroll-energy");
      track?.removeAttribute("data-scrolling");
    };
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const now = performance.now();
        const distance = Math.abs(el.scrollTop - lastTop);
        if (track && distance) {
          const speed = distance / Math.max(16, Math.min(80, now - lastTime));
          track.dataset.scrolling = "";
          track.style.setProperty("--scroll-energy", String(Math.min(1, .25 + speed / 3)));
          clearTimeout(fade);
          fade = setTimeout(resetEnergy, 420);
        }
        lastTop = el.scrollTop;
        lastTime = now;
        syncViewport();
      });
    };
    syncViewport();
    el.addEventListener("scroll", schedule, { passive: true });
    const ro = new ResizeObserver(() => {
      setViewportHeight(el.clientHeight);
      schedule();
    });
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", schedule);
      clearTimeout(fade);
      resetEnergy();
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [scroller, syncViewport]);

  // 流式输出可能改变正文高度，保留滚动监听和衰减计时器。
  useEffect(syncViewport, [syncViewport, messages]);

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
      const reduced = document.documentElement.dataset.motion === "reduced" ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollTo({ top: dest, behavior: instant || reduced ? "auto" : "smooth" });

      if (!instant && !reduced) {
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

  const trackHeight = Math.min(turns.length * 12, 440, Math.max(24, viewportHeight - 48));
  const pitch = trackHeight / turns.length;
  const hoveredIdx = pointer ? Math.min(turns.length - 1, Math.round(pointer.index)) : null;
  const hoveredTurn = hoveredIdx != null ? turns[hoveredIdx] : null;

  // 刻度中心和指针使用同一坐标系，扩张只改变视觉长度，不移动命中区域。
  const updatePointer = (e: PointerEvent<HTMLDivElement>, drag: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const index = Math.max(0, Math.min(turns.length - 1, (e.clientY - rect.top) / pitch - .5));
    const strength = drag ? 1 : Math.min(1, Math.max(0, (rect.right - e.clientX) / 28));
    setPointer({ index, strength });
    return Math.round(index);
  };

  const endDrag = () => {
    setScrubbing(false);
    lastScrubIdx.current = -1;
  };

  const edge = Math.max(0, viewportHeight / 2 - 104);
  const offset = ((hoveredIdx ?? 0) + .5) * pitch - trackHeight / 2;
  const cardTop = trackHeight / 2 + Math.max(-edge, Math.min(edge, offset));

  return (
    <nav className={"turn-rail" + (scrubbing ? " scrubbing" : "")} aria-label="对话进度导航">
      <div
        ref={trackRef}
        className="turn-rail-track"
        style={{ height: trackHeight }}
        onWheel={(e) => {
          if (e.ctrlKey) return;
          const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewportHeight : 1;
          scroller.current?.scrollBy({ top: e.deltaY * unit });
        }}
        onPointerEnter={(e) => updatePointer(e, false)}
        onPointerMove={(e) => {
          const drag = e.currentTarget.hasPointerCapture(e.pointerId);
          const idx = updatePointer(e, drag);
          if (drag && idx !== lastScrubIdx.current) {
            lastScrubIdx.current = idx;
            jumpTo(idx, true);
          }
        }}
        onPointerLeave={() => {
          if (!scrubbing) setPointer(null);
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          setScrubbing(true);
          const idx = updatePointer(e, true);
          lastScrubIdx.current = idx;
          jumpTo(idx);
        }}
        onPointerUp={(e) => {
          endDrag();
          if (e.pointerType === "touch" || !e.currentTarget.matches(":hover")) setPointer(null);
          else updatePointer(e, false);
        }}
        onPointerCancel={() => {
          endDrag();
          setPointer(null);
        }}
        onLostPointerCapture={endDrag}
      >
        {turns.map((t, i) => {
          const isPrimary = i === primaryIdx;
          const isVisible = visibleSet.has(i);
          const isHovered = i === hoveredIdx;
          const distance = pointer ? (i - pointer.index) * pitch : 0;
          const wave = pointer ? pointer.strength * Math.exp(-(distance ** 2) / 600) : 0;
          const baseW = isPrimary ? 21 : isVisible ? 15 : 10;
          const width = baseW + (42 - baseW) * wave;
          const opacity = isPrimary ? 1 : isVisible ? .85 : .32 + wave * .64;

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
                  transform: `scaleX(${width / 42})`,
                  opacity,
                }}
              />
            </div>
          );
        })}
      </div>

      {hoveredTurn && pointer && pointer.strength > .15 && (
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
                ? "正在思考并生成回复"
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
