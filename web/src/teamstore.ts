import { create } from "zustand";
import { api } from "./api";
import { dispatchAttentionNotify } from "./lib/notify";
import { useStore } from "./store";
import type { ModelInfo, PiMessage, SessionStats, TeamMember, TeamModelRef, TeamSnapshot, TeamSummary } from "./types";

export interface CreateTeamPayload {
  name: string;
  goal: string;
  cwd: string;
  leadFile?: string;
  permissionMode?: "bypass" | "auto" | "default" | "plan" | string;
  autoLaunch: boolean;
  isolateWorktrees?: boolean;
  members: Array<{
    id?: string;
    name: string;
    role: string;
    backend: string;
    model?: TeamModelRef;
    prompt: string;
    workspaceMode?: "worktree" | "inherit";
  }>;
  tasks: Array<{
    id?: string;
    subject: string;
    description?: string;
    ownerId?: string;
    dependencies: string[];
  }>;
}

interface MemberTranscriptState {
  memberId: string;
  member?: TeamMember;
  messages: PiMessage[];
  stats?: SessionStats | null;
  running: boolean;
  loading: boolean;
}

interface TeamState {
  workbenchOpen: boolean;
  createOpen: boolean;
  teams: TeamSummary[];
  loadingList: boolean;
  activeTeamId: string | null;
  activeTeam: TeamSnapshot | null;
  loadingDetail: boolean;
  selectedMemberId: string | null;
  inspector: MemberTranscriptState | null;
  /** 按后端缓存模型列表，供新建/编辑团队时为每个成员挑模型 */
  modelsByBackend: Record<string, ModelInfo[]>;

  setWorkbenchOpen: (open: boolean, teamId?: string) => void;
  setCreateOpen: (open: boolean) => void;
  loadTeams: () => Promise<void>;
  selectTeam: (teamId: string) => Promise<void>;
  refreshActiveTeam: () => Promise<void>;
  selectMember: (memberId: string | null) => Promise<void>;
  refreshInspector: () => Promise<void>;
  loadModelsForBackend: (backend: string, cwd: string) => Promise<ModelInfo[]>;

  createTeam: (payload: CreateTeamPayload) => Promise<TeamSnapshot | null>;
  updateTeam: (teamId: string, patch: Partial<CreateTeamPayload>) => Promise<boolean>;
  launchTeam: (teamId: string, memberId?: string) => Promise<boolean>;
  pauseTeam: (teamId: string) => Promise<boolean>;
  resumeTeam: (teamId: string, memberId?: string, prompt?: string) => Promise<boolean>;
  sendTeamMessage: (teamId: string, to: string, text: string) => Promise<boolean>;
  upsertTask: (
    teamId: string,
    payload: { id?: string; subject?: string; description?: string; ownerId?: string; status?: string; result?: string },
  ) => Promise<boolean>;
  deleteTeam: (teamId: string) => Promise<boolean>;
  handleWsEvent: (ev: Record<string, unknown>) => void;
}

let wsRefreshTimer: ReturnType<typeof setTimeout> | null = null;

