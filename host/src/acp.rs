// 多 CLI 后端注册表 + 通用 ACP (Agent Client Protocol) JSON-RPC 2.0 驱动
// 支持 Antigravity CLI (`agy acp --stdio`)、OpenCode (`opencode acp`)、Gemini CLI 等任意 ACP Agent
use crate::pi::{normalize_cwd, win_job};
use crate::sessions::{ContextMessage, MessageCounts, SessionContextDigest, SessionStats, SessionSummary, TokenTotals};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{broadcast, oneshot, Mutex};

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BackendCapabilities {
    pub warm_standby: bool,
    pub steer: bool,
    pub follow_up: bool,
    pub thinking_levels: bool,
    pub slash_commands: bool,
    pub images: bool,
    pub disk_history: bool,
    pub model_picker: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BackendInfo {
    pub id: String,
    pub name: String,
    pub short_name: String,
    pub kind: String, // "pi" | "acp"
    pub available: bool,
    pub capabilities: BackendCapabilities,
}

#[derive(Deserialize, Clone, Debug)]
pub struct CustomBackendCfg {
    pub id: String,
    #[serde(default = "default_acp_type")]
    pub r#type: String,
    pub name: String,
    #[serde(default)]
    pub short_name: Option<String>,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_acp_type() -> String {
    "acp".into()
}
fn default_true() -> bool {
    true
}

#[derive(Clone, Debug)]
pub struct AcpSpec {
    pub id: String,
    pub name: String,
    pub short_name: String,
    pub command: String,
    pub args: Vec<String>,
}

pub fn is_acp_file(file: &str) -> bool {
    file.starts_with("acp://")
}

pub fn make_acp_file(backend_id: &str, session_id: &str) -> String {
    format!("acp://{backend_id}/{session_id}")
}

pub fn parse_acp_file(file: &str) -> Option<(String, String)> {
    let rest = file.strip_prefix("acp://")?;
    let (backend, sid) = rest.split_once('/')?;
    if backend.is_empty() || sid.is_empty() {
        return None;
    }
    Some((backend.to_string(), sid.to_string()))
}

fn pi_desk_home() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".pi-desk")
}

fn acp_models_cache_path(backend_id: &str) -> PathBuf {
    pi_desk_home().join(format!("acp-models-{}.json", sanitize_dir_name(backend_id)))
}

fn acp_commands_cache_path(backend_id: &str) -> PathBuf {
    pi_desk_home().join(format!("acp-commands-{}.json", sanitize_dir_name(backend_id)))
}

fn save_commands_cache(backend_id: &str, commands: &[Value]) {
    if commands.is_empty() {
        return;
    }
    let p = acp_commands_cache_path(backend_id);
    if let Some(dir) = p.parent() {
        let _ = fs::create_dir_all(dir);
    }
    if let Ok(s) = serde_json::to_string(commands) {
        let _ = fs::write(&p, s);
    }
}

fn load_commands_cache(backend_id: &str) -> Vec<Value> {
    let p = acp_commands_cache_path(backend_id);
    fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<Value>>(&s).ok())
        .unwrap_or_default()
}

fn save_models_cache(backend_id: &str, models: &[Value]) {
    if models.is_empty() {
        return;
    }
    let p = acp_models_cache_path(backend_id);
    if let Some(dir) = p.parent() {
        let _ = fs::create_dir_all(dir);
    }
    if let Ok(s) = serde_json::to_string(models) {
        let _ = fs::write(&p, s);
    }
}

fn load_models_cache(backend_id: &str) -> Vec<Value> {
    let p = acp_models_cache_path(backend_id);
    fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<Value>>(&s).ok())
        .unwrap_or_default()
}

fn parse_agy_models_output(text: &str, backend_id: &str) -> Vec<Value> {
    let mut list = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let (id, name) = if let Some((a, b)) = trimmed.split_once('\t') {
            (a.trim(), b.trim())
        } else {
            let mut parts = trimmed.splitn(2, char::is_whitespace);
            let a = parts.next().unwrap_or("").trim();
            let b = parts.next().unwrap_or(a).trim();
            (a, b)
        };
        if id.is_empty() || id.contains(' ') {
            continue;
        }
        list.push(json!({
            "provider": backend_id,
            "id": id,
            "name": if name.is_empty() { id } else { name },
            "contextWindow": 1_000_000,
        }));
    }
    list
}

fn probe_agy_models_cli(command: &str, backend_id: &str) -> Vec<Value> {
    let mut cmd = std::process::Command::new(command);
    cmd.arg("models").env("NO_COLOR", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let Ok(out) = cmd.output() else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&out.stdout);
    parse_agy_models_output(&text, backend_id)
}

fn acp_sessions_root() -> PathBuf {
    pi_desk_home().join("acp-sessions")
}

fn sanitize_dir_name(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect()
}

fn session_json_path(backend_id: &str, session_id: &str) -> PathBuf {
    acp_sessions_root()
        .join(sanitize_dir_name(backend_id))
        .join(format!("{}.json", sanitize_dir_name(session_id)))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 检测命令是否在 PATH 中可执行（兼容 Windows .exe/.cmd/.bat）
pub fn command_available(cmd: &str) -> bool {
    let p = Path::new(cmd);
    if p.is_absolute() || cmd.contains('\\') || cmd.contains('/') {
        return p.is_file();
    }
    let Ok(path_var) = std::env::var("PATH") else {
        return false;
    };
    #[cfg(windows)]
    let exts = ["", ".exe", ".EXE", ".cmd", ".CMD", ".bat", ".BAT"];
    #[cfg(not(windows))]
    let exts = [""];
    for dir in std::env::split_paths(&path_var) {
        for ext in exts {
            let candidate = dir.join(format!("{cmd}{ext}"));
            if candidate.is_file() {
                return true;
            }
        }
    }
    false
}

pub const CODEX: &str = "acp:codex";

fn codex_adapter_entry(package: &Path) -> Option<PathBuf> {
    let manifest = fs::read(package.join("package.json")).ok()?;
    let meta: Value = serde_json::from_slice(&manifest).ok()?;
    let bin = &meta["bin"];
    let entry = Path::new(bin.as_str().or_else(|| bin["codex-acp"].as_str())?);
    if !entry.components().all(|c| {
        matches!(c, std::path::Component::Normal(_) | std::path::Component::CurDir)
    }) {
        return None;
    }
    let path = std::path::absolute(package.join(entry)).ok()?;
    path.is_file().then_some(path)
}

pub fn builtin_acp_specs() -> Vec<AcpSpec> {
    // 直接用 Node 启动锁定版本的适配器，避免在 Windows 上依赖 shell 或 npm 的 .cmd 包装。
    let adapter = crate::web_dir().parent().and_then(|web| {
        codex_adapter_entry(&web.join("node_modules/@agentclientprotocol/codex-acp"))
    });
    let (command, args) = if let Some(entry) = adapter {
        (
            std::env::var("PI_DESK_NODE").unwrap_or_else(|_| "node".into()),
            vec![entry.to_string_lossy().into_owned()],
        )
    } else {
        ("codex-acp".to_string(), Vec::new())
    };
    vec![
        AcpSpec {
            id: CODEX.into(),
            name: "Codex CLI".into(),
            short_name: "CDX".into(),
            command,
            args,
        },
        AcpSpec {
            id: "acp:agy".into(),
            name: "Antigravity (agy)".into(),
            short_name: "AGY".into(),
            command: "agy".into(),
            args: vec!["acp".into(), "--stdio".into()],
        },
        AcpSpec {
            id: "acp:opencode".into(),
            name: "OpenCode".into(),
            short_name: "OC".into(),
            command: "opencode".into(),
            args: vec!["acp".into()],
        },
        AcpSpec {
            id: "acp:gemini".into(),
            name: "Gemini CLI".into(),
            short_name: "GM".into(),
            command: "gemini".into(),
            args: vec!["--experimental-acp".into()],
        },
    ]
}

/// 加载内置 + ~/.pi-desk/backends.json 自定义的 ACP 后端配置
pub fn load_acp_specs() -> Vec<AcpSpec> {
    let mut specs = builtin_acp_specs();
    let cfg_path = pi_desk_home().join("backends.json");
    if let Ok(raw) = fs::read_to_string(&cfg_path) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            if let Some(arr) = v.get("backends").and_then(|x| x.as_array()) {
                for item in arr {
                    let Ok(c) = serde_json::from_value::<CustomBackendCfg>(item.clone()) else {
                        continue;
                    };
                    if c.r#type != "acp" {
                        continue;
                    }
                    if !c.enabled {
                        specs.retain(|s| s.id != c.id);
                        continue;
                    }
                    let short = c.short_name.unwrap_or_else(|| {
                        c.name.chars().take(3).collect::<String>().to_uppercase()
                    });
                    let spec = AcpSpec {
                        id: c.id.clone(),
                        name: c.name,
                        short_name: short,
                        command: c.command,
                        args: c.args,
                    };
                    if let Some(existing) = specs.iter_mut().find(|s| s.id == spec.id) {
                        *existing = spec;
                    } else {
                        specs.push(spec);
                    }
                }
            }
        }
    }
    specs
}

pub fn list_backends() -> Vec<BackendInfo> {
    let mut out = vec![BackendInfo {
        id: "pi".into(),
        name: "Pi Coding Agent".into(),
        short_name: "PI".into(),
        kind: "pi".into(),
        available: true,
        capabilities: BackendCapabilities {
            warm_standby: true,
            steer: true,
            follow_up: true,
            thinking_levels: true,
            slash_commands: true,
            images: true,
            disk_history: true,
            model_picker: true,
        },
    }];

    for spec in load_acp_specs() {
        let avail = command_available(&spec.command);
        if !avail {
            continue;
        }
        out.push(BackendInfo {
            id: spec.id,
            name: spec.name,
            short_name: spec.short_name,
            kind: "acp".into(),
            available: true,
            capabilities: BackendCapabilities {
                warm_standby: false,
                steer: false,
                follow_up: false,
                thinking_levels: false,
                slash_commands: true,
                images: true,
                disk_history: true,
                model_picker: true,
            },
        });
    }
    out
}

// ---------- 本地 ACP 会话存储（支持零冷启动秒开、跨 CLI @引用与统计） ----------

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StoredAcpSession {
    pub id: String,
    pub backend: String,
    pub cwd: String,
    pub title: String,
    pub mtime_ms: u64,
    #[serde(default)]
    pub model: Option<Value>,
    #[serde(default)]
    pub available_models: Vec<Value>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub available_modes: Vec<Value>,
    #[serde(default)]
    pub messages: Vec<Value>,
    #[serde(default)]
    pub total_input_tokens: u64,
    #[serde(default)]
    pub total_output_tokens: u64,
    #[serde(default)]
    pub total_cache_read: u64,
    #[serde(default)]
    pub context_tokens: Option<u64>,
    #[serde(default)]
    pub parent_session: Option<String>,
    #[serde(default)]
    pub todos: Vec<Value>,
    #[serde(default)]
    pub auto_approve: bool,
}

impl StoredAcpSession {
    pub fn file_key(&self) -> String {
        make_acp_file(&self.backend, &self.id)
    }

