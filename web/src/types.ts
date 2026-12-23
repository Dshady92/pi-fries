export interface SessionSummary {
  id: string;
  file: string;
  cwd: string;
  title: string;
  mtime_ms: number;
  size: number;
  running?: boolean;
  side?: boolean;
  /** 所属 CLI 后端（"pi" | "acp:agy" | "acp:opencode" 等） */
  backend?: string;
  /** 分叉/委派来源的父会话文件路径 */
  parent_session?: string;
  /** 本地新建但尚未发出第一条消息的草稿会话 */
  _draft?: boolean;
  /** 草稿会话是否启用独立 Git Worktree 隔离 */
  _worktree?: boolean;
  /** 草稿会话可选的隔离 Worktree 名称/分支后缀 */
  _worktreeName?: string;
}

export interface WorktreeEntry {
  path: string;
  branch: string;
  head: string;
  detached: boolean;
  main: boolean;
  managed: boolean;
  dirtyCount: number;
  ahead: number;
  behind: number;
}

export interface WorktreeListResult {
  repo: boolean;
  mainRoot: string;
  mainBranch: string;
  worktrees: WorktreeEntry[];
}

export interface CreateWorktreeResult {
  ok?: boolean;
  worktree: WorktreeEntry;
  mainRoot: string;
  mainBranch: string;
  copiedFiles: string[];
  setupRan: boolean;
  setupOutput?: string | null;
  setupError?: string | null;
}

export interface BackendCapabilities {
  warmStandby: boolean;
  steer: boolean;
  followUp: boolean;
  thinkingLevels: boolean;
  slashCommands: boolean;
  images: boolean;
  diskHistory: boolean;
  modelPicker: boolean;
}

export interface BackendInfo {
  id: string;
  name: string;
  shortName: string;
  kind: "pi" | "acp" | string;
  available: boolean;
  capabilities: BackendCapabilities;
}

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "image"; data?: string; mimeType?: string; url?: string }
  | { type: "toolCall"; id: string; name: string; arguments?: Record<string, unknown> };

export interface PiMessage {
  role: "user" | "assistant" | "toolResult" | "custom" | string;
  content: string | ContentBlock[];
  customType?: string;
  display?: boolean;
  timestamp?: number | string;
  model?: string;
  provider?: string;
  toolCallId?: string;
  toolName?: string;
  details?: Record<string, unknown>;
  isError?: boolean;
  durationMs?: number;
  stopReason?: string;
  errorMessage?: string;
  /** 本地先画出来、还没被 pi 回推确认的用户消息 */
  _local?: boolean;
  /** 本地消息已被 message_start 回推合并，等 message_end 再合并一次 */
  _echo?: boolean;
  /** 运行中发出的引导消息，模型开始处理后清掉 */
  _steer?: boolean;
}

/** 正在执行或刚执行完的工具（输出来自 tool_execution_* 事件） */
export interface LiveTool {
  name: string;
  out: string;
  running: boolean;
  isError?: boolean;
  durationMs?: number;
}

export interface AcpModeOption {
  id: string;
  name?: string;
  description?: string;
}

export interface SessionState {
  model?: { provider: string; id: string; contextWindow?: number };
  thinkingLevel?: string;
  mode?: string;
  modes?: AcpModeOption[];
}

export interface ModelInfo {
  provider: string;
  id: string;
  name?: string;
  contextWindow?: number;
  reasoning?: boolean;
}

/** /open 返回的会话统计（host/src/sessions.rs 的 SessionStats） */
export interface SessionStats {
  messages?: { user?: number; assistant?: number; tool_calls?: number; tool_results?: number; total?: number };
  tokens?: { input?: number; output?: number; cache_read?: number; cache_write?: number; total?: number };
  cost?: number;
  cache_hit_rate?: number | null;
  active_ms?: number;
  /** 当前上下文 token（最后一条有效助手回复的 usage） */
  context_tokens?: number | null;
  /** 部分供应商（如 kiro-subscription）直接上报的上下文占比（0~100） */
  context_percent?: number | null;
}

/** 扩展发来的对话框请求（select / confirm / input / editor） */
export interface UiReq {
  id: string;
  /** 所属会话文件（小写，用于匹配） */
  file: string;
  /** 原始会话文件路径（回答时带给 host） */
  src: string;
  cwd: string;
  method: string;
  title?: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  createdAt?: number;
}

export interface Toast {
  id: number;
  text: string;
  kind: string;
}

export type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled";

export interface TodoItem {
  id: string;
  content: string;
  status: TodoStatus;
  /** 进行中时的动态文案（Pi rpiv-todo 的 activeForm） */
  activeForm?: string;
  /** 优先级（ACP plan entries 常见：high | medium | low） */
  priority?: string;
}

export interface TeamModelRef {
  provider: string;
  id: string;
}

export interface TeamMember {
  id: string;
  name: string;
  role: string;
  backend: string;
  model?: TeamModelRef | null;
  prompt: string;
  sessionFile?: string | null;
  status: "pending" | "starting" | "running" | "idle" | "paused" | "completed" | "failed" | "stopped" | string;
  error?: string | null;
  startedAt?: number | null;
  finishedAt?: number | null;
  lastSummary?: string | null;
  workspaceMode?: string | null;
  cwd?: string | null;
  worktreeBranch?: string | null;
  nativeConversationId?: string | null;
}

export interface TeamTask {
  id: string;
  subject: string;
  description: string;
  ownerId?: string | null;
  status: "pending" | "in_progress" | "completed" | "failed" | string;
  dependencies: string[];
  result?: string | null;
  updatedAt: number;
}

export interface TeamMessage {
  id: string;
  seq: number;
  from: string;
  to: string;
  kind: string;
  text: string;
  timestamp: number;
}

export interface TeamSummary {
  id: string;
  name: string;
  goal: string;
  cwd: string;
  source: "fries" | "agy-swarm" | string;
  state: "draft" | "review_pending" | "running" | "idle" | "paused" | "completed" | "failed" | string;
  leadFile?: string | null;
  permissionMode?: "bypass" | "auto" | "default" | "plan" | string;
  memberCount: number;
  runningCount: number;
  taskTotal: number;
  taskDone: number;
  backends: string[];
  createdAt: number;
  updatedAt: number;
}

export interface TeamSnapshot {
  id: string;
  name: string;
  goal: string;
  cwd: string;
  source: "fries" | "agy-swarm" | string;
  state: string;
  leadFile?: string | null;
  permissionMode?: "bypass" | "auto" | "default" | "plan" | string;
  members: TeamMember[];
  tasks: TeamTask[];
  createdAt: number;
  updatedAt: number;
  messages: TeamMessage[];
  runningCount: number;
  taskDone: number;
  taskTotal: number;
}
