# `pi-desk` 接入其他 CLI 工具架构方案

> 基于当前 `pi-desk` 架构（Rust `host/` 控制面 + React `web/` 统一前端）设计，目标是在**不破坏现有 `pi` 极速体验**的前提下，平滑接入 Claude Code、Codex CLI、OpenCode、Gemini CLI 等主流编码 Agent CLI。

---

## 1. 现状评估：`pi-desk` 为什么很适合做多 CLI 控制面？

梳理现有代码后可以发现，`pi-desk` 已经天然具备「统一控制面」的良好分层：

- **前端已高度解耦**：[store.ts](../web/src/store.ts) 与 [types.ts](../web/src/types.ts) 只依赖两套极简契约：
  - **消息数据模型**：`PiMessage`（`user` / `assistant` / `toolResult`）+ `ContentBlock`（`text` / `thinking` / `image` / `toolCall`）+ `LiveTool`。
  - **约 10 个标准化 WebSocket 事件**：`agent_start`、`message_start`、`message_update`（`text_delta`/`thinking_delta`）、`message_end`、`tool_execution_start/update/end`、`agent_end`、`agent_settled`、`extension_ui_request`。
- **后端 RPC 表面积很窄**：[main.rs](../host/src/main.rs) 调用底层 CLI 的动作集中在 ~12 个命令（`new_session`、`switch_session`、`prompt`/`steer`/`follow_up`、`abort`、`set_model`、`set_thinking_level`、`get_available_models`、`get_commands`、`compact`、`set_session_name`、`extension_ui_response`）。
- **真正和 `pi` 强耦合的只有 3 处**：
  1. [pi.rs](../host/src/pi.rs)：子进程启动命令（`rpc-entry.js` / `--mode rpc`）与 NDJSON 协议编解码。
  2. [sessions.rs](../host/src/sessions.rs)：只扫描 `~/.pi/agent/sessions/**/*.jsonl` 且按 `pi` 的 JSONL schema 解析。
  3. **会话主键假设**：全链路默认把「会话本地 `.jsonl` 文件路径 `file`」当作唯一主键（如 `sess:<file>`、`running`、`archived`、`sidechats`）。

---

## 2. 接入协议选型：双轨制「ACP 通用通道 + 主流 CLI 原生适配器」

各主流 CLI 工具的机读协议差异较大，**纯靠硬编码每个 CLI 会维护成本爆炸，纯靠标准协议又会损失原生历史会话与特色能力**。最优方案是**双轨并存**：

### 轨道 A：ACP（Agent Client Protocol）通用适配器（最高杠杆）
ACP 是目前 Zed、JetBrains、OpenCode、Gemini CLI 以及社区适配器（如 `claude-code-acp`、`codex-acp`）广泛支持的 **JSON-RPC 2.0 over stdio** 标准协议。

**ACP 与 `pi-desk` 现有机制几乎 1:1 对应**：

| ACP 方法 / 通知 | 映射到 `pi-desk` 内部事件 / API |
|---|---|
| `initialize` / `session/new` / `session/load` | `POST /api/new`、`POST /api/open` |
| `session/prompt`（支持文本 + 图片 content blocks） | `POST /api/prompt` |
| `session/cancel` | `POST /api/abort` |
| `session/update`（`agent_message_chunk`、`agent_thought_chunk`、`tool_call`、`tool_call_update`） | 转换为 `message_update`、`tool_execution_start/update/end` 推入 `hub` |
| `session/request_permission` | 转换为 `extension_ui_request`（select/confirm），直接复用现有前端 `UiDialogs` + `/api/ui` 审批！ |

- **价值**：写完 1 个 `AcpDriver`，**Gemini CLI（`gemini --experimental-acp`）、OpenCode（`opencode acp`）以及任意 ACP 兼容 Agent** 可通过配置文件零代码接入。

### 轨道 B：主流 CLI 原生适配器（零额外包依赖 + 直读原生历史会话）

对于高频使用的核心工具，提供原生 `Driver` + 对应 `HistoryStore` 扫描器，体验与 `pi` 拉齐：