    pub fn summary(&self) -> SessionSummary {
        let approx_size = self.messages.len() as u64 * 512;
        SessionSummary {
            id: self.id.clone(),
            file: self.file_key(),
            cwd: self.cwd.clone(),
            title: if self.title.trim().is_empty() {
                self.id.clone()
            } else {
                self.title.clone()
            },
            mtime_ms: self.mtime_ms,
            size: approx_size,
            slug: sanitize_dir_name(&self.backend),
            backend: Some(self.backend.clone()),
            parent_session: self.parent_session.clone(),
        }
    }

    pub fn stats(&self) -> SessionStats {
        let mut mc = MessageCounts::default();
        for m in &self.messages {
            mc.total += 1;
            match m.get("role").and_then(|r| r.as_str()) {
                Some("user") => mc.user += 1,
                Some("assistant") => {
                    mc.assistant += 1;
                    if let Some(arr) = m.get("content").and_then(|c| c.as_array()) {
                        mc.tool_calls += arr
                            .iter()
                            .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("toolCall"))
                            .count() as u64;
                    }
                }
                Some("toolResult") => mc.tool_results += 1,
                _ => {}
            }
        }
        let total = self.total_input_tokens + self.total_output_tokens + self.total_cache_read;
        let denom = self.total_input_tokens + self.total_cache_read;
        SessionStats {
            messages: mc,
            tokens: TokenTotals {
                input: self.total_input_tokens,
                output: self.total_output_tokens,
                cache_read: self.total_cache_read,
                cache_write: 0,
                total,
            },
            cost: 0.0,
            cache_hit_rate: if denom > 0 {
                Some(self.total_cache_read as f64 / denom as f64)
            } else {
                None
            },
            active_ms: 0,
            context_tokens: self.context_tokens,
            context_percent: None,
        }
    }
}

pub fn load_stored_session(backend_id: &str, session_id: &str) -> Option<StoredAcpSession> {
    let p = session_json_path(backend_id, session_id);
    let raw = fs::read_to_string(p).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn save_stored_session(sess: &StoredAcpSession) -> Result<(), String> {
    let p = session_json_path(&sess.backend, &sess.id);
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("创建 ACP 会话目录失败：{e}"))?;
    }
    let text = serde_json::to_string(sess).map_err(|e| e.to_string())?;
    fs::write(&p, text).map_err(|e| format!("保存 ACP 会话失败：{e}"))
}

pub fn scan_acp_sessions() -> Vec<SessionSummary> {
    let root = acp_sessions_root();
    let mut out = Vec::new();
    let Ok(dirs) = fs::read_dir(&root) else {
        return out;
    };
    for d in dirs.flatten() {
        if !d.path().is_dir() {
            continue;
        }
        let Ok(files) = fs::read_dir(d.path()) else {
            continue;
        };
        for f in files.flatten() {
            let p = f.path();
            if p.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&p) {
                if let Ok(s) = serde_json::from_str::<StoredAcpSession>(&raw) {
                    out.push(s.summary());
                }
            }
        }
    }
    out.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));
    out
}

/// 内置的 Antigravity CLI 原生斜杠命令（草稿态在 session/new 之前即可直接补全）
fn default_agy_slash_commands() -> Vec<Value> {
    let items: &[(&str, &str)] = &[
        ("plan", "复杂任务先规划步骤再执行"),
        ("swarm", "启动多 Agent 蜂群协作"),
        ("goal", "长时目标模式，持续推进直至完成"),
        ("compact", "压缩当前上下文释放窗口"),
        ("grill-me", "通过交互式追问对齐设计决策"),
        ("learn", "将当前经验或规范沉淀下来"),
        ("boost", "深度思考与严格验证模式"),
        ("schedule", "创建定时或周期任务"),
        ("browser", "浏览器交互与网页操作"),
        ("teamwork", "多智能体协作完成大型任务"),
    ];
    items
        .iter()
        .map(|(name, desc)| json!({ "name": name, "description": desc, "source": "acp:agy" }))
        .collect()
}

/// 默认 Antigravity 权限模式列表
fn default_agy_modes() -> Vec<Value> {
    vec![
        json!({ "id": "default", "name": "询问权限", "description": "每次敏感操作前询问" }),
        json!({ "id": "accept-edits", "name": "自动编辑", "description": "自动允许文件修改，命令仍询问" }),
        json!({ "id": "auto", "name": "自动审批", "description": "自动审批常规工具调用" }),
        json!({ "id": "plan", "name": "仅规划", "description": "只读分析与规划，不修改文件" }),
    ]
}

fn normalize_acp_modes(backend_id: &str, modes_val: Option<&Value>) -> (Option<String>, Vec<Value>) {
    let mut cur = modes_val
        .and_then(|m| m.get("currentModeId").or_else(|| m.get("current_mode_id")))
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    let mut avail: Vec<Value> = modes_val
        .and_then(|m| m.get("availableModes").or_else(|| m.get("available_modes")))
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = item.get("id").and_then(|x| x.as_str())?;
                    let name = item.get("name").and_then(|x| x.as_str()).unwrap_or(id);
                    let desc = item.get("description").and_then(|x| x.as_str()).unwrap_or("");
                    Some(json!({ "id": id, "name": name, "description": desc }))
                })
                .collect()
        })
        .unwrap_or_default();
    if avail.is_empty() && backend_id == "acp:agy" {
        avail = default_agy_modes();
    }
    if cur.is_none() && !avail.is_empty() {
        cur = avail[0].get("id").and_then(|x| x.as_str()).map(|s| s.to_string());
    }
    (cur, avail)
}

