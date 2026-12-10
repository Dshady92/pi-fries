// 侧栏宽度 / 文件面板高度的拖拽条。值存在 CSS 变量里，同时写 localStorage，
// 与旧版前端共用 pd-side-w（像素）和 pd-files-h（百分比）两个键。
import { useEffect, useRef } from "react";

const SIDE_MIN = 200;
const SIDE_MAX = 680;
const FILES_MIN = 10;
const FILES_MAX = 80;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

function varPx(name: string, fallback: number) {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
  return Number.isFinite(v) ? v : fallback;
}

/** 侧栏右缘的竖向拖拽条 */
export function SideResizer() {
  const drag = useRef<{ x: number; w: number } | null>(null);

  useEffect(() => {
    const saved = Number(localStorage.getItem("pd-side-w"));
    const w = clamp(saved > 0 ? saved : 288, SIDE_MIN, SIDE_MAX);
    document.documentElement.style.setProperty("--sidebar-w", w + "px");
  }, []);

  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, w: varPx("--sidebar-w", 288) };
    document.body.classList.add("resizing");
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const w = clamp(drag.current.w + (e.clientX - drag.current.x), SIDE_MIN, SIDE_MAX);
    document.documentElement.style.setProperty("--sidebar-w", w + "px");
  };
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    document.body.classList.remove("resizing");
    const w = Math.round(varPx("--sidebar-w", 288));
    localStorage.setItem("pd-side-w", String(w));
  };

  return (
    <div
      className="side-resize"
      title="拖动调整侧栏宽度"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    />
  );
}

/** 会话列表与文件面板之间的横向拖拽条 */
export function FilesSplitter() {
  const drag = useRef<{ y: number; h: number; height: number } | null>(null);

  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    const aside = e.currentTarget.parentElement;
    if (!aside) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, h: varPx("--files-h", 40), height: aside.getBoundingClientRect().height };
    document.body.classList.add("row-resizing");
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || !d.height) return;
    const dy = ((d.y - e.clientY) / d.height) * 100;
    const pct = clamp(d.h + dy, FILES_MIN, FILES_MAX);
    document.documentElement.style.setProperty("--files-h", pct + "%");
  };
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    document.body.classList.remove("row-resizing");
    localStorage.setItem("pd-files-h", String(Math.round(varPx("--files-h", 40))));
  };

  return (
    <div
      className="side-split"
      title="拖动调整文件面板高度"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    />
  );
}

/** 右侧面板左缘的竖向拖拽条：向左拖变宽，值存 CSS 变量 + localStorage */
export function RightResizer({
  varName,
  storageKey,
  initial,
  min,
  max,
}: {
  varName: string;
  storageKey: string;
  initial: number;
  min: number;
  max: number;
}) {
  const drag = useRef<{ x: number; w: number } | null>(null);

  useEffect(() => {
    const saved = Number(localStorage.getItem(storageKey));
    const w = clamp(saved > 0 ? saved : initial, min, max);
    document.documentElement.style.setProperty(varName, w + "px");
    // min/max/initial 只在挂载时用一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, w: varPx(varName, initial) };
    document.body.classList.add("resizing");
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const w = clamp(drag.current.w - (e.clientX - drag.current.x), min, max);
    document.documentElement.style.setProperty(varName, w + "px");
  };
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    document.body.classList.remove("resizing");
    localStorage.setItem(storageKey, String(Math.round(varPx(varName, initial))));
  };

  return (
    <div
      className="panel-resize"
      title="拖动调整宽度"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    />
  );
}