| CLI 工具 | 运行时接入协议 | 本地历史会话存储（只读懒加载） | 特色能力映射 |
|---|---|---|---|
| **pi（现有）** | `--mode rpc`（NDJSON over stdio）+ 温备领养池 | `~/.pi/agent/sessions/<slug>/*.jsonl` | 完整支持 `steer` / `follow_up` / `thinking` / `/commands` / `UiDialogs` |
| **Antigravity CLI (`agy`)** | **首选轨道 A：`agy acp`**（原生 ACP JSON-RPC 2.0 over stdio，支持 `--process-per-session` 按会话隔离 worker）；**备选轨道 B**：`agy -p --input-format stream-json --output-format stream-json`（支持 `--resume <id>`、`--model`、`--effort`、`--mode`） | `agy conversations list` + `~/.gemini/antigravity-cli/` 本地对话与 transcript（默认数据目录 `antigravity-cli`，与桌面端隔离；亦可经 `agy models` / `agy usage` 拉取模型与配额） | 原生支持多模态/思考档位（`low/medium/high/xhigh/max`）、执行模式（`accept-edits/auto/plan`）、沙箱与工具审批（ACP `session/request_permission` 直接复用 `UiDialogs`） |
| **Claude Code** | `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`（支持 `--resume <session_id>`） | `~/.claude/projects/<slug>/*.jsonl` | 支持多轮常驻流式 stdin/stdout、图片、model 切换、权限模式 / 审批桥接；`thinking` 块直接映射 `thinking_delta` |
| **Codex CLI** | **`codex app-server`**（官方 JSON-RPC over stdio，正是 IDE 插件与 T3 Code 使用的协议）；降级可用 `codex exec --json` / `resume` | `~/.codex/sessions/YYYY/MM/DD/*.jsonl` | 原生支持 `thread/start`、`thread/resume`、`turn/start`、`turn/steer`、`turn/interrupt`、审批回调与推理档位 |
| **OpenCode** | 优先走轨道 A（`opencode acp`）；可选 `opencode serve`（HTTP + SSE） | OpenCode 本地 DB / 通过 server API 拉取 | 支持多模型、多 Agent 模式、MCP 扩展 |
| **Gemini CLI** | 优先走轨道 A（`gemini --experimental-acp`）；轻量模式 `gemini -p --output-format stream-json --resume` | Gemini CLI 本地会话目录 | 原生流式输出、工具调用事件与审批 |

> **为什么不推荐用 PTY 模拟终端输出（scrape ANSI）？**
> 模拟终端解析 ANSI 屏幕在遇到 TUI 重绘、代码折叠、工具参数展开和移动端排版时极其脆弱，且无法可靠还原结构化 `ToolCard`、`ThinkingBlock` 与图片块。**坚持“结构化协议优先（RPC / JSON-RPC / stream-json / ACP）”，PTY 只作为辅助的独立内置终端（可选），绝不作为对话协议层。**

---

## 3. 核心架构改造设计

### 3.1 统一后端抽象层（Rust `host/src/backends/`）

将当前的 `pi.rs` 与 `sessions.rs` 重构为插件化的 Trait 注册表：

```text
host/src/
  backends/
    mod.rs          # BackendRegistry + AgentDriver trait + HistoryStore trait + CanonicalEvent
    pi.rs           # 迁移自原 host/src/pi.rs + sessions.rs（保持 100% 现有优化）
    acp.rs          # 通用 ACP JSON-RPC 2.0 Driver（可配置任意命令行启动参数）
    claude.rs       # Claude Code stream-json Driver + ~/.claude/projects 扫描器
    codex.rs        # Codex app-server Driver + ~/.codex/sessions 扫描器
  runtime/
    pool.rs         # 通用进程池（复用 Windows Job Object + LRU 回收 + 可选温备池）
    events.rs       # 统一规范化事件（直接复用前端现有 WS 事件格式，前端改动极小）
```

核心抽象接口示意：

```rust
pub struct BackendCapabilities {
    pub warm_standby: bool,      // 是否需要温备领养（pi 需要，Claude/Codex 冷启动快可关闭）
    pub steer: bool,             // 运行中是否支持引导（pi、Codex 支持；部分工具降级为排队/中断重发）
    pub follow_up: bool,         // 是否支持排队追问
    pub thinking_levels: bool,   // 是否支持思考档位切换
    pub slash_commands: bool,    // 是否支持动态拉取 /commands
    pub images: bool,            // 是否支持图片输入
    pub disk_history: bool,      // 是否支持 host 直读本地历史文件（免拉起进程秒开）
    pub model_picker: bool,      // 是否支持运行时切换模型
}

#[async_trait]
pub trait AgentDriver: Send + Sync {
    fn id(&self) -> &str;                         // "pi" | "claude" | "codex" | "acp:gemini" ...
    fn display_name(&self) -> &str;
    fn capabilities(&self) -> BackendCapabilities;
    async fn probe_available(&self) -> bool;      // 检测本机 CLI 是否已安装可用

    // 会话发现与只读打开（不拉起进程，保持毫秒级切换）
    async fn scan_sessions(&self) -> Vec<SessionSummary>;
    async fn open_session(&self, session_ref: &SessionRef, limit: usize, before: Option<usize>) -> Result<OpenedSession, String>;

    // 运行时控制（复用统一进程池 + Windows Job Object）
    async fn create_session(&self, cwd: &str, opts: CreateOpts) -> Result<SessionSummary, String>;
    async fn send_prompt(&self, req: PromptInput, hub: broadcast::Sender<Value>) -> Result<PromptAck, String>;
    async fn abort(&self, session_ref: &SessionRef) -> Result<(), String>;
    async fn respond_ui(&self, session_ref: &SessionRef, payload: Value) -> Result<(), String>;
    async fn list_models(&self, cwd: &str) -> Result<Vec<ModelInfo>, String>;
}
```

