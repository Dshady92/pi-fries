import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowDown,
  ChevronRight,
  ArrowUp,
  MessageSquare,
  FileDiff,
  Folder,
  FolderPlus,
  Info,
  Loader2,
  MessagesSquare,
  PanelLeft,
  PanelLeftClose,
  Settings,
  SquarePen,
  Users,
} from "lucide-react";
import { useStore } from "./store";
import { useSide } from "./sidestore";
import { useTeamStore } from "./teamstore";
import { useSettings } from "./settings";
import { wsUrl } from "./api";
import { displayCwd, projectName, relTime } from "./lib/format";
import { buildSubagentIndex, normSessionPath, partitionSubagents } from "./lib/subagents";
import { syncDocumentBadge } from "./lib/notify";
import { Sidebar } from "./components/Sidebar";
import { SubagentHeaderMenu, SubagentReturnBar } from "./components/SubagentMenu";
import { AddProjectModal } from "./components/AddProjectModal";
import { SettingsModal } from "./components/SettingsModal";
import { PairApprovalPopups, PairScreen } from "./components/PairScreen";
import { SideResizer } from "./components/Resizers";
import { MessageList } from "./components/Messages";
import { ChatMinimap } from "./components/ChatMinimap";
import { FriesMark, DraftSuggestions } from "./components/Welcome";
import { Composer, type ComposerHandle } from "./components/Composer";
import { PrismAuraCanvas } from "./components/PrismAuraCanvas";
import { InfoPanel } from "./components/InfoPanel";
import { FileViewer } from "./components/FileViewer";
import { SidePanel } from "./components/SidePanel";
import { TeamsWorkbench } from "./components/TeamsWorkbench";
import { Toasts, UiDialogs } from "./components/UiDialogs";

