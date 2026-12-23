// 上下文占用：token 来自最后一条有效助手回复的 usage（与 pi getContextUsage 同口径），
// 上限来自当前模型的 contextWindow（模型列表走缓存，不拉起 pi）
import { useStore } from "../store";

export interface CtxUsage {
  tokens: number | null;
  window: number | null;
  percent: number | null;
  /** true 表示由供应商直接上报占比（如 kiro-subscription 的 contextUsagePercentage） */
  estimated?: boolean;
}

export function useContextUsage(): CtxUsage {
  const stats = useStore((s) => s.stats);
  const sstate = useStore((s) => s.sstate);
  const models = useStore((s) => s.models);
  const rawTokens = stats?.context_tokens ?? null;
  const rawPercent = stats?.context_percent ?? null;
  let win = sstate?.model?.contextWindow ?? null;
  if (!win && sstate?.model) {
    const m = models.find((x) => x.provider === sstate.model!.provider && x.id === sstate.model!.id);
    win = m?.contextWindow ?? null;
  }
  const window = win || null;
  if (rawTokens != null) {
    return {
      tokens: rawTokens,
      window,
      percent: window ? (rawTokens / window) * 100 : null,
      estimated: false,
    };
  }
  if (rawPercent != null) {
    return {
      tokens: window ? Math.round((rawPercent / 100) * window) : null,
      window,
      percent: rawPercent,
      estimated: true,
    };
  }
  return { tokens: null, window, percent: null };
}

function fmtWin(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0) + "M";
  if (n >= 1000) return Math.round(n / 1000) + "K";
  return String(n);
}

export function ctxLabel(c: CtxUsage): string {
  if (c.percent != null && c.window) return c.percent.toFixed(1) + "% / " + fmtWin(c.window);
  if (c.percent != null) return c.percent.toFixed(1) + "%";
  if (c.tokens != null) return c.tokens.toLocaleString("en-US") + " tokens";
  if (c.window) return "— / " + fmtWin(c.window);
  return "—";
}

const R = 5.4;
const CIRC = 2 * Math.PI * R;

export function ContextMeter() {
  const current = useStore((s) => s.current);
  const c = useContextUsage();
  if (!current || (c.tokens == null && c.percent == null && !c.window)) return null;
  const p = Math.max(0, Math.min(100, c.percent ?? 0));
  const level = p >= 90 ? " err" : p >= 75 ? " warn" : "";
  const dashOffset = CIRC * (1 - p / 100);
  return (
    <span
      className={"ctx-meter" + level}
      title={
        c.estimated && c.percent != null
          ? `上下文 ${c.percent.toFixed(1)}%${c.tokens != null && c.window ? `（约 ${c.tokens.toLocaleString("en-US")} / ${c.window.toLocaleString("en-US")} tokens）` : ""}`
          : c.tokens != null
            ? `上下文 ${c.tokens.toLocaleString("en-US")}${c.window ? " / " + c.window.toLocaleString("en-US") : ""} tokens`
            : "压缩后还没有新的回复，暂时不知道上下文大小"
      }
    >
      <svg className="ctx-ring" viewBox="0 0 14 14" aria-hidden>
        <circle className="ctx-ring-bg" cx="7" cy="7" r={R} />
        <circle
          className="ctx-ring-fg"
          cx="7"
          cy="7"
          r={R}
          strokeDasharray={CIRC}
          strokeDashoffset={dashOffset}
        />
      </svg>
      <span>{ctxLabel(c)}</span>
    </span>
  );
}