### 3.2 会话标识升级：从「文件路径 `file`」到「逻辑会话键 `sessionKey`」

这是多 CLI 接入**最关键的数据模型改造**：

- **现状**：`file` 同时承担了“唯一 ID”和“磁盘文件路径”两个角色（例如 `sess:d:\...\xxx.jsonl`）。
- **问题**：Codex / OpenCode / ACP 会话可能只暴露 `session_id`（UUID），不一定有单一 `.jsonl` 文件路径，或路径在首次发送后才生成。
- **方案**：
  - 在 `SessionSummary` 与所有 API/WS 消息中引入：
    - `backend: string`（默认 `"pi"`，保证老数据零迁移）
    - `sessionKey: string`（统一主键，如 `pi:<lower_file>`、`claude:<session_id>`、`codex:<thread_id>`、`acp:gemini:<session_id>`）
    - `file?: string`（保留为可选字段，`pi` 会话继续填充以完全向后兼容现有 `archived.json`、`sidechats.json` 和前端逻辑）
  - 进程池、运行态集合 `running`、WS 事件路由统一按 `sessionKey` 索引。

### 3.3 统一规范化事件协议（前端零大改）

所有 `AgentDriver` 在 Rust 侧把各家 CLI 的原生事件流**翻译为 `pi-desk` 现有的标准化 WS 事件**，再广播到 `hub`：

- 文本流 -> `message_update` (`text_delta`)
- 思考/推理流 -> `message_update` (`thinking_delta`)
- 工具调用 -> `tool_execution_start` / `tool_execution_update` / `tool_execution_end`
- 权限确认 / 交互提问 -> `extension_ui_request`（复用现有 [UiDialogs.tsx](../web/src/components/UiDialogs.tsx)）
- 轮次结束 -> `agent_end` + `agent_settled`

这样做的好处是：**前端 `Messages.tsx`、`ToolCard.tsx`、`ChatMinimap.tsx`、移动端适配、图片灯箱、甚至未来的跨会话联动，全部一次编写、全 CLI 复用。**

### 3.4 前端 UI 适配与能力协商

1. **后端探测接口 `GET /api/backends`**：返回本机已检测到的可用 CLI 列表、图标标识、版本及 `capabilities` 矩阵。
2. **新建会话选择引擎**：在项目栏点击「新建会话」时，提供快捷引擎切换胶囊（如 `pi` / `Claude` / `Codex` / `Gemini`），并记住每个项目上次使用的默认 CLI。
3. **侧边栏来源徽章与筛选**：每条会话旁展示小号引擎标识（如 `pi` / `CC` / `CX` / `GM`），支持按项目聚合查看所有 CLI 的历史会话，也支持按引擎过滤。
4. **控件按 `capabilities` 优雅降级**：
   - 不支持 `thinking_levels` -> 隐藏思考档位下拉框。
   - 不支持 `steer` -> 运行中禁用引导或提示改为「排队追问 / 停止后发送」。
   - 不支持 `images` -> 隐藏上传图片按钮并拦截粘贴图片提示。
   - 权限模式（如 Claude Code 的 `plan / acceptEdits / bypassPermissions` 或 Codex 的审批策略）-> 统一收纳到输入框底部状态胶囊。

### 3.5 用户自定义 CLI 配置（`~/.pi-desk/backends.json`）

除了内置检测常见 CLI，允许用户通过配置文件扩展任意 ACP / 自定义命令工具，例如：

