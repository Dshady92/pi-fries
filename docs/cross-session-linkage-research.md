# `pi-desk` 跨会话联动与多会话底座调研总结

> 整理自对话 [Casual Greeting](conversation://2536b0ff-5cf4-4809-862c-c9c04731a996)（2026-12-02 ～ 2026-12-03）的调研记录与已落地代码现状。

---

## 1. 调研背景与时间线

| 时间（本地） | 阶段 | 调研 / 讨论内容 | 状态 |
|---|---|---|---|
| 12-03 13:22 | 底座调研 | 剖析 `pi-desk` 连接 `pi` 的底层机制，对照 `pi-coding-agent`（RPC / SDK）与 `@agegr/pi-web`，评估多会话并发与冷启动演进方案（方案 A / B / B+） | 已完成 |
| 12-03 13:29–14:05 | 底座落地 | 按**方案 A** 落地温备池领养、Windows Job Object、服务端增量字节索引缓存与前端温缓存 LRU，解决多会话切换重载与冷启动慢问题 | **已落地** |
| 12-03 14:07 | 跨会话调研 | 调研 **T3 Code（`pingdotgg/t3code` Orchestrator V2）** 的会话间交互机制，并提出 `pi-desk` 轻/重两档落地方案 | **调研完成，待实施** |
| 12-03 14:36 | 暂缓 | 优先补齐图片传入与放大预览能力，跨会话联动暂搁置 | 现已可重启推进 |

---

## 2. 标杆参考：T3 Code 的跨会话联动机制

T3 Code（`pingdotgg/t3code`）定位为 Agent Control Plane（统一驱动 Claude Code、Codex、Cursor、OpenCode 等）。其 **Orchestrator V2** 运行时并非把两个会话的上下文强行拼成一个窗口，而是通过**「控制面统一管会话 + 内置 MCP 编排工具注入给每个 Agent」**实现跨会话协同。

### 2.1 核心交互能力清单

| 能力 | 机制与实现方式 | 典型场景 |
|---|---|---|
| **独立持久线程 + 隔离** | 每个任务是独立 Durable Thread，映射到原生 CLI 会话，可选绑定独立 Git worktree / 分支，支持跨设备接管与 steer | 多任务并行开发、手机端随时干预 |
| **引导 / 排队 + 侧聊** | 服务端持久化消息队列支持运行中 `steer` 或 `follow-up`；`/btw`、`/side` 侧聊不打断主线程 | 主任务运行期间顺手追问、纠偏 |
| **父子委派（`delegate_task`）** | Orchestrator V2 暴露内置 MCP 工具 `delegate_task`，父线程可指定任意 provider/model 拉起子 Agent（可选独立 worktree），支持同步等待或后台异步（`isBackgrounded`），主对话内嵌可点击的 **Subagent Card** | 主会话用强模型规划，把局部改造/检索委派给快模型并行执行 |
| **线程间编程式通信（`t3_thread_*`）** | 通过 `t3_thread_launch`、`t3_thread_read`、`t3_thread_send`（及 `t3_thread` 管理工具）让 Agent 自主列举、读取、创建、重命名、等待并向其他线程发消息；`t3_thread_send` 遇到空闲线程会自动唤醒，运行中则转为 `steer` 或 `follow-up` | 会话 A 询问会话 B 的进展、互相传递接口变更、多 Agent 协作 |
| **消息级分叉（Forks）** | 从任意一条历史消息分叉出一条新线程，保留之前的对话上下文而不改动原时间线 | 同一问题用不同模型或不同实现思路做 A/B 对比 |
| **便携式交接（Portable Handoffs）** | 在对话中途跨模型/跨厂商/跨环境转移时，因底层历史格式不互通，采用 **transcript replay / 按预算打包上下文**（保留原始需求、最近若干轮问答、关键命令输出），在目标会话自动续接 | Claude 讨论完架构后交接给 Codex/其他模型实现 |
| **跨项目 / 跨环境演进** | 社区路线涵盖线程跨项目迁移（`t3 thread move`）、跨机器 Linked Environments（经扩展 MCP 跨机读写与发消息）、Deep Link / CLI 拉起 | 分布式多机开发环境统一调度 |

### 2.2 调研观察到的工程边界与坑点

T3 Code 仓库 Issue 中暴露出的典型编排难点，后续在 `pi-desk` 落地时需提前规避：
- **父 Agent 唤醒时机**：异步子 Agent 完成后或通过 `t3_thread_send` 回传结果时，如何可靠唤醒空闲中的父会话，避免 UI 一直卡在 `"Waiting on subagent"` 状态。
- **循环调用与并发风暴**：会话 A 与会话 B 相互发消息时，需要深度限制、最大轮次或显式确认机制。
- **状态同步**：后台线程被另一个会话唤醒开始运行后，前端侧边栏运行红点、消息流与缓存需实时同步。

---

## 3. `pi-desk` 底层连接机制与多会话底座调研

跨会话联动的前提是**多会话能够低延迟并发运行、秒级切换且互不干扰**。此前针对 `pi-desk` 与 `pi` 的连接机制做了深入调研（对照 `@earendil-works/pi-coding-agent` v1.6.0 官方文档及 `@agegr/pi-web` v0.17.0 源码）：

### 3.1 `pi` 官方接口与 `pi-web` 对照
- **`pi-coding-agent` 提供两套官方入口**：
  1. **Node SDK（进程内）**：`createAgentSession` / `AgentSessionRuntime`（支持 `newSession`、`switchSession`、`fork`、`prompt`、`steer`、`followUp`、`abort`、`waitForIdle`、`subscribe`）。`@agegr/pi-web` 即采用此方式，在 Next.js Node 进程内复用单份 V8 与扩展。
  2. **RPC（子进程 JSONL over stdio）**：`--mode rpc`（或专用入口 `dist/bundle/rpc-entry.js`），通过 stdin/stdout 传输 Command / `response` / Session Event / 双向 `extension_ui_request`。
- **关键协议语义**：
  - `prompt` 的 `response.data.disposition` 区分 `"started"` / `"handled"` / `"queued"`（扩展消费的 `"handled"` 不启动新 run）。
  - `agent_end` 仅表示单轮结束（后续仍可能有重试/compaction/steer），真正空闲以 **`agent_settled`** 为准。
  - `new_session` 原生支持 `parentSession` 参数，可直接用于父子血缘记录；`fork` 亦为原生 RPC 命令。

### 3.2 改造前痛点与 3 种演进方案对比

改造前 `pi-desk` 存在 5 个核心瓶颈：启动预热挂在项目键导致 0 命中、新建/侧聊触发双重冷启动、部分接口路由错位或反向冷启动、单会话单 Node 进程上限（原 `MAX_PROCS = 6`）、Windows 杀进程易残留 MCP 子进程。

| 方案 | 架构方式 | 优势 | 局限 | 结论 |
|---|---|---|---|---|
| **方案 A：温备池 + 进程领养（纯 Rust 改 `Pool`）** | 保留 `--mode rpc` 独立子进程，预热 `standby:<cwd>`，发消息/新建时原子领养为 `sess:<file>` 并后台补位 | 改动小；隔离性最高（单会话崩溃互不影响）；不耦合 SDK 内部变更 | 极高并发时内存高于单进程方案（受 `MAX_PROCS` 约束） | **已选定并落地** |
| **方案 B：单常驻 Node SDK Sidecar** | Rust 网关 + 1 个 Node Worker 进程内管全部 `AgentSession` | 全会话亚秒级、内存最低、无进程数上限 | 单 Worker 崩溃波及全局；跨项目 `process.cwd()` 扩展可能冲突 | 暂不采用 |
| **方案 B+：按项目 1 个 Node SDK Worker** | 按 `cwd` 起 Worker，同项目主会话 + 多并发会话 + 侧聊共享进程 | 兼顾项目隔离与同项目高并发低内存 | 引入 Node Worker 维护与 SDK 适配成本 | 可作为未来高并发多 Agent 编排的下一阶段升级方向 |

### 3.3 方案 A 已落地成果（跨会话联动的现有底座）
- **后端进程池与生命周期（[pi.rs](../host/src/pi.rs)、[main.rs](../host/src/main.rs)）**：
  - 优先使用 `rpc-entry.js`；`MAX_PROCS = 8`；实现 `standby:<cwd>` 温备池 + `get_or_adopt` / `promote` 原子领养 + `spawn_refill_standby` 后台补位，冷启动从 15–25s 降至 ~0.3–0.5s。
  - Windows 绑定 Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），回收进程时整树清理子 MCP/shell。
- **读写分离与毫秒级切换（[sessions.rs](../host/src/sessions.rs)、[store.ts](../web/src/store.ts)）**：
  - 后端单遍流式 + 增量字节索引 LRU 缓存（`OPEN_CACHE_MAX = 32`），支持 `ifMtime`/`ifSize` 条件校验（`<1ms` 返回 `unchanged`）及按字节偏移精准向上分页。
  - 前端温缓存 LRU（保留 20 个空闲会话 + 全部运行中会话），切换大会话 0ms 恢复。

---

## 4. `pi-desk` 现有控制面资产盘点

从现有代码核实，`pi-desk` 的 Rust `host` 已经天然构成了一套完整的本地 Agent 控制面：

1. **已有并行侧聊与上下文注入范式**：
   - 路由：`GET /api/sidechats`、`POST /api/sidechat/register`、`POST /api/sidechat/delete`（[main.rs](../host/src/main.rs#L577-L740)）。
   - 机制：[sidestore.ts](../web/src/sidestore.ts#L30-L39) 在建侧聊时调用 `/api/new` 传入 `isolate`，首条消息提取主会话最近 12 条消息（每条截断 600 字）包成 `[主对话上下文，仅作背景] ...` 注入。
2. **完备的会话控制 HTTP API（[main.rs](../host/src/main.rs#L2451-L2490)）**：
   - 发现与读取：`GET /api/sessions`、`GET /api/sessions/{id}/stats`、`POST /api/open`（支持 `before`/`limit` 分页）
   - 创建与驱动：`POST /api/new`、`POST /api/prompt`（支持指定 `file`、`mode: prompt | steer | follow_up`、`images`、`model`、`thinking`）、`POST /api/abort`、`POST /api/rename`
3. **按会话隔离的实时事件总线与 UI 桥接**：
   - `hub: broadcast::Sender<Value>` -> `/ws`，每条事件携带 `file` 和 `cwd`。
   - `extension_ui_request` -> 前端 `UiDialogs` -> `POST /api/ui` 投递回目标会话进程（[main.rs](../host/src/main.rs#L1442-L1465)）。
4. **本机免鉴权通道**：
   - `api_guard` 对 `loopback`（`127.0.0.1`）自动放行（[main.rs](../host/src/main.rs#L210-L260)），这意味着本机 `pi` 进程加载的扩展或 MCP Server 可以直接调用 `http://127.0.0.1:7788/api/*` 操纵控制面，无需处理配对 token。

---

## 5. `pi-desk` 跨会话联动推荐落地路线

结合前期调研结论与现有底座，建议分阶段推进：

### 阶段一：人来牵线（最轻、可控、立即可用）
1. **输入框 `@引用其他会话`**：
   - 在 `Composer` 输入 `@` 时弹出当前项目（或跨项目）的最近会话列表。
   - 选中后调用 `/api/open` 读取目标会话最近 N 轮（或由后端提供轻量摘要接口），以结构化引用块注入本次 prompt（类似侧聊的 `ctxPrefix`，UI 渲染为可点击跳转的引用芯片）。
2. **任意消息一键 Fork 分叉**：
   - 在消息气泡操作栏提供「从此处分叉」按钮，底层调用 `pi` 原生 RPC `fork`（或复制前缀创建新 `.jsonl` 并记录 `parentSession`），在侧边栏展示父子缩进或来源徽章。

### 阶段二：AI 之间自主通信（对齐 T3 Code Orchestrator V2）
为 `pi` 提供一个极简的内置扩展或本地 MCP Server（直连 `http://127.0.0.1:7788/api/*`），向 Agent 暴露 5 个核心工具：

| 工具名 | 映射 `host` 能力 | 说明 |
|---|---|---|
| `list_sessions` | `GET /api/sessions` | 列出当前/跨项目会话（标题、cwd、running 状态、最近活跃时间） |
| `read_session` | `POST /api/open` | 读取目标会话最近 N 条消息（支持过滤工具输出、截断长度以省 token） |
| `send_to_session` | `POST /api/prompt` | 向目标会话发消息；空闲自动唤醒，运行中支持 `steer` / `follow_up` |
| `spawn_session` | `POST /api/new` + `/api/prompt` | 在指定 `cwd`/worktree 启动子会话执行独立任务（记录 `parentSession`） |
| `wait_session` | 订阅 `/ws`（监听 `agent_settled`）或新增 `/api/wait` | 阻塞等待目标会话完成当前轮并返回其最后一条助手回复 |

> **关键配套**：
> - `host` 侧需新增 `POST /api/wait`（基于 `hub` 监听目标 `file` 的 `agent_settled` / `host_pi_exited` + 超时保护），避免 MCP 轮询。
> - `host` 侧记录父子血缘与调用深度（例如 `MAX_DELEGATION_DEPTH = 2`），防止会话间死循环互发；前端把 `spawn_session` / `send_to_session` 渲染为可点击跳转的 **Subagent / 联动卡片**。

### 阶段三：跨模型 / 跨 CLI 便携交接（Portable Handoff）
- 结合多 CLI 接入规划，提供「打包当前会话上下文 -> 在另一个模型/CLI 工具中续接」能力，按 token 预算提取原始目标、关键结论与未完成事项。
- 如未来并发子会话数量频繁超过 `MAX_PROCS = 8`，再将后端从「方案 A」平滑演进至「方案 B+（按项目 1 个 SDK Worker）」。

---

## 6. 待确认事项（Open Questions）

1. **优先落哪个阶段**：先做轻量的「阶段一（`@引用会话` + 消息 Fork）」，还是直接做「阶段二（5 工具 MCP 让 AI 自主跨会话联动）」？
2. **默认作用域**：跨会话检索/发消息默认限定在**同一项目 `cwd` 内**，还是允许**跨项目**联动（例如前端仓库会话直接问后端仓库会话）？
3. **写操作审批策略**：AI 调用 `send_to_session` / `spawn_session` 时，是否默认直接执行，还是首次需要通过 `UiDialogs` 弹出人工确认？
