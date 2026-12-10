import { useState } from "react";
import { Activity, Check, Copy, Cpu, FileDiff, Info, MessageSquare, Puzzle, Sliders, Users, X } from "lucide-react";
import { useStore } from "../store";
import { useTeamStore } from "../teamstore";
import { displayCwd } from "../lib/format";
import { RightResizer } from "./Resizers";
import { ctxLabel, useContextUsage } from "./ContextMeter";
import { CountUp, fmtInt } from "./CountUp";
import { DiffReviewPanel } from "./DiffReviewPanel";
import { ActivityPanel } from "./ActivityPanel";
import { TeamsPanel } from "./TeamsPanel";

function fmtActive(ms?: number): string {
  if (!ms) return "—";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return h ? `${h}h ${m}m` : `${m}m`;
}

function Kv({ k, v, mono, copyText }: { k: string; v: React.ReactNode; mono?: boolean; copyText?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="kv">
      <span className="k">{k}</span>
      <span className={"v" + (mono ? " mono" : "")}>
        <span className="min-w-0">{v}</span>
        {copyText && (
          <button
            type="button"
            className={"kv-copy" + (copied ? " copied" : "")}
            title="复制"
            onClick={() => {
              navigator.clipboard
                ?.writeText(copyText)
                .then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1400);
                })
                .catch(() => {});
            }}
          >
            {copied ? <Check size={11} /> : <Copy size={11} />}
          </button>
        )}
      </span>
    </div>
  );
}