export default function App() {
  const loadAll = useStore((s) => s.loadAll);
  const refreshSessions = useStore((s) => s.refreshSessions);
  const handleEvent = useStore((s) => s.handleEvent);
  const sessions = useStore((s) => s.sessions);
  const archived = useStore((s) => s.archived);
  const archiveFiles = useStore((s) => s.archiveFiles);
  const toast = useStore((s) => s.toast);
  const openSession = useStore((s) => s.openSession);
  const startNewSession = useStore((s) => s.startNewSession);
  const current = useStore((s) => s.current);
  const messages = useStore((s) => s.messages);
  const total = useStore((s) => s.total);
  const historyStart = useStore((s) => s.historyStart);
  const loadingOlder = useStore((s) => s.loadingOlder);
  const loadOlder = useStore((s) => s.loadOlder);
  const opening = useStore((s) => s.opening);
  const error = useStore((s) => s.error);
  const running = useStore((s) => s.running);
  const uiReqs = useStore((s) => s.uiReqs);
  const pairReqs = useStore((s) => s.pairReqs);
  const done = useStore((s) => s.done);
  const dismissDone = useStore((s) => s.dismissDone);
  const pending = useStore((s) => s.pending);
  const liveTools = useStore((s) => s.liveTools);
  const infoOpen = useStore((s) => s.infoOpen);
  const infoTab = useStore((s) => s.infoTab);
  const setInfoOpen = useStore((s) => s.setInfoOpen);
  const openInfoTab = useStore((s) => s.openInfoTab);
  const traces = useStore((s) => s.traces);
  const hasRunningTrace = useMemo(() => traces.some((t) => t.status === "running"), [traces]);
  const teams = useTeamStore((s) => s.teams);
  const teamWorkbenchOpen = useTeamStore((s) => s.workbenchOpen);
  const setTeamWorkbenchOpen = useTeamStore((s) => s.setWorkbenchOpen);
  const loadTeams = useTeamStore((s) => s.loadTeams);
  const runningTeamCount = useMemo(
    () => teams.filter((t) => t.runningCount > 0 || t.state === "review_pending").length,
    [teams],
  );
  const needPair = useStore((s) => s.needPair);
  const authVersion = useStore((s) => s.authVersion);
  const sideOpen = useSide((s) => s.open);
  const setSideOpen = useSide((s) => s.setOpen);
  const showMinimap = useSettings((s) => s.settings.showMinimap);
  const setSettingsOpen = useSettings((s) => s.setOpen);
  const composer = useRef<ComposerHandle>(null);
  const projects = useStore((s) => s.projects);
  const scroller = useRef<HTMLDivElement>(null);
  // 用户往上翻时不要强行拉回底部
  const stick = useRef(true);
  const [away, setAway] = useState(false);
  const [addProjOpen, setAddProjOpen] = useState(false);
  // 响应式侧栏：手机端（≤860px）默认隐藏为抽屉，桌面端默认展开并记忆折叠状态
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 860px)").matches : false
  );
  const [desktopSideOpen, setDesktopSideOpen] = useState(() => localStorage.getItem("pd-sidebar-open") !== "0");
  const [mobileSideOpen, setMobileSideOpen] = useState(false);
  const sidebarOpen = isMobile ? mobileSideOpen : desktopSideOpen;
  const swipeRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 860px)");
    const sync = () => {
      setIsMobile(mq.matches);
      if (!mq.matches) setMobileSideOpen(false);
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const toggleSidebar = useCallback(() => {
    if (isMobile) {
      setMobileSideOpen((v) => !v);
    } else {
      setDesktopSideOpen((v) => {
        const next = !v;
        localStorage.setItem("pd-sidebar-open", next ? "1" : "0");
        return next;
      });
    }
  }, [isMobile]);

  // 向上加载更早消息前记下滚动高度，DOM 提交后精确补回 scrollTop，做到零抖动
  const anchorRef = useRef<{ height: number; top: number; prevStart: number } | null>(null);
  const autoCooldownRef = useRef(0);

  const triggerLoadOlder = useCallback(
    async (limit = 80) => {
      const el = scroller.current;
      if (!el || loadingOlder || historyStart <= 0) return;
      anchorRef.current = { height: el.scrollHeight, top: el.scrollTop, prevStart: historyStart };
      const added = await loadOlder(limit);
      if (!added) anchorRef.current = null;
    },
    [loadingOlder, historyStart, loadOlder]
  );

  const subagentIndex = useMemo(() => buildSubagentIndex(sessions), [sessions]);
  const [subagentClock, setSubagentClock] = useState(() => Date.now());

  const { mainSessionForCurrent, currentSubagents, viewingParentSession } = useMemo(() => {
    if (!current || current._draft || !current.file) {
      return { mainSessionForCurrent: null, currentSubagents: [], viewingParentSession: null };
    }
    const curKey = normSessionPath(current.file);
    const parent = subagentIndex.parentOf.get(curKey) || null;
    if (parent) {
      const kids = subagentIndex.childrenByParent.get(normSessionPath(parent.file)) || [];
      return { mainSessionForCurrent: parent, currentSubagents: kids, viewingParentSession: parent };
    }
    const kids = subagentIndex.childrenByParent.get(curKey) || [];
    return { mainSessionForCurrent: current, currentSubagents: kids, viewingParentSession: null };
  }, [current, subagentIndex]);

  const {
    visible: visibleSubagents,
    autoHidden: autoHiddenSubagents,
    clearable: clearableSubagents,
  } = useMemo(
    () => partitionSubagents(currentSubagents, archived, current?.file || "", subagentClock),
    [currentSubagents, archived, current?.file, subagentClock],
  );

  useEffect(() => {
    if (visibleSubagents.every((s) => s.running)) return;
    const timer = window.setInterval(() => setSubagentClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [visibleSubagents]);

  const handleClearFinishedSubagents = useCallback(async () => {
    if (clearableSubagents.length === 0) return;
    const files = clearableSubagents.map((s) => s.file);
    const curKey = normSessionPath(current?.file);
    const clearingCurrent = Boolean(viewingParentSession && clearableSubagents.some((s) => normSessionPath(s.file) === curKey));
    const ok = await archiveFiles(files, true);
    if (!ok) return;
    toast(`已清空 ${files.length} 个已结束的子代理`);
    if (clearingCurrent && viewingParentSession) {
      openSession(viewingParentSession);
    }
  }, [clearableSubagents, current?.file, viewingParentSession, archiveFiles, toast, openSession]);

  const recentSessions = useMemo(() => {
    return sessions
      .filter((s) => !archived.has(s.file.toLowerCase()) && !subagentIndex.subagentFiles.has(normSessionPath(s.file)))
      .slice()
      .sort((a, b) => b.mtime_ms - a.mtime_ms)
      .slice(0, 4);
  }, [sessions, archived, subagentIndex]);

  const launchCwd = recentSessions[0]?.cwd || projects[0];
  const attentionCount = useMemo(() => {
    const pendingTeams = teams.filter((t) => t.state === "review_pending" || t.state === "failed").length;
    let unseenDone = 0;
    const sessSet = new Set(
      sessions
        .filter((s) => !subagentIndex.subagentFiles.has(normSessionPath(s.file)))
        .map((s) => s.file.toLowerCase()),
    );
    for (const f of done) {
      if (!archived.has(f) && sessSet.has(f)) unseenDone++;
    }
    return uiReqs.length + pairReqs.length + pendingTeams + unseenDone;
  }, [uiReqs, pairReqs, teams, done, archived, sessions, subagentIndex]);

  // 实时同步浏览器/桌面窗口标题上的未读待处理徽标，并在切回前台时自动消除当前会话的未读态
  useEffect(() => {
    const base = current?.title ? `${current.title} · Fries` : "Fries";
    syncDocumentBadge(base, attentionCount);
  }, [current?.title, attentionCount]);

  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden && current?.file && !current._draft) {
        dismissDone(current.file);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [current?.file, current?._draft, dismissDone]);

  useEffect(() => {
    loadAll();
    void loadTeams();
    const t = setInterval(refreshSessions, 20_000);
    return () => clearInterval(t);
  }, [loadAll, loadTeams, refreshSessions]);

  // 全局快捷键：Ctrl+, 设置 / Ctrl+Alt+A 外观 / Ctrl+B 切换侧栏 / Esc 收起手机端抽屉
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === ",") {
        e.preventDefault();
        setSettingsOpen(!useSettings.getState().open);
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSettingsOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebar();
      } else if (e.key === "Escape" && mobileSideOpen) {
        setMobileSideOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setSettingsOpen, toggleSidebar, mobileSideOpen]);

  // 实时事件：主会话和侧聊各自按 file 认领（未配对时不连接 WS）
  useEffect(() => {
    if (needPair) return;
    let ws: WebSocket | null = null;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      ws = new WebSocket(wsUrl());
      ws.onmessage = (e) => {
        let ev;
        try {
          ev = JSON.parse(e.data);
        } catch {
          return;
        }
        handleEvent(ev);
        useSide.getState().handleEvent(ev);
        useTeamStore.getState().handleWsEvent(ev);
      };
      ws.onclose = () => {
        if (!stopped) timer = setTimeout(connect, 2000);
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      ws?.close();
    };
  }, [handleEvent, needPair, authVersion]);

  // 切换会话时回到底部
  useLayoutEffect(() => {
    stick.current = true;
    anchorRef.current = null;
    setAway(false);
  }, [current?.file]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (anchorRef.current && historyStart < anchorRef.current.prevStart) {
      const { height, top } = anchorRef.current;
      anchorRef.current = null;
      const delta = el.scrollHeight - height;
      if (delta > 0) {
        el.scrollTop = top + delta;
        return;
      }
    }
    if (stick.current && !anchorRef.current) el.scrollTop = el.scrollHeight;
  }, [current?.file, messages, historyStart, pending, liveTools]);

  if (needPair) {
    return (
      <>
        <PairScreen />
        <Toasts />
      </>
    );
  }

  return (
    <div
      className="app-shell flex h-full"
      onTouchStart={(e) => {
        if (!isMobile || e.touches.length !== 1) return;
        const t = e.touches[0];
        swipeRef.current = { x: t.clientX, y: t.clientY };
      }}
      onTouchEnd={(e) => {
        if (!isMobile || !swipeRef.current || e.changedTouches.length !== 1) return;
        const t = e.changedTouches[0];
        const dx = t.clientX - swipeRef.current.x;
        const dy = Math.abs(t.clientY - swipeRef.current.y);
        const startX = swipeRef.current.x;
        swipeRef.current = null;
        if (dy > 60) return;
        if (!mobileSideOpen && startX < 32 && dx > 54) setMobileSideOpen(true);
        else if (mobileSideOpen && dx < -54) setMobileSideOpen(false);
      }}
    >
      {isMobile && mobileSideOpen && (
        <div
          className="drawer-backdrop"
          aria-hidden
          onClick={() => setMobileSideOpen(false)}
        />
      )}
      <Sidebar
        open={sidebarOpen}
        mobile={isMobile}
        onClose={() => (isMobile ? setMobileSideOpen(false) : setDesktopSideOpen(false))}
        onAddProject={() => setAddProjOpen(true)}
      />
      {!isMobile && sidebarOpen && <SideResizer />}
      <main className="flex-1 min-w-0 flex flex-col">
        <header className="app-header h-12 shrink-0 border-b border-line flex items-center gap-2.5 px-3 sm:px-4">
          <button
            type="button"
            className={"icon-btn sidebar-toggle-btn" + (isMobile && mobileSideOpen ? " on" : "")}
            title={sidebarOpen ? "隐藏左侧栏 (Ctrl+B)" : "展开左侧栏 (Ctrl+B)"}
            aria-label={sidebarOpen ? "隐藏左侧栏" : "展开左侧栏"}
            aria-expanded={sidebarOpen}
            onClick={toggleSidebar}
          >
            {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeft size={16} />}
          </button>
          <div className="header-brand">
            <div className="truncate font-medium text-[13.5px]">
              {current ? current.title || "(无标题)" : "Fries"}
            </div>
          </div>
          {current && (
            <div className="header-cwd-pill" title={displayCwd(current.cwd)}>
              <Folder size={11} className="shrink-0 text-blue-400/80" />
              <span className="truncate">{displayCwd(current.cwd)}</span>
            </div>
          )}
          {current && running && (
            <span className="header-live-pill">
              <span className="eq-bars" aria-hidden>
                <i />
                <i />
                <i />
              </span>
              运行中
            </span>
          )}
          {current && mainSessionForCurrent && visibleSubagents.length > 0 && (
            <SubagentHeaderMenu
              mainSession={mainSessionForCurrent}
              subagents={visibleSubagents}
              autoHiddenSubagents={autoHiddenSubagents}
              clearableCount={clearableSubagents.length}
              currentFile={current.file}
              isViewingSubagent={Boolean(viewingParentSession)}
              onOpenSession={openSession}
              onClearFinished={() => void handleClearFinishedSubagents()}
            />
          )}
          <div className="flex-1" />
          {current && (
            <div className="flex items-center gap-1">
              <button
                data-act="new"
                className="icon-btn"
                title={`在 ${projectName(current.cwd)} 新建会话`}
                onClick={() => startNewSession(current.cwd)}
              >
                <SquarePen size={14} />
              </button>
              {!current._draft && (
                <button
                  data-act="side"
                  className={"icon-btn" + (sideOpen ? " on" : "")}
                  title="并行侧聊"
                  onClick={() => {
                    const next = !sideOpen;
                    if (isMobile && next) setInfoOpen(false);
                    setSideOpen(next);
                  }}
                >
                  <MessagesSquare size={15} />
                </button>
              )}
              <button
                data-act="diff"
                className={"icon-btn" + (infoOpen && infoTab === "diff" ? " on" : "")}
                title="代码改动 Diff 审阅"
                onClick={() => {
                  if (isMobile) setSideOpen(false);
                  openInfoTab("diff");
                }}
              >
                <FileDiff size={15} />
              </button>
              <button
                data-act="activity"
                className={"icon-btn relative" + (infoOpen && infoTab === "activity" ? " on" : "")}
                title="活动与请求追踪"
                onClick={() => {
                  if (isMobile) setSideOpen(false);
                  openInfoTab("activity");
                }}
              >
                <Activity size={15} />
                {hasRunningTrace && <span className="wb-hdr-dot" />}
              </button>
              <button
                data-act="info"
                className={"icon-btn" + (infoOpen && infoTab === "info" ? " on" : "")}
                title="会话信息"
                onClick={() => {
                  if (isMobile) setSideOpen(false);
                  openInfoTab("info");
                }}
              >
                <Info size={15} />
              </button>
            </div>
          )}
          <button
            type="button"
            className={"icon-btn relative" + (teamWorkbenchOpen ? " on" : "")}
            title="多 Agent 协作工作台 (AGY + Pi)"
            onClick={() => setTeamWorkbenchOpen(!teamWorkbenchOpen)}
          >
            <Users size={15} />
            {runningTeamCount > 0 && <span className="wb-hdr-dot" />}
          </button>
          <button
            type="button"
            className="icon-btn"
            title="偏好设置 (Ctrl+,)"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings size={15} />
          </button>
        </header>
        {current && viewingParentSession && (
          <SubagentReturnBar
            parentSession={viewingParentSession}
            currentTitle={current.title}
            onBack={() => openSession(viewingParentSession)}
          />
        )}
        <div className="flex-1 min-h-0 flex">
          <div className={"chat-stage flex-1 min-w-0 flex flex-col" + (running ? " is-running" : "")}>
            <PrismAuraCanvas />
            <div className="chat-scroll-area">
              {showMinimap && current && !opening && !current._draft && (
                <ChatMinimap
                  messages={messages}
                  baseOffset={historyStart}
                  running={running}
                  scroller={scroller}
                  onJump={(isLast) => {
                    stick.current = isLast;
                    if (!isLast) setAway(true);
                  }}
                />
              )}
              <div
                ref={scroller}
                className="flex-1 min-h-0 overflow-y-auto"
                onScroll={(e) => {
                  const el = e.currentTarget;
                  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
                  stick.current = nearBottom;
                  setAway(!nearBottom && el.scrollHeight > el.clientHeight + 80);
                  if (
                    current &&
                    !opening &&
                    historyStart > 0 &&
                    !loadingOlder &&
                    el.scrollTop < 48 &&
                    el.scrollHeight > el.clientHeight + 80 &&
                    Date.now() - autoCooldownRef.current > 450
                  ) {
                    autoCooldownRef.current = Date.now();
                    triggerLoadOlder(80);
                  }
                }}
              >
              {error && (
                <div className="chat-col">
                  <div className="err-bubble">{error}</div>
                </div>
              )}
              {!current && (
                <div className="empty-hero">
                  <FriesMark />
                  <h1 className="empty-title">欢迎使用 Fries</h1>
                  <p className="empty-sub">
                    {launchCwd ? "开始新会话，或接着上次的进度继续。" : "添加项目文件夹，开始你的第一个会话。"}
                  </p>
                  <div className="hero-actions">
                    {launchCwd && (
                      <button type="button" className="primary" title={displayCwd(launchCwd)} onClick={() => startNewSession(launchCwd)}>
                        <SquarePen size={15} />
                        新建会话
                        <span className="launch-project truncate">{projectName(launchCwd)}</span>
                      </button>
                    )}
                    <button type="button" className={launchCwd ? "" : "primary"} onClick={() => setAddProjOpen(true)}>
                      <FolderPlus size={15} />添加项目
                    </button>
                    {isMobile && (
                      <button type="button" onClick={() => setMobileSideOpen(true)}>
                        <PanelLeft size={15} />会话列表
                      </button>
                    )}
                  </div>
                  {recentSessions.length > 0 && (
                    <div className="hero-recent">
                      <div className="hero-recent-label">
                        <span>最近会话</span>
                      </div>
                      <div className="hero-grid">
                        {recentSessions.map((s) => (
                          <button
                            key={s.file}
                            type="button"
                            className="hero-card"
                            onClick={() => openSession(s)}
                          >
                            <MessageSquare className="hero-chat-icon" size={18} aria-hidden />
                            <div className="hero-card-title">{s.title || "(无标题)"}</div>
                            <div className="hero-card-meta">
                              <span className="hero-card-proj">
                                <Folder size={12} className="shrink-0" />
                                <span className="truncate">{projectName(s.cwd)}</span>
                              </span>
                              <span>{relTime(s.mtime_ms)}</span>
                              {s.running && (
                                <span className="inline-flex items-center gap-1 text-emerald-400">
                                  <span className="eq-bars" aria-hidden>
                                    <i />
                                    <i />
                                    <i />
                                  </span>
                                </span>
                              )}
                              <ChevronRight size={15} className="hero-card-arrow" />
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
              {current && opening && (
                <div className="chat-col skel-stack" aria-label="加载中">
                  <div className="skel skel-u" />
                  <div className="skel skel-a" />
                  <div className="skel skel-u" />
                  <div className="skel skel-a short" />
                </div>
              )}
              {current && !opening && current._draft && messages.length === 0 && !running && (
                <div className="empty-hero">
                  <FriesMark />
                  <h1 className="empty-title">在 {projectName(current.cwd)} 开始新会话</h1>
                  <div className="header-cwd-pill max-w-[440px]" title={displayCwd(current.cwd)}>
                    <Folder size={11} className="shrink-0 text-blue-400/80" />
                    <span className="truncate">{displayCwd(current.cwd)}</span>
                  </div>
                  <DraftSuggestions onPick={(prompt) => composer.current?.appendPrompt(prompt)} />
                </div>
              )}
              {current && !opening && !(current._draft && messages.length === 0 && !running) && (
                <>
                  {historyStart > 0 ? (
                    <div className="history-banner">
                      <span className="history-info">
                        已显示 {messages.length.toLocaleString("en-US")} / 共 {total.toLocaleString("en-US")} 条（上方还有{" "}
                        {historyStart.toLocaleString("en-US")} 条）
                      </span>
                      <div className="history-acts">
                        <button
                          type="button"
                          className="history-btn primary"
                          disabled={loadingOlder}
                          onClick={() => triggerLoadOlder(80)}
                        >
                          {loadingOlder ? (
                            <>
                              <Loader2 size={12} className="spin" />
                              <span>正在加载</span>
                            </>
                          ) : (
                            <>
                              <ArrowUp size={12} />
                              <span>向上加载 80 条</span>
                            </>
                          )}
                        </button>
                        {historyStart > 80 && !loadingOlder && (
                          <button
                            type="button"
                            className="history-btn"
                            onClick={() => triggerLoadOlder(240)}
                          >
                            +240 条
                          </button>
                        )}
                        {historyStart > 320 && !loadingOlder && (
                          <button
                            type="button"
                            className="history-btn"
                            onClick={() => triggerLoadOlder(500)}
                          >
                            +500 条
                          </button>
                        )}
                      </div>
                    </div>
                  ) : total > 80 ? (
                    <div className="history-end">
                      已到达会话最早处 · 共 {total.toLocaleString("en-US")} 条
                    </div>
                  ) : null}
                  <MessageList
                    messages={messages}
                    baseOffset={historyStart}
                    live={running}
                    liveTools={liveTools}
                    pending={pending}
                  />
                </>
              )}
              </div>
            </div>
            <div className="relative">
              {current && !opening && away && (
                <button
                  className="scroll-bottom-btn"
                  title="回到底部"
                  onClick={() => {
                    const el = scroller.current;
                    if (!el) return;
                    stick.current = true;
                    setAway(false);
                    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                  }}
                >
                  {running && <span className="live-pip" />}
                  <ArrowDown size={13} />
                  <span>{running ? "查看最新输出" : "回到底部"}</span>
                </button>
              )}
              <UiDialogs />
              <Composer ref={composer} />
            </div>
          </div>
          <FileViewer />
          <InfoPanel />
          <SidePanel />
        </div>
      </main>
      <Toasts />
      <PairApprovalPopups />
      <AddProjectModal open={addProjOpen} onClose={() => setAddProjOpen(false)} />
      <SettingsModal />
      <TeamsWorkbench />
    </div>
  );
}
