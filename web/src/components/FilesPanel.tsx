import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  EyeOff,
  FileCode2,
  FileDiff,
  FileImage,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Plus,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { api } from "../api";
import { useStore } from "../store";
import { useSide } from "../sidestore";
import { displayCwd, projectName } from "../lib/format";

interface Entry {
  name: string;
  dir: boolean;
  size: number;
  ignored?: boolean;
}

interface WorktreeInfo {
  path: string;
  branch: string;
  head?: string;
  detached?: boolean;
  main?: boolean;
}

interface Git {
  repo?: boolean;
  root?: string;
  branch?: string;
  files?: Record<string, string>;
  truncated?: boolean;
  worktrees?: WorktreeInfo[];
}

const BS = String.fromCharCode(92);
const norm = (p: string) =>
  String(p || "")
    .split(BS)
    .join("/")
    .replace(/\/+$/, "")
    .toLowerCase();

function gitMeta(code: string): { cls: string; letter: string } {
  if (code === "??") return { cls: "a", letter: "U" };
  if (code.startsWith("A")) return { cls: "a", letter: "A" };
  if (code.startsWith("D")) return { cls: "d", letter: "D" };
  if (code.startsWith("R")) return { cls: "r", letter: "R" };
  return { cls: "m", letter: "M" };
}

function FileIcon({ name }: { name: string }) {
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "ico"].includes(ext)) {
    return <FileImage size={13} className="shrink-0 text-pink-400/85" />;
  }
  if (["json", "jsonc", "toml", "yaml", "yml"].includes(ext)) {
    return <FileJson size={13} className="shrink-0 text-amber-300/85" />;
  }
  if (["ts", "tsx", "mts", "cts"].includes(ext)) {
    return <FileCode2 size={13} className="shrink-0 text-sky-400/90" />;
  }
  if (["js", "jsx", "mjs", "cjs"].includes(ext)) {
    return <FileCode2 size={13} className="shrink-0 text-yellow-300/90" />;
  }
  if (["css", "scss", "less"].includes(ext)) {
    return <FileCode2 size={13} className="shrink-0 text-violet-400/90" />;
  }
  if (["rs", "go", "c", "cpp", "h", "java", "kt"].includes(ext)) {
    return <FileCode2 size={13} className="shrink-0 text-orange-400/90" />;
  }
  if (["py", "sh", "bash", "ps1"].includes(ext)) {
    return <FileCode2 size={13} className="shrink-0 text-emerald-400/90" />;
  }
  if (["md", "mdx"].includes(ext)) {
    return <FileText size={13} className="shrink-0 text-cyan-300/85" />;
  }
  return <FileText size={13} className="shrink-0 text-fg-3" />;
}

