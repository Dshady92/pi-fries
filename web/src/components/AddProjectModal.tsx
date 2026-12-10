import { useEffect, useRef, useState } from "react";
import { ArrowUp, Folder, FolderOpen, FolderPlus, HardDrive, Loader2, X } from "lucide-react";
import { api } from "../api";
import { useStore } from "../store";

interface DirEntry {
  name: string;
  path: string;
}

interface DirsResp {
  path: string;
  parent: string | null;
  dirs: DirEntry[];
}

export function AddProjectModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const addProject = useStore((s) => s.addProject);
  const [cwd, setCwd] = useState("");
  const [createIfMissing, setCreateIfMissing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [browse, setBrowse] = useState<DirsResp>({ path: "", parent: null, dirs: [] });
  const [loadingDirs, setLoadingDirs] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNotFound(false);
    setCreateIfMissing(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  // 根据输入框路径实时加载下级目录列表，方便直接点击进入或补全
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const timer = setTimeout(() => {
      setLoadingDirs(true);
      api<DirsResp>("/projects/dirs?path=" + encodeURIComponent(cwd.trim()))
        .then((d) => {
          if (alive) setBrowse(d);
        })
        .catch(() => {
          if (alive) setBrowse({ path: cwd, parent: null, dirs: [] });
        })
        .finally(() => {
          if (alive) setLoadingDirs(false);
        });
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, cwd]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const submit = async (forceCreate?: boolean) => {
    const target = cwd.trim();
    if (!target || submitting) return;
    setSubmitting(true);
    setError(null);
    const res = await addProject(target, forceCreate ?? createIfMissing);
    setSubmitting(false);
    if (res.ok) {
      setCwd("");
      onClose();
    } else {
      setError(res.error || "添加失败");
      setNotFound(!!res.notFound);
      if (res.notFound) setCreateIfMissing(true);
    }
  };

  const pickNative = async () => {
    if (picking) return;
    setPicking(true);
    setError(null);
    setNotFound(false);
    try {
      const r = await api<{ cwd?: string; cancelled?: boolean }>("/projects/pick", {});
      if (r.cwd) setCwd(r.cwd);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPicking(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="新增项目文件夹">
        <div className="modal-head">
          <span className="modal-icon">
            <FolderPlus size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="modal-title">新增项目文件夹</div>
            <div className="modal-sub">选择本地已有目录，或输入新路径自动创建文件夹</div>
          </div>
          <button type="button" className="icon-btn" title="关闭" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="modal-input-row">
            <input
              ref={inputRef}
              className="modal-input"
              value={cwd}
              placeholder="输入项目路径，如 C:\projects\my-project"
              onChange={(e) => {
                setCwd(e.target.value);
                setError(null);
                setNotFound(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <button
              type="button"
              className="modal-browse-btn"
              disabled={picking}
              title="打开系统文件夹选择器"
              onClick={pickNative}
            >
              {picking ? <Loader2 size={13} className="spin" /> : <FolderOpen size={13} />}
              <span>浏览…</span>
            </button>
          </div>

          <div className="dir-browser">
            <div className="dir-browser-head">
              <span className="truncate font-mono text-[11px] text-fg-3">
                {browse.path || "本机磁盘与主目录"}
              </span>
              {browse.path && (
                <button
                  type="button"
                  className="dir-up-btn"
                  onClick={() => setCwd(browse.parent ?? "")}
                >
                  <ArrowUp size={11} />
                  <span>上级</span>
                </button>
              )}
            </div>
            <div className="dir-browser-list">
              {loadingDirs && browse.dirs.length === 0 && (
                <div className="dir-empty">
                  <Loader2 size={12} className="spin text-blue-400" />
                  <span>读取目录中…</span>
                </div>
              )}
              {!loadingDirs && browse.dirs.length === 0 && (
                <div className="dir-empty">当前路径下没有可显示的子文件夹</div>
              )}
              {browse.dirs.map((d) => (
                <button
                  type="button"
                  key={d.path}
                  className="dir-row"
                  onClick={() => {
                    setCwd(d.path);
                    setError(null);
                    setNotFound(false);
                  }}
                  onDoubleClick={() => {
                    setCwd(d.path);
                    submit(false);
                  }}
                >
                  {browse.path ? (
                    <Folder size={13} className="shrink-0 text-blue-400/80" />
                  ) : (
                    <HardDrive size={13} className="shrink-0 text-sky-400/80" />
                  )}
                  <span className="truncate">{d.name}</span>
                </button>
              ))}
            </div>
          </div>

          <label className="modal-check">
            <input
              type="checkbox"
              checked={createIfMissing}
              onChange={(e) => setCreateIfMissing(e.target.checked)}
            />
            <span>如果该路径在磁盘上不存在，自动新建文件夹</span>
          </label>

          {error && (
            <div className="modal-err">
              <span>{error}</span>
              {notFound && (
                <button
                  type="button"
                  className="modal-err-act"
                  onClick={() => submit(true)}
                >
                  立即创建并添加
                </button>
              )}
            </div>
          )}
        </div>

        <div className="modal-foot">
          <button type="button" className="uidlg-btn" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="uidlg-btn primary"
            disabled={!cwd.trim() || submitting}
            onClick={() => submit()}
          >
            {submitting ? "添加中…" : "添加并新建会话"}
          </button>
        </div>
      </div>
    </div>
  );
}
