import { useEffect } from "react";
import {
  Bot,
  CheckCircle2,
  Clock,
  Layers,
  Loader2,
  PauseCircle,
  Play,
  Plus,
  RefreshCw,
  Users,
  XCircle,
} from "lucide-react";
import { useTeamStore } from "../teamstore";
import { projectName, relTime } from "../lib/format";

function backendTag(b: string): string {
  if (b === "acp:agy") return "AGY";
  if (b === "pi") return "PI";
  return b.replace(/^acp:/, "").toUpperCase();
}

function stateBadge(state: string) {
  switch (state) {
    case "running":
      return { label: "运行中", cls: "running", icon: <Loader2 size={11} className="animate-spin" /> };
    case "review_pending":
    case "draft":
      return { label: "待审阅", cls: "review", icon: <Clock size={11} /> };
    case "paused":
      return { label: "已暂停", cls: "paused", icon: <PauseCircle size={11} /> };
    case "idle":
      return { label: "待命中", cls: "idle", icon: <Clock size={11} /> };
    case "completed":
      return { label: "已完成", cls: "done", icon: <CheckCircle2 size={11} /> };
    case "failed":
      return { label: "异常", cls: "err", icon: <XCircle size={11} /> };
    default:
      return { label: state, cls: "", icon: <Bot size={11} /> };
  }
}

export function TeamsPanel() {
  const teams = useTeamStore((s) => s.teams);
  const loadingList = useTeamStore((s) => s.loadingList);
  const loadTeams = useTeamStore((s) => s.loadTeams);
  const setWorkbenchOpen = useTeamStore((s) => s.setWorkbenchOpen);
  const setCreateOpen = useTeamStore((s) => s.setCreateOpen);

  useEffect(() => {
    void loadTeams();
  }, [loadTeams]);

  return (
    <div className="wb-pane">
      <div className="icard">
        <div className="ihead justify-between">
          <span className="inline-flex items-center gap-1.5">
            <Users size={12} className="text-fuchsia-400" />
            <span>多 Agent 协作</span>
          </span>
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              className="icon-btn"
              title="刷新团队列表"
              onClick={() => void loadTeams()}
            >
              <RefreshCw size={11} className={loadingList ? "animate-spin" : ""} />
            </button>
            <button
              type="button"
              className="icon-btn"
              title="打开全屏协作工作台"
              onClick={() => setWorkbenchOpen(true)}
            >
              <Layers size={12} />
            </button>
          </div>
        </div>
        <div className="flex items-center gap-1.5 mt-1">
          <button
            type="button"
            className="teams-quick-btn primary flex-1"
            onClick={() => {
              setWorkbenchOpen(true);
              setCreateOpen(true);
            }}
          >
            <Plus size={12} />
            <span>新建 AGY+Pi 团队</span>
          </button>
          <button
            type="button"
            className="teams-quick-btn"
            onClick={() => setWorkbenchOpen(true)}
          >
            <Layers size={12} />
            <span>工作台</span>
          </button>
        </div>
      </div>

      {teams.length === 0 ? (
        <div className="wb-empty">
          <Users size={20} className="opacity-40 mb-1.5" />
          <div>暂无协作团队</div>
          <div className="text-[11px] opacity-70 mt-1 text-center leading-relaxed px-2">
            可点击上方「新建 AGY+Pi 团队」手动编排，或在对话中让 AGY / Pi 调用 <code className="font-mono">team_create</code> 自动组队；AGY 原生 <code className="font-mono">/swarm</code> 也会自动投影到这里。
          </div>
        </div>
      ) : (
        <div className="wb-trace-list">
          {teams.map((t) => {
            const st = stateBadge(t.state);
            return (
              <button
                key={t.id}
                type="button"
                className={"wb-trace-card team-side-card " + st.cls}
                onClick={() => setWorkbenchOpen(true, t.id)}
              >
                <div className="wb-trace-top">
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <span className={"team-st-icon " + st.cls}>{st.icon}</span>
                    <span className="truncate font-medium text-[12px] text-fg">{t.name}</span>
                  </span>
                  <span className={"team-st-pill " + st.cls}>{st.label}</span>
                </div>
                {t.goal && (
                  <div className="text-[11px] text-fg-3 truncate text-left mt-0.5">{t.goal}</div>
                )}
                <div className="wb-trace-meta mt-1">
                  {t.source === "agy-swarm" ? (
                    <span className="wb-tag agy-swarm">AGY /swarm</span>
                  ) : (
                    t.backends.map((b) => (
                      <span key={b} className="wb-tag">
                        {backendTag(b)}
                      </span>
                    ))
                  )}
                  <span>· {t.memberCount} 成员</span>
                  {t.runningCount > 0 && <span className="text-emerald-400">· {t.runningCount} 运行中</span>}
                </div>
                <div className="wb-trace-foot">
                  <span>{projectName(t.cwd)}</span>
                  {t.taskTotal > 0 ? (
                    <span>
                      任务 {t.taskDone}/{t.taskTotal}
                    </span>
                  ) : (
                    <span>{relTime(t.updatedAt)}</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {teams.some((t) => t.state === "review_pending") && (
        <div className="icard border-amber-500/30 bg-amber-500/5">
          <div className="text-[11.5px] text-amber-300 flex items-center gap-1.5">
            <Play size={12} />
            <span>有待审阅的团队计划，点开工作台即可微调模型并一键启动。</span>
          </div>
        </div>
      )}
    </div>
  );
}