// 侧栏下半部分的文件树：默认根目录为当前会话 cwd，支持切换同仓库下的任意 Git Worktree
export function FilesPanel({ onFilePick }: { onFilePick?: () => void } = {}) {
  const cur = useStore((s) => s.current);
  const startNewSession = useStore((s) => s.startNewSession);
  const view = useSide((s) => s.view);
  const viewing = useSide((s) => s.viewing);

  const sessionCwd = cur?.cwd || "";
  const [overrideCwd, setOverrideCwd] = useState<string | null>(null);
  const cwd = overrideCwd || sessionCwd;

  const [open, setOpen] = useState(() => localStorage.getItem("pd-next-files") !== "0");
  const [dirs, setDirs] = useState<Record<string, Entry[]>>({});
  const [exp, setExp] = useState<Set<string>>(new Set());
  const [git, setGit] = useState<Git>({});
  const [showIgnored, setShowIgnored] = useState(() => localStorage.getItem("pd-files-ignored") === "1");
  const [onlyChanged, setOnlyChanged] = useState(() => localStorage.getItem("pd-files-changed") === "1");
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [wtOpen, setWtOpen] = useState(false);
  const wtRef = useRef<HTMLDivElement>(null);

  // 切换会话（cwd 变化）时重置 worktree 覆盖
  useEffect(() => {
    setOverrideCwd(null);
    setWtOpen(false);
  }, [sessionCwd]);

  // 点击外部或按 Esc 关闭 worktree 选择浮窗
  useEffect(() => {
    if (!wtOpen) return;
    const onDown = (e: MouseEvent) => {
      if (wtRef.current && !wtRef.current.contains(e.target as Node)) setWtOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setWtOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [wtOpen]);

  const loadDir = useCallback(
    async (rel: string) => {
      if (!cwd) return;
      try {
        const d = await api<{ entries?: Entry[] }>(
          `/files?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(rel)}`
        );
        setDirs((m) => ({ ...m, [rel]: d.entries || [] }));
        setErr(null);
      } catch (e) {
        setErr((e as Error).message);
      }
    },
    [cwd]
  );

  const loadGit = useCallback(async () => {
    if (!cwd) return;
    try {
      setGit(await api<Git>(`/git?cwd=${encodeURIComponent(cwd)}`));
    } catch {
      setGit({});
    }
  }, [cwd]);

  useEffect(() => {
    setDirs({});
    setExp(new Set());
    setGit({});
    if (cwd && open) {
      loadDir("");
      loadGit();
    }
  }, [cwd, open, loadDir, loadGit]);

  // git 给的路径相对仓库根，文件树的路径相对 cwd：先算出 cwd 在仓库里的前缀
  const codeOf = useMemo(() => {
    const files = git.files || {};
    const root = norm(git.root || "");
    const base = norm(cwd);
    const prefix = root && base.startsWith(root) ? base.slice(root.length).replace(/^\//, "") : "";
    const keys = Object.keys(files).map((k) => [norm(k), files[k]] as const);
    return (rel: string, dir: boolean): string | null => {
      const full = norm((prefix ? prefix + "/" : "") + rel);
      for (const [k, c] of keys) {
        if (k === full) return c;
        // 目录：任一后代有变更就点亮
        if (dir && k.startsWith(full + "/")) return c;
        // 整个目录未跟踪时 git 只给一条 "dir/"
        if (full.startsWith(k + "/")) return c;
      }
      return null;
    };
  }, [git, cwd]);

  const toggle = (p: string) => {
    const n = new Set(exp);
    if (n.has(p)) n.delete(p);
    else {
      n.add(p);
      if (!dirs[p]) loadDir(p);
    }
    setExp(n);
  };

  const refresh = () => {
    setRefreshing(true);
    setDirs({});
    loadDir("");
    exp.forEach((p) => loadDir(p));
    loadGit();
    setTimeout(() => setRefreshing(false), 580);
  };

  const flip = (key: string, v: boolean, f: (x: boolean) => void) => {
    localStorage.setItem(key, v ? "1" : "0");
    f(v);
  };

  const rows: ReactNode[] = [];
  const walk = (rel: string, depth: number) => {
    const list = dirs[rel];
    if (!list) {
      rows.push(
        <div key={rel + "#loading"} className="frow muted" style={{ paddingLeft: 8 + depth * 12 }}>
          加载中…
        </div>
      );
      return;
    }
    for (const e of list) {
      if (!showIgnored && e.ignored) continue;
      const p = rel ? rel + "/" + e.name : e.name;
      const code = codeOf(p, e.dir);
      if (onlyChanged && !code) continue;
      const isOpen = e.dir && exp.has(p);
      const isActive = !e.dir && viewing && norm(viewing.cwd) === norm(cwd) && norm(viewing.path) === norm(p);
      const gm = code ? gitMeta(code) : null;
      rows.push(
        <div
          key={p}
          className={"frow" + (e.ignored ? " ign" : "") + (isOpen ? " dir-open" : "") + (isActive ? " active" : "")}
          style={{ paddingLeft: 6 + depth * 12 }}
          title={p}
          onClick={() => {
            if (e.dir) {
              toggle(p);
            } else {
              view({ cwd, path: p, mode: code ? "diff" : "file" });
              onFilePick?.();
            }
          }}
        >
          <span className="fchev">{e.dir ? <ChevronRight size={12} /> : null}</span>
          {e.dir ? (
            isOpen ? (
              <FolderOpen size={13} className="shrink-0 text-blue-400/85" />
            ) : (
              <Folder size={13} className="shrink-0 text-blue-400/65" />
            )
          ) : (
            <FileIcon name={e.name} />
          )}
          <span className="fname">{e.name}</span>
          {gm && (
            <span className={"fbadge " + gm.cls} title={`Git 状态：${code}`}>
              {gm.letter}
            </span>
          )}
        </div>
      );
      if (isOpen) walk(p, depth + 1);
    }
  };
  if (open && cwd) walk("", 0);

  const count = git.files ? Object.keys(git.files).length : 0;
  const worktrees = useMemo<WorktreeInfo[]>(() => {
    if (git.worktrees && git.worktrees.length > 0) return git.worktrees;
    if (git.repo && git.root) {
      return [{ path: displayCwd(git.root.replace(/\//g, BS)), branch: git.branch || "HEAD", main: true }];
    }
    return [];
  }, [git]);

  const activeRootNorm = norm(git.root || cwd);
  const sessionNorm = norm(sessionCwd);
  const isSwitched = !!overrideCwd && norm(overrideCwd) !== sessionNorm;
  const activeBranch =
    git.branch ||
    worktrees.find((w) => norm(w.path) === activeRootNorm)?.branch ||
    (git.repo ? "HEAD" : "");

  const selectWorktree = (wtPath: string) => {
    if (norm(wtPath) === sessionNorm) setOverrideCwd(null);
    else setOverrideCwd(wtPath);
    setWtOpen(false);
  };

  return (
    <div className={"files-panel" + (open ? " open" : "")}>
      <div className="files-head">
        <button className="files-title" onClick={() => flip("pd-next-files", !open, setOpen)}>
          <span className="fchev-head">
            <ChevronRight size={12} />
          </span>
          <span>文件</span>
          {count > 0 && <span className="fcount">{count}</span>}
        </button>

        {open && activeBranch && (
          <div className="wt-pick" ref={wtRef}>
            <button
              type="button"
              className={"fbranch wt-trigger" + (wtOpen ? " open" : "") + (isSwitched ? " switched" : "")}
              title={
                worktrees.length > 1
                  ? `切换 Git Worktree（共 ${worktrees.length} 个）· 当前：${displayCwd(cwd)}`
                  : `当前分支：${activeBranch} · ${displayCwd(cwd)}`
              }
              onClick={() => setWtOpen((v) => !v)}
            >
              <GitBranch size={10} className="shrink-0" />
              <span className="truncate">{activeBranch}</span>
              {worktrees.length > 1 && <span className="wt-cnt">{worktrees.length}</span>}
              <ChevronDown size={10} className="wt-chev" />
            </button>

            {wtOpen && (
              <div className="wt-menu" role="listbox" aria-label="选择 Git Worktree">
                <div className="wt-menu-head">
                  <span>Git Worktree</span>
                  <span className="wt-menu-num">{worktrees.length}</span>
                </div>
                <div className="wt-menu-list">
                  {worktrees.map((wt) => {
                    const wtNorm = norm(wt.path);
                    const isAct = wtNorm === activeRootNorm || wtNorm === norm(cwd);
                    const isSess = sessionNorm === wtNorm || sessionNorm.startsWith(wtNorm + "/");
                    return (
                      <div key={wt.path} className={"wt-item" + (isAct ? " active" : "")}>
                        <button
                          type="button"
                          className="wt-item-main"
                          title={displayCwd(wt.path)}
                          onClick={() => selectWorktree(wt.path)}
                        >
                          <div className="wt-item-top">
                            <GitBranch size={11} className="shrink-0 text-blue-400/90" />
                            <span className="wt-item-branch">{wt.branch}</span>
                            {wt.main && <span className="wt-tag">主</span>}
                            {isSess && <span className="wt-tag sess">当前会话</span>}
                          </div>
                          <div className="wt-item-path">{displayCwd(wt.path)}</div>
                        </button>
                        <button
                          type="button"
                          className="wt-item-new"
                          title={`在 ${projectName(wt.path)} (${wt.branch}) 新建会话`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setWtOpen(false);
                            startNewSession(wt.path);
                            onFilePick?.();
                          }}
                        >
                          <Plus size={12} />
                        </button>
                        {isAct && <Check size={13} className="shrink-0 text-blue-400 mr-1" />}
                      </div>
                    );
                  })}
                </div>
                {isSwitched && (
                  <button
                    type="button"
                    className="wt-reset-btn"
                    onClick={() => {
                      setOverrideCwd(null);
                      setWtOpen(false);
                    }}
                  >
                    <RotateCcw size={11} />
                    <span>切回当前会话目录</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {open && cwd && (
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              className={"icon-btn" + (showIgnored ? " on" : "")}
              title="显示被忽略的文件"
              onClick={() => flip("pd-files-ignored", !showIgnored, setShowIgnored)}
            >
              <EyeOff size={13} />
            </button>
            <button
              className={"icon-btn" + (onlyChanged ? " on" : "")}
              title="只显示有变更的文件"
              onClick={() => flip("pd-files-changed", !onlyChanged, setOnlyChanged)}
            >
              <FileDiff size={13} />
            </button>
            <button className="icon-btn" title="刷新" onClick={refresh}>
              <RefreshCw size={13} className={refreshing ? "spin-once" : ""} />
            </button>
          </div>
        )}
      </div>

      {open && isSwitched && (
        <div className="wt-banner" title={displayCwd(cwd)}>
          <span className="truncate">Worktree · {projectName(cwd)}</span>
          <button type="button" className="wt-banner-back" onClick={() => setOverrideCwd(null)}>
            返回
          </button>
        </div>
      )}

      {open && (
        <div className="filetree">
          {!cwd && <div className="frow muted">先选择一个会话</div>}
          {err && <div className="frow err">{err}</div>}
          {rows}
        </div>
      )}
    </div>
  );
}
