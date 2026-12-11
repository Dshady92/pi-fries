import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileDiff,
  GitBranch,
  GitMerge,
  Loader2,
  RefreshCw,
  RotateCcw,
  Undo2,
  X,
} from "lucide-react";
import { api } from "../api";
import { useStore } from "../store";
import { useSide } from "../sidestore";
import { WorktreeMergeModal } from "./WorktreeModal";
import type { WorktreeEntry, WorktreeListResult } from "../types";

interface GitResp {
  repo?: boolean;
  root?: string;
  branch?: string;
  files?: Record<string, string>;
  truncated?: boolean;
}

interface DiffResp {
  path?: string;
  diff?: string;
  empty?: boolean;
  error?: string;
}

function statusMeta(code: string): { label: string; cls: string; tip: string } {
  if (code === "??") return { label: "U", cls: "a", tip: "未跟踪新增文件" };
  if (code.startsWith("A")) return { label: "A", cls: "a", tip: "新增" };
  if (code.startsWith("D")) return { label: "D", cls: "d", tip: "已删除" };
  if (code.startsWith("R")) return { label: "R", cls: "r", tip: "重命名" };
  return { label: "M", cls: "m", tip: "已修改" };
}

function diffLineClass(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---")) return "dl meta";
  if (line.startsWith("+")) return "dl add";
  if (line.startsWith("-")) return "dl del";
  if (line.startsWith("@@")) return "dl hunk";
  return "dl";
}

function countDiffStats(diff: string): { add: number; del: number } {
  let add = 0;
  let del = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) add++;
    else if (line.startsWith("-") && !line.startsWith("---")) del++;
  }
  return { add, del };
}