/// 读取 ~/.pi/agent/mcp.json 中启用的 MCP 服务器，转为 ACP session/new 的 mcpServers 格式
fn load_acp_mcp_servers() -> Vec<Value> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    let path = PathBuf::from(home).join(".pi").join("agent").join("mcp.json");
    let Ok(raw) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let Some(map) = v.get("mcpServers").and_then(|x| x.as_object()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (name, cfg) in map {
        let Some(obj) = cfg.as_object() else {
            continue;
        };
        if let Some(url) = obj.get("url").and_then(|x| x.as_str()).filter(|s| !s.trim().is_empty()) {
            let mut headers = Vec::new();
            if let Some(hm) = obj.get("headers").and_then(|x| x.as_object()) {
                for (hk, hv) in hm {
                    if let Some(vs) = hv.as_str() {
                        headers.push(json!({ "name": hk, "value": vs }));
                    }
                }
            }
            out.push(json!({
                "type": "http",
                "name": name,
                "url": url,
                "headers": headers,
            }));
            continue;
        }
        let Some(cmd) = obj.get("command").and_then(|x| x.as_str()).filter(|s| !s.trim().is_empty()) else {
            continue;
        };
        let args: Vec<String> = obj
            .get("args")
            .and_then(|x| x.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default();
        let mut env_list = Vec::new();
        if let Some(em) = obj.get("env").and_then(|x| x.as_object()) {
            for (ek, ev) in em {
                if let Some(vs) = ev.as_str() {
                    env_list.push(json!({ "name": ek, "value": vs }));
                }
            }
        }
        let mut entry = json!({
            "name": name,
            "command": cmd,
            "args": args,
            "env": env_list,
        });
        if let Some(cwd) = obj.get("cwd").and_then(|x| x.as_str()).filter(|s| !s.trim().is_empty()) {
            entry["cwd"] = json!(cwd);
        }
        out.push(entry);
    }
    out
}

/// 严格只读解析 Antigravity 本地 brain transcript.jsonl，提取累计 Token 与最新上下文窗口占用
fn read_antigravity_transcript_usage(session_id: &str) -> Option<(u64, u64, u64, u64)> {
    if session_id.is_empty()
        || session_id.contains('/')
        || session_id.contains('\\')
        || session_id.contains("..")
    {
        return None;
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()?;
    let candidates = [
        PathBuf::from(&home)
            .join(".gemini")
            .join("antigravity")
            .join("brain")
            .join(session_id)
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl"),
        PathBuf::from(&home)
            .join(".gemini")
            .join("antigravity-cli")
            .join("brain")
            .join(session_id)
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl"),
    ];
    let path = candidates.into_iter().find(|p| p.is_file())?;
    let meta = fs::metadata(&path).ok()?;
    if meta.len() > 16 * 1024 * 1024 {
        return None;
    }
    let raw = fs::read_to_string(&path).ok()?;
    let mut sum_in: u64 = 0;
    let mut sum_out: u64 = 0;
    let mut sum_cr: u64 = 0;
    let mut last_ctx: u64 = 0;
    let mut found = false;
    for line in raw.lines() {
        if !line.contains("input_tokens") && !line.contains("output_tokens") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let inp = v.get("input_tokens").and_then(|x| x.as_u64()).unwrap_or(0);
        let out = v.get("output_tokens").and_then(|x| x.as_u64()).unwrap_or(0);
        let cr = v.get("cache_read_tokens").and_then(|x| x.as_u64()).unwrap_or(0);
        if inp > 0 || out > 0 || cr > 0 {
            found = true;
            sum_in += inp;
            sum_out += out;
            sum_cr += cr;
            let ctx = inp.saturating_add(out);
            if ctx > 0 {
                last_ctx = ctx;
            }
        }
    }
    if found {
        Some((sum_in, sum_out, sum_cr, last_ctx))
    } else {
        None
    }
}

pub fn open_acp_session(
    file: &str,
    limit: usize,
    before: Option<usize>,
    is_running: bool,
) -> Result<Value, String> {
    let (backend, sid) = parse_acp_file(file).ok_or_else(|| "无效的 ACP 会话标识".to_string())?;
    let mut sess = load_stored_session(&backend, &sid).ok_or_else(|| "会话不存在".to_string())?;
    if backend == "acp:agy" {
        if let Some((inp, out, cr, ctx)) = read_antigravity_transcript_usage(&sid) {
            sess.total_input_tokens = inp;
            sess.total_output_tokens = out;
            sess.total_cache_read = cr;
            if ctx > 0 {
                sess.context_tokens = Some(ctx);
            }
        }
        if sess.available_modes.is_empty() {
            sess.available_modes = default_agy_modes();
        }
        if sess.mode.is_none() {
            sess.mode = Some("default".into());
        }
    }
    let total = sess.messages.len();
    if let Some(b) = before {
        let end = b.min(total);
        let start = end.saturating_sub(limit);
        return Ok(json!({
            "messages": sess.messages[start..end],
            "start": start,
            "total": total,
            "hasMore": start > 0,
        }));
    }
    let start = total.saturating_sub(limit);
    let summary = sess.summary();
    let stats = sess.stats();
    Ok(json!({
        "session": summary,
        "state": {
            "model": sess.model,
            "thinkingLevel": null,
            "mode": sess.mode,
            "modes": sess.available_modes,
        },
        "messages": sess.messages[start..total],
        "start": start,
        "total": total,
        "stats": stats,
        "todos": sess.todos,
        "sessionFile": file,
        "mtimeMs": sess.mtime_ms,
        "size": summary.size,
        "running": is_running,
        "spawning": false,
    }))
}

pub fn rename_acp_session(file: &str, name: &str) -> Result<(), String> {
    let (backend, sid) = parse_acp_file(file).ok_or_else(|| "无效的 ACP 会话标识".to_string())?;
    let mut sess = load_stored_session(&backend, &sid).ok_or_else(|| "会话不存在".to_string())?;
    sess.title = name.trim().to_string();
    sess.mtime_ms = now_ms();
    save_stored_session(&sess)
}

fn msg_plain_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|it| {
                if it.get("type").and_then(|t| t.as_str()) == Some("text") {
                    it.get("text").and_then(|t| t.as_str()).map(|s| s.to_string())
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join(""),
        _ => String::new(),
    }
}

pub fn read_acp_context(
    file: &str,
    limit: usize,
    max_chars: usize,
    max_per_msg: usize,
) -> Result<SessionContextDigest, String> {
    let (backend, sid) = parse_acp_file(file).ok_or_else(|| "无效的 ACP 会话标识".to_string())?;
    let sess = load_stored_session(&backend, &sid).ok_or_else(|| "会话不存在".to_string())?;
    let want = limit.clamp(1, 60);
    let per_msg = max_per_msg.clamp(100, 8000);
    let budget = max_chars.clamp(400, 40_000);
    let mut picked = Vec::new();
    let mut last_assistant: Option<String> = None;

    for m in sess.messages.iter().rev() {
        let role = m.get("role").and_then(|r| r.as_str()).unwrap_or("");
        if role != "user" && role != "assistant" {
            continue;
        }
        let raw = msg_plain_text(m.get("content"));
        let clean = raw.trim();
        if clean.is_empty() {
            continue;
        }
        let trunc = |s: &str, n: usize| -> String {
            if s.chars().count() <= n {
                s.to_string()
            } else {
                let mut o: String = s.chars().take(n).collect();
                o.push('…');
                o
            }
        };
        if role == "assistant" && last_assistant.is_none() {
            last_assistant = Some(trunc(clean, per_msg.max(2000)));
        }
        picked.push(ContextMessage {
            role: role.to_string(),
            text: trunc(clean, per_msg),
            timestamp: m.get("timestamp").cloned(),
        });
        if picked.len() >= want {
            break;
        }
    }
    picked.reverse();

    let mut kept = Vec::new();
    let mut used = 0usize;
    for item in picked.into_iter().rev() {
        let cost = item.text.chars().count() + 12;
        if !kept.is_empty() && used + cost > budget {
            break;
        }
        used += cost;
        kept.push(item);
    }
    kept.reverse();

    let digest = kept
        .iter()
        .map(|it| format!("{}：{}", if it.role == "user" { "用户" } else { "助手" }, it.text))
        .collect::<Vec<_>>()
        .join("\n");

    Ok(SessionContextDigest {
        session: sess.summary(),
        messages: kept,
        digest,
        last_assistant,
        total_messages: sess.messages.len(),
    })
}

// ---------- ACP 子进程客户端（JSON-RPC 2.0 over stdio） ----------

#[derive(Default)]
struct TurnAccum {
    turn_id: u64,
    started_ms: u64,
    file: String,
    cwd: String,
    backend_id: String,
    model_id: String,
    msg_started: bool,
    thinking: String,
    text: String,
    tool_calls: Vec<Value>,
    tool_results: Vec<Value>,
    tool_names: HashMap<String, String>,
    title_update: Option<String>,
    context_tokens: Option<u64>,
    todos: Option<Vec<Value>>,
}

impl TurnAccum {
    fn has_output(&self) -> bool {
        !self.thinking.is_empty()
            || !self.text.is_empty()
            || !self.tool_calls.is_empty()
            || !self.tool_results.is_empty()
    }

    fn live_assistant_message(&self) -> Value {
        let mut content = Vec::new();
        if !self.thinking.is_empty() {
            content.push(json!({ "type": "thinking", "thinking": self.thinking }));
        }
        for tc in &self.tool_calls {
            content.push(tc.clone());
        }
        if !self.text.is_empty() {
            content.push(json!({ "type": "text", "text": self.text }));
        }
        json!({
            "role": "assistant",
            "content": content,
            "provider": self.backend_id,
            "model": self.model_id,
            "timestamp": if self.started_ms > 0 { self.started_ms } else { now_ms() },
        })
    }
}

struct PendingPerm {
    rpc_id: Value,
    /// 显示标签 -> ACP optionId
    options: Vec<(String, String)>,
}

pub struct AcpClient {
    pub backend_id: String,
    pub cwd: String,
    stdin: Mutex<ChildStdin>,
    child: Mutex<Child>,
    #[cfg(windows)]
    job: Mutex<Option<win_job::ProcessJob>>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>,
    pending_perms: Arc<Mutex<HashMap<String, PendingPerm>>>,
    turns: Arc<Mutex<HashMap<String, TurnAccum>>>,
    /// 每个 sessionId 当前仍在等待 session/prompt RPC 返回的并发轮次数
    in_flight: Arc<Mutex<HashMap<String, usize>>>,
    /// 跨轮次保留 toolCallId -> toolName（后台任务跨轮结束时也能正确还原工具名）
    session_tool_names: Arc<Mutex<HashMap<String, String>>>,
    /// 启用「免审批（全自动）」的 sessionId 集合，收到 session/request_permission 时自动放行
    auto_approve_sessions: Arc<Mutex<HashSet<String>>>,
    loaded_sessions: Mutex<HashMap<String, bool>>,
    next_id: AtomicU64,
    next_turn_id: AtomicU64,
    alive: AtomicU64,
    cached_models: Mutex<Vec<Value>>,
    cached_commands: Mutex<Vec<Value>>,
}

impl AcpClient {
    pub async fn spawn(
        spec: &AcpSpec,
        cwd: &str,
        hub: broadcast::Sender<Value>,
    ) -> Result<Arc<Self>, String> {
        let mut cmd = Command::new(&spec.command);
        cmd.args(&spec.args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env("NO_COLOR", "1");
        for (k, v) in crate::worktree::agent_env(cwd) {
            cmd.env(k, v);
        }
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动 {} 失败：{e}", spec.name))?;
        #[cfg(windows)]
        let job = child.id().and_then(win_job::ProcessJob::attach);

        let stdin = child.stdin.take().ok_or("无法打开 stdin")?;
        let stdout = child.stdout.take().ok_or("无法打开 stdout")?;
        let stderr = child.stderr.take().ok_or("无法打开 stderr")?;

        let client = Arc::new(AcpClient {
            backend_id: spec.id.clone(),
            cwd: cwd.to_string(),
            stdin: Mutex::new(stdin),
            child: Mutex::new(child),
            #[cfg(windows)]
            job: Mutex::new(job),
            pending: Arc::new(Mutex::new(HashMap::new())),
            pending_perms: Arc::new(Mutex::new(HashMap::new())),
            turns: Arc::new(Mutex::new(HashMap::new())),
            in_flight: Arc::new(Mutex::new(HashMap::new())),
            session_tool_names: Arc::new(Mutex::new(HashMap::new())),
            auto_approve_sessions: Arc::new(Mutex::new(HashSet::new())),
            loaded_sessions: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            next_turn_id: AtomicU64::new(1),
            alive: AtomicU64::new(1),
            cached_models: Mutex::new(Vec::new()),
            cached_commands: Mutex::new(Vec::new()),
        });

        // stdout JSON-RPC 读取循环
        {
            let c = client.clone();
            let hub = hub.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
                        continue;
                    };
                    let has_method = msg.get("method").and_then(|m| m.as_str()).is_some();
                    let has_id = msg.get("id").is_some() && !msg.get("id").unwrap().is_null();

                    if !has_method && has_id {
                        // Response to our RPC request
                        if let Some(id) = msg.get("id").and_then(|x| x.as_u64()) {
                            if let Some(tx) = c.pending.lock().await.remove(&id) {
                                let _ = tx.send(msg);
                            }
                        }
                        continue;
                    }

                    let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");
                    if method == "session/update" {
                        if let Some(params) = msg.get("params") {
                            c.handle_session_update(params, &hub).await;
                        }
                    } else if method == "session/request_permission" && has_id {
                        c.handle_permission_request(&msg, &hub).await;
                    } else if has_id {
                        // 未知服务端请求：返回标准不支持错误，避免对端死等
                        let resp = json!({
                            "jsonrpc": "2.0",
                            "id": msg["id"],
                            "error": { "code": -32601, "message": format!("Unsupported client method: {method}") }
                        });
                        let _ = c.write_raw(&resp).await;
                    }
                }
                c.alive.store(0, Ordering::SeqCst);
            });
        }

        // stderr 静默消费，避免缓冲区阻塞
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(_)) = lines.next_line().await {}
        });

        // ACP initialize 握手
        if let Err(error) = client
            .rpc(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {},
                    "clientInfo": { "name": "pi-desk", "version": "0.1.0" },
                }),
                30_000,
            )
            .await
        {
            client.kill().await;
            return Err(error);
        }

        Ok(client)
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst) == 1
    }

    async fn write_raw(&self, v: &Value) -> Result<(), String> {
        let mut s = serde_json::to_string(v).map_err(|e| e.to_string())?;
        s.push('\n');
        let mut g = self.stdin.lock().await;
        g.write_all(s.as_bytes())
            .await
            .map_err(|e| format!("写入 ACP stdin 失败：{e}"))?;
        g.flush().await.map_err(|e| format!("flush 失败：{e}"))?;
        Ok(())
    }

    pub async fn rpc(&self, method: &str, params: Value, timeout_ms: u64) -> Result<Value, String> {
        if !self.is_alive() {
            return Err("ACP 进程已退出".into());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);
        self.write_raw(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        }))
        .await?;

        match tokio::time::timeout(std::time::Duration::from_millis(timeout_ms), rx).await {
            Ok(Ok(v)) => {
                if let Some(err) = v.get("error") {
                    let m = err
                        .pointer("/data/details")
                        .or_else(|| err.get("message"))
                        .and_then(|x| x.as_str())
                        .unwrap_or("ACP 错误");
                    Err(m.to_string())
                } else {
                    Ok(v.get("result").cloned().unwrap_or(Value::Null))
                }
            }
            Ok(Err(_)) => Err("ACP 响应通道已关闭".into()),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                Err(format!("等待 ACP {method} 超时"))
            }
        }
    }

    pub async fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.write_raw(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        }))
        .await
    }

    async fn handle_session_update(&self, params: &Value, hub: &broadcast::Sender<Value>) {
        let sid = params
            .get("sessionId")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let Some(upd) = params.get("update") else {
            return;
        };
        let kind = upd
            .get("sessionUpdate")
            .and_then(|x| x.as_str())
            .unwrap_or("");

        // available_commands_update 在 session/new 后立刻下发（此时还没有活跃轮次），需在 turns 查找之前捕获
        if kind == "available_commands_update" {
            if let Some(arr) = upd.get("availableCommands").and_then(|x| x.as_array()) {
                let src_tag = self.backend_id.strip_prefix("acp:").unwrap_or(&self.backend_id).to_string();
                let mut cmds = Vec::with_capacity(arr.len());
                for c in arr {
                    let name = c.get("name").and_then(|x| x.as_str()).unwrap_or("").trim().trim_start_matches('/');
                    if name.is_empty() {
                        continue;
                    }
                    let desc = c.get("description").and_then(|x| x.as_str()).unwrap_or("").trim();
                    cmds.push(json!({
                        "name": name,
                        "description": desc,
                        "source": src_tag,
                    }));
                }
                if !cmds.is_empty() {
                    *self.cached_commands.lock().await = cmds.clone();
                    save_commands_cache(&self.backend_id, &cmds);
                    let _ = hub.send(json!({
                        "type": "acp_commands_updated",
                        "backend": self.backend_id,
                        "cwd": self.cwd,
                    }));
                }
            }
            return;
        }

        let mut turns = self.turns.lock().await;
        let Some(acc) = turns.get_mut(&sid) else {
            return;
        };
        let file = acc.file.clone();
        let cwd = acc.cwd.clone();

        match kind {
            "agent_thought_chunk" | "agent_message_chunk" => {
                let delta = upd
                    .get("content")
                    .and_then(|c| c.get("text"))
                    .and_then(|t| t.as_str())
                    .unwrap_or("");
                if delta.is_empty() {
                    return;
                }
                if !acc.msg_started {
                    acc.msg_started = true;
                    acc.started_ms = now_ms();
                    let _ = hub.send(json!({
                        "type": "message_start",
                        "file": file,
                        "cwd": cwd,
                        "message": acc.live_assistant_message(),
                    }));
                }
                let ev_type = if kind == "agent_thought_chunk" {
                    acc.thinking.push_str(delta);
                    "thinking_delta"
                } else {
                    acc.text.push_str(delta);
                    "text_delta"
                };
                let _ = hub.send(json!({
                    "type": "message_update",
                    "file": file,
                    "cwd": cwd,
                    "message": acc.live_assistant_message(),
                    "assistantMessageEvent": {
                        "type": ev_type,
                        "delta": delta,
                    }
                }));
            }
            "tool_call" => {
                let tid = upd
                    .get("toolCallId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("tool")
                    .to_string();
                let raw_name = upd.get("name").and_then(|x| x.as_str());
                let raw_kind = upd.get("kind").and_then(|x| x.as_str());
                let raw_title = upd.get("title").and_then(|x| x.as_str());
                let mut args = upd.get("rawInput").cloned().unwrap_or_else(|| json!({}));
                let args_empty = args.is_null() || args.as_object().map(|o| o.is_empty()).unwrap_or(false);
                if args_empty {
                    if let Some(t) = raw_title.map(|s| s.trim()).filter(|s| !s.is_empty()) {
                        args = json!({ "description": t });
                    }
                }
                let plan_from_args = extract_plan_from_tool_args(&args);
                let tool_name = if plan_from_args.is_some() {
                    "todo".to_string()
                } else {
                    normalize_acp_tool_name(raw_name, raw_kind, raw_title, &args)
                };
                if let Some(entries) = plan_from_args {
                    acc.todos = Some(entries.clone());
                    let _ = hub.send(json!({
                        "type": "plan_update",
                        "file": file,
                        "cwd": cwd,
                        "todos": entries,
                    }));
                }
                acc.tool_names.insert(tid.clone(), tool_name.clone());
                self.session_tool_names.lock().await.insert(tid.clone(), tool_name.clone());
                acc.tool_calls.push(json!({
                    "type": "toolCall",
                    "id": tid,
                    "name": tool_name,
                    "arguments": args,
                }));
                if !acc.msg_started {
                    acc.msg_started = true;
                    acc.started_ms = now_ms();
                    let _ = hub.send(json!({
                        "type": "message_start",
                        "file": file,
                        "cwd": cwd,
                        "message": acc.live_assistant_message(),
                    }));
                } else {
                    let _ = hub.send(json!({
                        "type": "message_update",
                        "file": file,
                        "cwd": cwd,
                        "message": acc.live_assistant_message(),
                        "assistantMessageEvent": {
                            "type": "toolcall_start",
                        }
                    }));
                }
                let _ = hub.send(json!({
                    "type": "tool_execution_start",
                    "file": file,
                    "cwd": cwd,
                    "toolCallId": tid,
                    "toolName": tool_name,
                    "args": args,
                }));
            }
            "tool_call_update" => {
                let tid = upd
                    .get("toolCallId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("tool")
                    .to_string();
                let status = upd.get("status").and_then(|x| x.as_str()).unwrap_or("");
                let out_text = extract_tool_update_text(upd);
                let tool_name = match acc.tool_names.get(&tid).cloned() {
                    Some(n) => n,
                    None => self
                        .session_tool_names
                        .lock()
                        .await
                        .get(&tid)
                        .cloned()
                        .unwrap_or_else(|| "tool".into()),
                };
                if status == "completed" || status == "failed" || status == "error" {
                    let is_err = status == "failed" || status == "error";
                    acc.tool_results.push(json!({
                        "role": "toolResult",
                        "toolCallId": tid,
                        "isError": is_err,
                        "content": [{ "type": "text", "text": out_text }],
                        "timestamp": now_ms(),
                    }));
                    let _ = hub.send(json!({
                        "type": "tool_execution_end",
                        "file": file,
                        "cwd": cwd,
                        "toolCallId": tid,
                        "toolName": tool_name,
                        "isError": is_err,
                        "result": { "content": [{ "type": "text", "text": out_text }] },
                    }));
                } else if !out_text.is_empty() {
                    let _ = hub.send(json!({
                        "type": "tool_execution_update",
                        "file": file,
                        "cwd": cwd,
                        "toolCallId": tid,
                        "toolName": tool_name,
                        "partialResult": { "content": [{ "type": "text", "text": out_text }] },
                    }));
                }
            }
            "session_info_update" => {
                if let Some(t) = upd.get("title").and_then(|x| x.as_str()) {
                    if !t.trim().is_empty() {
                        acc.title_update = Some(t.trim().to_string());
                    }
                }
            }
            "usage_update" => {
                if let Some(u) = upd.get("used").and_then(|x| x.as_u64()) {
                    if u > 0 {
                        acc.context_tokens = Some(u);
                    }
                }
            }
            "plan" | "plan_update" => {
                if let Some(entries) = normalize_acp_plan(upd) {
                    acc.todos = Some(entries.clone());
                    let _ = hub.send(json!({
                        "type": "plan_update",
                        "file": file,
                        "cwd": cwd,
                        "todos": entries,
                    }));
                }
            }
            _ => {}
        }
    }

    async fn handle_permission_request(&self, msg: &Value, hub: &broadcast::Sender<Value>) {
        let rpc_id = msg.get("id").cloned().unwrap_or(Value::Null);
        let params = msg.get("params").cloned().unwrap_or(Value::Null);
        let sid = params
            .get("sessionId")
            .and_then(|x| x.as_str())
            .unwrap_or("");
        let file = make_acp_file(&self.backend_id, sid);
        let title = params
            .get("toolCall")
            .and_then(|t| t.get("title"))
            .and_then(|x| x.as_str())
            .unwrap_or("权限确认")
            .to_string();
        let message = params
            .get("toolCall")
            .and_then(|t| t.get("rawInput"))
            .map(|v| v.to_string())
            .unwrap_or_else(|| "Agent 请求执行操作，是否允许？".into());

        let mut opts_pairs: Vec<(String, String)> = Vec::new();
        let mut labels: Vec<String> = Vec::new();
        if let Some(arr) = params.get("options").and_then(|x| x.as_array()) {
            for o in arr {
                let oid = o
                    .get("optionId")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let label = o
                    .get("name")
                    .and_then(|x| x.as_str())
                    .unwrap_or(&oid)
                    .to_string();
                if !oid.is_empty() {
                    opts_pairs.push((label.clone(), oid));
                    labels.push(label);
                }
            }
        }
        if labels.is_empty() {
            opts_pairs.push(("允许一次".into(), "allow_once".into()));
            opts_pairs.push(("拒绝".into(), "reject_once".into()));
            labels.push("允许一次".into());
            labels.push("拒绝".into());
        }

        // 免审批模式：自动选择第一个允许项直接放行，不弹 UI 阻塞后台协作
        if self.auto_approve_sessions.lock().await.contains(sid) {
            let opt_id = opts_pairs
                .iter()
                .find(|(label, oid)| {
                    let l = label.to_ascii_lowercase();
                    let o = oid.to_ascii_lowercase();
                    o.contains("allow") || l.contains("allow") || l.contains("允许")
                })
                .or_else(|| opts_pairs.first())
                .map(|(_, oid)| oid.clone())
                .unwrap_or_else(|| "allow_once".into());
            let _ = self
                .write_raw(&json!({
                    "jsonrpc": "2.0",
                    "id": rpc_id,
                    "result": { "outcome": { "outcome": "selected", "optionId": opt_id } }
                }))
                .await;
            return;
        }

        let ui_id = format!("acp-perm-{}", self.next_id.fetch_add(1, Ordering::SeqCst));
        self.pending_perms.lock().await.insert(
            ui_id.clone(),
            PendingPerm {
                rpc_id,
                options: opts_pairs,
            },
        );
        let _ = hub.send(json!({
            "type": "extension_ui_request",
            "id": ui_id,
            "file": file,
            "cwd": self.cwd,
            "method": "select",
            "title": format!("[{}] {}", self.backend_id, title),
            "message": message,
            "options": labels,
        }));
    }

    pub async fn respond_permission(&self, payload: &Value) -> Result<(), String> {
        let ui_id = payload
            .get("id")
            .and_then(|x| x.as_str())
            .unwrap_or("");
        let Some(perm) = self.pending_perms.lock().await.remove(ui_id) else {
            return Ok(());
        };
        let cancelled = payload
            .get("cancelled")
            .and_then(|x| x.as_bool())
            .unwrap_or(false);
        let val = payload.get("value").and_then(|x| x.as_str()).unwrap_or("");
        let outcome = if cancelled {
            json!({ "outcome": "cancelled" })
        } else {
            let opt_id = perm
                .options
                .iter()
                .find(|(label, oid)| label == val || oid == val)
                .map(|(_, oid)| oid.clone())
                .or_else(|| perm.options.first().map(|(_, oid)| oid.clone()))
                .unwrap_or_else(|| "allow_once".into());
            json!({ "outcome": "selected", "optionId": opt_id })
        };
        self.write_raw(&json!({
            "jsonrpc": "2.0",
            "id": perm.rpc_id,
            "result": { "outcome": outcome }
        }))
        .await
    }

    async fn probe_models(&self) -> Result<Vec<Value>, String> {
        let state = self
            .rpc("session/new", json!({ "cwd": self.cwd, "mcpServers": [] }), 30_000)
            .await?;
        let (_, available) = normalize_acp_models(&self.backend_id, state.get("models"));
        if available.is_empty() {
            return Err("ACP 未返回模型列表".into());
        }
        *self.cached_models.lock().await = available.clone();
        save_models_cache(&self.backend_id, &available);
        Ok(available)
    }

    pub async fn kill(&self) {
        #[cfg(windows)]
        {
            if let Some(j) = self.job.lock().await.take() {
                j.terminate();
            }
        }
        let mut c = self.child.lock().await;
        let _ = c.kill().await;
        self.alive.store(0, Ordering::SeqCst);
    }
}

fn normalize_acp_tool_name(
    raw_name: Option<&str>,
    kind: Option<&str>,
    title: Option<&str>,
    args: &Value,
) -> String {
    let rn = raw_name.unwrap_or("").trim().to_ascii_lowercase();
    if rn.contains("subagent") || rn == "send_message" || rn == "task" || rn == "agent" {
        return "subagent".into();
    }
    if rn == "swarm" {
        return "swarm".into();
    }
    if rn == "schedule" {
        return "schedule".into();
    }
    if rn == "manage_task" {
        return "task".into();
    }
    if rn == "run_workflow" {
        return "workflow".into();
    }
    if rn.contains("update_steps") || rn.contains("todowrite") || rn.contains("write_todos") {
        return "todo".into();
    }
    // 某些 ACP 后端（如 agy）上报 invoke_subagent 时 kind 为 "execute"，优先按入参特征识别为 subagent
    if let Some(obj) = args.as_object() {
        let has_subagent_keys = (obj.contains_key("TypeName") || obj.contains_key("typeName"))
            && (obj.contains_key("Role") || obj.contains_key("Prompt") || obj.contains_key("prompt"));
        if has_subagent_keys {
            return "subagent".into();
        }
        if obj.contains_key("DurationSeconds") || obj.contains_key("CronExpression") {
            return "schedule".into();
        }
        if obj.contains_key("TaskId") && obj.contains_key("Action") {
            return "task".into();
        }
    }

    let k = kind.unwrap_or("").trim().to_ascii_lowercase();
    match k.as_str() {
        "read" => return "read".into(),
        "edit" => return "edit".into(),
        "delete" => return "delete".into(),
        "move" => return "move".into(),
        "search" => return "search".into(),
        "execute" => return "bash".into(),
        "fetch" => return "fetch".into(),
        "think" => return "think".into(),
        _ => {}
    }
    let t = title.unwrap_or("").trim();
    let tl = t.to_ascii_lowercase();
    if tl.starts_with("file ") || tl.starts_with("read ") || tl.starts_with("view ") {
        return "read".into();
    }
    if tl.starts_with("edit ") || tl.starts_with("write ") || tl.starts_with("patch ") {
        return "edit".into();
    }
    if tl.starts_with("run ") || tl.starts_with("exec ") || tl.starts_with("bash ") || tl.starts_with("command ") {
        return "bash".into();
    }
    if tl.starts_with("search ") || tl.starts_with("grep ") || tl.starts_with("find ") {
        return "search".into();
    }
    if tl.contains("update_steps") || tl.starts_with("update steps") || tl.contains("todowrite") || tl.contains("write_todos") || tl == "todo" || tl.starts_with("todo ") {
        return "todo".into();
    }
    if !t.is_empty() && !t.contains(' ') && t.chars().count() <= 20 {
        return t.to_string();
    }
    t.split_whitespace()
        .next()
        .filter(|w| w.chars().count() <= 16)
        .unwrap_or("tool")
        .to_ascii_lowercase()
}

fn extract_plan_from_tool_args(args: &Value) -> Option<Vec<Value>> {
    let arr = args
        .get("steps")
        .or_else(|| args.get("todos"))
        .and_then(|x| x.as_array())?;
    let looks_like_todo = arr.iter().any(|it| {
        it.is_object()
            && (it.get("title").is_some()
                || it.get("content").is_some()
                || it.get("subject").is_some()
                || it.get("description").is_some())
            && it.get("status").is_some()
    });
    if !looks_like_todo {
        return None;
    }
    normalize_acp_plan(args)
}

fn normalize_acp_plan(upd: &Value) -> Option<Vec<Value>> {
    let arr = upd
        .get("entries")
        .or_else(|| upd.get("steps"))
        .or_else(|| upd.get("todos"))
        .or_else(|| upd.get("items"))
        .and_then(|x| x.as_array())?;
    let mut out = Vec::with_capacity(arr.len());
    for (idx, item) in arr.iter().enumerate() {
        let raw_status = item
            .get("status")
            .and_then(|x| x.as_str())
            .unwrap_or("pending")
            .trim()
            .to_ascii_lowercase();
        if raw_status == "deleted" {
            continue;
        }
        let status = match raw_status.as_str() {
            "completed" | "done" | "x" => "completed",
            "in_progress" | "in-progress" | "running" | "active" => "in_progress",
            "cancelled" | "canceled" | "skipped" | "failed" => "cancelled",
            _ => "pending",
        };
        let content = item
            .get("content")
            .or_else(|| item.get("title"))
            .or_else(|| item.get("subject"))
            .or_else(|| item.get("description"))
            .or_else(|| item.get("text"))
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .trim();
        if content.is_empty() {
            continue;
        }
        let id = item
            .get("id")
            .map(|v| match v {
                Value::String(s) if !s.trim().is_empty() => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                _ => (idx + 1).to_string(),
            })
            .unwrap_or_else(|| (idx + 1).to_string());
        let mut obj = json!({
            "id": id,
            "content": content,
            "status": status,
        });
        if let Some(p) = item.get("priority").and_then(|x| x.as_str()).filter(|s| !s.trim().is_empty()) {
            obj["priority"] = json!(p.trim());
        }
        if let Some(af) = item
            .get("activeForm")
            .or_else(|| item.get("active_form"))
            .and_then(|x| x.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            obj["activeForm"] = json!(af.trim());
        }
        out.push(obj);
    }
    Some(out)
}

fn extract_tool_update_text(upd: &Value) -> String {
    if let Some(arr) = upd.get("content").and_then(|c| c.as_array()) {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(t) = item.get("text").and_then(|x| x.as_str()) {
                parts.push(t.to_string());
            } else if let Some(inner) = item.get("content").and_then(|c| c.get("text")).and_then(|x| x.as_str()) {
                parts.push(inner.to_string());
            }
        }
        if !parts.is_empty() {
            return parts.join("\n");
        }
    }
    if let Some(raw) = upd.get("rawOutput") {
        if let Some(s) = raw.as_str() {
            return s.to_string();
        }
        if !raw.is_null() {
            return raw.to_string();
        }
    }
    String::new()
}

