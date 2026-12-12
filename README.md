# Fries (pi-desk)

Fries 是一个本地优先的多会话 Agent 桌面控制面，由 Rust 后端服务（`host/`）、React Web 界面（`web/`）、Tauri 2 桌面壳（`shell/`）、MCP 桥接脚本（`mcp/`）和 Expo 移动端（`mobile/`）组成。

## 目录结构

- `host/`：Rust (`axum` + `tokio`) 本地控制面，管理 Pi / ACP 进程池、会话读写、WebSocket 推送、多 Agent Teams 与设备配对。
- `web/`：React + TypeScript + Vite 前端界面，构建产物输出到 `web/dist/`，由 `host` 直接托管。
- `shell/`：Tauri 2 桌面壳，提供系统托盘、单实例窗口并自动拉起 `pi-desk-host`。
- `mcp/`：`pi-desk-mcp.mjs`，用于团队协作 / 跨会话 MCP 工具桥接。
- `mobile/`：React Native (Expo) 移动端客户端。

## 环境要求

- **Node.js** 22+ 与 **pnpm**
- **Rust** toolchain (`cargo`, `rustc`)
- **Pi CLI**（支持 `~/.pi/agent` 托管安装、npm 全局安装，或任意在 `PATH` 中可用的 `pi`）
- 如需构建桌面壳：安装 [Tauri 2 前置依赖](https://v2.tauri.app/start/prerequisites/)

## 快速开始（新电脑首次运行）

### 1. 构建前端
```bash
cd web
pnpm install
pnpm build
```

### 2. 构建并运行后端服务 (`host`)
```bash
cd host
cargo build --release
./target/release/pi-desk-host --port 7788 --host 127.0.0.1
```
启动后在浏览器访问 `http://127.0.0.1:7788` 即可使用（本机 loopback 自动免配对直通）。

### 3. （可选）构建桌面壳 (`shell`)
确保已先完成步骤 1 和步骤 2（存在 `web/dist/` 与 `host/target/release/pi-desk-host`）：
```bash
cd shell/src-tauri
cargo build --release
```
直接运行 `shell/src-tauri/target/release/pi-desk.exe` 即可打开桌面窗口并自动拉起 `host`。

## 在 Fries 中使用 Codex CLI

1. 在 `web/` 执行 `pnpm install --frozen-lockfile`，安装 [Codex ACP 适配器](https://github.com/agentclientprotocol/codex-acp) 及其兼容的 Codex CLI。运行时需要保留 `web/node_modules`，仅复制 `web/dist` 不会包含适配器。
2. 在运行 host 的账户下用 `codex login status` 确认登录。没有全局 CLI 时，可在 `web/` 用 `pnpm exec codex-acp login` 登录。
3. 启动新版 host，新建会话，在输入框下方的引擎菜单选择 **Codex CLI**。可以沿用默认模型，也可以选择模型和推理档位组合。权限可选只读、工作区写入或 Codex 默认值。会话创建后，权限菜单显示当前适配器提供的选项。
4. 可用 `/status` 检查会话。Fries 创建的会话在侧栏标为 `CDX`。若没有引擎入口，在偏好设置的「后端引擎」中确认启用状态并重新探测。

## 常用环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PI_DESK_HOSTS` | `127.0.0.1` | Tauri 桌面壳启动 `host` 时绑定的监听地址（逗号分隔，如 `127.0.0.1,10.0.0.2`） |
| `PI_DESK_PORT2` | 无 | 可选的额外监听端口（例如局域网/虚拟网段备用端口） |
| `PI_DESK_TRUST_PREFIXES` | 空 | 免配对直通的私有网段前缀列表（逗号分隔，如 `192.168.1.,100.64.`；为空或 `none` 时仅本机免密） |
| `PI_DESK_PI_CLI` | 自动探测 | 手动指定 Pi CLI 入口脚本路径（优先级高于自动探测） |
| `PI_DESK_NODE` | `node` | 指定运行 Pi 和本地 Codex ACP 适配器的 Node.js 可执行文件路径 |
| `CODEX_PATH` | 适配器附带的 CLI | 指定要使用的 Codex CLI 可执行文件绝对路径 |
| `PI_DESK_HOST_EXE` | 自动查找 | 手动指定 `pi-desk-host` 可执行文件路径（供桌面壳使用） |

## 本地数据目录

运行时的用户配置与缓存均保存在本机用户目录下，不会写入仓库：
- `~/.pi-desk/`：认证配对设备 (`auth.json`)、自定义后端 (`backends.json`)、团队配置等
- `%LOCALAPPDATA%\pi-desk\`（非 Windows 为系统临时目录）：Node V8 编译缓存与 ESM Hook
