// 斜杠命令面板：输入框里光标前是「/xxx」且没有空格时弹出，列表来自 pi 的 get_commands
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { api } from "../api";

export interface Cmd {
  name: string;
  description: string;
  source: string;
}

// 按「后端 + 项目」缓存；ACP 后端响应极快，采用 5 秒软过期以实时感知磁盘新建/修改的 SKILL.md
const ACP_CACHE_TTL_MS = 5_000;
const cache = new Map<string, { at: number; promise: Promise<Cmd[]> }>();
const listeners = new Set<() => void>();

export function invalidateCommandCache(cwd?: string, backend?: string) {
  if (!cwd && !backend) {
    cache.clear();
  } else {
    for (const k of Array.from(cache.keys())) {
      if (backend && !k.startsWith(`${backend}|`)) continue;
      if (cwd && !k.endsWith(`|${cwd}`)) continue;
      cache.delete(k);
    }
  }
  listeners.forEach((fn) => fn());
}

export function loadCommands(cwd: string, backend = "pi"): Promise<Cmd[]> {
  const key = `${backend}|${cwd}`;
  const isAcp = backend.startsWith("acp:");
  const existing = cache.get(key);
  const now = Date.now();
  if (existing && (!isAcp || now - existing.at < ACP_CACHE_TTL_MS)) {
    return existing.promise;
  }
  const p = api<unknown>(
    "/commands?cwd=" + encodeURIComponent(cwd) + "&backend=" + encodeURIComponent(backend),
  )
    .then((r) => {
      const raw = Array.isArray(r) ? r : ((r as { commands?: unknown[] })?.commands ?? []);
      const list = (raw as Record<string, unknown>[])
        .map((c) => ({
          name: String(c.name || c.command || "").replace(/^\//, ""),
          description: String(c.description || ""),
          source: String(c.source || ""),
        }))
        .filter((c) => c.name);
      if (backend === "pi" && !list.some((c) => c.name.toLowerCase() === "reload")) {
        list.push({
          name: "reload",
          description: "重新加载扩展、技能、提示词与模型配置",
          source: "builtin",
        });
      }
      return list;
    })
    .catch((e) => {
      cache.delete(key);
      throw e;
    });
  cache.set(key, { at: now, promise: p });
  return p;
}

/** 光标前文本以 / 开头且不含空白时返回查询词，否则 null */
export function cmdQueryOf(text: string, caret: number): string | null {
  const head = text.slice(0, caret);
  if (!head.startsWith("/") || /\s/.test(head)) return null;
  return head.slice(1).toLowerCase();
}

export function useCommandList(cwd: string | undefined, query: string | null, backend = "pi") {
  const [all, setAll] = useState<Cmd[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const onInv = () => setRev((n) => n + 1);
    listeners.add(onInv);
    return () => {
      listeners.delete(onInv);
    };
  }, []);

  useEffect(() => {
    setAll(null);
    setErr(null);
  }, [cwd, backend]);

  const isOpen = query !== null;
  useEffect(() => {
    const justOpened = isOpen && !wasOpenRef.current;
    wasOpenRef.current = isOpen;
    if (!isOpen || !cwd) return;
    // 首次加载、收到后端刷新事件、或 ACP 面板重新打开时刷新（受 5s TTL 保护，无额外抖动）
    if (!justOpened && all && rev === 0 && !backend.startsWith("acp:")) return;
    let alive = true;
    loadCommands(cwd, backend)
      .then((l) => {
        if (alive) {
          setAll(l);
          setErr(null);
        }
      })
      .catch((e) => alive && setErr(String((e as Error).message || e)));
    return () => {
      alive = false;
    };
  }, [isOpen, cwd, backend, rev]);
  if (query === null) return { items: [] as Cmd[], loading: false, err: null as string | null };
  // 前缀匹配排前面，其余按包含匹配
  const items = (all || [])
    .filter((c) => c.name.toLowerCase().includes(query))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(query)) - Number(!b.name.toLowerCase().startsWith(query)))
    .slice(0, 40);
  return { items, loading: !all && !err, err };
}

const SRC: Record<string, string> = { builtin: "内置", skill: "技能", prompt: "模板", extension: "扩展", codex: "CDX", agy: "AGY", opencode: "OC", gemini: "GM" };

function HighlightName({ name, query }: { name: string; query: string }) {
  if (!query) return <>/{name}</>;
  const i = name.toLowerCase().indexOf(query.toLowerCase());
  if (i < 0) return <>/{name}</>;
  return (
    <>
      /{name.slice(0, i)}
      <mark>{name.slice(i, i + query.length)}</mark>
      {name.slice(i + query.length)}
    </>
  );
}

export function CmdPalette(props: {
  items: Cmd[];
  query?: string;
  active: number;
  loading: boolean;
  err: string | null;
  onPick: (name: string) => void;
  onHover: (i: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector(".cmd-item.active")?.scrollIntoView({ block: "nearest" });
  }, [props.active, props.items.length]);
  if (!props.loading && !props.err && !props.items.length) return null;
  return (
    <div className="cmdpal" ref={box} role="listbox">
      <div className="cmdpal-list">
        {props.loading && (
          <div className="cmd-empty">
            <Loader2 size={13} className="spin text-blue-400" />
            <span>正在加载命令…（pi 没启动时要等 15–25 秒）</span>
          </div>
        )}
        {props.err && <div className="cmd-empty err">加载命令失败：{props.err}</div>}
        {props.items.map((c, i) => (
          <div
            key={c.name}
            role="option"
            aria-selected={i === props.active}
            className={"cmd-item" + (i === props.active ? " active" : "")}
            onMouseDown={(e) => {
              e.preventDefault();
              props.onPick(c.name);
            }}
            onMouseEnter={() => props.onHover(i)}
          >
            <span className="cname">
              <HighlightName name={c.name} query={props.query || ""} />
            </span>
            <span className="cdesc">{c.description}</span>
            {SRC[c.source] && <span className={"csrc " + c.source}>{SRC[c.source]}</span>}
          </div>
        ))}
      </div>
      {props.items.length > 0 && (
        <div className="cmdpal-foot">
          <span><kbd>↑↓</kbd>选择</span>
          <span><kbd>Tab</kbd> / <kbd>Enter</kbd>填入</span>
          <span><kbd>Esc</kbd>关闭</span>
        </div>
      )}
    </div>
  );
}