fn normalize_acp_models(backend_id: &str, raw: Option<&Value>) -> (Option<Value>, Vec<Value>) {
    let mut list = Vec::new();
    let current_id = raw
        .and_then(|m| m.get("currentModelId"))
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    if let Some(arr) = raw.and_then(|m| m.get("availableModels")).and_then(|x| x.as_array()) {
        for it in arr {
            let mid = it
                .get("modelId")
                .or_else(|| it.get("id"))
                .and_then(|x| x.as_str())
                .unwrap_or("");
            if mid.is_empty() {
                continue;
            }
            let name = it
                .get("name")
                .and_then(|x| x.as_str())
                .unwrap_or(mid);
            list.push(json!({
                "provider": backend_id,
                "id": mid,
                "name": name,
                "contextWindow": 1_000_000,
            }));
        }
    }
    let current = current_id
        .or_else(|| {
            list.first()
                .and_then(|x| x.get("id"))
                .and_then(|x| x.as_str())
                .map(|s| s.to_string())
        })
        .map(|id| json!({ "provider": backend_id, "id": id, "contextWindow": 1_000_000 }));
    (current, list)
}

pub struct AcpManager {
    /// key: "<backend_id>|<norm_cwd>"
    clients: Mutex<HashMap<String, Arc<AcpClient>>>,
    starting: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    hub: broadcast::Sender<Value>,
}