// 右侧工作区抽屉：改动 Diff 审阅 / 活动追踪 / 会话信息
export function InfoPanel() {
  const open = useStore((s) => s.infoOpen);
  const setOpen = useStore((s) => s.setInfoOpen);
  const infoTab = useStore((s) => s.infoTab);
  const setInfoTab = useStore((s) => s.setInfoTab);
  const traces = useStore((s) => s.traces);
  const teams = useTeamStore((s) => s.teams);
  const current = useStore((s) => s.current);
  const stats = useStore((s) => s.stats);
  const sstate = useStore((s) => s.sstate);
  const statuses = useStore((s) => s.statuses);
  const ctx = useContextUsage();
  if (!open) return null;
  const runningTraceCount = traces.filter((t) => t.status === "running").length;
  const runningTeamCount = teams.filter((t) => t.runningCount > 0 || t.state === "review_pending").length;
  const M = stats?.messages || {};
  const T = stats?.tokens || {};
  const rate = stats?.cache_hit_rate;
  const st = Object.entries(statuses).filter(([, v]) => v);
  const ctxPct = ctx.percent != null ? Math.max(0, Math.min(100, ctx.percent)) : null;
  const ctxBarCls = ctxPct != null ? (ctxPct >= 90 ? "err" : ctxPct >= 75 ? "warn" : "") : "";
  const ratePct = rate != null && Number.isFinite(rate) ? Math.max(0, Math.min(100, rate * 100)) : null;

  return (
    <aside className="info-panel">
      <RightResizer varName="--info-w" storageKey="pd-info-w" initial={360} min={260} max={760} />
      <div className="info-top">
        <div className="wb-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={infoTab === "diff"}
            className={"wb-tab" + (infoTab === "diff" ? " on" : "")}
            onClick={() => setInfoTab("diff")}
          >
            <FileDiff size={13} />
            <span>改动</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={infoTab === "activity"}
            className={"wb-tab" + (infoTab === "activity" ? " on" : "")}
            onClick={() => setInfoTab("activity")}
          >
            <Activity size={13} />
            <span>追踪</span>
            {runningTraceCount > 0 && <span className="wb-tab-dot" />}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={infoTab === "teams"}
            className={"wb-tab" + (infoTab === "teams" ? " on" : "")}
            onClick={() => setInfoTab("teams")}
          >
            <Users size={13} />
            <span>协作</span>
            {runningTeamCount > 0 && <span className="wb-tab-dot" />}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={infoTab === "info"}
            className={"wb-tab" + (infoTab === "info" ? " on" : "")}
            onClick={() => setInfoTab("info")}
          >
            <Info size={13} />
            <span>信息</span>
          </button>
        </div>
        <button className="icon-btn" title="关闭右侧面板" onClick={() => setOpen(false)}>
          <X size={14} />
        </button>
      </div>

      {infoTab === "diff" && <DiffReviewPanel />}
      {infoTab === "activity" && <ActivityPanel />}
      {infoTab === "teams" && <TeamsPanel />}
      {infoTab === "info" && !current && (
        <div className="wb-empty">请先选择一个会话查看详细统计。</div>
      )}
      {infoTab === "info" && current && (
        <>
      <div className="icard">
        <div className="ihead">
          <Activity size={12} />
          <span>会话</span>
        </div>
        <Kv k="标题" v={current.title || "(无标题)"} />
        <Kv k="ID" v={current.id} mono copyText={current.id} />
        <Kv k="项目目录" v={displayCwd(current.cwd)} mono copyText={displayCwd(current.cwd)} />
        <Kv k="会话文件" v={current.file} mono copyText={current.file} />
        <Kv k="活跃时长" v={fmtActive(stats?.active_ms)} />
      </div>
      <div className="icard">
        <div className="ihead">
          <MessageSquare size={12} />
          <span>消息</span>
        </div>
        <Kv k="用户" v={<CountUp value={M.user} format={fmtInt} />} />
        <Kv k="助手" v={<CountUp value={M.assistant} format={fmtInt} />} />
        <Kv k="工具调用" v={<CountUp value={M.tool_calls} format={fmtInt} />} />
        <Kv k="工具结果" v={<CountUp value={M.tool_results} format={fmtInt} />} />
        <Kv k="总计" v={<CountUp value={M.total} format={fmtInt} />} />
      </div>
      <div className="icard">
        <div className="ihead">
          <Cpu size={12} />
          <span>Token 与用量</span>
        </div>
        <Kv k="输入" v={<CountUp value={T.input} format={fmtInt} />} />
        <Kv k="输出" v={<CountUp value={T.output} format={fmtInt} />} />
        <Kv k="缓存读取" v={<CountUp value={T.cache_read} format={fmtInt} />} />
        <Kv k="缓存写入" v={<CountUp value={T.cache_write} format={fmtInt} />} />
        <Kv k="总计" v={<CountUp value={T.total} format={fmtInt} />} />
        <Kv k="费用" v={<CountUp value={stats?.cost} format={(n) => "$" + n.toFixed(4)} />} />
        {ctxPct != null ? (
          <div className="metric-bar-wrap">
            <div className="metric-bar-head">
              <span>上下文占用</span>
              <strong>{ctxLabel(ctx)}</strong>
            </div>
            <div className={"metric-bar " + ctxBarCls}>
              <i style={{ width: ctxPct + "%" }} />
            </div>
          </div>
        ) : (
          <Kv k="上下文" v={ctxLabel(ctx)} />
        )}
        {ratePct != null ? (
          <div className="metric-bar-wrap">
            <div className="metric-bar-head">
              <span>缓存命中</span>
              <strong>
                <CountUp value={rate} format={(n) => (n * 100).toFixed(1) + "%"} />
              </strong>
            </div>
            <div className="metric-bar ok">
              <i style={{ width: ratePct + "%" }} />
            </div>
          </div>
        ) : (
          <Kv k="缓存命中" v="—" />
        )}
      </div>
      <div className="icard">
        <div className="ihead">
          <Sliders size={12} />
          <span>当前设置</span>
        </div>
        <Kv k="模型" v={sstate?.model ? sstate.model.provider + "/" + sstate.model.id : "—"} mono />
        <Kv k="思考档位" v={sstate?.thinkingLevel || "—"} />
      </div>
      {st.length > 0 && (
        <div className="icard">
          <div className="ihead">
            <Puzzle size={12} />
            <span>扩展状态</span>
          </div>
          {st.map(([k, v]) => (
            <Kv key={k} k={k} v={v} />
          ))}
        </div>
      )}
        </>
      )}
    </aside>
  );
}