export function DiffReviewPanel() {
  const current = useStore((s) => s.current);
  const diffRefreshTick = useStore((s) => s.diffRefreshTick);
  const worktreeTick = useStore((s) => s.worktreeTick);
  const toast = useStore((s) => s.toast);
  const viewFile = useSide((s) => s.view);

  const cwd = current?.cwd || "";
  const [git, setGit] = useState<GitResp | null>(null);
  const [wtList, setWtList] = useState<WorktreeListResult | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [diffs, setDiffs] = useState<Record<string, { loading: boolean; text?: string; error?: string }>>({});
  const [confirmPath, setConfirmPath] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [reverting, setReverting] = useState<string | null>(null);

  const loadDiffFor = useCallback(
    async (relPath: string, rootDir: string) => {
      setDiffs((prev) => ({ ...prev, [relPath]: { loading: true } }));
      try {
        const res = await api<DiffResp>(
          `/diff?cwd=${encodeURIComponent(rootDir)}&path=${encodeURIComponent(relPath)}`
        );
        setDiffs((prev) => ({
          ...prev,
          [relPath]: { loading: false, text: res.diff || "", error: res.error },
        }));
      } catch (e) {
        setDiffs((prev) => ({
          ...prev,
          [relPath]: { loading: false, error: (e as Error).message },
        }));
      }
    },
    []
  );

  const refresh = useCallback(async () => {
    if (!cwd) return;
    setLoading(true);
    try {
      const [g, w] = await Promise.all([
        api<GitResp>(`/git?cwd=${encodeURIComponent(cwd)}`),
        api<WorktreeListResult>(`/worktrees?cwd=${encodeURIComponent(cwd)}`).catch(() => null),
      ]);
      setGit(g);
      setWtList(w);
      // 如果有已展开的文件，同步刷新它的 diff
      const rootDir = g.root || cwd;
      const files = g.files || {};
      setExpanded((prev) => {
        const next: Record<string, boolean> = {};
        for (const k of Object.keys(prev)) {
          if (prev[k] && k in files) {
            next[k] = true;
            void loadDiffFor(k, rootDir);
          }
        }
        return next;
      });
    } catch {
      setGit({ repo: false });
    } finally {
      setLoading(false);
    }
  }, [cwd, loadDiffFor]);

  useEffect(() => {
    setExpanded({});
    setDiffs({});
    setConfirmPath(null);
    setConfirmAll(false);
    void refresh();
  }, [cwd, refresh]);

  useEffect(() => {
    if (diffRefreshTick > 0 || worktreeTick > 0) void refresh();
  }, [diffRefreshTick, worktreeTick, refresh]);

  const activeWorktree: WorktreeEntry | null = useMemo(() => {
    if (!wtList?.repo || !wtList.worktrees?.length) return null;
    const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const curNorm = norm(git?.root || cwd);
    return wtList.worktrees.find((w) => norm(w.path) === curNorm) || null;
  }, [wtList, git?.root, cwd]);

  const entries = useMemo(() => {
    const f = git?.files || {};
    return Object.entries(f).sort(([a], [b]) => a.localeCompare(b));
  }, [git]);

  const rootDir = git?.root || cwd;

  const toggleFile = (relPath: string) => {
    const nextOpen = !expanded[relPath];
    setExpanded((prev) => ({ ...prev, [relPath]: nextOpen }));
    if (nextOpen) {
      void loadDiffFor(relPath, rootDir);
    }
  };

  const revertOne = async (relPath: string) => {
    setReverting(relPath);
    try {
      await api("/git/revert", { cwd: rootDir, path: relPath });
      setConfirmPath(null);
      toast(`已回滚：${relPath}`);
      await refresh();
    } catch (e) {
      toast("回滚失败：" + (e as Error).message, "error");
    } finally {
      setReverting(null);
    }
  };

  const revertAllTracked = async () => {
    setReverting("__all__");
    try {
      await api("/git/revert", { cwd: rootDir, all: true });
      setConfirmAll(false);
      toast("已回滚所有已跟踪文件的未提交改动");
      await refresh();
    } catch (e) {
      toast("全部回滚失败：" + (e as Error).message, "error");
    } finally {
      setReverting(null);
    }
  };

  if (!cwd) {
    return <div className="wb-empty">请先打开一个会话以查看工作区改动。</div>;
  }

  if (git && git.repo === false) {
    return (
      <div className="wb-empty">
        <FileDiff size={22} className="opacity-40 mb-2" />
        <div>当前项目目录不是 Git 仓库</div>
      </div>
    );
  }

  return (
    <div className="wb-pane">
      <div className="wb-toolbar">
        <div className="wb-branch" title={git?.branch || "detached"}>
          <GitBranch size={12} className="shrink-0 text-blue-400" />
          <span className="truncate">{git?.branch || "—"}</span>
          <span className="wb-count">{entries.length}</span>
        </div>
        <div className="flex items-center gap-1">
          {entries.length > 0 && !confirmAll && (
            <button
              type="button"
              className="wb-mini-btn danger"
              title="撤销所有已跟踪文件的改动（不删除未跟踪文件）"
              onClick={() => setConfirmAll(true)}
            >
              <Undo2 size={11} />
              <span>全部回滚</span>
            </button>
          )}
          {confirmAll && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                className="wb-mini-btn danger-solid"
                disabled={reverting === "__all__"}
                onClick={() => void revertAllTracked()}
              >
                {reverting === "__all__" ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
                <span>确认</span>
              </button>
              <button type="button" className="wb-mini-btn" onClick={() => setConfirmAll(false)}>
                <X size={11} />
              </button>
            </div>
          )}
          <button
            type="button"
            className="icon-btn"
            title="刷新 Git 状态"
            disabled={loading}
            onClick={() => void refresh()}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      {activeWorktree && !activeWorktree.main && (
        <div className="wb-wt-bar">
          <div className="min-w-0 flex-1 flex items-center gap-1.5 text-[11px]">
            <GitBranch size={11} className="shrink-0 text-emerald-400" />
            <span className="truncate font-medium text-fg">隔离 Worktree</span>
            {activeWorktree.ahead > 0 && <span className="wt-tag ahead">+{activeWorktree.ahead} 提交</span>}
          </div>
          <button
            type="button"
            className="wb-mini-btn primary"
            title={`合并 ${activeWorktree.branch} 回 ${wtList?.mainBranch || "main"} 或清理`}
            onClick={() => setMergeOpen(true)}
          >
            <GitMerge size={11} />
            <span>合并 / 清理</span>
          </button>
        </div>
      )}

      {entries.length === 0 ? (
        <div className="wb-empty">
          <Check size={20} className="text-emerald-400/80 mb-1.5" />
          <div>工作区很干净，暂无未提交改动</div>
        </div>
      ) : (
        <div className="wb-diff-list">
          {entries.map(([relPath, code]) => {
            const meta = statusMeta(code);
            const isOpen = !!expanded[relPath];
            const d = diffs[relPath];
            const stats = d?.text ? countDiffStats(d.text) : null;
            const isConfirming = confirmPath === relPath;
            const fileName = relPath.split("/").pop() || relPath;
            const dirName = relPath.includes("/") ? relPath.slice(0, relPath.lastIndexOf("/")) : "";

            return (
              <div key={relPath} className={"wb-diff-item" + (isOpen ? " open" : "")}>
                <div className="wb-diff-row" onClick={() => toggleFile(relPath)}>
                  <span className="wb-chev">
                    {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </span>
                  <span className={"wb-git-badge " + meta.cls} title={meta.tip}>
                    {meta.label}
                  </span>
                  <div className="wb-diff-path" title={relPath}>
                    <span className="wb-diff-name">{fileName}</span>
                    {dirName && <span className="wb-diff-dir">{dirName}</span>}
                  </div>
                  {stats && (stats.add > 0 || stats.del > 0) && (
                    <span className="wb-diff-stat">
                      {stats.add > 0 && <em className="add">+{stats.add}</em>}
                      {stats.del > 0 && <em className="del">-{stats.del}</em>}
                    </span>
                  )}
                  <div className="wb-diff-acts" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="icon-btn"
                      title="在独立文件面板中打开"
                      onClick={() => viewFile({ cwd: rootDir, path: relPath, mode: "diff" })}
                    >
                      <ExternalLink size={11} />
                    </button>
                    {!isConfirming ? (
                      <button
                        type="button"
                        className="icon-btn hover:text-rose-400"
                        title={code === "??" ? "删除此未跟踪文件" : "回滚此文件改动"}
                        onClick={() => setConfirmPath(relPath)}
                      >
                        <RotateCcw size={11} />
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-0.5">
                        <button
                          type="button"
                          className="wb-mini-btn danger-solid"
                          disabled={reverting === relPath}
                          onClick={() => void revertOne(relPath)}
                        >
                          {reverting === relPath ? <Loader2 size={10} className="animate-spin" /> : "确认"}
                        </button>
                        <button type="button" className="wb-mini-btn" onClick={() => setConfirmPath(null)}>
                          <X size={10} />
                        </button>
                      </span>
                    )}
                  </div>
                </div>

                {isOpen && (
                  <div className="wb-diff-body">
                    {d?.loading && (
                      <div className="wb-diff-msg">
                        <Loader2 size={12} className="animate-spin" />
                        <span>加载 Diff…</span>
                      </div>
                    )}
                    {!d?.loading && d?.error && <div className="wb-diff-msg err">{d.error}</div>}
                    {!d?.loading && !d?.error && (!d?.text || !d.text.trim()) && (
                      <div className="wb-diff-msg">（无文本差异，可能是二进制或权限变更）</div>
                    )}
                    {!d?.loading && d?.text && d.text.trim() && (
                      <pre className="wb-diff-pre">
                        {d.text.split("\n").map((line, idx) => (
                          <span key={idx} className={diffLineClass(line)}>
                            {line || " "}
                          </span>
                        ))}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {mergeOpen && activeWorktree && (
        <WorktreeMergeModal
          repoCwd={wtList?.mainRoot || rootDir}
          worktree={activeWorktree}
          mainBranch={wtList?.mainBranch || "main"}
          onClose={() => setMergeOpen(false)}
          onDone={() => void refresh()}
        />
      )}
    </div>
  );
}