impl AcpManager {
    pub fn new(hub: broadcast::Sender<Value>) -> Self {
        Self {
            clients: Mutex::new(HashMap::new()),
            starting: Mutex::new(HashMap::new()),
            hub,
        }
    }

    fn client_key(backend_id: &str, cwd: &str) -> String {
        format!("{}|{}", backend_id.to_lowercase(), normalize_cwd(cwd))
    }

    pub async fn get_or_spawn(&self, backend_id: &str, cwd: &str) -> Result<Arc<AcpClient>, String> {
        let key = Self::client_key(backend_id, cwd);
        // 模型、命令和首条消息可能同时冷启动。只串行化同一项目和引擎的握手。
        let gate = {
            let mut gates = self.starting.lock().await;
            gates.retain(|_, gate| Arc::strong_count(gate) > 1);
            gates.entry(key.clone()).or_default().clone()
        };
        let _guard = gate.lock().await;
        if let Some(c) = self.peek(backend_id, cwd).await {
            return Ok(c);
        }
        let spec = load_acp_specs()
            .into_iter()
            .find(|s| s.id == backend_id)
            .ok_or_else(|| format!("未找到 ACP 后端配置：{backend_id}"))?;
        let client = AcpClient::spawn(&spec, cwd, self.hub.clone()).await?;
        self.clients.lock().await.insert(key, client.clone());
        Ok(client)
    }

    pub async fn peek(&self, backend_id: &str, cwd: &str) -> Option<Arc<AcpClient>> {
        let key = Self::client_key(backend_id, cwd);
        let g = self.clients.lock().await;
        g.get(&key).filter(|c| c.is_alive()).cloned()
    }

    pub async fn create_session(
        &self,
        backend_id: &str,
        cwd: &str,
        parent_session: Option<String>,
    ) -> Result<Value, String> {
        let client = self.get_or_spawn(backend_id, cwd).await?;
        let mcp_servers = load_acp_mcp_servers();
        let res = client
            .rpc("session/new", json!({ "cwd": cwd, "mcpServers": mcp_servers }), 45_000)
            .await?;
        let sid = res
            .get("sessionId")
            .and_then(|x| x.as_str())
            .ok_or("ACP session/new 未返回 sessionId")?
            .to_string();
        let (model, avail) = normalize_acp_models(backend_id, res.get("models"));
        let (mode, avail_modes) = normalize_acp_modes(backend_id, res.get("modes"));
        if !avail.is_empty() {
            self.update_cached_models(backend_id, &avail).await;
            save_models_cache(backend_id, &avail);
        }
        client.loaded_sessions.lock().await.insert(sid.clone(), true);

        let stored = StoredAcpSession {
            id: sid.clone(),
            backend: backend_id.to_string(),
            cwd: cwd.to_string(),
            title: String::new(),
            mtime_ms: now_ms(),
            model: model.clone(),
            available_models: avail,
            mode: mode.clone(),
            available_modes: avail_modes.clone(),
            messages: Vec::new(),
            total_input_tokens: 0,
            total_output_tokens: 0,
            total_cache_read: 0,
            context_tokens: None,
            parent_session,
            todos: Vec::new(),
            auto_approve: false,
        };
        save_stored_session(&stored)?;
        Ok(json!({
            "sessionFile": stored.file_key(),
            "sessionId": sid,
            "model": model,
            "mode": mode,
            "modes": avail_modes,
            "backend": backend_id,
        }))
    }

    async fn live_cached_models(&self, backend_id: &str) -> Vec<Value> {
        let clients: Vec<Arc<AcpClient>> = self
            .clients
            .lock()
            .await
            .values()
            .filter(|c| c.is_alive() && c.backend_id == backend_id)
            .cloned()
            .collect();
        for c in clients {
            let m = c.cached_models.lock().await.clone();
            if !m.is_empty() {
                return m;
            }
        }
        Vec::new()
    }

