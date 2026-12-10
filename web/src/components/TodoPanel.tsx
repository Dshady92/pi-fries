import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, Circle, ListTodo, Loader2, XCircle } from "lucide-react";
import { useStore } from "../store";
import type { TodoItem } from "../types";

export function TodoStatusIcon({ status, size = 13 }: { status: TodoItem["status"]; size?: number }) {
  if (status === "completed") return <CheckCircle2 size={size} className="todo-ic done" />;
  if (status === "in_progress") return <Loader2 size={size} className="todo-ic run spin" />;
  if (status === "cancelled") return <XCircle size={size} className="todo-ic cancel" />;
  return <Circle size={size} className="todo-ic pending" />;
}

const STORAGE_KEY = "pd-todo-collapsed";
const MAX_STORED = 200;

function loadCollapsedMap(): Map<string, boolean> {
  const map = new Map<string, boolean>();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const obj = JSON.parse(raw) as Record<string, boolean>;
      if (obj && typeof obj === "object") {
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === "boolean") map.set(k, v);
        }
      }
    }
  } catch {
    /* ignore */
  }
  return map;
}

const collapsedBySession = loadCollapsedMap();

function saveCollapsedMap() {
  try {
    while (collapsedBySession.size > MAX_STORED) {
      const first = collapsedBySession.keys().next().value;
      if (first === undefined) break;
      collapsedBySession.delete(first);
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(collapsedBySession)));
  } catch {
    /* ignore */
  }
}

function getSessionCollapsed(key: string): boolean {
  return key ? (collapsedBySession.get(key) ?? false) : false;
}

function setSessionCollapsed(key: string, value: boolean) {
  if (!key) return;
  collapsedBySession.delete(key);
  collapsedBySession.set(key, value);
  saveCollapsedMap();
}

export function TodoPanel() {
  const todos = useStore((s) => s.todos);
  const sessionKey = useStore((s) => s.current?.file || s.current?.id || "");
  const [collapsed, setCollapsed] = useState(() => getSessionCollapsed(sessionKey));

  // 切换会话时恢复该会话上次的折叠/展开状态（首次默认展开）
  useEffect(() => {
    setCollapsed(getSessionCollapsed(sessionKey));
  }, [sessionKey]);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      setSessionCollapsed(sessionKey, next);
      return next;
    });
  };

  const stats = useMemo(() => {
    const total = todos.length;
    const completed = todos.filter((t) => t.status === "completed").length;
    const active = todos.find((t) => t.status === "in_progress");
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
    const allDone = total > 0 && todos.every((t) => t.status === "completed" || t.status === "cancelled");
    return { total, completed, active, pct, allDone };
  }, [todos]);

  if (todos.length === 0 || stats.allDone) return null;

  return (
    <div className={"todo-panel" + (stats.allDone ? " all-done" : "") + (collapsed ? " collapsed" : "")}>
      <button
        type="button"
        className="todo-panel-head"
        onClick={toggleCollapsed}
        aria-expanded={!collapsed}
      >
        <span className="todo-panel-chev">
          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
        </span>
        <ListTodo size={13} className="todo-panel-ico" />
        <span className="todo-panel-title">任务清单</span>
        <span className="todo-panel-count">
          {stats.completed}/{stats.total}
        </span>
        <span className="todo-panel-bar" aria-hidden>
          <span className="todo-panel-bar-fill" style={{ width: `${stats.pct}%` }} />
        </span>
        {collapsed && stats.active && (
          <span className="todo-panel-active-preview">
            <Loader2 size={11} className="spin shrink-0" />
            <span className="truncate">{stats.active.activeForm || stats.active.content}</span>
          </span>
        )}
      </button>
      {!collapsed && (
        <ul className="todo-list">
          {todos.map((item) => {
            const label =
              item.status === "in_progress" && item.activeForm && item.activeForm !== item.content
                ? item.activeForm
                : item.content;
            return (
              <li key={item.id} className={"todo-item st-" + item.status} title={item.content}>
                <TodoStatusIcon status={item.status} size={13} />
                <span className="todo-item-text">{label}</span>
                {item.priority && item.priority.toLowerCase() === "high" && item.status !== "completed" && (
                  <span className="todo-prio high">高</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
