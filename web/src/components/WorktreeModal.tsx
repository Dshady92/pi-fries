import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  GitBranch,
  GitMerge,
  Loader2,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import { displayCwd } from "../lib/format";
import { useStore } from "../store";
import type { WorktreeEntry } from "../types";

interface DiffSummary {
  worktree?: WorktreeEntry;
  targetBranch?: string;
  commits?: string[];
  stat?: string;
  diff?: string;
  truncated?: boolean;
}

export function WorktreeMergeModal({
  repoCwd,
  worktree,
  mainBranch,
  onClose,
  onDone,
}: {
  repoCwd: string;
  worktree: WorktreeEntry;
  mainBranch: string;
  onClose: () => void;
  onDone?: (result: { merged?: boolean; removed?: boolean }) => void;
}) {
  const toast = useStore((s) => s.toast);
  const bumpWorktreeTick = useStore((s) => s.bumpWorktreeTick);

  const [loading, setLoading] = useState(true);
  const [info, setInfo] = useState<DiffSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [mode, setMode] = useState<"merge" | "squash">("merge");
  const [autoCommit, setAutoCommit] = useState(() => worktree.dirtyCount > 0);
  const [commitMessage, setCommitMessage] = useState("");
  const [cleanup, setCleanup] = useState(worktree.managed);
  const [merging, setMerging] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [showDiff, setShowDiff] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr(null);
    api<DiffSummary>("/worktree/diff", {
      cwd: repoCwd,
      worktreePath: worktree.path,
      targetBranch: mainBranch || undefined,
    })
      .then((res) => {
        if (cancelled) return;
        setInfo(res);
        if ((res.worktree?.dirtyCount ?? worktree.dirtyCount) > 0) {
          setAutoCommit(true);
        }
      })
      .catch((e: Error) => {
        if (!cancelled) setErr(e.message || "加载 Worktree 差异失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [repoCwd, worktree.path, worktree.dirtyCount, mainBranch]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !merging && !removing) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, merging, removing]);

  const targetBranch = info?.targetBranch || mainBranch || "main";
  const dirtyCount = info?.worktree?.dirtyCount ?? worktree.dirtyCount;
  const commits = info?.commits || [];

  const handleMerge = async () => {
    if (merging || removing) return;
    setMerging(true);
    setErr(null);
    try {
      const res = await api<{
        ok?: boolean;
        branch?: string;
        targetBranch?: string;
        cleaned?: boolean;
        cleanupError?: string;
      }>("/worktree/merge", {
        cwd: repoCwd,
        worktreePath: worktree.path,
        targetBranch,
        mode,
        autoCommit,
        commitMessage: commitMessage.trim() || undefined,
        cleanup,
      });
      bumpWorktreeTick();
      toast(
        `已将 ${res.branch || worktree.branch} 合并到 ${res.targetBranch || targetBranch}${
          res.cleaned ? "，并已清理 Worktree" : ""
        }`,
      );
      if (res.cleanupError) {
        toast(`合并成功，但清理 Worktree 失败：${res.cleanupError}`, "warning");
      }
      onDone?.({ merged: true, removed: !!res.cleaned });
      onClose();
    } catch (e) {
      const msg = (e as Error).message || "合并失败";
      setErr(msg);
      if (msg.includes("未提交改动")) {
        setAutoCommit(true);
      }
    } finally {
      setMerging(false);
    }
  };

  const handleRemoveOnly = async (force: boolean) => {
    if (merging || removing) return;
    setRemoving(true);
    setErr(null);
    try {
      await api("/worktree/remove", {
        cwd: repoCwd,
        worktreePath: worktree.path,
        deleteBranch: true,
        force,
      });
      bumpWorktreeTick();
      toast(`已清理 Worktree：${worktree.branch}`);
      onDone?.({ removed: true });
      onClose();
    } catch (e) {
      setErr((e as Error).message || "清理失败");
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !merging && !removing) onClose();
      }}
    >
      <div className="wt-modal-card" role="dialog" aria-modal="true" aria-label="合并或清理 Git Worktree">
        <div className="modal-head">
          <span className="modal-icon">
            <GitMerge size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="modal-title">Worktree 合并与清理</div>
            <div className="modal-sub truncate">
              将隔离分支 <code className="font-mono">{worktree.branch}</code> 合并回{" "}
              <code className="font-mono">{targetBranch}</code>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={merging || removing}>
            <X size={15} />
          </button>
        </div>

        <div className="wt-modal-body">
          <div className="wt-meta-box">
            <div className="flex items-center gap-2 flex-wrap text-[12px]">
              <span className="inline-flex items-center gap-1 font-mono text-blue-400">
                <GitBranch size={12} />
                {worktree.branch}
              </span>
              <span className="text-fg-3">→</span>
              <span className="inline-flex items-center gap-1 font-mono text-emerald-400">
                <GitBranch size={12} />
                {targetBranch}
              </span>
              <span className="ml-auto flex items-center gap-1.5 text-[11px]">
                <span className="wt-pill">{commits.length} 个提交</span>
                {dirtyCount > 0 && <span className="wt-pill warn">{dirtyCount} 个未提交改动</span>}
              </span>
            </div>
            <div className="text-[11px] text-fg-3 font-mono truncate mt-1" title={displayCwd(worktree.path)}>
              {displayCwd(worktree.path)}
            </div>
          </div>

          {loading ? (
            <div className="py-6 flex items-center justify-center gap-2 text-xs text-fg-3">
              <Loader2 size={14} className="animate-spin text-blue-400" />
              <span>正在计算分支提交与差异…</span>
            </div>
          ) : (
            <>
              {commits.length > 0 && (
                <div className="wt-sec">
                  <div className="wt-sec-title">待合并提交 ({commits.length})</div>
                  <div className="wt-commit-list">
                    {commits.slice(0, 8).map((c, idx) => (
                      <div key={idx} className="wt-commit-row">
                        {c}
                      </div>
                    ))}
                    {commits.length > 8 && (
                      <div className="text-[11px] text-fg-3 px-2 py-1">…还有 {commits.length - 8} 条提交</div>
                    )}
                  </div>
                </div>
              )}

              {info?.stat && (
                <div className="wt-sec">
                  <div className="flex items-center justify-between">
                    <span className="wt-sec-title">文件变更摘要</span>
                    {info.diff && (
                      <button
                        type="button"
                        className="text-[11px] text-blue-400 hover:underline bg-transparent border-0 cursor-pointer"
                        onClick={() => setShowDiff((v) => !v)}
                      >
                        {showDiff ? "收起完整 Diff" : "查看完整 Diff"}
                      </button>
                    )}
                  </div>
                  <pre className="wt-stat-pre">{info.stat}</pre>
                  {showDiff && info.diff && (
                    <pre className="wt-diff-preview">{info.diff}</pre>
                  )}
                </div>
              )}

              {commits.length === 0 && dirtyCount === 0 && (
                <div className="text-xs text-fg-3 py-2">
                  该 Worktree 相对 <code className="font-mono">{targetBranch}</code> 暂无新改动，可直接清理。
                </div>
              )}
            </>
          )}

          <div className="wt-opts">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[12px] text-fg-2">合并方式</span>
              <div className="seg-group">
                <button
                  type="button"
                  className={"seg-btn" + (mode === "merge" ? " on" : "")}
                  onClick={() => setMode("merge")}
                >
                  标准 Merge
                </button>
                <button
                  type="button"
                  className={"seg-btn" + (mode === "squash" ? " on" : "")}
                  onClick={() => setMode("squash")}
                >
                  Squash 压缩
                </button>
              </div>
            </div>

            {dirtyCount > 0 && (
              <label className="wt-check-row">
                <input
                  type="checkbox"
                  checked={autoCommit}
                  onChange={(e) => setAutoCommit(e.target.checked)}
                />
                <span>合并前先自动暂存并提交该 Worktree 中的 {dirtyCount} 个未提交改动</span>
              </label>
            )}

            <label className="wt-check-row">
              <input
                type="checkbox"
                checked={cleanup}
                onChange={(e) => setCleanup(e.target.checked)}
              />
              <span>合并成功后自动清理该 Worktree 目录与临时分支</span>
            </label>

            <input
              className="wt-msg-input"
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              placeholder={`自定义提交信息（可选，默认 merge: ${worktree.branch}）`}
            />
          </div>

          {err && (
            <div className="wt-err-box">
              <AlertTriangle size={13} className="shrink-0 mt-0.5" />
              <pre className="whitespace-pre-wrap break-words font-sans m-0">{err}</pre>
            </div>
          )}
        </div>

        <div className="wt-modal-foot">
          <button
            type="button"
            className="wb-mini-btn danger"
            disabled={merging || removing}
            title="不合并改动，直接删除此 Worktree 与分支"
            onClick={() => {
              const confirmMsg =
                dirtyCount > 0 || commits.length > 0
                  ? `该 Worktree 有未合并改动（${commits.length} 提交 / ${dirtyCount} 未提交），确定强制删除吗？`
                  : `确定清理 Worktree「${worktree.branch}」并删除分支？`;
              if (window.confirm(confirmMsg)) {
                void handleRemoveOnly(dirtyCount > 0 || commits.length > 0);
              }
            }}
          >
            {removing ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
            <span>仅清理</span>
          </button>
          <div className="flex-1" />
          <button type="button" className="wb-mini-btn" onClick={onClose} disabled={merging || removing}>
            取消
          </button>
          <button
            type="button"
            className="wb-mini-btn primary-solid"
            disabled={merging || removing || loading || (commits.length === 0 && (!autoCommit || dirtyCount === 0))}
            onClick={() => void handleMerge()}
          >
            {merging ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
            <span>合并到 {targetBranch}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
