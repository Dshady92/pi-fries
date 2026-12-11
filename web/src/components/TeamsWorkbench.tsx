import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  Folder,
  GitBranch,
  GitBranchPlus,
  GitMerge,
  Layers,
  ListChecks,
  Loader2,
  MessageSquare,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Shield,
  Sparkles,
  Trash2,
  Users,
  X,
  XCircle,
} from "lucide-react";
import { useStore } from "../store";
import { useTeamStore, type CreateTeamPayload } from "../teamstore";
import { modelVisibilityKey, useSettings } from "../settings";
import { api } from "../api";
import { displayCwd, projectName, relTime } from "../lib/format";
import { MessageList } from "./Messages";
import { WorktreeMergeModal } from "./WorktreeModal";
import type { ModelInfo, TeamMember, TeamSnapshot, WorktreeEntry, WorktreeListResult } from "../types";

const PERMISSION_MODES: Array<{ id: "bypass" | "auto" | "default" | "plan"; label: string; hint: string }> = [
  { id: "bypass", label: "免审批（全自动）", hint: "AGY 成员自动放行全部权限确认，不弹窗阻塞" },
  { id: "auto", label: "自动审批", hint: "常规读写自动放行，敏感命令仍弹窗询问" },
  { id: "default", label: "逐条询问", hint: "每次命令/敏感操作前弹窗确认" },
  { id: "plan", label: "仅规划只读", hint: "只读分析与规划，不修改文件" },
];

function backendShort(b: string): string {
  if (b === "acp:agy") return "AGY";
  if (b === "pi") return "PI";
  return b.replace(/^acp:/, "").toUpperCase();
}

