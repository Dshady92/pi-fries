import { useEffect, useRef, useState } from "react";

// 数字从旧值缓动到新值（借鉴 fake-bits 的 CountUp，ease-out cubic）
export function CountUp({
  value,
  format,
  duration = 650,
}: {
  value: number | null | undefined;
  format: (n: number) => string;
  duration?: number;
}) {
  const from = useRef(0);
  const [shown, setShown] = useState(0);

  useEffect(() => {
    if (value == null || !Number.isFinite(value)) return;
    const a = from.current;
    const b = value;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (a === b || reduce) {
      from.current = b;
      setShown(b);
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / duration);
      const v = a + (b - a) * (1 - Math.pow(1 - p, 3));
      from.current = p < 1 ? v : b;
      setShown(from.current);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);

  if (value == null || !Number.isFinite(value)) return <>—</>;
  return <span className="countup">{format(shown)}</span>;
}

export const fmtInt = (n: number) => Math.round(n).toLocaleString("en-US");
