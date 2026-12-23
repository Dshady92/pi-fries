import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Smartphone,
  Users,
  X,
} from "lucide-react";
import { projectName, stripAnsi } from "../lib/format";
import { buildSubagentIndex, normSessionPath } from "../lib/subagents";
import { useStore } from "../store";
import { useTeamStore } from "../teamstore";

const lc = (s: string) => String(s || "").toLowerCase();

export function AttentionInbox({ onPick }: { onPick?: () => void }) {
  const uiReqs = useStore((s) => s.uiReqs);
  const pairReqs = useStore((s) => s.pairReqs);
  const done = useStore((s) => s.done);
  const archived = useStore((s) => s.archived);
  const sessions = useStore((s) => s.sessions);
  const openSession = useStore((s) => s.openSession);
  const openSessionByFile = useStore((s) => s.openSessionByFile);
  const approvePair = useStore((s) => s.approvePair);
  const answerUi = useStore((s) => s.answerUi);
  const dismissDone = useStore((s) => s.dismissDone);
  const clearAllDone = useStore((s) => s.clearAllDone);

  const teams = useTeamStore((s) => s.teams);
  const setWorkbenchOpen = useTeamStore((s) => s.setWorkbenchOpen);

  const [collapsed, setCollapsed] = useState(false);

  const subagentFiles = useMemo(() => buildSubagentIndex(sessions).subagentFiles, [sessions]);

  const sessionMap = useMemo(() => {
    const m = new Map(sessions.map((s) => [lc(s.file), s]));
    return m;
  }, [sessions]);

  const attentionTeams = useMemo(
    () => teams.filter((t) => t.state === "review_pending" || t.state === "failed"),
    [teams],
  );

  const doneSessions = useMemo(() => {
    const list = [];
    for (const f of done) {
      if (archived.has(f)) continue;
      const s = sessionMap.get(f);
      if (s && !s.running && !subagentFiles.has(normSessionPath(s.file))) list.push(s);
    }
    list.sort((a, b) => b.mtime_ms - a.mtime_ms);
    return list;
  }, [done, archived, sessionMap, subagentFiles]);

  const urgentCount = uiReqs.length + pairReqs.length + attentionTeams.length;
  const totalCount = urgentCount + doneSessions.length;

  if (totalCount === 0) return null;

  return (
    <div className={"att-box" + (urgentCount > 0 ? " has-urgent" : "")}>
      <div className="att-head">
        <button
          type="button"
          className="att-head-toggle"
          onClick={() => setCollapsed((v) => !v)}
        >
          {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          <Bell size={12} className={urgentCount > 0 ? "text-amber-400" : "text-emerald-400"} />
          <span>待你处理</span>
          <span className={"att-badge" + (urgentCount > 0 ? " urgent" : "")}>{totalCount}</span>
        </button>
        {doneSessions.length > 0 && (
          <button
            type="button"
            className="att-clear-btn"
            title="将已完成会话全部标为已读"
            onClick={() => clearAllDone()}
          >
            <CheckCheck size={11} />
            <span>已读</span>
          </button>
        )}
      </div>

      {!collapsed && (
        <div className="att-list">
          {/* 1. 权限 / 扩展对话框等待回答 */}
          {uiReqs.map((r) => {
            const sess = sessionMap.get(lc(r.file));
            const title = stripAnsi(r.title || "") || (r.method === "confirm" ? "需要确认" : "需要你的输入");
            const sessName = sess?.title || projectName(r.cwd || "") || "后台会话";
            return (
              <div key={r.id} className="att-item urgent">
                <button
                  type="button"
                  className="att-item-main"
                  title={`${sessName} · ${title}`}
                  onClick={() => {
                    void openSessionByFile(r.src);
                    onPick?.();
                  }}
                >
                  <span className="att-dot urgent" />
                  <div className="min-w-0 flex-1">
                    <div className="att-item-title">{title}</div>
                    <div className="att-item-sub">等待确认 · {sessName}</div>
                  </div>
                </button>
                {r.method === "confirm" && (
                  <div className="att-quick-acts">
                    <button
                      type="button"
                      className="att-pill-btn ok"
                      title="直接允许/确认"
                      onClick={(e) => {
                        e.stopPropagation();
                        void answerUi(r.id, { confirmed: true });
                      }}
                    >
                      <Check size={10} />
                    </button>
                    <button
                      type="button"
                      className="att-pill-btn danger"
                      title="拒绝/取消"
                      onClick={(e) => {
                        e.stopPropagation();
                        void answerUi(r.id, { cancelled: true });
                      }}
                    >
                      <X size={10} />
                    </button>
                  </div>
                )}
              </div>
            );
          })}

          {/* 2. 手机设备一键配对审批 */}
          {pairReqs.map((p) => (
            <div key={p.id} className="att-item pair">
              <div className="att-item-main">
                <Smartphone size={12} className="shrink-0 text-violet-400" />
                <div className="min-w-0 flex-1">
                  <div className="att-item-title">配对请求 · {p.name}</div>
                  <div className="att-item-sub">{p.ip || "局域网设备"}</div>
                </div>
              </div>
              <div className="att-quick-acts">
                <button
                  type="button"
                  className="att-pill-btn ok"
                  title="允许配对"
                  onClick={() => void approvePair(p.id, true)}
                >
                  <Check size={10} />
                </button>
                <button
                  type="button"
                  className="att-pill-btn danger"
                  title="拒绝配对"
                  onClick={() => void approvePair(p.id, false)}
                >
                  <X size={10} />
                </button>
              </div>
            </div>
          ))}

          {/* 3. 待审阅或异常的协作团队 */}
          {attentionTeams.map((t) => {
            const isFailed = t.state === "failed";
            return (
              <div key={t.id} className={"att-item " + (isFailed ? "urgent" : "team")}>
                <button
                  type="button"
                  className="att-item-main"
                  onClick={() => {
                    setWorkbenchOpen(true, t.id);
                    onPick?.();
                  }}
                >
                  {isFailed ? (
                    <AlertTriangle size={12} className="shrink-0 text-rose-400" />
                  ) : (
                    <Users size={12} className="shrink-0 text-fuchsia-400" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="att-item-title">{t.name}</div>
                    <div className="att-item-sub">
                      {isFailed ? "团队成员异常，需排查" : `团队计划待批准启动 · ${t.memberCount} 成员`}
                    </div>
                  </div>
                </button>
              </div>
            );
          })}

          {/* 4. 后台已完成未查看的会话 */}
          {doneSessions.slice(0, 6).map((s) => (
            <div key={s.file} className="att-item done">
              <button
                type="button"
                className="att-item-main"
                title={s.title}
                onClick={() => {
                  void openSession(s);
                  onPick?.();
                }}
              >
                <span className="att-dot done" />
                <div className="min-w-0 flex-1">
                  <div className="att-item-title">{s.title || "(无标题)"}</div>
                  <div className="att-item-sub">已完成 · {projectName(s.cwd)}</div>
                </div>
              </button>
              <button
                type="button"
                className="att-dismiss"
                title="标为已读"
                onClick={(e) => {
                  e.stopPropagation();
                  dismissDone(s.file);
                }}
              >
                <X size={11} />
              </button>
            </div>
          ))}
          {doneSessions.length > 6 && (
            <div className="text-[10.5px] text-fg-3 px-2 py-0.5">
              还有 {doneSessions.length - 6} 个已完成未查看会话
            </div>
          )}
        </div>
      )}
    </div>
  );
}