export const useTeamStore = create<TeamState>((set, get) => ({
  workbenchOpen: false,
  createOpen: false,
  teams: [],
  loadingList: false,
  activeTeamId: null,
  activeTeam: null,
  loadingDetail: false,
  selectedMemberId: null,
  inspector: null,
  modelsByBackend: {},

  setWorkbenchOpen(open, teamId) {
    set({ workbenchOpen: open });
    if (open) {
      void get().loadTeams();
      if (teamId) {
        void get().selectTeam(teamId);
      } else if (!get().activeTeamId) {
        const first = get().teams[0]?.id;
        if (first) void get().selectTeam(first);
      } else {
        void get().refreshActiveTeam();
      }
    }
  },

  setCreateOpen(open) {
    set({ createOpen: open });
  },

  async loadTeams() {
    set({ loadingList: true });
    try {
      const prevMap = new Map(get().teams.map((t) => [t.id, t]));
      const hadLoaded = get().teams.length > 0;
      const res = await api<{ teams?: TeamSummary[] }>("/teams");
      const list = res.teams || [];
      if (hadLoaded) {
        for (const t of list) {
          const prev = prevMap.get(t.id);
          if (!prev) {
            if (t.state === "review_pending") {
              dispatchAttentionNotify({
                kind: "team",
                title: `团队计划待审阅 · ${t.name}`,
                body: `${t.memberCount} 名成员等待你批准启动`,
                tag: `team-review-${t.id}`,
                onClick: () => get().setWorkbenchOpen(true, t.id),
              });
            }
          } else if (prev.state !== t.state) {
            if (t.state === "completed") {
              dispatchAttentionNotify({
                kind: "team",
                title: `协作团队已完成 · ${t.name}`,
                body: `全部成员已收尾（${t.taskDone}/${t.taskTotal || t.memberCount}）`,
                tag: `team-done-${t.id}`,
                onClick: () => get().setWorkbenchOpen(true, t.id),
              });
            } else if (t.state === "failed") {
              dispatchAttentionNotify({
                kind: "approval",
                title: `团队成员运行异常 · ${t.name}`,
                body: "请打开协作工作台检查报错并重试",
                tag: `team-err-${t.id}`,
                onClick: () => get().setWorkbenchOpen(true, t.id),
              });
            }
          }
        }
      }
      set({ teams: list });
      const curId = get().activeTeamId;
      if (curId && !list.some((t) => t.id === curId)) {
        const nextId = list[0]?.id || null;
        set({ activeTeamId: nextId, activeTeam: null, selectedMemberId: null, inspector: null });
        if (nextId) void get().selectTeam(nextId);
      } else if (!curId && list.length > 0 && get().workbenchOpen) {
        void get().selectTeam(list[0].id);
      }
    } catch {
      /* ignore */
    } finally {
      set({ loadingList: false });
    }
  },

  async selectTeam(teamId) {
    const changed = get().activeTeamId !== teamId;
    set({
      activeTeamId: teamId,
      loadingDetail: changed,
      ...(changed ? { selectedMemberId: null, inspector: null } : {}),
    });
    try {
      const res = await api<{ team?: TeamSnapshot }>(`/teams/${encodeURIComponent(teamId)}`);
      if (get().activeTeamId === teamId && res.team) {
        set({ activeTeam: res.team });
      }
    } catch (e) {
      useStore.getState().toast("加载团队详情失败：" + (e as Error).message, "error");
    } finally {
      if (get().activeTeamId === teamId) set({ loadingDetail: false });
    }
  },

  async refreshActiveTeam() {
    const id = get().activeTeamId;
    if (!id) return;
    try {
      const res = await api<{ team?: TeamSnapshot }>(`/teams/${encodeURIComponent(id)}`);
      if (get().activeTeamId === id && res.team) {
        set({ activeTeam: res.team });
      }
    } catch {
      /* ignore */
    }
  },

  async selectMember(memberId) {
    set({ selectedMemberId: memberId });
    if (!memberId) {
      set({ inspector: null });
      return;
    }
    const tid = get().activeTeamId;
    if (!tid) return;
    set({
      inspector: {
        memberId,
        member: get().activeTeam?.members.find((m) => m.id === memberId || m.name === memberId),
        messages: [],
        running: false,
        loading: true,
      },
    });
    await get().refreshInspector();
  },

  async refreshInspector() {
    const tid = get().activeTeamId;
    const mid = get().selectedMemberId;
    if (!tid || !mid) return;
    try {
      const res = await api<{
        member?: TeamMember;
        messages?: PiMessage[];
        stats?: SessionStats | null;
        running?: boolean;
      }>(`/teams/${encodeURIComponent(tid)}/member/${encodeURIComponent(mid)}/transcript`);
      if (get().activeTeamId === tid && get().selectedMemberId === mid) {
        set({
          inspector: {
            memberId: mid,
            member: res.member,
            messages: res.messages || [],
            stats: res.stats || null,
            running: !!res.running,
            loading: false,
          },
        });
      }
    } catch {
      if (get().selectedMemberId === mid && get().inspector) {
        set({ inspector: { ...get().inspector!, loading: false } });
      }
    }
  },

  async loadModelsForBackend(backend, cwd) {
    const cached = get().modelsByBackend[backend];
    if (cached && cached.length > 0) return cached;
    try {
      const res = await api<{ models?: ModelInfo[] }>(
        `/models?cwd=${encodeURIComponent(cwd || "")}&backend=${encodeURIComponent(backend)}`,
      );
      const list = res.models || [];
      set({ modelsByBackend: { ...get().modelsByBackend, [backend]: list } });
      return list;
    } catch {
      return [];
    }
  },

  async createTeam(payload) {
    try {
      const res = await api<{ ok?: boolean; team?: TeamSnapshot }>("/teams", payload);
      const team = res.team || null;
      await get().loadTeams();
      if (team) {
        set({ activeTeamId: team.id, activeTeam: team, createOpen: false, workbenchOpen: true });
        useStore.getState().toast(
          payload.autoLaunch ? `已创建并启动团队「${team.name}」` : `已创建团队计划「${team.name}」，审核后可一键启动`,
        );
      }
      return team;
    } catch (e) {
      useStore.getState().toast("创建团队失败：" + (e as Error).message, "error");
      return null;
    }
  },

  async updateTeam(teamId, patch) {
    try {
      const res = await api<{ ok?: boolean; team?: TeamSnapshot }>(`/teams/${encodeURIComponent(teamId)}/update`, patch);
      if (res.team && get().activeTeamId === teamId) set({ activeTeam: res.team });
      void get().loadTeams();
      return true;
    } catch (e) {
      useStore.getState().toast("更新团队配置失败：" + (e as Error).message, "error");
      return false;
    }
  },

  async launchTeam(teamId, memberId) {
    try {
      const res = await api<{ ok?: boolean; team?: TeamSnapshot }>(
        `/teams/${encodeURIComponent(teamId)}/launch`,
        memberId ? { memberId } : {},
      );
      if (res.team && get().activeTeamId === teamId) set({ activeTeam: res.team });
      void get().loadTeams();
      useStore.getState().toast(memberId ? "已启动该成员" : "团队已启动，成员正在并行协作");
      return true;
    } catch (e) {
      useStore.getState().toast("启动失败：" + (e as Error).message, "error");
      return false;
    }
  },

  async pauseTeam(teamId) {
    try {
      const res = await api<{ ok?: boolean; team?: TeamSnapshot }>(`/teams/${encodeURIComponent(teamId)}/pause`, {});
      if (res.team && get().activeTeamId === teamId) set({ activeTeam: res.team });
      void get().loadTeams();
      useStore.getState().toast("已暂停团队运行");
      return true;
    } catch (e) {
      useStore.getState().toast("暂停失败：" + (e as Error).message, "error");
      return false;
    }
  },

  async resumeTeam(teamId, memberId, prompt) {
    try {
      const res = await api<{ ok?: boolean; team?: TeamSnapshot }>(`/teams/${encodeURIComponent(teamId)}/resume`, {
        memberId,
        prompt,
      });
      if (res.team && get().activeTeamId === teamId) set({ activeTeam: res.team });
      void get().loadTeams();
      useStore.getState().toast("已恢复团队运行");
      return true;
    } catch (e) {
      useStore.getState().toast("恢复失败：" + (e as Error).message, "error");
      return false;
    }
  },

  async sendTeamMessage(teamId, to, text) {
    try {
      await api(`/teams/${encodeURIComponent(teamId)}/message`, { to, text, from: "user" });
      await get().refreshActiveTeam();
      if (get().selectedMemberId) void get().refreshInspector();
      return true;
    } catch (e) {
      useStore.getState().toast("发送团队消息失败：" + (e as Error).message, "error");
      return false;
    }
  },

  async upsertTask(teamId, payload) {
    try {
      const res = await api<{ ok?: boolean; team?: TeamSnapshot }>(`/teams/${encodeURIComponent(teamId)}/tasks`, payload);
      if (res.team && get().activeTeamId === teamId) set({ activeTeam: res.team });
      void get().loadTeams();
      return true;
    } catch (e) {
      useStore.getState().toast("更新任务失败：" + (e as Error).message, "error");
      return false;
    }
  },

  async deleteTeam(teamId) {
    try {
      await api(`/teams/${encodeURIComponent(teamId)}/delete`, {});
      if (get().activeTeamId === teamId) {
        set({ activeTeamId: null, activeTeam: null, selectedMemberId: null, inspector: null });
      }
      await get().loadTeams();
      useStore.getState().toast("已删除团队");
      return true;
    } catch (e) {
      useStore.getState().toast("删除团队失败：" + (e as Error).message, "error");
      return false;
    }
  },

  handleWsEvent(ev) {
    const t = String(ev.type || "");
    const relevant =
      t === "team_update" ||
      t === "agent_start" ||
      t === "agent_end" ||
      t === "agent_settled" ||
      t === "tool_execution_start" ||
      t === "tool_execution_end";
    if (!relevant) return;

    // 防抖刷新团队列表、当前画布快照和正在检视的成员对话
    if (wsRefreshTimer) return;
    wsRefreshTimer = setTimeout(() => {
      wsRefreshTimer = null;
      const st = get();
      if (t === "team_update" || st.workbenchOpen || useStore.getState().infoTab === "teams") {
        void st.loadTeams();
        if (st.activeTeamId) void st.refreshActiveTeam();
        if (st.selectedMemberId) void st.refreshInspector();
      }
    }, 350);
  },
}));