function fmtClock(ts?: number | null): string {
  if (!ts) return "";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function memberStatusMeta(status: string) {
  switch (status) {
    case "starting":
      return { label: "冷启动中…", cls: "starting", icon: <Loader2 size={11} className="animate-spin" /> };
    case "running":
      return { label: "运行中", cls: "running", icon: <Loader2 size={11} className="animate-spin" /> };
    case "completed":
      return { label: "已完成", cls: "done", icon: <CheckCircle2 size={11} /> };
    case "paused":
      return { label: "已暂停", cls: "paused", icon: <Pause size={11} /> };
    case "failed":
      return { label: "异常", cls: "err", icon: <XCircle size={11} /> };
    case "stopped":
      return { label: "已停止", cls: "stopped", icon: <XCircle size={11} /> };
    case "idle":
      return { label: "空闲待命", cls: "idle", icon: <Clock size={11} /> };
    default:
      return { label: "待启动", cls: "pending", icon: <Clock size={11} /> };
  }
}

function teamStateLabel(state: string): { label: string; cls: string } {
  switch (state) {
    case "running":
      return { label: "协作运行中", cls: "running" };
    case "review_pending":
    case "draft":
      return { label: "待审阅批准", cls: "review" };
    case "paused":
      return { label: "已暂停", cls: "paused" };
    case "idle":
      return { label: "待命中", cls: "idle" };
    case "completed":
      return { label: "全部完成", cls: "done" };
    case "failed":
      return { label: "部分异常", cls: "err" };
    default:
      return { label: state, cls: "" };
  }
}

function filterVisibleModels(models: ModelInfo[], backend: string, hiddenMap: Record<string, string[]>): ModelInfo[] {
  const hidden = new Set(hiddenMap[backend] || []);
  if (hidden.size === 0) return models;
  const visible = models.filter((m) => !hidden.has(modelVisibilityKey(m.provider, m.id)));
  return visible.length > 0 ? visible : models;
}

export function TeamsWorkbench() {
  const open = useTeamStore((s) => s.workbenchOpen);
  const setOpen = useTeamStore((s) => s.setWorkbenchOpen);
  const createOpen = useTeamStore((s) => s.createOpen);
  const setCreateOpen = useTeamStore((s) => s.setCreateOpen);
  const teams = useTeamStore((s) => s.teams);
  const loadingList = useTeamStore((s) => s.loadingList);
  const activeTeamId = useTeamStore((s) => s.activeTeamId);
  const activeTeam = useTeamStore((s) => s.activeTeam);
  const loadingDetail = useTeamStore((s) => s.loadingDetail);
  const selectedMemberId = useTeamStore((s) => s.selectedMemberId);
  const inspector = useTeamStore((s) => s.inspector);
  const modelsByBackend = useTeamStore((s) => s.modelsByBackend);
  const loadModelsForBackend = useTeamStore((s) => s.loadModelsForBackend);
  const loadTeams = useTeamStore((s) => s.loadTeams);
  const selectTeam = useTeamStore((s) => s.selectTeam);
  const refreshActiveTeam = useTeamStore((s) => s.refreshActiveTeam);
  const selectMember = useTeamStore((s) => s.selectMember);
  const refreshInspector = useTeamStore((s) => s.refreshInspector);
  const updateTeam = useTeamStore((s) => s.updateTeam);
  const launchTeam = useTeamStore((s) => s.launchTeam);
  const pauseTeam = useTeamStore((s) => s.pauseTeam);
  const resumeTeam = useTeamStore((s) => s.resumeTeam);
  const sendTeamMessage = useTeamStore((s) => s.sendTeamMessage);
  const upsertTask = useTeamStore((s) => s.upsertTask);
  const deleteTeam = useTeamStore((s) => s.deleteTeam);
  const openSessionByFile = useStore((s) => s.openSessionByFile);
  const uiReqs = useStore((s) => s.uiReqs);
  const answerUi = useStore((s) => s.answerUi);
  const hiddenModels = useSettings((s) => s.settings.hiddenModels);

  const [rightTab, setRightTab] = useState<"feed" | "inspector">("feed");
  const [msgTarget, setMsgTarget] = useState<string>("all");
  const [msgText, setMsgText] = useState("");
  const [sendingMsg, setSendingMsg] = useState(false);
  const [newTaskSubject, setNewTaskSubject] = useState("");
  const [newTaskOwner, setNewTaskOwner] = useState("");
  const [mergeCtx, setMergeCtx] = useState<{ repoCwd: string; worktree: WorktreeEntry; mainBranch: string } | null>(null);
  const feedEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const cwd = activeTeam?.cwd || "";
    void loadModelsForBackend("acp:agy", cwd);
    void loadModelsForBackend("pi", cwd);
  }, [open, activeTeam?.cwd, loadModelsForBackend]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !createOpen) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, createOpen, setOpen]);

  useEffect(() => {
    if (selectedMemberId) setRightTab("inspector");
  }, [selectedMemberId]);

  useEffect(() => {
    if (rightTab === "feed") {
      feedEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [activeTeam?.messages.length, rightTab]);

  useEffect(() => {
    setMsgTarget("all");
  }, [activeTeamId]);

  const agyModels = useMemo(
    () => filterVisibleModels(modelsByBackend["acp:agy"] || [], "acp:agy", hiddenModels),
    [modelsByBackend, hiddenModels],
  );
  const piModels = useMemo(
    () => filterVisibleModels(modelsByBackend["pi"] || [], "pi", hiddenModels),
    [modelsByBackend, hiddenModels],
  );

  // 工作台内展示当前团队（或所有活跃 ACP 成员）待审批的权限弹窗，避免被遮罩挡住
  const teamUiReqs = useMemo(() => {
    if (!uiReqs.length) return [];
    if (!activeTeam) return uiReqs;
    const teamFiles = new Set(
      [activeTeam.leadFile, ...activeTeam.members.map((m) => m.sessionFile)]
        .filter(Boolean)
        .map((f) => String(f).toLowerCase()),
    );
    const matched = uiReqs.filter((r) => teamFiles.has(r.file.toLowerCase()));
    return matched.length > 0 ? matched : uiReqs;
  }, [uiReqs, activeTeam]);

  if (!open) return null;

  const isSwarm = activeTeam?.source === "agy-swarm";
  const stMeta = activeTeam ? teamStateLabel(activeTeam.state) : null;

  const handleSendFeed = async () => {
    const text = msgText.trim();
    if (!text || !activeTeam || sendingMsg) return;
    setSendingMsg(true);
    try {
      const ok = await sendTeamMessage(activeTeam.id, msgTarget || "all", text);
      if (ok) setMsgText("");
    } finally {
      setSendingMsg(false);
    }
  };

  const handleAddTask = async () => {
    const subj = newTaskSubject.trim();
    if (!subj || !activeTeam) return;
    const ok = await upsertTask(activeTeam.id, {
      subject: subj,
      ownerId: newTaskOwner || undefined,
      status: "pending",
    });
    if (ok) {
      setNewTaskSubject("");
      setNewTaskOwner("");
    }
  };

  const handleInlineMemberChange = async (
    memberId: string,
    patch: { backend?: string; model?: { provider: string; id: string } | undefined; workspaceMode?: "worktree" | "inherit" },
  ) => {
    if (!activeTeam || isSwarm) return;
    const nextMembers = activeTeam.members.map((m) => {
      if (m.id !== memberId) {
        return {
          id: m.id,
          name: m.name,
          role: m.role,
          backend: m.backend,
          model: m.model ? { provider: m.model.provider, id: m.model.id } : undefined,
          prompt: m.prompt,
          workspaceMode: (m.workspaceMode === "worktree" ? "worktree" : "inherit") as "worktree" | "inherit",
        };
      }
      const nextBackend = patch.backend ?? m.backend;
      const nextModel = "model" in patch ? patch.model : m.model ? { provider: m.model.provider, id: m.model.id } : undefined;
      const nextWs = patch.workspaceMode ?? (m.workspaceMode === "worktree" ? "worktree" : "inherit");
      return {
        id: m.id,
        name: m.name,
        role: m.role,
        backend: nextBackend,
        model: nextModel,
        prompt: m.prompt,
        workspaceMode: nextWs,
      };
    });
    await updateTeam(activeTeam.id, { members: nextMembers });
  };

  const openMemberMergeModal = async (m: TeamMember) => {
    if (!activeTeam || !m.cwd) return;
    try {
      const res = await api<WorktreeListResult>(`/worktrees?cwd=${encodeURIComponent(activeTeam.cwd)}`);
      const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
      const found = res.worktrees?.find((w) => norm(w.path) === norm(m.cwd!));
      if (found) {
        setMergeCtx({
          repoCwd: res.mainRoot || activeTeam.cwd,
          worktree: found,
          mainBranch: res.mainBranch || "main",
        });
        return;
      }
    } catch {
      // fallback
    }
    setMergeCtx({
      repoCwd: activeTeam.cwd,
      worktree: {
        path: m.cwd,
        branch: m.worktreeBranch || "HEAD",
        head: "",
        detached: false,
        main: false,
        managed: true,
        dirtyCount: 0,
        ahead: 0,
        behind: 0,
      },
      mainBranch: "main",
    });
  };

  const handlePermissionModeChange = async (permissionMode: string) => {
    if (!activeTeam || isSwarm) return;
    await updateTeam(activeTeam.id, { permissionMode });
  };

  const jumpToSession = async (file?: string | null) => {
    if (!file) return;
    setOpen(false);
    await openSessionByFile(file);
  };

  return (
    <div className="teams-wb-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="teams-wb" role="dialog" aria-label="多 Agent 协作工作台">
        {/* 顶栏 */}
        <div className="teams-wb-head">
          <div className="inline-flex items-center gap-2 min-w-0">
            <span className="teams-wb-logo">
              <Users size={14} />
            </span>
            <span className="font-semibold text-[14px]">多 Agent 协作工作台</span>
            <span className="text-[11.5px] text-fg-3 hidden sm:inline">
              支持 AGY + Pi 跨后端混编团队 &amp; Antigravity 原生 /swarm 实时映射
            </span>
          </div>
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              className="teams-quick-btn primary"
              onClick={() => setCreateOpen(true)}
            >
              <Plus size={13} />
              <span>新建协作团队</span>
            </button>
            <button
              type="button"
              className="icon-btn"
              title="刷新全部"
              onClick={() => {
                void loadTeams();
                void refreshActiveTeam();
                void refreshInspector();
              }}
            >
              <RefreshCw size={14} className={loadingList ? "animate-spin" : ""} />
            </button>
            <button type="button" className="icon-btn" title="关闭工作台 (Esc)" onClick={() => setOpen(false)}>
              <X size={15} />
            </button>
          </div>
        </div>

        {/* 主体三栏 */}
        <div className="teams-wb-body">
          {/* 左栏：团队列表 */}
          <aside className="teams-wb-left">
            <div className="teams-col-title">
              <span>协作团队 ({teams.length})</span>
            </div>
            <div className="teams-list">
              {teams.length === 0 ? (
                <div className="teams-empty-sm">
                  还没有团队，点右上角「新建协作团队」开始，或让 AGY / Pi 调用 <code className="font-mono">team_create</code>。
                </div>
              ) : (
                teams.map((t) => {
                  const active = t.id === activeTeamId;
                  const meta = teamStateLabel(t.state);
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={"teams-list-item" + (active ? " on" : "")}
                      onClick={() => void selectTeam(t.id)}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate font-medium text-[12.5px] text-fg">{t.name}</span>
                        <span className={"team-st-pill " + meta.cls}>{meta.label}</span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-fg-3 mt-1">
                        {t.source === "agy-swarm" ? (
                          <span className="wb-tag agy-swarm">AGY /swarm</span>
                        ) : (
                          t.backends.map((b) => (
                            <span key={b} className="wb-tag">
                              {backendShort(b)}
                            </span>
                          ))
                        )}
                        <span>{t.memberCount} 成员</span>
                        {t.runningCount > 0 && (
                          <span className="text-emerald-400 inline-flex items-center gap-0.5">
                            <Loader2 size={10} className="animate-spin" />
                            {t.runningCount}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between text-[10.5px] text-fg-3 mt-1">
                        <span className="truncate">{projectName(t.cwd)}</span>
                        <span>{relTime(t.updatedAt)}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* 中栏：拓扑画布 + 审批/运行控制 + 任务板 */}
          <section className="teams-wb-center">
            {loadingDetail && !activeTeam ? (
              <div className="teams-center-empty">
                <Loader2 size={20} className="animate-spin text-blue-400" />
                <span>正在加载团队拓扑…</span>
              </div>
            ) : !activeTeam ? (
              <div className="teams-center-empty">
                <Layers size={28} className="opacity-35" />
                <div className="text-[14px] font-medium text-fg">选择或创建一个多 Agent 协作团队</div>
                <div className="text-[12px] text-fg-3 max-w-md text-center leading-relaxed">
                  可按角色混编 <strong>AGY</strong>（规划/审查/蜂群）与 <strong>Pi</strong>（高频编码/低延迟并行），每个成员拥有独立会话与模型，支持随时插话引导、单点检视、一键暂停/恢复。
                </div>
                <button
                  type="button"
                  className="teams-quick-btn primary mt-2"
                  onClick={() => setCreateOpen(true)}
                >
                  <Plus size={13} />
                  <span>新建 AGY + Pi 协作团队</span>
                </button>
              </div>
            ) : (
              <>
                {/* 团队控制头 */}
                <div className="teams-stage-head">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-[14px] font-semibold text-fg truncate">{activeTeam.name}</h3>
                      {stMeta && <span className={"team-st-pill " + stMeta.cls}>{stMeta.label}</span>}
                      {isSwarm && <span className="wb-tag agy-swarm">AGY 原生 /swarm</span>}
                    </div>
                    {activeTeam.goal && (
                      <div className="text-[12px] text-fg-2 mt-0.5 line-clamp-2">{activeTeam.goal}</div>
                    )}
                    <div className="flex items-center gap-3 text-[11px] text-fg-3 mt-1 flex-wrap">
                      {activeTeam.cwd && (
                        <span className="inline-flex items-center gap-1 font-mono truncate">
                          <Folder size={11} />
                          {displayCwd(activeTeam.cwd)}
                        </span>
                      )}
                      <span>成员 {activeTeam.members.length}</span>
                      {activeTeam.taskTotal > 0 && (
                        <span>
                          任务 {activeTeam.taskDone}/{activeTeam.taskTotal}
                        </span>
                      )}
                      {activeTeam.leadFile && (
                        <button
                          type="button"
                          className="text-blue-400 hover:underline inline-flex items-center gap-0.5"
                          onClick={() => void jumpToSession(activeTeam.leadFile)}
                        >
                          <ExternalLink size={10} />
                          打开主会话
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
                    {!isSwarm && (
                      <label className="teams-perm-picker" title="控制 AGY 成员的命令/编辑权限审批策略">
                        <Shield size={12} className="text-fuchsia-400 shrink-0" />
                        <select
                          value={activeTeam.permissionMode || "bypass"}
                          onChange={(e) => void handlePermissionModeChange(e.target.value)}
                        >
                          {PERMISSION_MODES.map((pm) => (
                            <option key={pm.id} value={pm.id}>
                              {pm.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {!isSwarm && (activeTeam.state === "review_pending" || activeTeam.state === "draft") && (
                      <button
                        type="button"
                        className="teams-quick-btn primary"
                        onClick={() => void launchTeam(activeTeam.id)}
                      >
                        <Play size={12} />
                        <span>批准并启动</span>
                      </button>
                    )}
                    {activeTeam.runningCount > 0 && (
                      <button
                        type="button"
                        className="teams-quick-btn warn"
                        onClick={() => void pauseTeam(activeTeam.id)}
                      >
                        <Pause size={12} />
                        <span>暂停全队</span>
                      </button>
                    )}
                    {!isSwarm &&
                      (activeTeam.state === "paused" ||
                        (activeTeam.runningCount === 0 &&
                          activeTeam.members.some((m) =>
                            ["paused", "stopped", "pending", "failed"].includes(m.status),
                          ))) && (
                        <button
                          type="button"
                          className="teams-quick-btn ok"
                          onClick={() => void resumeTeam(activeTeam.id)}
                        >
                          <RotateCcw size={12} />
                          <span>恢复/重试</span>
                        </button>
                      )}
                    {!isSwarm && (
                      <button
                        type="button"
                        className="icon-btn text-rose-400"
                        title="删除此团队"
                        onClick={() => {
                          if (window.confirm(`确定删除团队「${activeTeam.name}」？已运行的成员会话将被中止。`)) {
                            void deleteTeam(activeTeam.id);
                          }
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>

                {/* 待审批权限弹窗透出（不被工作台遮罩盖住） */}
                {teamUiReqs.length > 0 && (
                  <div className="teams-perm-reqs">
                    {teamUiReqs.map((r) => (
                      <div key={r.id} className="teams-perm-req-card">
                        <div className="flex items-center gap-1.5 text-[12px] font-medium text-amber-300">
                          <AlertTriangle size={13} className="shrink-0" />
                          <span className="truncate">{r.title || "成员请求权限确认"}</span>
                        </div>
                        {r.message && <pre className="teams-perm-req-msg">{r.message}</pre>}
                        <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
                          {(r.options && r.options.length > 0 ? r.options : ["Allow", "Deny"]).map((opt) => (
                            <button
                              key={opt}
                              type="button"
                              className={
                                "teams-quick-btn" +
                                (/allow|允许/i.test(opt) ? " ok" : /deny|reject|拒绝/i.test(opt) ? " warn" : "")
                              }
                              onClick={() => void answerUi(r.id, { value: opt })}
                            >
                              {opt}
                            </button>
                          ))}
                          <button
                            type="button"
                            className="teams-quick-btn ml-auto"
                            onClick={() => void answerUi(r.id, { cancelled: true })}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* 审批提示条 */}
                {!isSwarm && activeTeam.state === "review_pending" && (
                  <div className="teams-review-banner">
                    <Sparkles size={14} className="text-amber-400 shrink-0" />
                    <div className="flex-1 text-[12px] text-fg-2">
                      团队计划处于 <strong>待审阅</strong> 状态。你可以直接在下方成员卡片里切换后端（AGY / Pi）与模型，确认无误后点击「批准并启动」。
                    </div>
                    <button
                      type="button"
                      className="teams-quick-btn primary"
                      onClick={() => void launchTeam(activeTeam.id)}
                    >
                      <Play size={12} />
                      <span>立即启动</span>
                    </button>
                  </div>
                )}

                {/* 拓扑画布 */}
                <div className="teams-canvas-wrap">
                  <TeamTopologyCanvas
                    team={activeTeam}
                    selectedMemberId={selectedMemberId}
                    agyModels={agyModels}
                    piModels={piModels}
                    onSelectMember={(m) => {
                      void selectMember(m.id);
                      setMsgTarget(m.name);
                    }}
                    onOpenSession={(sf) => void jumpToSession(sf)}
                    onLaunchMember={(m) => {
                      if (m.sessionFile && m.status !== "failed") void resumeTeam(activeTeam.id, m.id);
                      else void launchTeam(activeTeam.id, m.id);
                    }}
                    onUpdateMember={(memberId, patch) => void handleInlineMemberChange(memberId, patch)}
                    onMergeMemberWorktree={(m) => void openMemberMergeModal(m)}
                  />

                  {/* 任务 DAG / 清单区 */}
                  {!isSwarm && (
                    <div className="teams-tasks-box">
                      <div className="flex items-center justify-between mb-2">
                        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-fg">
                          <ListChecks size={13} className="text-emerald-400" />
                          <span>团队任务板 ({activeTeam.taskDone}/{activeTeam.taskTotal})</span>
                        </span>
                      </div>
                      {activeTeam.tasks.length > 0 && (
                        <div className="teams-task-list">
                          {activeTeam.tasks.map((task) => {
                            const owner = activeTeam.members.find((m) => m.id === task.ownerId || m.name === task.ownerId);
                            const done = task.status === "completed";
                            return (
                              <div key={task.id} className={"teams-task-row " + task.status}>
                                <button
                                  type="button"
                                  className="teams-task-check"
                                  title="切换完成状态"
                                  onClick={() =>
                                    void upsertTask(activeTeam.id, {
                                      id: task.id,
                                      status: done ? "pending" : "completed",
                                    })
                                  }
                                >
                                  {done ? (
                                    <CheckCircle2 size={14} className="text-emerald-400" />
                                  ) : task.status === "in_progress" ? (
                                    <Loader2 size={14} className="animate-spin text-blue-400" />
                                  ) : task.status === "failed" ? (
                                    <XCircle size={14} className="text-rose-400" />
                                  ) : (
                                    <span className="teams-task-circle" />
                                  )}
                                </button>
                                <div className="min-w-0 flex-1">
                                  <div className={"text-[12px] " + (done ? "line-through text-fg-3" : "text-fg")}>
                                    {task.subject}
                                  </div>
                                  {task.result && (
                                    <div
                                      className={
                                        "text-[11px] truncate mt-0.5 " +
                                        (task.status === "failed" ? "text-rose-400" : "text-fg-3")
                                      }
                                    >
                                      {task.result}
                                    </div>
                                  )}
                                </div>
                                {owner && (
                                  <span className="teams-owner-chip">
                                    {owner.name} · {backendShort(owner.backend)}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                      <div className="teams-task-add">
                        <input
                          value={newTaskSubject}
                          onChange={(e) => setNewTaskSubject(e.target.value)}
                          placeholder="新增团队任务…"
                          onKeyDown={(e) => e.key === "Enter" && void handleAddTask()}
                        />
                        <select value={newTaskOwner} onChange={(e) => setNewTaskOwner(e.target.value)}>
                          <option value="">未指派</option>
                          {activeTeam.members.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="teams-quick-btn"
                          disabled={!newTaskSubject.trim()}
                          onClick={() => void handleAddTask()}
                        >
                          <Plus size={12} />
                          添加
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </section>

          {/* 右栏：通信流 & 成员对话检视 */}
          <aside className="teams-wb-right">
            <div className="teams-right-tabs">
              <button
                type="button"
                className={"teams-rtab" + (rightTab === "feed" ? " on" : "")}
                onClick={() => setRightTab("feed")}
              >
                <MessageSquare size={12} />
                <span>通信流 ({activeTeam?.messages.length || 0})</span>
              </button>
              <button
                type="button"
                className={"teams-rtab" + (rightTab === "inspector" ? " on" : "")}
                onClick={() => setRightTab("inspector")}
              >
                <Eye size={12} />
                <span>
                  成员检视{inspector?.member ? ` · ${inspector.member.name}` : ""}
                </span>
              </button>
            </div>

            {rightTab === "feed" ? (
              <div className="teams-feed-pane">
                <div className="teams-feed-list">
                  {!activeTeam || activeTeam.messages.length === 0 ? (
                    <div className="teams-empty-sm">暂无协作通信记录。可以在下方直接 @成员 或广播全体发消息。</div>
                  ) : (
                    activeTeam.messages.map((m) => (
                      <div key={m.id} className={"teams-msg-card kind-" + m.kind}>
                        <div className="teams-msg-head">
                          <span className="font-semibold text-[11.5px] text-fg">{m.from}</span>
                          <span className="text-fg-3 text-[10.5px]">→ {m.to === "all" ? "全员" : m.to}</span>
                          <span className="ml-auto text-[10px] text-fg-3 font-mono">{fmtClock(m.timestamp)}</span>
                        </div>
                        <div className="teams-msg-body">{m.text}</div>
                      </div>
                    ))
                  )}
                  <div ref={feedEndRef} />
                </div>
                {activeTeam && (
                  <div className="teams-feed-composer">
                    <div className="flex items-center gap-1.5 mb-1.5">
                      <span className="text-[11px] text-fg-3">发送给</span>
                      <select
                        className="teams-target-sel"
                        value={msgTarget}
                        onChange={(e) => setMsgTarget(e.target.value)}
                      >
                        <option value="all">@ 全部成员</option>
                        {activeTeam.members.map((m) => (
                          <option key={m.id} value={m.name}>
                            @{m.name} ({backendShort(m.backend)})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex items-end gap-1.5">
                      <textarea
                        rows={2}
                        className="teams-feed-ta"
                        value={msgText}
                        onChange={(e) => setMsgText(e.target.value)}
                        placeholder={
                          isSwarm
                            ? `向 ${msgTarget === "all" ? "Swarm 全体" : "@" + msgTarget} 发送引导指令…`
                            : `向 ${msgTarget === "all" ? "团队全员" : msgTarget} 发送消息或新指令…`
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            void handleSendFeed();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="teams-send-btn"
                        disabled={!msgText.trim() || sendingMsg}
                        onClick={() => void handleSendFeed()}
                      >
                        {sendingMsg ? <Loader2 size={14} className="animate-spin" /> : <ArrowUp size={15} />}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="teams-inspector-pane">
                {!inspector || !inspector.member ? (
                  <div className="teams-empty-sm">在中间拓扑图点击任意成员节点，即可实时检视该成员的对话与工具调用。</div>
                ) : (
                  <>
                    <div className="teams-insp-head">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-[12.5px] text-fg">{inspector.member.name}</span>
                          <span className="wb-tag">{backendShort(inspector.member.backend)}</span>
                          {inspector.running && <Loader2 size={11} className="animate-spin text-emerald-400" />}
                        </div>
                        <div className="text-[11px] text-fg-3 truncate">
                          {inspector.member.role}
                          {inspector.member.model?.id ? ` · ${inspector.member.model.id}` : ""}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          className="icon-btn"
                          title="刷新成员对话"
                          onClick={() => void refreshInspector()}
                        >
                          <RefreshCw size={12} className={inspector.loading ? "animate-spin" : ""} />
                        </button>
                        {inspector.member.sessionFile && !isSwarm && (
                          <button
                            type="button"
                            className="teams-quick-btn"
                            title="在 Fries 主对话窗口打开此成员会话"
                            onClick={() => void jumpToSession(inspector.member?.sessionFile)}
                          >
                            <ExternalLink size={11} />
                            <span>主窗口打开</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="teams-insp-msgs">
                      {inspector.loading && inspector.messages.length === 0 ? (
                        <div className="teams-empty-sm">
                          <Loader2 size={16} className="animate-spin text-blue-400 mx-auto mb-1" />
                          正在读取成员对话…
                        </div>
                      ) : inspector.messages.length === 0 ? (
                        <div className="teams-empty-sm">该成员尚未产生消息输出。</div>
                      ) : (
                        <MessageList
                          messages={inspector.messages}
                          live={inspector.running}
                          pending={inspector.running ? "成员正在执行…" : null}
                        />
                      )}
                    </div>
                    {activeTeam && (
                      <div className="teams-feed-composer">
                        <div className="flex items-end gap-1.5">
                          <textarea
                            rows={2}
                            className="teams-feed-ta"
                            value={msgText}
                            onChange={(e) => setMsgText(e.target.value)}
                            placeholder={`直接向 ${inspector.member.name} 发送引导消息…`}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                if (!msgText.trim()) return;
                                setMsgTarget(inspector.member!.name);
                                void sendTeamMessage(activeTeam.id, inspector.member!.name, msgText.trim()).then((ok) => {
                                  if (ok) setMsgText("");
                                });
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="teams-send-btn"
                            disabled={!msgText.trim() || sendingMsg}
                            onClick={async () => {
                              if (!msgText.trim() || !inspector.member) return;
                              setSendingMsg(true);
                              try {
                                const ok = await sendTeamMessage(activeTeam.id, inspector.member.name, msgText.trim());
                                if (ok) setMsgText("");
                              } finally {
                                setSendingMsg(false);
                              }
                            }}
                          >
                            {sendingMsg ? <Loader2 size={14} className="animate-spin" /> : <ArrowUp size={15} />}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </aside>
        </div>

        {createOpen && <CreateTeamModal onClose={() => setCreateOpen(false)} />}
        {mergeCtx && (
          <WorktreeMergeModal
            repoCwd={mergeCtx.repoCwd}
            worktree={mergeCtx.worktree}
            mainBranch={mergeCtx.mainBranch}
            onClose={() => setMergeCtx(null)}
            onDone={() => void refreshActiveTeam()}
          />
        )}
      </div>
    </div>
  );
}

interface EdgePath {
  id: string;
  d: string;
  tx: number;
  ty: number;
  cls: string;
}

function TeamTopologyCanvas({
  team,
  selectedMemberId,
  agyModels,
  piModels,
  onSelectMember,
  onOpenSession,
  onLaunchMember,
  onUpdateMember,
  onMergeMemberWorktree,
}: {
  team: TeamSnapshot;
  selectedMemberId: string | null;
  agyModels: ModelInfo[];
  piModels: ModelInfo[];
  onSelectMember: (m: TeamMember) => void;
  onOpenSession: (sessionFile?: string | null) => void;
  onLaunchMember: (m: TeamMember) => void;
  onUpdateMember: (
    memberId: string,
    patch: { backend?: string; model?: { provider: string; id: string } | undefined; workspaceMode?: "worktree" | "inherit" },
  ) => void;
  onMergeMemberWorktree: (m: TeamMember) => void;
}) {
  const isSwarm = team.source === "agy-swarm";

  // AGY /swarm 模式下把 coordinator 融合进顶部主节点，避免下方网格重复出现 coordinator 卡片
  const coordinatorMember = useMemo(
    () => (isSwarm ? team.members.find((m) => m.name === "coordinator" || m.role === "coordinator") ?? null : null),
    [isSwarm, team.members],
  );
  const childMembers = useMemo(
    () => (coordinatorMember ? team.members.filter((m) => m.id !== coordinatorMember.id) : team.members),
    [coordinatorMember, team.members],
  );

  const topoRef = useRef<HTMLDivElement>(null);
  const leadRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [svgSize, setSvgSize] = useState({ w: 0, h: 0 });
  const [edges, setEdges] = useState<EdgePath[]>([]);

  const computeEdges = useCallback(() => {
    const root = topoRef.current;
    const lead = leadRef.current;
    if (!root || !lead) return;
    const rRect = root.getBoundingClientRect();
    const lRect = lead.getBoundingClientRect();
    if (rRect.width <= 0 || rRect.height <= 0) return;

    const sx = lRect.left - rRect.left + lRect.width / 2;
    const sy = lRect.bottom - rRect.top;

    // 收集所有子卡片相对于 topo 容器的顶部中点坐标
    const cards: Array<{ m: TeamMember; cx: number; top: number; bottom: number; left: number; right: number }> = [];
    for (const m of childMembers) {
      const el = cardRefs.current.get(m.id);
      if (!el) continue;
      const c = el.getBoundingClientRect();
      cards.push({
        m,
        cx: c.left - rRect.left + c.width / 2,
        top: c.top - rRect.top,
        bottom: c.bottom - rRect.top,
        left: c.left - rRect.left,
        right: c.right - rRect.left,
      });
    }
    if (cards.length === 0) {
      setSvgSize({ w: rRect.width, h: rRect.height });
      setEdges([]);
      return;
    }

    const firstRowTop = Math.min(...cards.map((c) => c.top));
    const nextEdges: EdgePath[] = cards.map((card) => {
      const active = card.m.status === "running" || card.m.status === "starting";
      const done = card.m.status === "completed";
      const cls = active ? "active" : done ? "done" : card.m.status === "failed" ? "err" : "";
      const tx = card.cx;
      const ty = card.top;

      // 第 1 行卡片：从主节点底部平滑贝塞尔直接连到各自卡片顶部中点
      if (Math.abs(ty - firstRowTop) < 24) {
        const midY = sy + (ty - sy) * 0.52;
        return {
          id: card.m.id,
          d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${sx.toFixed(1)} ${midY.toFixed(1)}, ${tx.toFixed(1)} ${midY.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`,
          tx,
          ty,
          cls,
        };
      }

      // 第 2+ 行卡片：沿拓扑区外侧走廊平滑绕开第 1 行卡片，再拐入该行上方间隙精准连到卡片顶部中点
      const goLeft = tx <= sx;
      const railX = goLeft ? 6 : rRect.width - 6;
      const topLaneY = sy + Math.min(18, Math.max(10, (firstRowTop - sy) * 0.35));
      const rowLaneY = ty - 12;
      const r = 10;
      const dir1 = railX < sx ? -1 : 1;
      const dir2 = tx > railX ? 1 : -1;
      const d = [
        `M ${sx.toFixed(1)} ${sy.toFixed(1)}`,
        `L ${sx.toFixed(1)} ${(topLaneY - r).toFixed(1)}`,
        `Q ${sx.toFixed(1)} ${topLaneY.toFixed(1)} ${(sx + dir1 * r).toFixed(1)} ${topLaneY.toFixed(1)}`,
        `L ${(railX - dir1 * r).toFixed(1)} ${topLaneY.toFixed(1)}`,
        `Q ${railX.toFixed(1)} ${topLaneY.toFixed(1)} ${railX.toFixed(1)} ${(topLaneY + r).toFixed(1)}`,
        `L ${railX.toFixed(1)} ${(rowLaneY - r).toFixed(1)}`,
        `Q ${railX.toFixed(1)} ${rowLaneY.toFixed(1)} ${(railX + dir2 * r).toFixed(1)} ${rowLaneY.toFixed(1)}`,
        `L ${(tx - dir2 * r).toFixed(1)} ${rowLaneY.toFixed(1)}`,
        `Q ${tx.toFixed(1)} ${rowLaneY.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)}`,
      ].join(" ");
      return { id: card.m.id, d, tx, ty, cls };
    });

    setSvgSize({ w: rRect.width, h: rRect.height });
    setEdges(nextEdges);
  }, [childMembers]);

  useLayoutEffect(() => {
    computeEdges();
    const root = topoRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => computeEdges());
    ro.observe(root);
    for (const el of cardRefs.current.values()) ro.observe(el);
    return () => ro.disconnect();
  }, [computeEdges, team.members, selectedMemberId]);

  const coordSt = coordinatorMember ? memberStatusMeta(coordinatorMember.status) : null;
  const coordSelected =
    !!coordinatorMember && (selectedMemberId === coordinatorMember.id || selectedMemberId === coordinatorMember.name);

  return (
    <div ref={topoRef} className="teams-topo">
      {/* 像素级精确覆盖底层 SVG 连线 */}
      {svgSize.w > 0 && svgSize.h > 0 && edges.length > 0 && (
        <svg
          className="teams-topo-overlay"
          width={svgSize.w}
          height={svgSize.h}
          viewBox={`0 0 ${svgSize.w} ${svgSize.h}`}
          aria-hidden
        >
          {edges.map((e) => (
            <g key={e.id}>
              <path d={e.d} className={"teams-topo-edge " + e.cls} />
              <circle cx={e.tx} cy={e.ty} r={3} className={"teams-topo-dot " + e.cls} />
            </g>
          ))}
        </svg>
      )}

      {/* 顶部主节点（AGY /swarm 融合 coordinator，点击可直接检视） */}
      <div
        ref={leadRef}
        className={
          "teams-lead-node" +
          (coordinatorMember ? " clickable" : "") +
          (coordSelected ? " selected" : "")
        }
        onClick={() => coordinatorMember && onSelectMember(coordinatorMember)}
      >
        <div className="teams-lead-badge">
          <Bot size={14} />
          <span>{isSwarm ? "AGY Coordinator" : "Fries 协调器"}</span>
          {coordSt && (
            <span className={"team-st-pill " + coordSt.cls}>
              {coordSt.icon}
              <span>{coordSt.label}</span>
            </span>
          )}
        </div>
        <div className="text-[11px] text-fg-3 mt-1 truncate max-w-md">
          {coordinatorMember?.model?.id
            ? `${coordinatorMember.model.provider}/${coordinatorMember.model.id} · 点击检视协调器对话`
            : team.runningCount > 0
              ? `${team.runningCount} 名成员正在并行协作`
              : "点击下方任意成员检视对话或内联切换模型"}
        </div>
      </div>

      {/* 成员节点网格 */}
      <div className="teams-members-grid">
        {childMembers.map((m) => {
          const st = memberStatusMeta(m.status);
          const selected = selectedMemberId === m.id || selectedMemberId === m.name;
          const canEditModel = !isSwarm && m.status !== "running" && m.status !== "starting";
          const modelList = m.backend === "pi" ? piModels : agyModels;
          const curModelKey = m.model?.id ? `${m.model.provider}|${m.model.id}` : "";
          const hasCurInList =
            !curModelKey || modelList.some((mo) => `${mo.provider}|${mo.id}` === curModelKey);

          return (
            <div
              key={m.id}
              ref={(el) => {
                if (el) cardRefs.current.set(m.id, el);
                else cardRefs.current.delete(m.id);
              }}
              className={"teams-member-card " + st.cls + (selected ? " selected" : "")}
              onClick={() => onSelectMember(m)}
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className={"teams-avatar " + (m.backend === "pi" ? "pi" : "agy")}>
                    {backendShort(m.backend)}
                  </span>
                  <div className="min-w-0">
                    <div className="font-medium text-[12.5px] text-fg truncate">{m.name}</div>
                    <div className="text-[10.5px] text-fg-3 truncate">{m.role}</div>
                  </div>
                </div>
                <span className={"team-st-pill " + st.cls}>
                  {st.icon}
                  <span>{st.label}</span>
                </span>
              </div>

              {/* 内联后端 + 模型选择器（Fries 团队非运行态可直接改模型） */}
              <div className="teams-member-model" onClick={(e) => e.stopPropagation()}>
                {canEditModel ? (
                  <div className="teams-inline-model-bar">
                    <select
                      className="teams-inline-backend"
                      value={m.backend}
                      title="切换该成员后端（AGY / Pi）"
                      onChange={(e) => onUpdateMember(m.id, { backend: e.target.value, model: undefined })}
                    >
                      <option value="acp:agy">AGY</option>
                      <option value="pi">Pi</option>
                    </select>
                    <select
                      className="teams-inline-model"
                      value={curModelKey}
                      title="切换该成员使用的模型"
                      onChange={(e) => {
                        const v = e.target.value;
                        if (!v) {
                          onUpdateMember(m.id, { model: undefined });
                        } else {
                          const [provider, id] = v.split("|");
                          if (provider && id) onUpdateMember(m.id, { model: { provider, id } });
                        }
                      }}
                    >
                      <option value="">{m.backend === "pi" ? "Pi 默认可用模型" : "AGY 默认模型"}</option>
                      {!hasCurInList && m.model?.id && (
                        <option value={curModelKey}>
                          {m.model.provider}/{m.model.id}（当前/未启用）
                        </option>
                      )}
                      {modelList.map((mo) => (
                        <option key={`${mo.provider}|${mo.id}`} value={`${mo.provider}|${mo.id}`}>
                          {m.backend === "pi" ? `${mo.provider}/${mo.id}` : mo.name || mo.id}
                        </option>
                      ))}
                    </select>
                    {!m.cwd && (
                      <button
                        type="button"
                        className={"wt-mode-pill" + (m.workspaceMode === "worktree" ? " on" : "")}
                        title={
                          m.workspaceMode === "worktree"
                            ? "已启用独立 Git Worktree 隔离（点击切回共享主目录）"
                            : "点击为该成员启用独立 Git Worktree 隔离"
                        }
                        onClick={() =>
                          onUpdateMember(m.id, {
                            workspaceMode: m.workspaceMode === "worktree" ? "inherit" : "worktree",
                          })
                        }
                      >
                        <GitBranchPlus size={10} />
                        <span>{m.workspaceMode === "worktree" ? "隔离WT" : "共享"}</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    <span className="truncate font-mono">
                      {m.model?.id
                        ? `${m.model.provider}/${m.model.id}`
                        : m.backend === "pi"
                          ? "Pi 默认模型"
                          : "AGY 默认模型"}
                    </span>
                    {m.workspaceMode && !m.worktreeBranch && <span className="wb-tag">{m.workspaceMode}</span>}
                  </>
                )}
              </div>

              {m.worktreeBranch && (
                <div className="teams-wt-chip" title={m.cwd ? displayCwd(m.cwd) : m.worktreeBranch}>
                  <GitBranch size={11} className="shrink-0 text-emerald-400" />
                  <span className="truncate font-mono">{m.worktreeBranch}</span>
                </div>
              )}

              {m.error && (
                <div className="teams-member-err-box" title={m.error}>
                  <AlertTriangle size={12} className="shrink-0 mt-0.5" />
                  <span className="line-clamp-3">{m.error}</span>
                </div>
              )}

              {!m.error && (m.lastSummary || m.prompt) && (
                <div className="teams-member-snippet">{m.lastSummary || m.prompt}</div>
              )}

              <div className="teams-member-acts" onClick={(e) => e.stopPropagation()}>
                <button type="button" className="teams-mini-btn" onClick={() => onSelectMember(m)}>
                  <Eye size={11} />
                  检视
                </button>
                {!isSwarm && m.status !== "running" && m.status !== "starting" && (
                  <button
                    type="button"
                    className={"teams-mini-btn" + (m.status === "failed" ? " retry" : "")}
                    onClick={() => onLaunchMember(m)}
                  >
                    <Play size={11} />
                    {m.status === "failed" ? "重试" : m.sessionFile ? "继续" : "启动"}
                  </button>
                )}
                {!isSwarm && m.sessionFile && (
                  <button type="button" className="teams-mini-btn" onClick={() => onOpenSession(m.sessionFile)}>
                    <ExternalLink size={11} />
                    会话
                  </button>
                )}
                {!isSwarm && m.cwd && m.worktreeBranch && (
                  <button
                    type="button"
                    className="teams-mini-btn ok"
                    title={`查看差异、合并 ${m.worktreeBranch} 回主分支或清理 Worktree`}
                    onClick={() => onMergeMemberWorktree(m)}
                  >
                    <GitMerge size={11} />
                    合并
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface DraftMember {
  id: string;
  name: string;
  role: string;
  backend: string;
  modelKey: string;
  prompt: string;
  workspaceMode: "worktree" | "inherit";
}

const PRESETS: Array<{
  id: string;
  label: string;
  desc: string;
  members: Array<{ name: string; role: string; backend: string; prompt: string }>;
}> = [
  {
    id: "fullstack",
    label: "全栈开发组 (AGY + Pi)",
    desc: "AGY 负责架构与审查，Pi 并行负责前后端编码",
    members: [
      {
        name: "architect",
        role: "架构与接口设计",
        backend: "acp:agy",
        prompt: "梳理需求与代码结构，明确接口契约与改动边界，并在团队消息中同步给前后端。",
      },
      {
        name: "backend",
        role: "后端实现",
        backend: "pi",
        prompt: "根据总体目标实现后端逻辑、数据模型与接口，确保编译与单测通过。",
      },
      {
        name: "frontend",
        role: "前端实现",
        backend: "pi",
        prompt: "根据总体目标实现前端页面、状态管理与交互样式，确保构建无报错。",
      },
    ],
  },
  {
    id: "review",
    label: "双模型代码审查 (AGY + Pi)",
    desc: "不同引擎交叉审查，降低盲区",
    members: [
      {
        name: "agy-reviewer",
        role: "架构与逻辑审查",
        backend: "acp:agy",
        prompt: "审查当前项目的近期改动，重点关注架构设计、并发边界与潜在逻辑漏洞。",
      },
      {
        name: "pi-reviewer",
        role: "性能与细节审查",
        backend: "pi",
        prompt: "审查当前项目的近期改动，重点关注错误处理、类型安全、性能与可维护性。",
      },
    ],
  },
  {
    id: "research",
    label: "并行调研组 (AGY × 2)",
    desc: "双路并行分析代码与方案设计",
    members: [
      {
        name: "researcher-1",
        role: "代码现状调研",
        backend: "acp:agy",
        prompt: "深入阅读相关模块源码，整理现有实现路径、调用链和限制点。",
      },
      {
        name: "researcher-2",
        role: "改造方案设计",
        backend: "acp:agy",
        prompt: "基于目标需求给出可落地的改造方案、文件清单与风险评估。",
      },
    ],
  },
];

function CreateTeamModal({ onClose }: { onClose: () => void }) {
  const current = useStore((s) => s.current);
  const projects = useStore((s) => s.projects);
  const createTeam = useTeamStore((s) => s.createTeam);
  const modelsByBackend = useTeamStore((s) => s.modelsByBackend);
  const loadModelsForBackend = useTeamStore((s) => s.loadModelsForBackend);
  const hiddenModels = useSettings((s) => s.settings.hiddenModels);

  const defaultCwd = current?.cwd || projects[0] || "";
  const [name, setName] = useState("新协作团队");
  const [goal, setGoal] = useState("");
  const [cwd, setCwd] = useState(defaultCwd);
  const [permissionMode, setPermissionMode] = useState<"bypass" | "auto" | "default" | "plan">("bypass");
  const [isolateWorktrees, setIsolateWorktrees] = useState(false);
  const [members, setMembers] = useState<DraftMember[]>(() =>
    PRESETS[0].members.map((m, i) => ({ ...m, id: `m-${i + 1}`, modelKey: "", workspaceMode: "inherit" })),
  );
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    void loadModelsForBackend("acp:agy", cwd);
    void loadModelsForBackend("pi", cwd);
  }, [cwd, loadModelsForBackend]);

  const applyPreset = (presetId: string) => {
    const p = PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    setName(p.label);
    setMembers(
      p.members.map((m, i) => ({
        ...m,
        id: `m-${i + 1}`,
        modelKey: "",
        workspaceMode: isolateWorktrees ? "worktree" : "inherit",
      })),
    );
  };

  const toggleAllWorktrees = (on: boolean) => {
    setIsolateWorktrees(on);
    setMembers((prev) => prev.map((m) => ({ ...m, workspaceMode: on ? "worktree" : "inherit" })));
  };

  const addMember = () => {
    const idx = members.length + 1;
    setMembers((prev) => [
      ...prev,
      {
        id: `m-${idx}`,
        name: `agent-${idx}`,
        role: "协作成员",
        backend: "acp:agy",
        modelKey: "",
        prompt: "",
        workspaceMode: isolateWorktrees ? "worktree" : "inherit",
      },
    ]);
  };

  const updateMember = (idx: number, patch: Partial<DraftMember>) => {
    setMembers((prev) => prev.map((m, i) => (i === idx ? { ...m, ...patch } : m)));
  };

  const removeMember = (idx: number) => {
    setMembers((prev) => prev.filter((_, i) => i !== idx));
  };

  const submit = async (autoLaunch: boolean) => {
    if (!name.trim() || !cwd.trim() || members.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      const payload: CreateTeamPayload = {
        name: name.trim(),
        goal: goal.trim(),
        cwd: cwd.trim(),
        leadFile: current && !current._draft ? current.file : undefined,
        permissionMode,
        autoLaunch,
        isolateWorktrees,
        members: members
          .filter((m) => m.name.trim())
          .map((m) => {
            let model: { provider: string; id: string } | undefined;
            if (m.modelKey && m.modelKey.includes("|")) {
              const [provider, id] = m.modelKey.split("|");
              if (provider && id) model = { provider, id };
            }
            return {
              id: m.id,
              name: m.name.trim(),
              role: m.role.trim() || m.name.trim(),
              backend: m.backend,
              model,
              prompt: m.prompt.trim() || goal.trim(),
              workspaceMode: m.workspaceMode,
            };
          }),
        tasks: members
          .filter((m) => m.name.trim())
          .map((m, i) => ({
            id: `t-${i + 1}`,
            subject: `${m.role.trim() || m.name.trim()}`,
            description: m.prompt.trim(),
            ownerId: m.id,
            dependencies: [],
          })),
      };
      await createTeam(payload);
    } finally {
      setSubmitting(false);
    }
  };

  const agyModels = useMemo(
    () => filterVisibleModels(modelsByBackend["acp:agy"] || [], "acp:agy", hiddenModels),
    [modelsByBackend, hiddenModels],
  );
  const piModels = useMemo(
    () => filterVisibleModels(modelsByBackend["pi"] || [], "pi", hiddenModels),
    [modelsByBackend, hiddenModels],
  );

  return (
    <div className="teams-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="teams-modal">
        <div className="teams-modal-head">
          <div className="inline-flex items-center gap-2">
            <Sparkles size={15} className="text-fuchsia-400" />
            <span className="font-semibold text-[14px]">新建多 Agent 协作团队</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="teams-modal-body">
          <div className="teams-preset-row">
            {PRESETS.map((p) => (
              <button key={p.id} type="button" className="teams-preset-chip" onClick={() => applyPreset(p.id)}>
                <div className="font-medium text-[12px] text-fg">{p.label}</div>
                <div className="text-[10.5px] text-fg-3">{p.desc}</div>
              </button>
            ))}
          </div>

          <div className="teams-form-grid-3">
            <label className="teams-field">
              <span>团队名称</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="如：支付模块重构小组" />
            </label>
            <label className="teams-field">
              <span>工作目录 (cwd)</span>
              <input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="C:\projects\..." />
            </label>
            <label className="teams-field">
              <span>AGY 审批策略</span>
              <select
                value={permissionMode}
                onChange={(e) => setPermissionMode(e.target.value as "bypass" | "auto" | "default" | "plan")}
              >
                {PERMISSION_MODES.map((pm) => (
                  <option key={pm.id} value={pm.id}>
                    {pm.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="teams-field">
            <span>总体目标（会同步注入给所有成员作为协作背景）</span>
            <textarea
              rows={2}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="描述本次多 Agent 协作需要完成的总目标、验收标准或约束…"
            />
          </label>

          <div className="flex items-center justify-between gap-2 mt-3 mb-1.5 flex-wrap">
            <span className="text-[12px] font-medium text-fg">团队成员编排 ({members.length})</span>
            <div className="flex items-center gap-2">
              <label
                className="inline-flex items-center gap-1.5 text-[11.5px] text-fg-2 cursor-pointer select-none"
                title="启动时自动为成员创建独立 Git Worktree 分支并同步 .worktreeinclude，彻底避免并发改文件冲突"
              >
                <input
                  type="checkbox"
                  checked={isolateWorktrees}
                  onChange={(e) => toggleAllWorktrees(e.target.checked)}
                />
                <GitBranchPlus size={12} className={isolateWorktrees ? "text-emerald-400" : "text-fg-3"} />
                <span>全队 Worktree 隔离</span>
              </label>
              <button type="button" className="teams-quick-btn" onClick={addMember}>
                <Plus size={12} />
                添加成员
              </button>
            </div>
          </div>

          <div className="teams-draft-members">
            {members.map((m, idx) => {
              const modelOpts = m.backend === "pi" ? piModels : agyModels;
              return (
                <div key={m.id} className="teams-draft-card">
                  <div className="teams-draft-row">
                    <input
                      className="w-28"
                      value={m.name}
                      onChange={(e) => updateMember(idx, { name: e.target.value })}
                      placeholder="成员名"
                    />
                    <input
                      className="flex-1"
                      value={m.role}
                      onChange={(e) => updateMember(idx, { role: e.target.value })}
                      placeholder="职责分工"
                    />
                    <select
                      className="w-24"
                      value={m.backend}
                      onChange={(e) => updateMember(idx, { backend: e.target.value, modelKey: "" })}
                    >
                      <option value="acp:agy">AGY</option>
                      <option value="pi">Pi</option>
                    </select>
                    <select
                      className="w-52"
                      value={m.modelKey}
                      onChange={(e) => updateMember(idx, { modelKey: e.target.value })}
                    >
                      <option value="">{m.backend === "pi" ? "Pi 默认可用模型" : "AGY 默认模型"}</option>
                      {modelOpts.map((mo) => (
                        <option key={`${mo.provider}|${mo.id}`} value={`${mo.provider}|${mo.id}`}>
                          {m.backend === "pi" ? `${mo.provider}/${mo.id}` : mo.name || mo.id}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className={"wt-mode-pill" + (m.workspaceMode === "worktree" ? " on" : "")}
                      title={
                        m.workspaceMode === "worktree"
                          ? "该成员将在独立 Git Worktree 中运行（点击切换为共享主目录）"
                          : "点击为该成员启用独立 Git Worktree 隔离"
                      }
                      onClick={() =>
                        updateMember(idx, {
                          workspaceMode: m.workspaceMode === "worktree" ? "inherit" : "worktree",
                        })
                      }
                    >
                      <GitBranchPlus size={11} />
                      <span>{m.workspaceMode === "worktree" ? "隔离WT" : "共享"}</span>
                    </button>
                    <button
                      type="button"
                      className="icon-btn text-rose-400"
                      disabled={members.length <= 1}
                      onClick={() => removeMember(idx)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    className="teams-draft-prompt"
                    value={m.prompt}
                    onChange={(e) => updateMember(idx, { prompt: e.target.value })}
                    placeholder="分配给该成员的具体任务指令…"
                  />
                </div>
              );
            })}
          </div>
        </div>

        <div className="teams-modal-foot">
          <button type="button" className="teams-quick-btn" onClick={onClose}>
            取消
          </button>
          <div className="flex-1" />
          <button
            type="button"
            className="teams-quick-btn"
            disabled={submitting || !name.trim() || !cwd.trim()}
            onClick={() => void submit(false)}
          >
            <Check size={13} />
            创建计划（先审阅）
          </button>
          <button
            type="button"
            className="teams-quick-btn primary"
            disabled={submitting || !name.trim() || !cwd.trim()}
            onClick={() => void submit(true)}
          >
            {submitting ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
            创建并立即启动
          </button>
        </div>
      </div>
    </div>
  );
}