    async fn update_cached_models(&self, backend_id: &str, models: &[Value]) {
        let clients: Vec<Arc<AcpClient>> = self
            .clients
            .lock()
            .await
            .values()
            .filter(|c| c.is_alive() && c.backend_id == backend_id)
            .cloned()
            .collect();
        for c in clients {
            *c.cached_models.lock().await = models.to_vec();
        }
    }

    pub async fn list_models(&self, backend_id: &str, cwd: &str, refresh: bool) -> Vec<Value> {
        // Codex 升级或切换账号后，旧会话中的列表不能代表当前可用模型。
        // 有工作目录时优先读取当前进程的能力，探测失败再回退到磁盘缓存。
        if backend_id == CODEX && !cwd.trim().is_empty() {
            if let Ok(client) = self.get_or_spawn(backend_id, cwd).await {
                if !refresh {
                    let cached = client.cached_models.lock().await;
                    if !cached.is_empty() {
                        return cached.clone();
                    }
                }
                if let Ok(models) = client.probe_models().await {
                    return models;
                }
            }
            return load_models_cache(backend_id);
        }
        if !refresh {
            // 1) 任意同后端存活进程的内存缓存
            let live = self.live_cached_models(backend_id).await;
            if !live.is_empty() {
                return live;
            }
            // 2) 全局磁盘缓存（~/.pi-desk/acp-models-<backend>.json）
            let cached = load_models_cache(backend_id);
            if !cached.is_empty() {
                return cached;
            }
            // 3) 已保存的同后端会话里的模型列表
            let root = acp_sessions_root().join(sanitize_dir_name(backend_id));
            if let Ok(files) = fs::read_dir(&root) {
                for f in files.flatten() {
                    if let Ok(raw) = fs::read_to_string(f.path()) {
                        if let Ok(s) = serde_json::from_str::<StoredAcpSession>(&raw) {
                            if !s.available_models.is_empty() {
                                save_models_cache(backend_id, &s.available_models);
                                return s.available_models;
                            }
                        }
                    }
                }
            }
        }
        // 4) 拉取最新模型列表：agy 直接调 `agy models`，其余 ACP 后端通过 session/new 探测
        if let Some(spec) = load_acp_specs().into_iter().find(|s| s.id == backend_id) {
            if backend_id == "acp:agy" || spec.command.eq_ignore_ascii_case("agy") {
                let cmd = spec.command.clone();
                let bid = backend_id.to_string();
                let list = tokio::task::spawn_blocking(move || probe_agy_models_cli(&cmd, &bid))
                    .await
                    .unwrap_or_default();
                if !list.is_empty() {
                    self.update_cached_models(backend_id, &list).await;
                    save_models_cache(backend_id, &list);
                    return list;
                }
            } else if !cwd.trim().is_empty() {
                if let Ok(client) = self.get_or_spawn(backend_id, cwd).await {
                    if let Ok(models) = client.probe_models().await {
                        self.update_cached_models(backend_id, &models).await;
                        return models;
                    }
                }
            }
        }
        // 刷新失败时回退到存活进程缓存或磁盘缓存，避免清空已有列表
        if refresh {
            let live = self.live_cached_models(backend_id).await;
            if !live.is_empty() {
                return live;
            }
            return load_models_cache(backend_id);
        }
        Vec::new()
    }

