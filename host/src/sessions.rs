// 会话文件扫描与统计
// 统计口径严格复刻 pi-web 0.17.0：
//   - stats：pi-web 模块 88914
//   - totalActiveMs：pi-web 模块 89691
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

#[derive(Serialize, Clone, Debug)]
pub struct SessionSummary {
    pub id: String,
    pub file: String,
    pub cwd: String,
    pub title: String,
    pub mtime_ms: u64,
    pub size: u64,
    pub slug: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backend: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_session: Option<String>,
}

#[derive(Serialize, Default, Clone, Debug)]
pub struct MessageCounts {
    pub user: u64,
    pub assistant: u64,
    pub tool_calls: u64,
    pub tool_results: u64,
    pub total: u64,
}

#[derive(Serialize, Default, Clone, Debug)]
pub struct TokenTotals {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub total: u64,
}

#[derive(Serialize, Default, Clone, Debug)]
pub struct SessionStats {
    pub messages: MessageCounts,
    pub tokens: TokenTotals,
    pub cost: f64,
    /// 平均缓存命中率 = cacheRead / (input + cacheRead)，无数据时为 None
    pub cache_hit_rate: Option<f64>,
    /// 活跃时长（毫秒），pi-web 的 totalActiveMs
    pub active_ms: u64,
    /// 当前上下文 token：最后一条有效助手回复的 usage（与 pi getContextUsage 同口径）；压缩后未有新回复时为 None
    pub context_tokens: Option<u64>,
    /// 部分供应商（如 kiro-subscription）不返回 token 计数，仅返回 contextUsagePercentage（0~100）
    pub context_percent: Option<f64>,
}

