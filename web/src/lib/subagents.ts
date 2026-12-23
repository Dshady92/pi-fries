import type { SessionSummary } from "../types";

/**
 * Pi subagent sessions are created with `parentSession` pointing to their spawning
 * session and a `session_info.name` of the form `<agentType>#<hexId>` (e.g. `general-purpose#a43ecace`).
 * Manual forks / continued sessions also carry `parentSession`, but without the `#<hex>` suffix.
 */
const SUBAGENT_TITLE_RE = /^([A-Za-z0-9_-]+)#([0-9a-f]{6,16})$/i;

export function normSessionPath(p?: string | null): string {
  if (!p) return "";
  return p.trim().replace(/\//g, "\\").toLowerCase();
}

export function parseSubagentTitle(title?: string | null): { type: string; shortId: string } | null {
  const m = (title || "").trim().match(SUBAGENT_TITLE_RE);
  if (!m) return null;
  return { type: m[1], shortId: m[2] };
}

export function isSubagentSession(s: Pick<SessionSummary, "parent_session" | "title">): boolean {
  return Boolean(s.parent_session && s.parent_session.trim()) && SUBAGENT_TITLE_RE.test((s.title || "").trim());
}

export interface SubagentIndex {
  /** Normalized file paths of subagent sessions hidden from the main sidebar. */
  subagentFiles: Set<string>;
  /** Root main-session normalized file path -> its descendant subagent sessions (running first, newest first). */
  childrenByParent: Map<string, SessionSummary[]>;
  /** Subagent normalized file path -> its root main session. */
  parentOf: Map<string, SessionSummary>;
}

export function buildSubagentIndex(sessions: SessionSummary[]): SubagentIndex {
  const byFile = new Map<string, SessionSummary>();
  for (const s of sessions) {
    const key = normSessionPath(s.file);
    if (key) byFile.set(key, s);
  }

  const subagentFiles = new Set<string>();
  const childrenByParent = new Map<string, SessionSummary[]>();
  const parentOf = new Map<string, SessionSummary>();

  for (const s of sessions) {
    if (!isSubagentSession(s)) continue;
    const selfKey = normSessionPath(s.file);
    if (!selfKey) continue;

    // Walk up nested subagent chains until reaching the root non-subagent parent session
    let cur: SessionSummary = s;
    const visited = new Set<string>([selfKey]);
    let rootParent: SessionSummary | undefined;

    while (cur.parent_session) {
      const pKey = normSessionPath(cur.parent_session);
      if (!pKey || visited.has(pKey)) break;
      visited.add(pKey);
      const p = byFile.get(pKey);
      if (!p) break;
      if (!isSubagentSession(p)) {
        rootParent = p;
        break;
      }
      cur = p;
    }

    if (!rootParent) continue;

    const rootKey = normSessionPath(rootParent.file);
    subagentFiles.add(selfKey);
    parentOf.set(selfKey, rootParent);

    let list = childrenByParent.get(rootKey);
    if (!list) {
      list = [];
      childrenByParent.set(rootKey, list);
    }
    list.push(s);
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => {
      if (Boolean(a.running) !== Boolean(b.running)) return a.running ? -1 : 1;
      return b.mtime_ms - a.mtime_ms;
    });
  }

  return { subagentFiles, childrenByParent, parentOf };
}

/** Auto-hide finished subagent sessions older than 30 minutes from the header pill. */
export const SUBAGENT_AUTO_HIDE_MS = 30 * 60 * 1000;

export function partitionSubagents(
  subagents: SessionSummary[],
  archived: Set<string>,
  currentFile: string,
  nowMs: number,
): {
  /** Unarchived running or recently finished subagents (plus currently viewed one). */
  visible: SessionSummary[];
  /** Unarchived finished subagents older than SUBAGENT_AUTO_HIDE_MS. */
  autoHidden: SessionSummary[];
  /** All unarchived finished subagents (eligible for manual clear). */
  clearable: SessionSummary[];
} {
  const curKey = normSessionPath(currentFile);
  const visible: SessionSummary[] = [];
  const autoHidden: SessionSummary[] = [];
  const clearable: SessionSummary[] = [];

  for (const s of subagents) {
    if (archived.has(s.file.toLowerCase())) continue;
    if (!s.running) clearable.push(s);
    const isCurrent = normSessionPath(s.file) === curKey;
    const isRecent = nowMs - s.mtime_ms < SUBAGENT_AUTO_HIDE_MS;
    if (s.running || isCurrent || isRecent) {
      visible.push(s);
    } else {
      autoHidden.push(s);
    }
  }

  return { visible, autoHidden, clearable };
}