    pub async fn list_commands(&self, backend_id: &str, cwd: &str) -> Vec<Value> {
        let mut base: Vec<Value> = Vec::new();
        let target_cwd = normalize_cwd(cwd);

        // 1) 优先匹配同后端 + 同 cwd 的存活进程缓存，其次回退到任意同后端存活进程缓存
        {
            let g = self.clients.lock().await;
            let mut fallback: Option<Vec<Value>> = None;
            for c in g.values() {
                if c.is_alive() && c.backend_id == backend_id {
                    let cmds = c.cached_commands.lock().await.clone();
                    if cmds.is_empty() {
                        continue;
                    }
                    if !target_cwd.is_empty() && normalize_cwd(&c.cwd) == target_cwd {
                        base = cmds;
                        break;
                    }
                    if fallback.is_none() {
                        fallback = Some(cmds);
                    }
                }
            }
            if base.is_empty() {
                if let Some(fb) = fallback {
                    base = fb;
                }
            }
        }

        // 2) 全局磁盘缓存（~/.pi-desk/acp-commands-<backend>.json）
        if base.is_empty() {
            let cached = load_commands_cache(backend_id);
            if !cached.is_empty() {
                base = cached;
            }
        }

        // 2.5) Antigravity 草稿态预置原生斜杠命令（零冷启动延迟）
        if base.is_empty() && backend_id == "acp:agy" {
            base = default_agy_slash_commands();
        }

        // 2.8) 对 Antigravity 实时扫描磁盘自定义 skills（项目 .agents/skills + 全局 ~/.gemini/config/skills & ~/.agents/skills）
        // 避免新建/修改 SKILL.md 后被旧缓存遮蔽
        if backend_id == "acp:agy" {
            let cwd_owned = cwd.to_string();
            let disk_skills = tokio::task::spawn_blocking(move || scan_agy_disk_skills(&cwd_owned))
                .await
                .unwrap_or_default();
            return merge_agy_disk_skills(base, disk_skills);
        }

        if !base.is_empty() {
            return base;
        }

        // 3) 首次冷探测：拉起进程并建一次空会话触发 available_commands_update
        if !cwd.trim().is_empty() {
            if let Ok(client) = self.get_or_spawn(backend_id, cwd).await {
                if let Ok(res) = client
                    .rpc("session/new", json!({ "cwd": cwd, "mcpServers": [] }), 30_000)
                    .await
                {
                    let (_, avail) = normalize_acp_models(backend_id, res.get("models"));
                    if !avail.is_empty() {
                        *client.cached_models.lock().await = avail.clone();
                        save_models_cache(backend_id, &avail);
                    }
                    // 等 notification 落地
                    for _ in 0..10 {
                        let cmds = client.cached_commands.lock().await.clone();
                        if !cmds.is_empty() {
                            return cmds;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                    }
                }
            }
        }
        Vec::new()
    }

    pub async fn set_auto_approve(&self, file: &str, cwd: &str, enabled: bool) -> Result<(), String> {
        let (backend, sid) = parse_acp_file(file).ok_or("无效的 ACP 会话")?;
        if let Some(mut sess) = load_stored_session(&backend, &sid) {
            sess.auto_approve = enabled;
            let _ = save_stored_session(&sess);
        }
        if let Some(c) = self.peek(&backend, cwd).await {
            let mut set = c.auto_approve_sessions.lock().await;
            if enabled {
                set.insert(sid);
            } else {
                set.remove(&sid);
            }
        }
        Ok(())
    }

    pub async fn set_mode(&self, file: &str, cwd: &str, mode_id: &str) -> Result<(), String> {
        let (backend, sid) = parse_acp_file(file).ok_or("无效的 ACP 会话")?;
        if let Some(c) = self.peek(&backend, cwd).await {
            if c.loaded_sessions.lock().await.contains_key(&sid) {
                c.rpc("session/set_mode", json!({ "sessionId": sid, "modeId": mode_id }), 15_000).await?;
            }
        }
        if let Some(mut sess) = load_stored_session(&backend, &sid) {
            sess.mode = Some(mode_id.to_string());
            save_stored_session(&sess)?;
        }
        Ok(())
    }

    pub async fn set_model(&self, file: &str, cwd: &str, model_id: &str) -> Result<(), String> {
        let (backend, sid) = parse_acp_file(file).ok_or("无效的 ACP 会话")?;
        if let Some(c) = self.peek(&backend, cwd).await {
            if c.loaded_sessions.lock().await.contains_key(&sid) {
                c.rpc("session/set_model", json!({ "sessionId": sid, "modelId": model_id }), 15_000).await?;
            }
        }
        if let Some(mut sess) = load_stored_session(&backend, &sid) {
            sess.model = Some(json!({ "provider": backend, "id": model_id, "contextWindow": 1_000_000 }));
            save_stored_session(&sess)?;
        }
        Ok(())
    }

    pub async fn cancel(&self, file: &str, cwd: &str) -> Result<(), String> {
        let (backend, sid) = parse_acp_file(file).ok_or("无效的 ACP 会话")?;
        if let Some(c) = self.peek(&backend, cwd).await {
            let _ = c.notify("session/cancel", json!({ "sessionId": sid })).await;
        }
        Ok(())
    }

    pub async fn respond_permission(&self, file: &str, cwd: &str, payload: &Value) -> Result<(), String> {
        let (backend, _) = parse_acp_file(file).ok_or("无效的 ACP 会话")?;
        if let Some(c) = self.peek(&backend, cwd).await {
            c.respond_permission(payload).await?;
        }
        Ok(())
    }

    pub async fn has_in_flight(&self, file: &str, cwd: &str) -> bool {
        let Some((backend, sid)) = parse_acp_file(file) else {
            return false;
        };
        if let Some(c) = self.peek(&backend, cwd).await {
            return c.in_flight.lock().await.get(&sid).copied().unwrap_or(0) > 0;
        }
        false
    }

    fn flush_turn_to_session(
        hub: &broadcast::Sender<Value>,
        backend: &str,
        sid: &str,
        acc: TurnAccum,
        err_msg: Option<&String>,
        usage_val: Option<&Value>,
        split_work_and_final: bool,
    ) {
        if !acc.has_output() && err_msg.is_none() {
            return;
        }
        let file = acc.file.clone();
        let cwd = acc.cwd.clone();
        let cur_model_id = acc.model_id.clone();

        let mut sess = load_stored_session(backend, sid).unwrap_or_else(|| StoredAcpSession {
            id: sid.to_string(),
            backend: backend.to_string(),
            cwd: cwd.clone(),
            title: String::new(),
            mtime_ms: now_ms(),
            model: None,
            available_models: Vec::new(),
            mode: if backend == "acp:agy" { Some("default".into()) } else { None },
            available_modes: if backend == "acp:agy" { default_agy_modes() } else { Vec::new() },
            messages: Vec::new(),
            total_input_tokens: 0,
            total_output_tokens: 0,
            total_cache_read: 0,
            context_tokens: None,
            parent_session: None,
            todos: Vec::new(),
            auto_approve: false,
        });

        let mut usage_json: Option<Value> = None;
        if let Some(u) = usage_val {
            let inp = u.get("inputTokens").and_then(|x| x.as_u64()).unwrap_or(0);
            let out = u.get("outputTokens").and_then(|x| x.as_u64()).unwrap_or(0);
            let cr = u.get("cachedReadTokens").and_then(|x| x.as_u64()).unwrap_or(0);
            let tot = u.get("totalTokens").and_then(|x| x.as_u64()).unwrap_or(inp + out + cr);
            usage_json = Some(json!({
                "input": inp,
                "output": out,
                "cacheRead": cr,
                "totalTokens": tot,
            }));
            sess.total_input_tokens += inp;
            sess.total_output_tokens += out;
            sess.total_cache_read += cr;
            if tot > 0 {
                sess.context_tokens = Some(tot);
            }
        } else if let Some(ct) = acc.context_tokens {
            sess.context_tokens = Some(ct);
        }

        // Antigravity：严格只读读取本地 brain transcript，补齐精准 Token 与上下文窗口占用
        if backend == "acp:agy" {
            if let Some((inp, out, cr, ctx)) = read_antigravity_transcript_usage(sid) {
                sess.total_input_tokens = inp;
                sess.total_output_tokens = out;
                sess.total_cache_read = cr;
                if ctx > 0 {
                    sess.context_tokens = Some(ctx);
                }
                if usage_json.is_none() {
                    usage_json = Some(json!({
                        "input": inp,
                        "output": out,
                        "cacheRead": cr,
                        "totalTokens": ctx.max(inp + out),
                    }));
                }
            }
        }

        if let Some(new_title) = acc.title_update {
            sess.title = new_title;
        }
        if let Some(todos) = acc.todos {
            sess.todos = todos;
        }

        let end_ts = now_ms();
        let has_tools = !acc.tool_calls.is_empty();
        let has_text = !acc.text.trim().is_empty();

        // 与 pi 对齐：正常收尾且既有工具调用又有最终正文时，拆成「工作步骤 -> toolResults -> 最终回复」；
        // 被用户新消息接管（superseded）时保持单条消息就地替换，确保与新插入的用户消息严格按时间排序。
        if split_work_and_final && has_tools && has_text {
            let mut work_content = Vec::new();
            if !acc.thinking.is_empty() {
                work_content.push(json!({ "type": "thinking", "thinking": acc.thinking }));
            }
            for tc in acc.tool_calls {
                work_content.push(tc);
            }
            let work_msg = json!({
                "role": "assistant",
                "content": work_content,
                "provider": backend,
                "model": cur_model_id,
                "timestamp": end_ts.saturating_sub(1),
            });
            let mut final_msg = json!({
                "role": "assistant",
                "content": [{ "type": "text", "text": acc.text }],
                "provider": backend,
                "model": cur_model_id,
                "timestamp": end_ts,
            });
            if let Some(e) = err_msg {
                final_msg["stopReason"] = json!("error");
                final_msg["errorMessage"] = json!(e);
            }
            if let Some(u) = &usage_json {
                final_msg["usage"] = u.clone();
            }

            sess.messages.push(work_msg.clone());
            for tr in &acc.tool_results {
                sess.messages.push(tr.clone());
            }
            sess.messages.push(final_msg.clone());
            sess.mtime_ms = end_ts;
            let _ = save_stored_session(&sess);

            let _ = hub.send(json!({ "type": "message_end", "file": file, "cwd": cwd, "message": work_msg }));
            for tr in acc.tool_results {
                let _ = hub.send(json!({ "type": "message_end", "file": file, "cwd": cwd, "message": tr }));
            }
            let _ = hub.send(json!({ "type": "message_start", "file": file, "cwd": cwd, "message": final_msg }));
            let _ = hub.send(json!({ "type": "message_end", "file": file, "cwd": cwd, "message": final_msg }));
        } else {
            let mut content = Vec::new();
            if !acc.thinking.is_empty() {
                content.push(json!({ "type": "thinking", "thinking": acc.thinking }));
            }
            for tc in acc.tool_calls {
                content.push(tc);
            }
            if !acc.text.is_empty() {
                content.push(json!({ "type": "text", "text": acc.text }));
            }
            let mut asst_msg = json!({
                "role": "assistant",
                "content": content,
                "provider": backend,
                "model": cur_model_id,
                "timestamp": end_ts,
            });
            if let Some(e) = err_msg {
                asst_msg["stopReason"] = json!("error");
                asst_msg["errorMessage"] = json!(e);
            }
            if let Some(u) = &usage_json {
                asst_msg["usage"] = u.clone();
            }
            sess.messages.push(asst_msg.clone());
            for tr in &acc.tool_results {
                sess.messages.push(tr.clone());
            }
            sess.mtime_ms = end_ts;
            let _ = save_stored_session(&sess);

            let _ = hub.send(json!({ "type": "message_end", "file": file, "cwd": cwd, "message": asst_msg }));
            for tr in acc.tool_results {
                let _ = hub.send(json!({ "type": "message_end", "file": file, "cwd": cwd, "message": tr }));
            }
        }
    }

    // Codex 可报告一个不在可选列表中的默认模型，重复 set_model 会被拒绝。
    // 恢复会话时以 CLI 返回的实际状态为准，权限恢复失败时不可继续执行。
    async fn prepare_codex(
        &self, client: &AcpClient, sid: &str, cwd: &str, requested: Option<&str>,
    ) -> Result<(), String> {
        let saved = load_stored_session(CODEX, sid).ok_or("找不到 Codex 会话")?;
        let saved_id = saved.model.as_ref().and_then(|m| m["id"].as_str());
        let target = requested.filter(|id| !id.is_empty()).or(saved_id);
        let loaded = client.loaded_sessions.lock().await.contains_key(sid);
        let restored = if !loaded {
            let state = client.rpc("session/load", json!({
                "sessionId": sid, "cwd": cwd, "mcpServers": load_acp_mcp_servers(),
            }), 45_000).await?;
            if let Some(mode) = saved.mode.as_deref() {
                if state["modes"]["currentModeId"].as_str() != Some(mode) {
                    client.rpc("session/set_mode", json!({ "sessionId": sid, "modeId": mode }), 15_000).await?;
                }
            }
            Some(state)
        } else {
            None
        };
        let current = match &restored {
            Some(state) => state["models"]["currentModelId"].as_str(),
            None => saved_id,
        };
        if let Some(mid) = target.filter(|id| Some(*id) != current) {
            client.rpc("session/set_model", json!({ "sessionId": sid, "modelId": mid }), 15_000).await?;
        }
        if !loaded {
            client.loaded_sessions.lock().await.insert(sid.to_string(), true);
        }
        Ok(())
    }

    /// 执行一轮 ACP prompt（应在后台 tokio::spawn 中调用，实时推送事件到 hub）
    /// 支持后台任务运行期间直接发送新消息不阻塞对话：
    /// 新 prompt 到达时先就地落盘并收尾上一轮已生成的中间回复，再发起新一轮 session/prompt，
    /// 仅当该会话所有并发中的 session/prompt 都返回时才发 agent_end。
    pub async fn run_prompt(
        &self,
        file: String,
        cwd: String,
        text: String,
        images: Vec<Value>,
        model_id: Option<String>,
    ) -> Result<(), String> {
        let (backend, sid) = parse_acp_file(&file).ok_or("无效的 ACP 会话")?;
        let client = self.get_or_spawn(&backend, &cwd).await?;

        if backend == CODEX {
            if let Err(e) = self.prepare_codex(&client, &sid, &cwd, model_id.as_deref()).await {
                let _ = self.hub.send(json!({
                    "type": "extension_ui_request", "method": "notify", "notifyType": "error",
                    "file": file, "cwd": cwd, "message": format!("Codex 会话准备失败：{e}"),
                }));
                let _ = self.hub.send(json!({ "type": "agent_end", "file": file, "cwd": cwd }));
                return Err(e);
            }
        } else {
            // 若该进程尚未加载此 sessionId，尝试 session/load 恢复上下文（并自动透传 MCP）
            let need_load = !client.loaded_sessions.lock().await.contains_key(&sid);
            if need_load {
                let mcp_servers = load_acp_mcp_servers();
                let _ = client
                    .rpc("session/load", json!({ "sessionId": sid, "cwd": cwd, "mcpServers": mcp_servers }), 30_000)
                    .await;
                client.loaded_sessions.lock().await.insert(sid.clone(), true);
                if let Some(saved) = load_stored_session(&backend, &sid) {
                    if saved.auto_approve {
                        client.auto_approve_sessions.lock().await.insert(sid.clone());
                    }
                    if let Some(saved_mode) = saved.mode {
                        let _ = client
                            .rpc("session/set_mode", json!({ "sessionId": sid, "modeId": saved_mode }), 10_000)
                            .await;
                    }
                }
            }

            if let Some(mid) = model_id.as_deref().filter(|s| !s.is_empty()) {
                let _ = client
                    .rpc("session/set_model", json!({ "sessionId": sid, "modelId": mid }), 15_000)
                    .await;
            }
        }

        // 若上一轮因后台任务尚未返回，先将其已流式输出的中间回复就地落盘与收尾，
        // 再写入本轮用户消息，避免覆盖或乱序。
        let prev_acc = client.turns.lock().await.remove(&sid);
        if let Some(prev) = prev_acc {
            Self::flush_turn_to_session(&self.hub, &backend, &sid, prev, None, None, false);
        }

        // 记录用户消息并推送回显
        let mut user_blocks = Vec::new();
        if !text.trim().is_empty() || images.is_empty() {
            user_blocks.push(json!({ "type": "text", "text": text }));
        }
        for img in &images {
            user_blocks.push(img.clone());
        }
        let user_msg = json!({
            "role": "user",
            "content": user_blocks,
            "timestamp": now_ms(),
        });

        let mut sess = load_stored_session(&backend, &sid).unwrap_or_else(|| StoredAcpSession {
            id: sid.clone(),
            backend: backend.clone(),
            cwd: cwd.clone(),
            title: String::new(),
            mtime_ms: now_ms(),
            model: None,
            available_models: Vec::new(),
            mode: if backend == "acp:agy" { Some("default".into()) } else { None },
            available_modes: if backend == "acp:agy" { default_agy_modes() } else { Vec::new() },
            messages: Vec::new(),
            total_input_tokens: 0,
            total_output_tokens: 0,
            total_cache_read: 0,
            context_tokens: None,
            parent_session: None,
            todos: Vec::new(),
            auto_approve: false,
        });
        if sess.title.trim().is_empty() {
            let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
            sess.title = flat.chars().take(60).collect();
        }
        sess.messages.push(user_msg.clone());
        sess.mtime_ms = now_ms();
        if let Some(mid) = model_id.as_deref().filter(|s| !s.is_empty()) {
            sess.model = Some(json!({ "provider": backend, "id": mid, "contextWindow": 1_000_000 }));
        }
        let cur_model_id = model_id
            .or_else(|| {
                sess.model
                    .as_ref()
                    .and_then(|m| m.get("id"))
                    .and_then(|x| x.as_str())
                    .map(|s| s.to_string())
            })
            .unwrap_or_default();
        let _ = save_stored_session(&sess);

        let _ = self.hub.send(json!({ "type": "agent_start", "file": file, "cwd": cwd }));
        let _ = self.hub.send(json!({ "type": "message_start", "file": file, "cwd": cwd, "message": user_msg }));
        let _ = self.hub.send(json!({ "type": "message_end", "file": file, "cwd": cwd, "message": user_msg }));

        let my_turn_id = client.next_turn_id.fetch_add(1, Ordering::SeqCst);
        {
            let mut inflight = client.in_flight.lock().await;
            *inflight.entry(sid.clone()).or_insert(0) += 1;
        }
        client.turns.lock().await.insert(
            sid.clone(),
            TurnAccum {
                turn_id: my_turn_id,
                started_ms: now_ms(),
                file: file.clone(),
                cwd: cwd.clone(),
                backend_id: backend.clone(),
                model_id: cur_model_id.clone(),
                ..Default::default()
            },
        );

        // 组装 ACP prompt blocks（文本 + 图片）
        let mut prompt_blocks = Vec::new();
        if !text.trim().is_empty() {
            prompt_blocks.push(json!({ "type": "text", "text": text }));
        }
        for img in &images {
            if let Some(data) = img.get("data").and_then(|x| x.as_str()) {
                let mime = img
                    .get("mimeType")
                    .and_then(|x| x.as_str())
                    .unwrap_or("image/png");
                prompt_blocks.push(json!({
                    "type": "image",
                    "data": data,
                    "mimeType": mime,
                }));
            }
        }
        if prompt_blocks.is_empty() {
            prompt_blocks.push(json!({ "type": "text", "text": "" }));
        }

        let rpc_res = client
            .rpc(
                "session/prompt",
                json!({ "sessionId": sid, "prompt": prompt_blocks }),
                600_000,
            )
            .await;

        let remaining = {
            let mut inflight = client.in_flight.lock().await;
            let entry = inflight.entry(sid.clone()).or_insert(0);
            *entry = entry.saturating_sub(1);
            let rem = *entry;
            if rem == 0 {
                inflight.remove(&sid);
            }
            rem
        };

        // 仅当 turns 中仍是本轮（未被更新的用户 prompt 接管）时才取出并收尾
        let taken_acc = {
            let mut turns = client.turns.lock().await;
            if turns.get(&sid).map(|a| a.turn_id == my_turn_id).unwrap_or(false) {
                turns.remove(&sid)
            } else {
                None
            }
        };

        let (err_msg, usage_val) = match &rpc_res {
            Ok(v) => (None, v.get("usage").cloned()),
            Err(e) => (Some(e.clone()), None),
        };

        if let Some(acc) = taken_acc {
            Self::flush_turn_to_session(
                &self.hub,
                &backend,
                &sid,
                acc,
                err_msg.as_ref(),
                usage_val.as_ref(),
                true,
            );
        }

        if remaining == 0 {
            let _ = self.hub.send(json!({ "type": "agent_end", "file": file, "cwd": cwd }));
            let _ = self.hub.send(json!({ "type": "agent_settled", "file": file, "cwd": cwd }));
        }

        rpc_res.map(|_| ())
    }

    pub async fn shutdown_all(&self) {
        let list: Vec<Arc<AcpClient>> = self.clients.lock().await.values().cloned().collect();
        for c in list {
            c.kill().await;
        }
        self.clients.lock().await.clear();
    }
}


// ---------- Antigravity 自定义 Skill 实时发现 ----------

fn strip_yaml_quotes(s: &str) -> String {
    let t = s.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        t[1..t.len() - 1].to_string()
    } else {
        t.to_string()
    }
}