fn sessions_root() -> PathBuf {
    let base = std::env::var("PI_CODING_AGENT_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            let home = std::env::var("USERPROFILE")
                .or_else(|_| std::env::var("HOME"))
                .unwrap_or_else(|_| ".".into());
            PathBuf::from(home).join(".pi").join("agent")
        });
    base.join("sessions")
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 只读文件头与前若干行，取 cwd/id/标题/parentSession，用于会话列表（避免全量解析）
fn read_head_meta(path: &Path) -> Option<(String, String, String, Option<String>)> {
    let f = fs::File::open(path).ok()?;
    let mut reader = BufReader::new(f);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let head: Value = serde_json::from_str(&line).ok()?;
    if head.get("type").and_then(|v| v.as_str()) != Some("session") {
        return None;
    }
    let id = head.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let cwd = head.get("cwd").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let parent_session = head
        .get("parentSession")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    // 标题：优先 session_info.name，退化为首条用户消息文本
    let mut title = String::new();
    let mut fallback = String::new();
    // 改名（pi /model、pi-web 重命名）是往文件末尾追加新的 session_info，
    // 大文件前面 512KB 里根本看不到，所以扫描结束后再读尾部补一次，最后一次改名生效
    let tail_title: Option<String> = {
        use std::io::{Read, Seek, SeekFrom};
        let mut t: Option<String> = None;
        if let Ok(mut f2) = std::fs::File::open(path) {
            let len = f2.metadata().map(|m| m.len()).unwrap_or(0);
            let start = len.saturating_sub(256 * 1024);
            if f2.seek(SeekFrom::Start(start)).is_ok() {
                let mut buf = String::new();
                if f2.read_to_string(&mut buf).is_ok() {
                    for ln in buf.lines() {
                        let ln = ln.trim();
                        if !ln.contains("session_info") {
                            continue;
                        }
                        if let Ok(v) = serde_json::from_str::<Value>(ln) {
                            if v.get("type").and_then(|x| x.as_str()) == Some("session_info") {
                                if let Some(n) = v.get("name").and_then(|x| x.as_str()) {
                                    if !n.is_empty() {
                                        t = Some(n.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        t
    };
    if let Some(t) = tail_title {
        title = t;
    }
    line.clear();
    let mut read_bytes = line.len();
    while reader.read_line(&mut line).unwrap_or(0) > 0 {
        read_bytes += line.len();
        if read_bytes > 512 * 1024 {
            break;
        }
        if let Ok(v) = serde_json::from_str::<Value>(&line) {
            match v.get("type").and_then(|t| t.as_str()) {
                Some("session_info") => {
                    if let Some(n) = v.get("name").and_then(|n| n.as_str()) {
                        title = n.to_string();
                    }
                }
                Some("message") if fallback.is_empty() => {
                    let msg = v.get("message");
                    if msg.and_then(|m| m.get("role")).and_then(|r| r.as_str()) == Some("user") {
                        fallback = text_of(msg.and_then(|m| m.get("content")));
                    }
                }
                _ => {}
            }
        }
        line.clear();
    }
    if title.is_empty() {
        title = fallback;
    }
    if title.is_empty() {
        title = id.clone();
    }
    Some((id, cwd, title, parent_session))
}

fn text_of(content: Option<&Value>) -> String {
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
            .join(" "),
        _ => String::new(),
    }
}

fn one_line(s: &str, max: usize) -> String {
    let flat = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > max {
        flat.chars().take(max).collect::<String>() + "…"
    } else {
        flat
    }
}

/// 扫描全部会话，按修改时间倒序
pub fn scan_sessions() -> Vec<SessionSummary> {
    let root = sessions_root();
    let mut out = Vec::new();
    let dirs = match fs::read_dir(&root) {
        Ok(d) => d,
        Err(_) => return out,
    };
    for d in dirs.flatten() {
        let dir_path = d.path();
        if !dir_path.is_dir() {
            continue;
        }
        let slug = d.file_name().to_string_lossy().to_string();
        let files = match fs::read_dir(&dir_path) {
            Ok(f) => f,
            Err(_) => continue,
        };
        for f in files.flatten() {
            let p = f.path();
            if p.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let meta = match f.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            if let Some((id, cwd, title, parent_session)) = read_head_meta(&p) {
                out.push(SessionSummary {
                    id,
                    file: p.to_string_lossy().to_string(),
                    cwd,
                    title: one_line(&title, 120),
                    mtime_ms: mtime_ms(&meta),
                    size: meta.len(),
                    slug: slug.clone(),
                    backend: Some("pi".to_string()),
                    parent_session,
                });
            }
        }
    }
    // pi-web 的「重命名」不写进 .jsonl，而是写它自己的索引文件：
    // ~/.pi/agent/pi-web-session-index.json -> { entries: { "<会话绝对路径>": { info: { name } } } }
    // 读一次覆盖标题，保证与 pi-web / T3 Code 显示一致
    if let Some(titles) = piweb_titles() {
        for item in out.iter_mut() {
            if let Some(n) = titles.get(&item.file.to_lowercase()) {
                if !n.trim().is_empty() {
                    item.title = one_line(n, 120);
                }
            }
        }
    }
    out.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));
    out
}

/// 读取 pi-web 的自定义标题索引：会话文件绝对路径(小写) -> 标题
/// 把新标题写回 pi-web 的会话索引（只改已存在的条目，不新增）。
pub fn piweb_set_title(file: &str, name: &str) {
    let Ok(home) = std::env::var("USERPROFILE") else { return };
    let path = std::path::PathBuf::from(home)
        .join(".pi")
        .join("agent")
        .join("pi-web-session-index.json");
    let Ok(raw) = std::fs::read_to_string(&path) else { return };
    let Ok(mut v) = serde_json::from_str::<serde_json::Value>(&raw) else { return };
    let key = file.to_lowercase();
    if let Some(entries) = v.get_mut("entries").and_then(|e| e.as_object_mut()) {
        let hit = entries
            .iter_mut()
            .find(|(k, _)| k.to_lowercase() == key)
            .map(|(_, val)| val);
        if let Some(e) = hit {
            if !e.is_object() {
                *e = serde_json::json!({});
            }
            if e.get("info").map(|i| i.is_object()).unwrap_or(false) {
                e["info"]["name"] = serde_json::Value::String(name.to_string());
            } else {
                e["info"] = serde_json::json!({ "name": name });
            }
            if let Ok(out) = serde_json::to_string(&v) {
                let _ = std::fs::write(&path, out);
            }
        }
    }
    invalidate_file(file);
}

fn piweb_titles() -> Option<std::collections::HashMap<String, String>> {
    let home = std::env::var("USERPROFILE").ok()?;
    let path = std::path::Path::new(&home)
        .join(".pi")
        .join("agent")
        .join("pi-web-session-index.json");
    let text = std::fs::read_to_string(path).ok()?;
    let v: Value = serde_json::from_str(&text).ok()?;
    let entries = v.get("entries")?.as_object()?;
    let mut map = std::collections::HashMap::new();
    for (file, rec) in entries {
        if let Some(name) = rec
            .get("info")
            .and_then(|i| i.get("name"))
            .and_then(|n| n.as_str())
        {
            if !name.trim().is_empty() {
                map.insert(file.to_lowercase(), name.to_string());
            }
        }
    }
    Some(map)
}

fn num(v: Option<&Value>) -> u64 {
    v.and_then(|x| x.as_u64()).unwrap_or(0)
}

fn add_usage(t: &mut SessionStats, usage: Option<&Value>) {
    let Some(u) = usage else { return };
    t.tokens.input += num(u.get("input"));
    t.tokens.output += num(u.get("output"));
    t.tokens.cache_read += num(u.get("cacheRead"));
    t.tokens.cache_write += num(u.get("cacheWrite"));
    if let Some(c) = u.get("cost").and_then(|c| c.get("total")).and_then(|c| c.as_f64()) {
        t.cost += c;
    }
}

fn parse_ts(v: Option<&Value>) -> Option<i64> {
    let s = v?.as_str()?;
    // ISO8601（如 2026-09-28T00:58:18.901Z）→ 毫秒
    chrono_free_parse(s)
}

/// 极简 ISO8601 解析（YYYY-MM-DDTHH:MM:SS[.sss]Z），避免引入 chrono
fn chrono_free_parse(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 20 {
        return None;
    }
    let n = |from: usize, len: usize| -> Option<i64> {
        std::str::from_utf8(&b[from..from + len]).ok()?.parse::<i64>().ok()
    };
    let (y, mo, d) = (n(0, 4)?, n(5, 2)?, n(8, 2)?);
    let (h, mi, se) = (n(11, 2)?, n(14, 2)?, n(17, 2)?);
    let ms = if b.len() > 20 && b[19] == b'.' && b.len() >= 23 { n(20, 3).unwrap_or(0) } else { 0 };
    // 公历 → 天数
    let y_adj = if mo <= 2 { y - 1 } else { y };
    let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe = y_adj - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(days * 86_400_000 + h * 3_600_000 + mi * 60_000 + se * 1000 + ms)
}

/// 全量解析单个会话文件，产出 pi-web 同款统计
pub fn full_stats(path: &str) -> Option<SessionStats> {
    let text = fs::read_to_string(path).ok()?;
    let mut st = SessionStats::default();
    let mut baseline: Option<i64> = None;
    let mut ctx: Option<u64> = None;
    let mut ctx_pct: Option<f64> = None;

    for line in text.lines() {
        if line.is_empty() {
            continue;
        }
        let Ok(e) = serde_json::from_str::<Value>(line) else { continue };
        let ty = e.get("type").and_then(|t| t.as_str()).unwrap_or("");

        // --- 统计聚合（88914） ---
        match ty {
            "compaction" | "branch_summary" | "usage" => {
                if ty == "compaction" {
                    ctx = None;
                    ctx_pct = None;
                }
                add_usage(&mut st, e.get("usage"))
            }
            "message" => {
                let Some(msg) = e.get("message") else { continue };
                st.messages.total += 1;
                match msg.get("role").and_then(|r| r.as_str()) {
                    Some("user") => st.messages.user += 1,
                    Some("toolResult") => {
                        st.messages.tool_results += 1;
                        add_usage(&mut st, msg.get("usage"));
                    }
                    Some("assistant") => {
                        st.messages.assistant += 1;
                        if let Some(items) = msg.get("content").and_then(|c| c.as_array()) {
                            st.messages.tool_calls += items
                                .iter()
                                .filter(|i| i.get("type").and_then(|t| t.as_str()) == Some("toolCall"))
                                .count() as u64;
                        }
                        add_usage(&mut st, msg.get("usage"));
                        let sr = msg.get("stopReason").and_then(|x| x.as_str()).unwrap_or("");
                        if let Some(u) = msg.get("usage") {
                            if sr != "aborted" && sr != "error" {
                                let mut t = num(u.get("totalTokens"));
                                if t == 0 {
                                    t = num(u.get("input")) + num(u.get("output")) + num(u.get("cacheRead")) + num(u.get("cacheWrite"));
                                }
                                if t > 0 {
                                    ctx = Some(t);
                                    ctx_pct = None;
                                } else if let Some(p) = u
                                    .get("contextUsagePercentage")
                                    .and_then(|v| v.as_f64())
                                    .filter(|v| v.is_finite() && *v >= 0.0)
                                {
                                    ctx = None;
                                    ctx_pct = Some(p);
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }

        // --- 活跃时长（89691） ---
        if ty == "message" || ty == "compaction" || ty == "branch_summary" || ty == "custom_message" {
            let Some(ts) = parse_ts(e.get("timestamp")) else { continue };
            let role = if ty == "message" {
                e.get("message").and_then(|m| m.get("role")).and_then(|r| r.as_str())
            } else {
                None
            };
            if role == Some("user") || role == Some("bashExecution") {
                baseline = Some(ts);
                continue;
            }
            if let Some(b) = baseline {
                if ts > b {
                    st.active_ms += (ts - b) as u64;
                }
            }
            baseline = Some(ts);
        }
    }

    st.tokens.total = st.tokens.input + st.tokens.output + st.tokens.cache_read + st.tokens.cache_write;
    st.context_tokens = ctx;
    st.context_percent = ctx_pct;
    let denom = st.tokens.input + st.tokens.cache_read;
    st.cache_hit_rate = if denom > 0 {
        Some(st.tokens.cache_read as f64 / denom as f64)
    } else {
        None
    };
    Some(st)
}

/// 由 slug 反推项目目录
pub fn cwd_from_slug(slug: &str) -> String {
    let inner = slug.trim_start_matches('-').trim_end_matches('-');
    inner.replace("--", ":\\").replace('-', "\\")
}


/// 按文件路径直接构造会话摘要（不依赖扫描缓存），用于刚创建、尚未进缓存的会话
pub fn summary_for_file(path: &str) -> Option<SessionSummary> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let txt = std::fs::read_to_string(path).ok()?;
    let mut cwd = String::new();
    let mut title = String::new();
    let mut id = String::new();
    for line in txt.lines() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else { continue };
        match v.get("type").and_then(|x| x.as_str()).unwrap_or("") {
            "session" => {
                cwd = v.get("cwd").and_then(|x| x.as_str()).unwrap_or("").to_string();
                id = v.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
            }
            "session_info" => {
                if let Some(n) = v.get("name").and_then(|x| x.as_str()) {
                    if !n.is_empty() {
                        title = n.to_string();
                    }
                }
            }
            _ => {}
        }
    }
    Some(SessionSummary {
        id,
        file: path.to_string(),
        cwd,
        title,
        mtime_ms,
        size: meta.len(),
        slug: String::new(),
        backend: Some("pi".to_string()),
        parent_session: None,
    })
}

// ---------- 单遍增量解析与字节偏移 LRU 缓存 ----------
// 会话 .jsonl 是只追加写入的：
// 1) 首次打开大文件（10~50MB）只流式扫一遍，同时产出 stats + model/thinking + 全部 message 字节偏移；
// 2) 再次切回同一会话时若 mtime+size 未变，0 磁盘读取直接命中内存尾部缓存；
// 3) 若期间追加了新轮次，直接 seek 到上次 parsed_bytes 增量解析新增几 KB；
// 4) 向上翻页（before）按字节偏移精准 seek，只解码当前页几十条，毫秒级响应。

const OPEN_CACHE_MAX: usize = 32;

#[derive(Clone, Copy)]
struct MsgLoc {
    offset: u64,
    len: u32,
    is_user: bool,
}

struct CachedSession {
    file: String,
    mtime_ms: u64,
    parsed_bytes: u64,
    id: String,
    cwd: String,
    parent_session: Option<String>,
    title: String,
    fallback_title: String,
    piweb_title: Option<String>,
    slug: String,
    stats: SessionStats,
    baseline: Option<i64>,
    ctx: Option<u64>,
    ctx_pct: Option<f64>,
    model: Option<Value>,
    thinking: Option<String>,
    todos: Vec<Value>,
    msg_locs: Vec<MsgLoc>,
    tail_limit: usize,
    tail_start: usize,
    tail_msgs: Vec<Value>,
    last_access: u64,
}

struct SessionCacheState {
    entries: HashMap<String, CachedSession>,
    tick: u64,
}

fn open_cache() -> &'static Mutex<SessionCacheState> {
    static CACHE: OnceLock<Mutex<SessionCacheState>> = OnceLock::new();
    CACHE.get_or_init(|| {
        Mutex::new(SessionCacheState {
            entries: HashMap::new(),
            tick: 0,
        })
    })
}

pub fn invalidate_file(path: &str) {
    if let Ok(mut g) = open_cache().lock() {
        g.entries.remove(&path.to_lowercase());
    }
}

pub fn check_unchanged(path: &str, if_mtime: u64, if_size: u64) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    mtime_ms(&meta) == if_mtime && meta.len() == if_size
}

pub struct OpenSlice {
    pub session: SessionSummary,
    pub messages: Vec<Value>,
    pub start: usize,
    pub total: usize,
    pub stats: SessionStats,
    pub model: Option<Value>,
    pub thinking: Option<String>,
    pub todos: Vec<Value>,
    pub mtime_ms: u64,
    pub size: u64,
}

pub struct PageSlice {
    pub messages: Vec<Value>,
    pub start: usize,
    pub total: usize,
    pub has_more: bool,
}

fn align_user_start(locs: &[MsgLoc], end: usize, limit: usize) -> usize {
    let mut start = end.saturating_sub(limit);
    if start > 0 && end > start {
        let floor = start.saturating_sub(24);
        let mut aligned = start;
        while aligned > floor {
            if locs[aligned].is_user {
                break;
            }
            aligned -= 1;
        }
        if locs[aligned].is_user {
            start = aligned;
        }
    }
    start
}

fn read_messages_by_locs(path: &str, locs: &[MsgLoc]) -> Result<Vec<Value>, String> {
    if locs.is_empty() {
        return Ok(Vec::new());
    }
    let mut f = fs::File::open(path).map_err(|e| format!("读取会话失败：{e}"))?;
    let mut out = Vec::with_capacity(locs.len());
    let mut buf = Vec::new();
    for loc in locs {
        f.seek(SeekFrom::Start(loc.offset))
            .map_err(|e| format!("读取会话失败：{e}"))?;
        buf.resize(loc.len as usize, 0);
        f.read_exact(&mut buf)
            .map_err(|e| format!("读取会话失败：{e}"))?;
        if let Ok(line) = std::str::from_utf8(&buf) {
            if let Ok(v) = serde_json::from_str::<Value>(line.trim()) {
                if let Some(m) = v.get("message") {
                    out.push(m.clone());
                } else if v.get("type").and_then(|t| t.as_str()) == Some("custom_message") {
                    out.push(serde_json::json!({
                        "role": "custom",
                        "customType": v.get("customType").cloned().unwrap_or(Value::Null),
                        "content": v.get("content").cloned().unwrap_or(Value::String(String::new())),
                        "display": v.get("display").and_then(|d| d.as_bool()).unwrap_or(true),
                        "timestamp": v.get("timestamp").cloned().unwrap_or(Value::Null),
                    }));
                }
            }
        }
    }
    Ok(out)
}

fn normalize_todo_items(arr: &[Value]) -> Vec<Value> {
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
            .get("subject")
            .or_else(|| item.get("content"))
            .or_else(|| item.get("title"))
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
        let mut obj = serde_json::json!({
            "id": id,
            "content": content,
            "status": status,
        });
        if let Some(af) = item
            .get("activeForm")
            .or_else(|| item.get("active_form"))
            .and_then(|x| x.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            obj["activeForm"] = Value::String(af.trim().to_string());
        }
        if let Some(p) = item
            .get("priority")
            .and_then(|x| x.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            obj["priority"] = Value::String(p.trim().to_string());
        }
        out.push(obj);
    }
    out
}

fn ingest_line(c: &mut CachedSession, offset: u64, raw_len: usize, line: &str) {
    let Ok(e) = serde_json::from_str::<Value>(line) else {
        return;
    };
    let ty = e.get("type").and_then(|t| t.as_str()).unwrap_or("");
    match ty {
        "session" => {
            if c.id.is_empty() {
                c.id = e.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
            }
            if c.cwd.is_empty() {
                c.cwd = e.get("cwd").and_then(|x| x.as_str()).unwrap_or("").to_string();
            }
            if c.parent_session.is_none() {
                c.parent_session = e
                    .get("parentSession")
                    .and_then(|x| x.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
            }
        }
        "session_info" => {
            if let Some(n) = e.get("name").and_then(|x| x.as_str()) {
                if !n.is_empty() {
                    c.title = n.to_string();
                }
            }
        }
        "model_change" => {
            c.model = Some(serde_json::json!({
                "provider": e.get("provider").cloned().unwrap_or(Value::Null),
                "id": e.get("modelId").cloned().unwrap_or(Value::Null),
            }));
        }
        "thinking_level_change" => {
            c.thinking = e
                .get("thinkingLevel")
                .and_then(|x| x.as_str())
                .map(|x| x.to_string());
        }
        "compaction" | "branch_summary" | "usage" => {
            if ty == "compaction" {
                c.ctx = None;
                c.ctx_pct = None;
            }
            add_usage(&mut c.stats, e.get("usage"));
        }
        "custom" => {
            if e.get("customType").and_then(|x| x.as_str()) == Some("rpiv-todo-state") {
                if let Some(data) = e.get("data") {
                    if data.get("action").and_then(|x| x.as_str()) == Some("clear") {
                        c.todos.clear();
                    } else if let Some(tasks) = data.get("tasks").and_then(|x| x.as_array()) {
                        c.todos = normalize_todo_items(tasks);
                    }
                }
            }
        }
        "custom_message" => {
            if e.get("display").and_then(|d| d.as_bool()) != Some(false) {
                c.msg_locs.push(MsgLoc {
                    offset,
                    len: raw_len.min(u32::MAX as usize) as u32,
                    is_user: false,
                });
            }
        }
        "message" => {
            let Some(msg) = e.get("message") else {
                return;
            };
            let role = msg.get("role").and_then(|r| r.as_str());
            let is_user = role == Some("user");
            c.msg_locs.push(MsgLoc {
                offset,
                len: raw_len.min(u32::MAX as usize) as u32,
                is_user,
            });
            c.stats.messages.total += 1;
            match role {
                Some("user") => {
                    c.stats.messages.user += 1;
                    if c.fallback_title.is_empty() {
                        c.fallback_title = text_of(msg.get("content"));
                    }
                }
                Some("toolResult") => {
                    c.stats.messages.tool_results += 1;
                    add_usage(&mut c.stats, msg.get("usage"));
                    if let Some(details) = msg.get("details") {
                        if details.get("action").and_then(|x| x.as_str()) == Some("clear") {
                            c.todos.clear();
                        } else if let Some(tasks) = details.get("tasks").and_then(|x| x.as_array()) {
                            c.todos = normalize_todo_items(tasks);
                        }
                    }
                }
                Some("assistant") => {
                    c.stats.messages.assistant += 1;
                    if let Some(items) = msg.get("content").and_then(|x| x.as_array()) {
                        c.stats.messages.tool_calls += items
                            .iter()
                            .filter(|i| i.get("type").and_then(|t| t.as_str()) == Some("toolCall"))
                            .count() as u64;
                        for item in items {
                            if item.get("type").and_then(|t| t.as_str()) != Some("toolCall") {
                                continue;
                            }
                            let name = item
                                .get("name")
                                .and_then(|x| x.as_str())
                                .unwrap_or("")
                                .to_ascii_lowercase();
                            if matches!(name.as_str(), "todowrite" | "todo_write" | "update_steps" | "write_todos") {
                                if let Some(args) = item.get("arguments") {
                                    if let Some(arr) = args
                                        .get("todos")
                                        .or_else(|| args.get("steps"))
                                        .or_else(|| args.get("tasks"))
                                        .and_then(|x| x.as_array())
                                    {
                                        c.todos = normalize_todo_items(arr);
                                    }
                                }
                            }
                        }
                    }
                    add_usage(&mut c.stats, msg.get("usage"));
                    let sr = msg.get("stopReason").and_then(|x| x.as_str()).unwrap_or("");
                    if let Some(u) = msg.get("usage") {
                        if sr != "aborted" && sr != "error" {
                            let mut t = num(u.get("totalTokens"));
                            if t == 0 {
                                t = num(u.get("input"))
                                    + num(u.get("output"))
                                    + num(u.get("cacheRead"))
                                    + num(u.get("cacheWrite"));
                            }
                            if t > 0 {
                                c.ctx = Some(t);
                                c.ctx_pct = None;
                            } else if let Some(p) = u
                                .get("contextUsagePercentage")
                                .and_then(|v| v.as_f64())
                                .filter(|v| v.is_finite() && *v >= 0.0)
                            {
                                c.ctx = None;
                                c.ctx_pct = Some(p);
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        _ => {}
    }

    if ty == "message" || ty == "compaction" || ty == "branch_summary" || ty == "custom_message" {
        if let Some(ts) = parse_ts(e.get("timestamp")) {
            let role = if ty == "message" {
                e.get("message").and_then(|m| m.get("role")).and_then(|r| r.as_str())
            } else {
                None
            };
            if role == Some("user") || role == Some("bashExecution") {
                c.baseline = Some(ts);
            } else {
                if let Some(b) = c.baseline {
                    if ts > b {
                        c.stats.active_ms += (ts - b) as u64;
                    }
                }
                c.baseline = Some(ts);
            }
        }
    }
}

fn finalize_stats(c: &mut CachedSession) {
    c.stats.tokens.total =
        c.stats.tokens.input + c.stats.tokens.output + c.stats.tokens.cache_read + c.stats.tokens.cache_write;
    c.stats.context_tokens = c.ctx;
    c.stats.context_percent = c.ctx_pct;
    let denom = c.stats.tokens.input + c.stats.tokens.cache_read;
    c.stats.cache_hit_rate = if denom > 0 {
        Some(c.stats.tokens.cache_read as f64 / denom as f64)
    } else {
        None
    };
}

fn summary_from_cached(c: &CachedSession, file_len: u64) -> SessionSummary {
    let raw_title = c
        .piweb_title
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| if !c.title.is_empty() { Some(c.title.as_str()) } else { None })
        .or_else(|| if !c.fallback_title.is_empty() { Some(c.fallback_title.as_str()) } else { None })
        .unwrap_or(c.id.as_str());
    SessionSummary {
        id: c.id.clone(),
        file: c.file.clone(),
        cwd: c.cwd.clone(),
        title: one_line(raw_title, 120),
        mtime_ms: c.mtime_ms,
        size: file_len,
        slug: c.slug.clone(),
        backend: Some("pi".to_string()),
        parent_session: c.parent_session.clone(),
    }
}

fn scan_from_offset(path: &str, c: &mut CachedSession, from_offset: u64) -> Result<(), String> {
    let mut f = fs::File::open(path).map_err(|e| format!("读取会话失败：{e}"))?;
    if from_offset > 0 {
        f.seek(SeekFrom::Start(from_offset))
            .map_err(|e| format!("读取会话失败：{e}"))?;
    }
    let mut reader = BufReader::with_capacity(64 * 1024, f);
    let mut offset = from_offset;
    let mut buf = Vec::with_capacity(4096);
    loop {
        buf.clear();
        let n = reader
            .read_until(b'\n', &mut buf)
            .map_err(|e| format!("读取会话失败：{e}"))?;
        if n == 0 {
            break;
        }
        let ends_nl = buf.ends_with(b"\n");
        let text = String::from_utf8_lossy(&buf);
        let trimmed = text.trim();
        if trimmed.is_empty() {
            offset += n as u64;
            continue;
        }
        // 文件尾部若恰好正在被 pi 写入半行 JSON，停在行首等下次补齐，避免脏游标
        if !ends_nl && serde_json::from_str::<Value>(trimmed).is_err() {
            break;
        }
        ingest_line(c, offset, n, trimmed);
        offset += n as u64;
    }
    c.parsed_bytes = offset;
    finalize_stats(c);
    Ok(())
}

fn new_cached_session(path: &str, mtime: u64) -> CachedSession {
    let slug = Path::new(path)
        .parent()
        .and_then(|p| p.file_name())
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let piweb_title = piweb_titles().and_then(|m| m.get(&path.to_lowercase()).cloned());
    CachedSession {
        file: path.to_string(),
        mtime_ms: mtime,
        parsed_bytes: 0,
        id: String::new(),
        cwd: String::new(),
        parent_session: None,
        title: String::new(),
        fallback_title: String::new(),
        piweb_title,
        slug,
        stats: SessionStats::default(),
        baseline: None,
        ctx: None,
        ctx_pct: None,
        model: None,
        thinking: None,
        todos: Vec::new(),
        msg_locs: Vec::new(),
        tail_limit: 0,
        tail_start: 0,
        tail_msgs: Vec::new(),
        last_access: 0,
    }
}

fn evict_if_needed(state: &mut SessionCacheState) {
    while state.entries.len() > OPEN_CACHE_MAX {
        if let Some(oldest_k) = state
            .entries
            .iter()
            .min_by_key(|(_, v)| v.last_access)
            .map(|(k, _)| k.clone())
        {
            state.entries.remove(&oldest_k);
        } else {
            break;
        }
    }
}

/// 打开会话尾部（带单遍流式索引与增量缓存）
pub fn open_cached(path: &str, limit: usize) -> Result<OpenSlice, String> {
    let meta = fs::metadata(path).map_err(|_| "会话不存在".to_string())?;
    let cur_mtime = mtime_ms(&meta);
    let cur_size = meta.len();
    let key = path.to_lowercase();

    // 先从缓存取出（如果存在），避免持锁做文件 I/O
    let existing = {
        let mut g = open_cache().lock().unwrap();
        g.tick += 1;
        let tick = g.tick;
        if let Some(c) = g.entries.get_mut(&key) {
            c.last_access = tick;
            if c.mtime_ms == cur_mtime && c.parsed_bytes == cur_size && c.tail_limit == limit {
                return Ok(OpenSlice {
                    session: summary_from_cached(c, cur_size),
                    messages: c.tail_msgs.clone(),
                    start: c.tail_start,
                    total: c.msg_locs.len(),
                    stats: c.stats.clone(),
                    model: c.model.clone(),
                    thinking: c.thinking.clone(),
                    todos: c.todos.clone(),
                    mtime_ms: cur_mtime,
                    size: cur_size,
                });
            }
        }
        g.entries.remove(&key)
    };

    let mut c = match existing {
        Some(mut old) if cur_size >= old.parsed_bytes => {
            if cur_size > old.parsed_bytes || cur_mtime != old.mtime_ms {
                let from = old.parsed_bytes;
                scan_from_offset(path, &mut old, from)?;
                old.mtime_ms = cur_mtime;
                old.tail_limit = 0;
            }
            old
        }
        _ => {
            let mut fresh = new_cached_session(path, cur_mtime);
            scan_from_offset(path, &mut fresh, 0)?;
            fresh
        }
    };

    let total = c.msg_locs.len();
    let start = align_user_start(&c.msg_locs, total, limit);
    if c.tail_limit != limit || c.tail_start != start {
        c.tail_msgs = read_messages_by_locs(path, &c.msg_locs[start..total])?;
        c.tail_start = start;
        c.tail_limit = limit;
    }

    let out = OpenSlice {
        session: summary_from_cached(&c, cur_size),
        messages: c.tail_msgs.clone(),
        start: c.tail_start,
        total,
        stats: c.stats.clone(),
        model: c.model.clone(),
        thinking: c.thinking.clone(),
        todos: c.todos.clone(),
        mtime_ms: cur_mtime,
        size: cur_size,
    };

    {
        let mut g = open_cache().lock().unwrap();
        g.tick += 1;
        c.last_access = g.tick;
        g.entries.insert(key, c);
        evict_if_needed(&mut g);
    }

    Ok(out)
}

/// 向上分页加载更早消息（按字节偏移精准 seek，无需重扫大文件）
pub fn open_page_cached(path: &str, before: usize, limit: usize) -> Result<PageSlice, String> {
    let meta = fs::metadata(path).map_err(|_| "会话不存在".to_string())?;
    let cur_mtime = mtime_ms(&meta);
    let cur_size = meta.len();
    let key = path.to_lowercase();

    // 快速命中：缓存已存在且未缩水，直接切片字节偏移并释放锁再读磁盘
    let fast_locs = {
        let mut g = open_cache().lock().unwrap();
        g.tick += 1;
        let tick = g.tick;
        g.entries.get_mut(&key).and_then(|c| {
            if cur_size >= c.parsed_bytes {
                c.last_access = tick;
                let total = c.msg_locs.len();
                let end = before.min(total);
                let start = align_user_start(&c.msg_locs, end, limit);
                Some((c.msg_locs[start..end].to_vec(), start, total))
            } else {
                None
            }
        })
    };

    if let Some((locs, start, total)) = fast_locs {
        let messages = read_messages_by_locs(path, &locs)?;
        return Ok(PageSlice {
            messages,
            start,
            total,
            has_more: start > 0,
        });
    }

    // 未缓存或文件被截断：先建一次单遍索引
    let mut fresh = new_cached_session(path, cur_mtime);
    scan_from_offset(path, &mut fresh, 0)?;
    let total = fresh.msg_locs.len();
    let end = before.min(total);
    let start = align_user_start(&fresh.msg_locs, end, limit);
    let messages = read_messages_by_locs(path, &fresh.msg_locs[start..end])?;
    {
        let mut g = open_cache().lock().unwrap();
        g.tick += 1;
        fresh.last_access = g.tick;
        g.entries.insert(key, fresh);
        evict_if_needed(&mut g);
    }
    Ok(PageSlice {
        messages,
        start,
        total,
        has_more: start > 0,
    })
}

// ---------- 跨会话联动：上下文摘要读取 & 即时磁盘 Fork ----------

#[derive(Serialize, Clone, Debug)]
pub struct ContextMessage {
    pub role: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timestamp: Option<Value>,
}

#[derive(Serialize, Clone, Debug)]
pub struct SessionContextDigest {
    pub session: SessionSummary,
    pub messages: Vec<ContextMessage>,
    pub digest: String,
    pub last_assistant: Option<String>,
    pub total_messages: usize,
}

fn strip_injected_prefixes(raw: &str) -> &str {
    let mut s = raw.trim();
    if s.starts_with("[主对话上下文") {
        if let Some(pos) = s.find("新问题]") {
            s = s[pos + "新问题]".len()..].trim();
        }
    }
    while s.starts_with("[引用会话") {
        if let Some(pos) = s.find("[/引用会话]") {
            s = s[pos + "[/引用会话]".len()..].trim();
        } else {
            break;
        }
    }
    s
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars).collect();
        out.push('…');
        out
    }
}

/// 读取目标会话的精简上下文（仅保留 user/assistant 文本，按预算截断），供 @引用 和 MCP read_session 共用
pub fn read_context(
    path: &str,
    limit: usize,
    max_chars: usize,
    max_per_msg: usize,
) -> Result<SessionContextDigest, String> {
    let want = limit.clamp(1, 60);
    let per_msg = max_per_msg.clamp(100, 8000);
    let budget = max_chars.clamp(400, 40_000);
    // 多取一些以跳过 toolResult 消息
    let slice = open_cached(path, (want * 4).min(400))?;
    let mut picked: Vec<ContextMessage> = Vec::new();
    let mut last_assistant: Option<String> = None;

    for m in slice.messages.iter().rev() {
        let role = m.get("role").and_then(|r| r.as_str()).unwrap_or("");
        if role != "user" && role != "assistant" {
            continue;
        }
        let raw = text_of(m.get("content"));
        let clean = strip_injected_prefixes(&raw);
        if clean.is_empty() {
            continue;
        }
        if role == "assistant" && last_assistant.is_none() {
            last_assistant = Some(truncate_chars(clean, per_msg.max(2000)));
        }
        picked.push(ContextMessage {
            role: role.to_string(),
            text: truncate_chars(clean, per_msg),
            timestamp: m.get("timestamp").cloned(),
        });
        if picked.len() >= want {
            break;
        }
    }
    picked.reverse();

    // 从最新往前按总字符预算裁剪，确保最新轮次一定保留
    let mut kept: Vec<ContextMessage> = Vec::new();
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

    let mut lines = Vec::with_capacity(kept.len());
    for item in &kept {
        let tag = if item.role == "user" { "用户" } else { "助手" };
        lines.push(format!("{tag}：{}", item.text));
    }
    let digest = lines.join("\n");

    Ok(SessionContextDigest {
        session: slice.session,
        messages: kept,
        digest,
        last_assistant,
        total_messages: slice.total,
    })
}

fn gen_uuid_v4() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let mut a = nanos ^ ((std::process::id() as u64) << 32) ^ (seq.wrapping_mul(0x9e37_79b9_7f4a_7c15));
    let mut b = a.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    a ^= a >> 17;
    b ^= b << 13;
    let p1 = (a >> 32) as u32;
    let p2 = ((a >> 16) & 0xffff) as u16;
    let p3 = ((a & 0x0fff) as u16) | 0x4000;
    let p4 = ((b >> 48) as u16 & 0x3fff) | 0x8000;
    let p5 = b & 0xffff_ffff_ffff;
    format!("{p1:08x}-{p2:04x}-{p3:04x}-{p4:04x}-{p5:012x}")
}

fn now_iso_utc() -> (String, String) {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let secs = ms.div_euclid(1000);
    let rem_ms = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let h = sod / 3600;
    let mi = (sod % 3600) / 60;
    let se = sod % 60;
    // Civil from days (Howard Hinnant's algorithm)
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if mo <= 2 { y + 1 } else { y };
    let iso = format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{se:02}.{rem_ms:03}Z");
    let fname = format!("{y:04}-{mo:02}-{d:02}T{h:02}-{mi:02}-{se:02}-{rem_ms:03}Z");
    (iso, fname)
}

#[derive(Serialize, Clone, Debug)]
pub struct ForkResult {
    pub session: SessionSummary,
    pub file: String,
    pub parent_file: String,
    pub copied_messages: usize,
}

/// 磁盘即时 Fork：复制源会话前 N 条消息（含头部与配置变更），生成独立 .jsonl 并记录 parentSession
pub fn fork_session(
    src_path: &str,
    up_to_msg_index: Option<usize>,
    title_override: Option<&str>,
) -> Result<ForkResult, String> {
    let src = Path::new(src_path);
    if !src.is_file() {
        return Err("源会话文件不存在".into());
    }
    let parent_dir = src.parent().ok_or_else(|| "无法确定会话目录".to_string())?;
    let f = fs::File::open(src).map_err(|e| format!("读取源会话失败：{e}"))?;
    let reader = BufReader::new(f);

    let new_id = gen_uuid_v4();
    let (iso_now, fname_ts) = now_iso_utc();
    let mut out_lines: Vec<String> = Vec::new();
    let mut orig_title = String::new();
    let mut fallback_title = String::new();
    let mut msg_idx = 0usize;
    let mut copied_messages = 0usize;
    let mut last_entry_id: Option<String> = None;

    for (line_no, line_res) in reader.lines().enumerate() {
        let line = line_res.map_err(|e| format!("读取源会话失败：{e}"))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(mut v) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let ty = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
        if line_no == 0 && ty == "session" {
            if let Some(o) = v.as_object_mut() {
                o.insert("id".into(), Value::String(new_id.clone()));
                o.insert("timestamp".into(), Value::String(iso_now.clone()));
                o.insert("parentSession".into(), Value::String(src_path.to_string()));
            }
            out_lines.push(v.to_string());
            continue;
        }
        if ty == "session_info" {
            if let Some(n) = v.get("name").and_then(|x| x.as_str()) {
                if !n.trim().is_empty() {
                    orig_title = n.trim().to_string();
                }
            }
            continue;
        }
        if ty == "message" {
            if let Some(limit) = up_to_msg_index {
                if msg_idx > limit {
                    break;
                }
            }
            if fallback_title.is_empty() {
                if let Some(msg) = v.get("message") {
                    if msg.get("role").and_then(|r| r.as_str()) == Some("user") {
                        let t = text_of(msg.get("content"));
                        let clean = strip_injected_prefixes(&t);
                        if !clean.is_empty() {
                            fallback_title = one_line(clean, 48);
                        }
                    }
                }
            }
            if let Some(eid) = v.get("id").and_then(|x| x.as_str()) {
                last_entry_id = Some(eid.to_string());
            }
            out_lines.push(trimmed.to_string());
            msg_idx += 1;
            copied_messages += 1;
            continue;
        }
        // 其他元数据（model_change / thinking_level_change / compaction 等）在截断点之前一律保留
        if let Some(eid) = v.get("id").and_then(|x| x.as_str()) {
            last_entry_id = Some(eid.to_string());
        }
        out_lines.push(trimmed.to_string());
    }

    if out_lines.is_empty() {
        return Err("源会话为空或格式无效".into());
    }

    // 优先使用 pi-web 索引标题，其次原 session_info 标题，其次首条用户消息
    let base_title = piweb_titles()
        .and_then(|m| m.get(&src_path.to_lowercase()).cloned())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| if !orig_title.is_empty() { Some(orig_title) } else { None })
        .or_else(|| if !fallback_title.is_empty() { Some(fallback_title) } else { None })
        .unwrap_or_else(|| "会话".to_string());
    let final_title = match title_override.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(t) => t.to_string(),
        None => {
            let clean_base = base_title.strip_prefix("[分支] ").unwrap_or(&base_title);
            format!("[分支] {}", one_line(clean_base, 80))
        }
    };
    let info_entry = serde_json::json!({
        "type": "session_info",
        "id": format!("fork-{}", &new_id[..8]),
        "parentId": last_entry_id,
        "timestamp": iso_now,
        "name": final_title,
    });
    out_lines.push(info_entry.to_string());

    let new_path = parent_dir.join(format!("{fname_ts}_{new_id}.jsonl"));
    let mut content = out_lines.join("\n");
    content.push('\n');
    fs::write(&new_path, content).map_err(|e| format!("写入分叉会话失败：{e}"))?;

    let new_path_str = new_path.to_string_lossy().to_string();
    let opened = open_cached(&new_path_str, 1)?;
    Ok(ForkResult {
        session: opened.session,
        file: new_path_str,
        parent_file: src_path.to_string(),
        copied_messages,
    })
}
