import { useMemo, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  FolderKanban,
  FolderPlus,
  GitBranchPlus,
  Loader2,
  Pencil,
  Plus,
  Search,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import { useStore } from "../store";
import { useSettings } from "../settings";
import { FilesPanel } from "./FilesPanel";
import { FilesSplitter } from "./Resizers";
import { AttentionInbox } from "./AttentionInbox";
import type { SessionSummary } from "../types";
import { displayCwd, projectKey, projectName, relTime } from "../lib/format";
import { buildSubagentIndex, normSessionPath } from "../lib/subagents";

const GROUP_TOP = 5;

interface Group {
  key: string;
  cwd: string;
  items: SessionSummary[];
  latest: number;
  pinned: boolean;
}

export function Sidebar({
  open,
  mobile,
  onClose,
  onAddProject,
}: {
  open: boolean;
  mobile: boolean;
  onClose: () => void;
  onAddProject: () => void;
}) {
  const sessions = useStore((s) => s.sessions);
  const projects = useStore((s) => s.projects);
  const current = useStore((s) => s.current);
  const archived = useStore((s) => s.archived);
  const showArchived = useStore((s) => s.showArchived);
  const collapsed = useStore((s) => s.collapsed);
  const expanded = useStore((s) => s.expanded);
  const search = useStore((s) => s.search);
  const loading = useStore((s) => s.loadingSessions);
  const toggleGroup = useStore((s) => s.toggleGroup);
  const expandGroup = useStore((s) => s.expandGroup);
  const setShowArchived = useStore((s) => s.setShowArchived);
  const setSearch = useStore((s) => s.setSearch);
  const startNewSession = useStore((s) => s.startNewSession);
  const removeProject = useStore((s) => s.removeProject);
  const setSettingsOpen = useSettings((s) => s.setOpen);

  const dismissIfMobile = () => {
    if (mobile) onClose();
  };

  const subagentIndex = useMemo(() => buildSubagentIndex(sessions), [sessions]);

  const { groups, archList } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const map = new Map<string, Group>();
    const arch: SessionSummary[] = [];

    // 先把用户手动添加的项目放进来，确保 0 会话的新项目也会显示在列表里
    projects.forEach((cwd, idx) => {
      const k = projectKey(cwd);
      if (q && !projectName(cwd).toLowerCase().includes(q) && !cwd.toLowerCase().includes(q)) return;
      if (!map.has(k)) {
        map.set(k, { key: k, cwd, items: [], latest: Number.MAX_SAFE_INTEGER - idx, pinned: true });
      }
    });

    for (const s of sessions) {
      if (subagentIndex.subagentFiles.has(normSessionPath(s.file))) continue;
      if (q && !(s.title || "").toLowerCase().includes(q) && !projectName(s.cwd).toLowerCase().includes(q)) continue;
      if (archived.has(s.file.toLowerCase())) {
        arch.push(s);
        continue;
      }
      const k = projectKey(s.cwd);
      let g = map.get(k);
      if (!g) {
        g = { key: k, cwd: s.cwd, items: [], latest: 0, pinned: false };
        map.set(k, g);
      }
      if (g.pinned && g.items.length === 0) {
        g.latest = 0;
      }
      g.items.push(s);
      g.latest = Math.max(g.latest, s.mtime_ms);
    }

    const gs = [...map.values()];
    gs.forEach((g) => g.items.sort((a, b) => b.mtime_ms - a.mtime_ms));
    gs.sort((a, b) => b.latest - a.latest);
    arch.sort((a, b) => b.mtime_ms - a.mtime_ms);
    return { groups: gs, archList: arch };
  }, [sessions, projects, archived, search, subagentIndex]);

  const activeParentFile = useMemo(() => {
    if (!current || current._draft) return "";
    const p = subagentIndex.parentOf.get(normSessionPath(current.file));
    return p ? normSessionPath(p.file) : "";
  }, [current, subagentIndex]);

  return (
    <aside
      className={
        "sidebar-shell shrink-0 border-r border-line flex flex-col min-h-0" +
        (mobile ? " is-drawer" : "") +
        (open ? " is-open" : " is-closed")
      }
      style={mobile ? undefined : { width: open ? "var(--sidebar-w, 288px)" : 0 }}
      aria-hidden={!open}
      inert={!open}
    >
      <div className="sidebar-top p-2.5 pb-2 flex items-center gap-1.5">
        <div className="search-box flex-1 min-w-0">
          <Search size={13} className="shrink-0" />
          <input
            className="flex-1 min-w-0 bg-transparent outline-none text-fg placeholder:text-fg-3 text-[12.5px]"
            placeholder="搜索会话或项目"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              type="button"
              className="search-clear"
              title="清除搜索"
              onClick={() => setSearch("")}
            >
              <X size={10} />
            </button>
          )}
        </div>
        <button
          type="button"
          className="add-proj-btn"
          title="新增项目文件夹"
          onClick={() => {
            dismissIfMobile();
            onAddProject();
          }}
        >
          <FolderPlus size={14} />
        </button>
        {mobile && (
          <button
            type="button"
            className="add-proj-btn"
            title="收起侧栏"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        )}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-1.5 pb-3">
        <AttentionInbox onPick={dismissIfMobile} />
        {loading && sessions.length === 0 && (
          <div className="px-3 py-3 text-fg-3 flex items-center gap-2 text-xs">
            <Loader2 size={13} className="spin text-blue-400" />
            <span>扫描会话中</span>
          </div>
        )}
        {!loading && groups.length === 0 && search.trim() && (
          <div className="px-3 py-6 text-center text-fg-3 text-xs">没有找到匹配的会话或项目</div>
        )}
        {groups.map((g) => {
          const isOpen = !collapsed.has(g.key);
          const showAll = expanded.has(g.key) || !!search.trim();
          const shown = showAll ? g.items : g.items.slice(0, GROUP_TOP);
          const hasDraftHere = !!(current?._draft && projectKey(current.cwd) === g.key);
          return (
            <div key={g.key} className="mb-1.5">
              <div className="pgroup-row">
                <button
                  type="button"
                  className={"pgroup" + (isOpen ? " open" : "")}
                  aria-expanded={isOpen}
                  title={displayCwd(g.cwd)}
                  onClick={() => toggleGroup(g.key)}
                >
                  <span className="pchev">
                    <ChevronRight size={13} />
                  </span>
                  <FolderKanban size={15} className="shrink-0" />
                  <span className="truncate">{projectName(g.cwd)}</span>
                  <span className="cnt">{g.items.length}</span>
                </button>
                <div className="pgroup-acts">
                  <button
                    type="button"
                    className="pgroup-act"
                    title={`在 ${projectName(g.cwd)} 的独立 Git Worktree 中新建隔离会话`}
                    onClick={(e) => {
                      e.stopPropagation();
                      startNewSession(g.cwd, { worktree: true });
                      dismissIfMobile();
                    }}
                  >
                    <GitBranchPlus size={12} />
                  </button>
                  <button
                    type="button"
                    className="pgroup-act"
                    title={`在 ${projectName(g.cwd)} 新建会话`}
                    onClick={(e) => {
                      e.stopPropagation();
                      startNewSession(g.cwd);
                      dismissIfMobile();
                    }}
                  >
                    <Plus size={13} />
                  </button>
                  {g.pinned && g.items.length === 0 && (
                    <button
                      type="button"
                      className="pgroup-act danger"
                      title="从侧栏移除这个空项目（不删除磁盘文件）"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeProject(g.cwd);
                      }}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              </div>
              <div className={"collapse-grid" + (isOpen ? " open" : "")} inert={!isOpen}>
                <div className="collapse-inner">
                  {hasDraftHere && (
                    <div
                      className="srow active draft-row"
                      title="新会话（草稿）"
                      onClick={dismissIfMobile}
                    >
                      <Sparkles size={11} className="shrink-0 text-blue-400" style={{ position: "absolute", left: 8 }} />
                      <span className="t">新会话</span>
                      <span className="tm text-blue-400/90">草稿</span>
                    </div>
                  )}
                  {shown.map((s) => {
                    const kids = subagentIndex.childrenByParent.get(normSessionPath(s.file));
                    const subRunning = kids ? kids.some((k) => k.running) : false;
                    return (
                      <SessionRow
                        key={s.file}
                        s={s}
                        activeByChild={Boolean(activeParentFile && activeParentFile === normSessionPath(s.file))}
                        subRunning={subRunning}
                        onPick={dismissIfMobile}
                      />
                    );
                  })}
                  {g.items.length === 0 && !hasDraftHere && (
                    <button
                      type="button"
                      className="more"
                      onClick={() => {
                        startNewSession(g.cwd);
                        dismissIfMobile();
                      }}
                    >
                      <Plus size={11} />
                      <span>新建第一个会话</span>
                    </button>
                  )}
                  {!showAll && g.items.length > GROUP_TOP && (
                    <button className="more" onClick={() => expandGroup(g.key)}>
                      <span>显示更多 · {g.items.length - GROUP_TOP}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {showArchived && archList.length > 0 && (
          <div className="mb-1.5 mt-2">
            <div className="pgroup cursor-default">
              <Archive size={12} className="text-fg-3" />
              <span>已归档</span>
              <span className="cnt">{archList.length}</span>
            </div>
            {archList.map((s) => (
              <SessionRow
                key={s.file}
                s={s}
                archived
                activeByChild={Boolean(activeParentFile && activeParentFile === normSessionPath(s.file))}
                onPick={dismissIfMobile}
              />
            ))}
          </div>
        )}
      </div>
      <div className="sidebar-foot shrink-0">
        <button
          className="archive-bar"
          onClick={() => setShowArchived(!showArchived)}
        >
          <Archive size={12} />
          <span>{showArchived ? "隐藏已归档" : "显示已归档"}</span>
          <span className="cnt">{archList.length}</span>
        </button>
        <button
          type="button"
          className="sidebar-settings-btn"
          title="偏好设置 (Ctrl+,)"
          onClick={() => {
            dismissIfMobile();
            setSettingsOpen(true);
          }}
        >
          <Settings size={13} />
          <span>设置</span>
        </button>
      </div>
      {current && (
        <>
          <FilesSplitter />
          <FilesPanel onFilePick={dismissIfMobile} />
        </>
      )}
    </aside>
  );
}

function SessionRow({
  s,
  archived,
  activeByChild,
  subRunning,
  onPick,
}: {
  s: SessionSummary;
  archived?: boolean;
  activeByChild?: boolean;
  subRunning?: boolean;
  onPick?: () => void;
}) {
  const active = useStore((st) => (!st.current?._draft && st.current?.file === s.file) || Boolean(activeByChild));
  const done = useStore((st) => st.done.has(s.file.toLowerCase()));
  const waitingApproval = useStore((st) => st.uiReqs.some((r) => r.file === s.file.toLowerCase()));
  const openSession = useStore((st) => st.openSession);
  const toggleArchive = useStore((st) => st.toggleArchive);
  const renameSession = useStore((st) => st.renameSession);
  const backends = useStore((st) => st.backends);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const committingRef = useRef(false);

  const backendId = s.backend || "pi";
  const isPi = backendId === "pi";
  const bShort =
    backends.length > 1 || !isPi
      ? backends.find((b) => b.id === backendId)?.shortName ||
        (isPi ? "PI" : backendId.replace(/^acp:/, "").toUpperCase())
      : null;
  const bCls = isPi ? "pi" : backendId.replace(/^acp:/, "").toLowerCase().replace(/[^a-z0-9-]/g, "");

  const startEdit = () => {
    committingRef.current = false;
    setDraft(s.title || "");
    setEditing(true);
  };

  const commitEdit = () => {
    if (committingRef.current) return;
    committingRef.current = true;
    const next = draft.trim();
    setEditing(false);
    if (next && next !== (s.title || "").trim()) {
      void renameSession(s, next);
    }
  };

  return (
    <div
      className={"srow" + (active ? " active" : "") + (archived ? " archived" : "") + (editing ? " editing" : "")}
      title={editing ? undefined : s.title}
      onClick={() => {
        if (editing) return;
        openSession(s);
        onPick?.();
      }}
    >
      {waitingApproval ? (
        <i className="sdot wait" title="正在等待你确认" />
      ) : s.running || subRunning ? (
        <i className="sdot run" title={s.running ? "运行中" : "子代理运行中"} />
      ) : done ? (
        <i className="sdot done" />
      ) : null}
      {bShort && <span className={"srow-backend b-" + bCls}>{bShort}</span>}
      {editing ? (
        <input
          className="srow-edit"
          value={draft}
          maxLength={120}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitEdit}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              commitEdit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              committingRef.current = true;
              setEditing(false);
            }
          }}
        />
      ) : (
        <>
          <span
            className="t"
            onDoubleClick={(e) => {
              e.stopPropagation();
              startEdit();
            }}
          >
            {s.title || "(无标题)"}
          </span>
          <span className="tm">{relTime(s.mtime_ms)}</span>
          <span className="srow-acts">
            <button
              type="button"
              className="act"
              title="重命名会话（也可双击标题）"
              onClick={(e) => {
                e.stopPropagation();
                startEdit();
              }}
            >
              <Pencil size={11} />
            </button>
            <button
              type="button"
              className="act"
              title={archived ? "取消归档" : "归档"}
              onClick={(e) => {
                e.stopPropagation();
                toggleArchive(s.file);
              }}
            >
              {archived ? <ArchiveRestore size={12} /> : <Archive size={12} />}
            </button>
          </span>
        </>
      )}
    </div>
  );
}