/// 解析 SKILL.md 顶部 YAML frontmatter 中的 name 与 description（支持 `>-` / `|` 多行块）
fn parse_skill_frontmatter(raw: &str, fallback_name: &str) -> (String, String) {
    let text = raw.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let mut lines = text.lines();
    if lines.next().map(|l| l.trim()) != Some("---") {
        return (fallback_name.to_string(), String::new());
    }
    let mut fm_lines: Vec<&str> = Vec::new();
    let mut closed = false;
    for l in lines {
        if l.trim() == "---" {
            closed = true;
            break;
        }
        fm_lines.push(l);
    }
    if !closed {
        return (fallback_name.to_string(), String::new());
    }

    let mut name = String::new();
    let mut desc = String::new();
    let mut i = 0usize;
    while i < fm_lines.len() {
        let line = fm_lines[i];
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            i += 1;
            continue;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let key = k.trim();
            let val = v.trim();
            if key == "name" {
                let parsed = strip_yaml_quotes(val);
                if !parsed.is_empty() {
                    name = parsed;
                }
                i += 1;
                continue;
            }
            if key == "description" {
                if matches!(val, ">" | ">-" | ">+" | "|" | "|-" | "|+") {
                    let mut buf: Vec<String> = Vec::new();
                    i += 1;
                    while i < fm_lines.len() {
                        let next = fm_lines[i];
                        if next.starts_with(' ') || next.starts_with('\t') {
                            let part = next.trim();
                            if !part.is_empty() {
                                buf.push(part.to_string());
                            }
                            i += 1;
                        } else if next.trim().is_empty() {
                            i += 1;
                        } else {
                            break;
                        }
                    }
                    desc = buf.join(" ");
                    continue;
                } else {
                    desc = strip_yaml_quotes(val);
                    i += 1;
                    continue;
                }
            }
        }
        i += 1;
    }

    if name.is_empty() {
        name = fallback_name.to_string();
    }
    (name, desc)
}

fn scan_skills_in_dir(dir: &Path, seen: &mut HashSet<String>, out: &mut Vec<Value>) {
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = rd.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for ent in entries {
        let path = ent.path();
        if !path.is_dir() {
            continue;
        }
        let skill_md = path.join("SKILL.md");
        let Ok(raw) = fs::read_to_string(&skill_md) else {
            continue;
        };
        let dir_name = ent.file_name().to_string_lossy().to_string();
        let (name, desc) = parse_skill_frontmatter(&raw, &dir_name);
        let clean_name = name.trim().trim_start_matches('/').to_string();
        if clean_name.is_empty() {
            continue;
        }
        let key = clean_name.to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        out.push(json!({
            "name": clean_name,
            "description": desc.trim(),
            "source": "skill",
        }));
    }
}

/// 按 Antigravity 官方发现规则实时扫描项目级与全局自建 skills
fn scan_agy_disk_skills(cwd: &str) -> Vec<Value> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<Value> = Vec::new();

    // 1. 项目级（从 cwd 向上扫描至包含 .git 的仓库根，最多 8 层）
    let cwd_trimmed = cwd.trim();
    if !cwd_trimmed.is_empty() {
        let mut cur = Some(PathBuf::from(cwd_trimmed));
        for _ in 0..8 {
            let Some(dir) = cur.clone() else {
                break;
            };
            if !dir.is_dir() {
                break;
            }
            for folder in [".agents", ".agent", "_agents", "_agent"] {
                scan_skills_in_dir(&dir.join(folder).join("skills"), &mut seen, &mut out);
            }
            if dir.join(".git").exists() {
                break;
            }
            cur = dir.parent().map(|p| p.to_path_buf());
        }
    }

    // 2. 全局目录：~/.gemini/config/skills 与 ~/.agents/skills
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_default();
    if !home.trim().is_empty() {
        let home_dir = PathBuf::from(home.trim());
        scan_skills_in_dir(&home_dir.join(".gemini").join("config").join("skills"), &mut seen, &mut out);
        scan_skills_in_dir(&home_dir.join(".agents").join("skills"), &mut seen, &mut out);
    }

    out
}

/// 将实时扫描出的自建 skills 合并到 AGY 命令列表（更新已有描述并标为 skill，追加新增 skill）
fn merge_agy_disk_skills(mut base: Vec<Value>, disk_skills: Vec<Value>) -> Vec<Value> {
    if disk_skills.is_empty() {
        return base;
    }
    let mut index_by_name: HashMap<String, usize> = HashMap::new();
    for (idx, item) in base.iter().enumerate() {
        if let Some(n) = item.get("name").and_then(|x| x.as_str()) {
            index_by_name.insert(n.trim().to_lowercase(), idx);
        }
    }
    for sk in disk_skills {
        let Some(name) = sk.get("name").and_then(|x| x.as_str()) else {
            continue;
        };
        let key = name.trim().to_lowercase();
        if let Some(&idx) = index_by_name.get(&key) {
            base[idx] = sk;
        } else {
            index_by_name.insert(key, base.len());
            base.push(sk);
        }
    }
    base
}

#[cfg(test)]
mod codex_tests {
    use super::*;

    #[test]
    fn adapter_uses_package_bin_and_rejects_paths_outside_package() {
        let base = std::env::temp_dir().join(format!("fries-adapter-{}-{}", std::process::id(), now_ms()));
        let package = base.join("adapter");
        fs::create_dir_all(&package).unwrap();
        let manifest = package.join("package.json");
        let entry = package.join("run.js");
        fs::write(&entry, "").unwrap();
        fs::write(&manifest, r#"{"bin":{"codex-acp":"run.js"}}"#).unwrap();
        assert_eq!(codex_adapter_entry(&package), Some(entry.clone()));
        fs::write(&manifest, r#"{"bin":"run.js"}"#).unwrap();
        assert_eq!(codex_adapter_entry(&package), Some(entry));
        fs::write(base.join("outside.js"), "").unwrap();
        fs::write(&manifest, r#"{"bin":"../outside.js"}"#).unwrap();
        assert!(codex_adapter_entry(&package).is_none());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn preserves_unlisted_default_and_reasoning_levels() {
        let state = json!({
            "currentModelId": "default[medium]",
            "availableModels": [
                {"modelId": "example[low]", "name": "Example (low)"},
                {"modelId": "example[high]", "name": "Example (high)"}
            ]
        });
        let (current, options) = normalize_acp_models(CODEX, Some(&state));
        assert_eq!(current.unwrap()["id"], "default[medium]");
        assert_eq!(options.len(), 2);
        assert_eq!(options[0]["id"], "example[low]");
        assert_eq!(options[1]["id"], "example[high]");
    }
}

#[cfg(test)]
mod agy_skill_tests {
    use super::*;

    #[test]
    fn test_parse_skill_frontmatter_folded() {
        let sample = "---\nname: demo-helper\ndescription: >-\n  Run a sample multi-step workflow for local development.\n---\n# body\n";
        let (name, desc) = parse_skill_frontmatter(sample, "fallback");
        assert_eq!(name, "demo-helper");
        assert_eq!(desc, "Run a sample multi-step workflow for local development.");
    }

    #[test]
    fn test_merge_agy_disk_skills() {
        let base = vec![
            json!({"name": "goal", "description": "run", "source": "agy"}),
            json!({"name": "custom-a", "description": "old", "source": "agy"}),
        ];
        let disk = vec![
            json!({"name": "custom-a", "description": "new desc", "source": "skill"}),
            json!({"name": "custom-b", "description": "helper", "source": "skill"}),
        ];
        let merged = merge_agy_disk_skills(base, disk);
        assert_eq!(merged.len(), 3);
        assert_eq!(merged[1]["description"], "new desc");
        assert_eq!(merged[1]["source"], "skill");
        assert_eq!(merged[2]["name"], "custom-b");
    }

    #[test]
    fn test_parse_agy_models_output() {
        let sample = "gemini-4-neon-high\tGemini Neon (High)\n\ngemini-helium-high\tGemini Helium (High)\nonly-id\n";
        let list = parse_agy_models_output(sample, "acp:agy");
        assert_eq!(list.len(), 3);
        assert_eq!(list[0]["id"], "gemini-4-neon-high");
        assert_eq!(list[0]["name"], "Gemini Neon (High)");
        assert_eq!(list[1]["id"], "gemini-helium-high");
        assert_eq!(list[1]["name"], "Gemini Helium (High)");
        assert_eq!(list[2]["id"], "only-id");
        assert_eq!(list[2]["name"], "only-id");
    }
}
