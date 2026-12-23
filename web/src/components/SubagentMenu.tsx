import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Bot, ChevronDown, Search, Trash2, X } from "lucide-react";
import { relTime } from "../lib/format";
import { normSessionPath, parseSubagentTitle } from "../lib/subagents";
import type { SessionSummary } from "../types";

export function SubagentHeaderMenu({
  mainSession,
  subagents,
  autoHiddenSubagents = [],
  clearableCount = 0,
  currentFile,
  isViewingSubagent,
  onOpenSession,
  onClearFinished,
}: {
  mainSession: SessionSummary;
  subagents: SessionSummary[];
  autoHiddenSubagents?: SessionSummary[];
  clearableCount?: number;
  currentFile: string;
  isViewingSubagent: boolean;
  onOpenSession: (s: SessionSummary) => void;
  onClearFinished?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const runningCount = useMemo(() => subagents.filter((s) => s.running).length, [subagents]);
  const displayList = useMemo(
    () => (showAll && autoHiddenSubagents.length > 0 ? [...subagents, ...autoHiddenSubagents] : subagents),
    [showAll, subagents, autoHiddenSubagents],
  );
  const curKey = normSessionPath(currentFile);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return displayList;
    return displayList.filter((s) => (s.title || "").toLowerCase().includes(q) || s.id.toLowerCase().includes(q));
  }, [displayList, query]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (open && displayList.length > 6) {
      requestAnimationFrame(() => searchRef.current?.focus());
    } else if (!open) {
      if (query) setQuery("");
      if (showAll) setShowAll(false);
    }
  }, [open, displayList.length, query, showAll]);

  if (subagents.length === 0) return null;

  return (
    <div className="subagent-menu-wrap" ref={rootRef}>
      <button
        type="button"
        className={
          "subagent-pill" +
          (open ? " open" : "") +
          (runningCount > 0 ? " has-run" : "") +
          (isViewingSubagent ? " in-sub" : "")
        }
        title={
          autoHiddenSubagents.length > 0
            ? `查看该主会话下的 ${subagents.length} 个活跃/近期子代理（另有 ${autoHiddenSubagents.length} 个较早结束已自动折叠）`
            : `查看该主会话下的 ${subagents.length} 个子代理会话`
        }
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {runningCount > 0 ? <span className="subagent-dot run" aria-hidden /> : <Bot size={12} className="shrink-0" />}
        <span className="subagent-pill-label">
          {runningCount > 0 ? `子代理 ${runningCount}/${subagents.length}` : `子代理 ${subagents.length}`}
        </span>
        <ChevronDown size={11} className="subagent-pill-chev shrink-0" />
      </button>

      {open && (
        <div className="subagent-pop" role="menu">
          <div className="subagent-pop-head">
            <div className="subagent-pop-title">
              <Bot size={13} className="shrink-0" />
              <span>子代理会话</span>
              <span className="subagent-pop-cnt">{displayList.length}</span>
            </div>
            <div className="subagent-pop-actions">
              {onClearFinished && clearableCount > 0 && (
                <button
                  type="button"
                  className="subagent-pop-clear"
                  title={`清空 ${clearableCount} 个已结束的子代理（仅隐藏记录，不删本地文件）`}
                  onClick={() => {
                    onClearFinished();
                    if (runningCount === 0) setOpen(false);
                  }}
                >
                  <Trash2 size={11} />
                  <span>清空</span>
                </button>
              )}
              {isViewingSubagent && (
                <button
                  type="button"
                  className="subagent-pop-back"
                  onClick={() => {
                    onOpenSession(mainSession);
                    setOpen(false);
                  }}
                >
                  <ArrowLeft size={11} />
                  <span>回主会话</span>
                </button>
              )}
            </div>
          </div>

          {displayList.length > 6 && (
            <div className="subagent-pop-search">
              <Search size={12} className="shrink-0 text-fg-3" />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选子代理类型或 ID..."
              />
              {query && (
                <button type="button" className="subagent-search-clear" onClick={() => setQuery("")} aria-label="清除筛选">
                  <X size={10} />
                </button>
              )}
            </div>
          )}

          <div className="subagent-pop-list">
            {filtered.length === 0 ? (
              <div className="subagent-pop-empty">没有匹配的子代理</div>
            ) : (
              filtered.map((s) => {
                const parsed = parseSubagentTitle(s.title);
                const active = normSessionPath(s.file) === curKey;
                return (
                  <button
                    key={s.file}
                    type="button"
                    role="menuitem"
                    className={"subagent-item" + (active ? " active" : "")}
                    title={s.title}
                    onClick={() => {
                      onOpenSession(s);
                      setOpen(false);
                    }}
                  >
                    <span className={"subagent-dot" + (s.running ? " run" : "")} aria-hidden />
                    <span className="subagent-item-type truncate">{parsed ? parsed.type : s.title || "(无标题)"}</span>
                    {parsed && <span className="subagent-item-id">#{parsed.shortId}</span>}
                    <span className="subagent-item-time">{s.running ? "运行中" : relTime(s.mtime_ms)}</span>
                  </button>
                );
              })
            )}
          </div>

          {autoHiddenSubagents.length > 0 && (
            <button
              type="button"
              className="subagent-pop-foot"
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll
                ? "收起较早结束的子代理"
                : `已自动折叠 ${autoHiddenSubagents.length} 个较早结束的子代理 · 查看全部`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function SubagentReturnBar({
  parentSession,
  currentTitle,
  onBack,
}: {
  parentSession: SessionSummary;
  currentTitle: string;
  onBack: () => void;
}) {
  const parsed = parseSubagentTitle(currentTitle);
  return (
    <div className="subagent-banner">
      <button type="button" className="subagent-back-btn" onClick={onBack} title={`返回主会话：${parentSession.title}`}>
        <ArrowLeft size={12} className="shrink-0" />
        <span className="shrink-0">返回主会话</span>
        <span className="subagent-banner-parent truncate">{parentSession.title || "(无标题)"}</span>
      </button>
      <div className="subagent-banner-meta">
        <Bot size={12} className="shrink-0" />
        <span className="truncate">
          {parsed ? (
            <>
              <span>{parsed.type}</span>
              <span className="subagent-item-id"> #{parsed.shortId}</span>
            </>
          ) : (
            currentTitle || "子代理"
          )}
        </span>
      </div>
    </div>
  );
}