```json
{
  "backends": [
    {
      "id": "acp:agy",
      "type": "acp",
      "name": "Antigravity (agy)",
      "command": "agy",
      "args": ["acp", "--stdio"],
      "enabled": true
    },
    {
      "id": "acp:opencode",
      "type": "acp",
      "name": "OpenCode",
      "command": "opencode",
      "args": ["acp"],
      "enabled": true
    },
    {
      "id": "acp:gemini",
      "type": "acp",
      "name": "Gemini CLI",
      "command": "gemini",
      "args": ["--experimental-acp"],
      "enabled": true
    }
  ]
}
```

---

## 4. 与「跨会话联动」的协同放大效应

一旦「多 CLI 接入」与「跨会话联动」在 `pi-desk` 控制面汇合，将产生 1+1>2 的能力：

1. **跨工具上下文引用（`@引用`）**：在 `pi` 会话里直接 `@` 引用刚才在 Claude Code 会话里得出的调研结论，无需人工复制粘贴。
2. **跨工具便携交接（Portable Handoff）**：在 Codex 里改完代码遇到疑难架构问题，一键把摘要上下文交接给 Claude Code 或 `pi` 继续分析。
3. **异构多 Agent 编排**：通过统一的本地控制面 API，允许主会话（如 `pi`）调用 `spawn_session(backend="codex", ...)` 把不同子任务派给各自最擅长的 CLI 工具执行并汇总结果。

---

## 5. 分阶段实施路线（建议顺序）

| 阶段 | 目标 | 核心工作量 | 产出效果 |
|---|---|---|---|
| **M0：内核抽象（无感重构）** | 把 `pi.rs` / `sessions.rs` 抽成 `AgentDriver` + `SessionRef` + `GET /api/backends` | 中（纯重构，对外行为不变） | `pi` 体验零退化，为新驱动腾出清晰接口 |
| **M1：接入 ACP 通用驱动** | 实现 `backends/acp.rs`（JSON-RPC 2.0 over stdio）+ 审批映射到 `UiDialogs` + `backends.json` | 中 | 一次性跑通 **Antigravity CLI (`agy acp`)、OpenCode、Gemini CLI** 等所有 ACP 工具 |
| **M2：接入 Claude Code 原生驱动** | 实现 `backends/claude.rs`（`stream-json` 双向流 + `~/.claude/projects` 历史扫描） | 中 | 侧边栏直接浏览历史 Claude Code 会话并无缝续聊 |
| **M3：接入 Codex CLI 原生驱动** | 实现 `backends/codex.rs`（`codex app-server` JSON-RPC + `~/.codex/sessions` 历史扫描） | 中 | 完整支持 Codex 多轮对话、steer 与权限审批 |
| **M4：打通跨 CLI 联动** | `@引用`、Portable Handoff、跨后端 `spawn_session` | 中 | 真正成为统一的本地多 Agent 工作台 |

---

## 6. 关键风险与避坑清单

1. **Windows 进程树与编码问题**：
   - 所有新接入的 CLI 子进程必须统一复用 [pi.rs](../host/src/pi.rs#L13-L135) 中的 `win_job::ProcessJob`（`KILL_ON_JOB_CLOSE`）与 `CREATE_NO_WINDOW`，防止 Windows 弹窗和 MCP 子进程泄漏。
   - 统一设置 `NO_COLOR=1`、`FORCE_COLOR=0` 及 UTF-8 环境变量，防止部分 CLI 混入 ANSI 控制符或 GBK 乱码。
   - Windows 上通过 npm 全局安装的 CLI 往往是 `.cmd` 包装脚本（如 `claude.cmd`、`codex.cmd`），需解析其底层 `node <entry.js>` 或正确通过 `cmd /c` / 可执行路径启动，确保 stdin/stdout 管道和中断信号正常。
2. **权限审批超时与阻塞**：
   - Claude Code / Codex / ACP 的工具审批若无客户端在线会一直挂起。需支持：断线重连后通过 `GET /api/open` 或 WS 重放未决审批弹窗；手机端可一键批准/拒绝；支持按会话配置默认审批策略。
3. **成本与 Token 统计口径差异**：
   - 不同 CLI 的 `usage` 字段格式（缓存命中、费用计算）不同，需在 `SessionStats` 映射层做容错处理，缺省项显示为 `—` 而非 `0`。
4. **并发写冲突**：
   - 若用户同时在原生终端和 `pi-desk` 里操作同一个 Claude/Codex 会话，可能产生文件写冲突。`host` 应以只读方式扫描磁盘历史，且在发送 prompt 前检查目标会话状态或提示锁冲突。
