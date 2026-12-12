import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  Wrench,
} from "lucide-react";
import { api } from "../api";
import { useStore } from "../store";
import { projectName } from "../lib/format";

interface ActivityResp {
  running: string[];
  spawning: string[];
  active_cwds: Record<string, string>;
}

type FilterStatus = "all" | "running" | "done" | "error";

function fmtDur(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  return `${m}m ${rem}s`;
}

function fmtClock(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function backendShort(backend?: string): string {
  if (!backend || backend === "pi") return "PI";
  if (backend === "acp:codex") return "CDX";
  if (backend === "acp:agy") return "AGY";
  if (backend === "acp:opencode") return "OC";
  if (backend === "acp:gemini") return "GM";
  return backend.replace(/^acp:/, "").slice(0, 4).toUpperCase();
}

export function ActivityPanel() {
  const traces = useStore((s) => s.traces);
  const clearTraces = useStore((s) => s.clearTraces);
  const sessions = useStore((s) => s.sessions);
  const liveTools = useStore((s) => s.liveTools);
  const openSession = useStore((s) => s.openSession);
  const openSessionByFile = useStore((s) => s.openSessionByFile);

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterStatus>("all");
  const [snap, setSnap] = useState<ActivityResp | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const hasRunning = useMemo(
    () => traces.some((t) => t.status === "running") || sessions.some((s) => s.running),
    [traces, sessions]
  );

  // 运行中每秒跳一次耗时读数
  useEffect(() => {
    if (!hasRunning) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [hasRunning]);

  const loadSnapshot = async () => {
    try {
      const r = await api<ActivityResp>("/activity");
      setSnap(r);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    void loadSnapshot();
  }, [traces.length]);

  const runningSessions = useMemo(() => sessions.filter((s) => s.running), [sessions]);
  const activeTools = useMemo(
    () => Object.entries(liveTools).filter(([, v]) => v.running),
    [liveTools]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return traces.filter((t) => {
      if (filter !== "all" && t.status !== filter) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.backend.toLowerCase().includes(q) ||
        (t.model || "").toLowerCase().includes(q) ||
        (t.lastTool || "").toLowerCase().includes(q) ||
        projectName(t.cwd).toLowerCase().includes(q)
      );
    });
  }, [traces, filter, query]);

  return (
    <div className="wb-pane">
      {/* 实时活跃会话 & 工具 */}
      <div className="icard">
        <div className="ihead justify-between">
          <span className="inline-flex items-center gap-1.5">
            <Activity size={12} className={hasRunning ? "text-emerald-400" : ""} />
            <span>实时运行态</span>
          </span>
          <button type="button" className="icon-btn" title="刷新快照" onClick={() => void loadSnapshot()}>
            <RefreshCw size={11} />
          </button>
        </div>

        {runningSessions.length === 0 && (snap?.spawning?.length || 0) === 0 ? (
          <div className="text-[11.5px] text-fg-3 py-1">当前没有运行中的 Agent 会话</div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {runningSessions.map((s) => (
              <button
                key={s.file}
                type="button"
                className="wb-live-row"
                onClick={() => void openSession(s)}
              >
                <Loader2 size={12} className="shrink-0 animate-spin text-emerald-400" />
                <div className="min-w-0 flex-1 text-left">
                  <div className="truncate text-[12px] text-fg">{s.title || "(无标题)"}</div>
                  <div className="truncate text-[10.5px] text-fg-3">
                    {backendShort(s.backend)} · {projectName(s.cwd)}
                  </div>
                </div>
              </button>
            ))}
            {(snap?.spawning || []).map((f) => (
              <div key={f} className="wb-live-row opacity-80">
                <Loader2 size={12} className="shrink-0 animate-spin text-amber-400" />
                <span className="truncate text-[11.5px] text-fg-2">正在冷启动：{f.split(/[\\/]/).pop()}</span>
              </div>
            ))}
          </div>
        )}

        {activeTools.length > 0 && (
          <div className="mt-2 pt-2 border-t border-line/60 flex flex-col gap-1">
            <div className="text-[10.5px] text-fg-3">当前会话正在执行的工具</div>
            {activeTools.map(([id, tool]) => (
              <div key={id} className="inline-flex items-center gap-1.5 text-[11.5px] text-amber-300">
                <Wrench size={11} className="shrink-0" />
                <span className="truncate font-mono">{tool.name || "tool"}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 请求与轮次追踪 */}
      <div className="wb-trace-head">
        <div className="wb-search-box">
          <Search size={12} className="text-fg-3 shrink-0" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选会话 / 模型 / 工具…"
          />
        </div>
        <button
          type="button"
          className="icon-btn"
          title="清空已完成记录"
          onClick={clearTraces}
        >
          <Trash2 size={12} />
        </button>
      </div>

      <div className="wb-filter-pills">
        {(
          [
            ["all", "全部"],
            ["running", "运行中"],
            ["done", "已完成"],
            ["error", "异常"],
          ] as [FilterStatus, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={"wb-pill" + (filter === id ? " on" : "")}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="wb-empty">
          <Clock size={18} className="opacity-40 mb-1.5" />
          <div>暂无轮次追踪记录</div>
          <div className="text-[11px] opacity-70 mt-0.5">发送消息后，这里会实时记录每轮耗时与工具调用</div>
        </div>
      ) : (
        <div className="wb-trace-list">
          {filtered.map((tr) => {
            const elapsed = tr.status === "running" ? Math.max(0, now - tr.startedAt) : tr.durationMs ?? 0;
            return (
              <button
                key={tr.id}
                type="button"
                className={"wb-trace-card " + tr.status}
                onClick={() => void openSessionByFile(tr.file)}
              >
                <div className="wb-trace-top">
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    {tr.status === "running" && <Loader2 size={12} className="animate-spin text-emerald-400 shrink-0" />}
                    {tr.status === "done" && <CheckCircle2 size={12} className="text-emerald-400/85 shrink-0" />}
                    {tr.status === "error" && <AlertCircle size={12} className="text-rose-400 shrink-0" />}
                    <span className="truncate font-medium text-[12px] text-fg">{tr.title}</span>
                  </span>
                  <span className="wb-trace-dur">{fmtDur(elapsed)}</span>
                </div>
                <div className="wb-trace-meta">
                  <span className="wb-tag">{backendShort(tr.backend)}</span>
                  {tr.model && <span className="truncate font-mono">{tr.model}</span>}
                  <span>· {fmtClock(tr.startedAt)}</span>
                </div>
                <div className="wb-trace-foot">
                  <span>{tr.toolCalls > 0 ? `${tr.toolCalls} 次工具调用` : "纯文本轮次"}</span>
                  {tr.lastTool && <span className="truncate font-mono text-fg-3">最近：{tr.lastTool}</span>}
                  {tr.error && <span className="truncate text-rose-400">{tr.error}</span>}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
