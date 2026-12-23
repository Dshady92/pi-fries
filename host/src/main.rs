// pi-desk-host：把 pi 与其他 ACP CLI 包装成一个可局域网/手机访问的统一 Web 控制面
mod acp;
mod pi;
mod sessions;
mod teams;
mod worktree;

use axum::{
    body::Bytes,
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        ConnectInfo, Path, Query, State,
    },
    extract::Request as AxumRequest,
    http::{header, HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    net::SocketAddr,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tokio::sync::broadcast;
use tower_http::services::ServeDir;

struct AppState {
    pool: Arc<pi::Pool>,
    acp: Arc<acp::AcpManager>,
    hub: broadcast::Sender<Value>,
    token: String,
    // 消息尾部缓存：pi 的 get_messages 对 40MB 会话要 1.7s，
    // 版本号在收到任何 WS 事件（新消息/工具/流式）时自增，据此失效。
    msg_version: Arc<AtomicU64>,
    msg_cache: Arc<Mutex<HashMap<String, (u64, Vec<Value>, usize)>>>,
    // 归档（不删文件，只是从左侧列表隐藏），持久化到 ~/.pi-desk/archived.json
    archived: Arc<Mutex<HashSet<String>>>,
    // 用户手动添加的项目文件夹列表，持久化到 ~/.pi-desk/projects.json
    projects: Arc<Mutex<Vec<String>>>,
    // 已配对设备列表（持久化到 ~/.pi-desk/auth.json，重启不失效）
    devices: Arc<Mutex<Vec<PairedDevice>>>,
    // 临时 6 位数字配对码（code, expires_at_ms）
    pair_code: Arc<Mutex<Option<(String, u64)>>>,
    // 手机发起的一键配对请求（等待本机电脑确认）
    pair_reqs: Arc<Mutex<HashMap<String, PairReqState>>>,
    // 「正在回答」的会话文件集合（键统一小写），由 prompt / WS 的 agent_start / agent_end 事件维护
    running: Arc<Mutex<HashSet<String>>>,
    /// 正在冷启动/切换会话的会话文件集合（键统一小写）
    spawning: Arc<Mutex<HashSet<String>>>,
    /// 尚未落盘（或正在启动 pi 等待投递）的用户消息（键统一小写）
    pending_prompts: Arc<Mutex<HashMap<String, Vec<(u64, Value)>>>>,
    pending_seq: AtomicU64,
    /// 侧聊会话文件（不算主会话列表的一员，对齐 T3 的 lineage.sideChat）
    side: Arc<Mutex<HashSet<String>>>,
    /// 侧聊记录 parent -> 列表（用于历史侧聊列表与删除）
    sidechats: Arc<Mutex<SideChats>>,
    // 每个 cwd 当前打开的会话文件（cwd 键已归一化）
    active: Arc<Mutex<HashMap<String, String>>>,
    /// 当前等待人工处理的扩展对话框请求（供刷新页面或手机端打开时即时恢复）
    pending_ui_reqs: Arc<Mutex<Vec<Value>>>,
}

/// 与 pi.rs 的 normalize_cwd 保持一致：反斜杠转正斜杠、去尾分隔符、小写
fn norm_cwd(cwd: &str) -> String {
    cwd.trim().replace('\\', "/").trim_end_matches('/').to_lowercase()
}

const MSG_CACHE_MAX: usize = 400;

// UI 静态资源不缓存，避免改了前端还要手动清浏览器缓存
async fn no_cache_static(req: AxumRequest, next: Next) -> Response {
    let path = req.uri().path().to_string();
    let mut res = next.run(req).await;
    if !path.starts_with("/api") && path != "/ws" {
        res.headers_mut().insert(
            axum::http::header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static("no-cache, no-store, must-revalidate"),
        );
    }
    res
}

fn log(msg: impl std::fmt::Display) {
    println!("[pi-desk] {msg}");
}

fn gen_token() -> String {
    // 不引入额外依赖：用时间 + 进程号 + 地址混合做种子，生成 32 位十六进制
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut x = nanos as u64 ^ ((std::process::id() as u64) << 32);
    let mut out = String::new();
    for _ in 0..8 {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        out.push_str(&format!("{:08x}", (x & 0xffff_ffff) as u32));
    }
    out
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
struct PairedDevice {
    id: String,
    token: String,
    name: String,
    ip: String,
    created_at: u64,
}

#[derive(Clone, Debug)]
struct PairReqState {
    id: String,
    name: String,
    ip: String,
    created_at: u64,
    status: String, // "pending" | "approved" | "denied"
    device_token: Option<String>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn auth_path() -> std::path::PathBuf {
    let home = std::env::var("USERPROFILE").unwrap_or_else(|_| ".".into());
    std::path::Path::new(&home).join(".pi-desk").join("auth.json")
}

fn auth_load() -> (String, Vec<PairedDevice>) {
    if let Ok(env_t) = std::env::var("PI_DESK_TOKEN") {
        let t = env_t.trim().to_string();
        if !t.is_empty() {
            let devs = std::fs::read_to_string(auth_path())
                .ok()
                .and_then(|txt| serde_json::from_str::<Value>(&txt).ok())
                .and_then(|v| v.get("devices").cloned())
                .and_then(|d| serde_json::from_value::<Vec<PairedDevice>>(d).ok())
                .unwrap_or_default();
            return (t, devs);
        }
    }
    if let Ok(text) = std::fs::read_to_string(auth_path()) {
        if let Ok(v) = serde_json::from_str::<Value>(&text) {
            let master = v
                .get("masterToken")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let devices = v
                .get("devices")
                .cloned()
                .and_then(|d| serde_json::from_value::<Vec<PairedDevice>>(d).ok())
                .unwrap_or_default();
            if !master.is_empty() {
                return (master, devices);
            }
        }
    }
    let master = gen_token();
    let devices = Vec::new();
    auth_save(&master, &devices);
    (master, devices)
}

fn auth_save(master: &str, devices: &[PairedDevice]) {
    let path = auth_path();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let body = json!({
        "masterToken": master,
        "devices": devices,
    });
    let _ = std::fs::write(&path, body.to_string());
}

fn gen_6digit_code() -> String {
    let n = now_ms() ^ ((std::process::id() as u64) << 17) ^ 0x9e37_79b9;
    let mixed = n.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    format!("{:06}", (mixed >> 16) % 1_000_000)
}

fn cookie_token(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let p = part.trim();
        if let Some(val) = p.strip_prefix("pd_device=") {
            let v = val.trim();
            if !v.is_empty() {
                return Some(v.to_string());
            }
        }
    }
    None
}

fn make_device_cookie(token: &str) -> String {
    // 1 年有效期，重启服务后手机浏览器与 PWA 仍自动携带，无需重新配对
    format!("pd_device={token}; Path=/; Max-Age=31536000; SameSite=Lax")
}

fn is_loopback(addr: &SocketAddr) -> bool {
    addr.ip().is_loopback()
}

/// 私有虚拟网段白名单（默认为空，仅本机 loopback 免配对直通；
/// 可通过环境变量 PI_DESK_TRUST_PREFIXES 自定义逗号分隔前缀，如 "192.168.1.,100.64."，设为 "none" 或空则关闭）
fn is_trusted_subnet(addr: &SocketAddr) -> bool {
    let raw = std::env::var("PI_DESK_TRUST_PREFIXES").unwrap_or_default();
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("none") {
        return false;
    }
    let ip_str = match addr.ip() {
        std::net::IpAddr::V4(v4) => v4.to_string(),
        std::net::IpAddr::V6(v6) => v6
            .to_ipv4_mapped()
            .map(|v4| v4.to_string())
            .unwrap_or_else(|| v6.to_string()),
    };
    trimmed
        .split(',')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .any(|prefix| ip_str.starts_with(prefix))
}

fn token_matches(state: &AppState, candidate: &str) -> bool {
    if candidate.is_empty() {
        return false;
    }
    if candidate == state.token {
        return true;
    }
    if let Ok(devs) = state.devices.lock() {
        if devs.iter().any(|d| d.token == candidate) {
            return true;
        }
    }
    false
}

/// 本机 loopback 与 PI_DESK_TRUST_PREFIXES 配置的私有网段免配对直通；其他来源需配对凭证
fn authorized(state: &AppState, addr: &SocketAddr, headers: &HeaderMap, q_token: Option<&str>) -> bool {
    if is_loopback(addr) || is_trusted_subnet(addr) {
        return true;
    }
    if let Some(t) = q_token {
        if token_matches(state, t) {
            return true;
        }
    }
    if let Some(t) = headers.get("x-pi-desk-token").and_then(|v| v.to_str().ok()) {
        if token_matches(state, t) {
            return true;
        }
    }
    if let Some(t) = cookie_token(headers) {
        if token_matches(state, &t) {
            return true;
        }
    }
    false
}

#[derive(Deserialize)]
struct TokenQ {
    token: Option<String>,
}

/// 统一守卫：/api/* 全部要鉴权（loopback 放行），手机凭已配对设备 Cookie 或 token 放行
async fn api_guard(
    State(st): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQ>,
    req: AxumRequest,
    next: Next,
) -> Response {
    if authorized(&st, &addr, &headers, q.token.as_deref()) {
        return next.run(req).await;
    }
    (StatusCode::UNAUTHORIZED, Json(json!({"error":"需要配对设备", "needPair": true}))).into_response()
}

async fn token_handler(State(st): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({ "token": st.token }))
}

fn register_paired_device(st: &AppState, name: String, ip: String) -> PairedDevice {
    let dev = PairedDevice {
        id: format!("dev_{}", &gen_token()[..12]),
        token: gen_token(),
        name: if name.trim().is_empty() { "移动设备".to_string() } else { name.trim().chars().take(60).collect() },
        ip,
        created_at: now_ms(),
    };
    let mut guard = st.devices.lock().unwrap();
    guard.insert(0, dev.clone());
    if guard.len() > 30 {
        guard.truncate(30);
    }
    auth_save(&st.token, &guard);
    dev
}

/// 公开接口：检查当前客户端是否已配对
async fn pair_status(
    State(st): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQ>,
) -> Json<Value> {
    Json(json!({
        "authorized": authorized(&st, &addr, &headers, q.token.as_deref()),
        "loopback": is_loopback(&addr),
    }))
}

#[derive(Deserialize)]
struct PairCodeSubmitReq {
    code: String,
    #[serde(default)]
    name: String,
}

/// 公开接口：手机输入 6 位配对码完成永久配对（同时种入 1 年期 Cookie）
async fn pair_with_code(
    State(st): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(req): Json<PairCodeSubmitReq>,
) -> Response {
    let input: String = req.code.chars().filter(|c| c.is_ascii_digit()).collect();
    if input.len() != 6 {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "请输入 6 位数字配对码" }))).into_response();
    }
    let valid = {
        let mut guard = st.pair_code.lock().unwrap();
        let now = now_ms();
        match guard.as_ref() {
            Some((code, exp)) if now <= *exp && *code == input => {
                *guard = None;
                true
            }
            Some((_, exp)) if now > *exp => {
                *guard = None;
                false
            }
            _ => false,
        }
    };
    if !valid {
        return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "配对码无效或已过期，请在电脑端重新生成" }))).into_response();
    }
    let dev = register_paired_device(&st, req.name, addr.ip().to_string());
    let _ = st.hub.send(json!({ "type": "devices_changed" }));
    let mut resp = Json(json!({
        "ok": true,
        "token": dev.token,
        "device": { "id": dev.id, "name": dev.name, "ip": dev.ip, "createdAt": dev.created_at },
    }))
    .into_response();
    if let Ok(hv) = header::HeaderValue::from_str(&make_device_cookie(&dev.token)) {
        resp.headers_mut().insert(header::SET_COOKIE, hv);
    }
    resp
}

#[derive(Deserialize)]
struct PairRequestBody {
    #[serde(default)]
    name: String,
}

/// 公开接口：手机发起一键配对请求，通过 WS 实时推送到电脑端弹窗确认
async fn pair_request_start(
    State(st): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(req): Json<PairRequestBody>,
) -> Response {
    let id = format!("pr_{}", &gen_token()[..12]);
    let now = now_ms();
    let name = if req.name.trim().is_empty() {
        "手机浏览器".to_string()
    } else {
        req.name.trim().chars().take(60).collect()
    };
    let ip = addr.ip().to_string();
    let item = PairReqState {
        id: id.clone(),
        name: name.clone(),
        ip: ip.clone(),
        created_at: now,
        status: "pending".to_string(),
        device_token: None,
    };
    {
        let mut map = st.pair_reqs.lock().unwrap();
        // 清理 2 分钟以前的过期请求，限制并发数量
        map.retain(|_, v| now.saturating_sub(v.created_at) < 120_000);
        if map.len() >= 10 {
            return (StatusCode::TOO_MANY_REQUESTS, Json(json!({ "error": "待确认请求过多，请稍后重试" }))).into_response();
        }
        map.insert(id.clone(), item);
    }
    let _ = st.hub.send(json!({
        "type": "pair_request",
        "request": { "id": id, "name": name, "ip": ip, "createdAt": now },
    }));
    Json(json!({ "id": id })).into_response()
}

#[derive(Deserialize)]
struct PairPollQ {
    id: String,
}

/// 公开接口：手机轮询一键配对审批结果，通过后下发永久设备 token 与 Cookie
async fn pair_request_poll(
    State(st): State<Arc<AppState>>,
    Query(q): Query<PairPollQ>,
) -> Response {
    let now = now_ms();
    let mut map = st.pair_reqs.lock().unwrap();
    let Some(entry) = map.get_mut(&q.id) else {
        return Json(json!({ "status": "expired" })).into_response();
    };
    if now.saturating_sub(entry.created_at) > 120_000 && entry.status == "pending" {
        map.remove(&q.id);
        return Json(json!({ "status": "expired" })).into_response();
    }
    match entry.status.as_str() {
        "approved" => {
            let tok = entry.device_token.take().unwrap_or_default();
            map.remove(&q.id);
            if tok.is_empty() {
                return Json(json!({ "status": "expired" })).into_response();
            }
            let mut resp = Json(json!({ "status": "approved", "token": tok })).into_response();
            if let Ok(hv) = header::HeaderValue::from_str(&make_device_cookie(&tok)) {
                resp.headers_mut().insert(header::SET_COOKIE, hv);
            }
            resp
        }
        "denied" => {
            map.remove(&q.id);
            Json(json!({ "status": "denied" })).into_response()
        }
        _ => Json(json!({ "status": "pending" })).into_response(),
    }
}

/// 鉴权接口：获取已配对设备列表、当前有效 6 位配对码与待审批请求
async fn list_devices(State(st): State<Arc<AppState>>) -> Json<Value> {
    let now = now_ms();
    let devices: Vec<Value> = st
        .devices
        .lock()
        .unwrap()
        .iter()
        .map(|d| json!({ "id": d.id, "name": d.name, "ip": d.ip, "createdAt": d.created_at }))
        .collect();
    let pair_code = {
        let mut g = st.pair_code.lock().unwrap();
        match g.as_ref() {
            Some((code, exp)) if now <= *exp => Some(json!({ "code": code, "expiresAt": exp })),
            _ => {
                *g = None;
                None
            }
        }
    };
    let pending: Vec<Value> = {
        let mut map = st.pair_reqs.lock().unwrap();
        map.retain(|_, v| now.saturating_sub(v.created_at) < 120_000);
        map.values()
            .filter(|v| v.status == "pending")
            .map(|v| json!({ "id": v.id, "name": v.name, "ip": v.ip, "createdAt": v.created_at }))
            .collect()
    };
    Json(json!({ "devices": devices, "pairCode": pair_code, "pending": pending }))
}

/// 鉴权接口：在电脑端生成 5 分钟有效的 6 位数字配对码
async fn create_pair_code(State(st): State<Arc<AppState>>) -> Json<Value> {
    let code = gen_6digit_code();
    let exp = now_ms() + 5 * 60_000;
    *st.pair_code.lock().unwrap() = Some((code.clone(), exp));
    log(format!("已生成 6 位配对码：{}（5 分钟内有效）", code));
    Json(json!({ "code": code, "expiresAt": exp }))
}

#[derive(Deserialize)]
struct ApprovePairReq {
    id: String,
    allow: bool,
}

/// 鉴权接口：电脑端审批手机发起的配对请求
async fn approve_pair_request(
    State(st): State<Arc<AppState>>,
    Json(req): Json<ApprovePairReq>,
) -> Response {
    let info = {
        let mut map = st.pair_reqs.lock().unwrap();
        let Some(entry) = map.get_mut(&req.id) else {
            return (StatusCode::NOT_FOUND, Json(json!({ "error": "配对请求已过期或不存在" }))).into_response();
        };
        if !req.allow {
            entry.status = "denied".to_string();
            None
        } else {
            Some((entry.name.clone(), entry.ip.clone()))
        }
    };
    if let Some((name, ip)) = info {
        let dev = register_paired_device(&st, name, ip);
        if let Some(entry) = st.pair_reqs.lock().unwrap().get_mut(&req.id) {
            entry.status = "approved".to_string();
            entry.device_token = Some(dev.token);
        }
    }
    let _ = st.hub.send(json!({ "type": "pair_resolved", "id": req.id, "allowed": req.allow }));
    let _ = st.hub.send(json!({ "type": "devices_changed" }));
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
struct RevokeDeviceReq {
    id: String,
}

/// 鉴权接口：吊销指定已配对设备
async fn revoke_device(
    State(st): State<Arc<AppState>>,
    Json(req): Json<RevokeDeviceReq>,
) -> Json<Value> {
    {
        let mut guard = st.devices.lock().unwrap();
        guard.retain(|d| d.id != req.id);
        auth_save(&st.token, &guard);
    }
    let _ = st.hub.send(json!({ "type": "devices_changed" }));
    Json(json!({ "ok": true }))
}
async fn health() -> Json<Value> {
    Json(json!({"ok": true, "name": "pi-desk-host"}))
}

async fn list_backends_handler() -> Json<Value> {
    let list = tokio::task::spawn_blocking(acp::list_backends)
        .await
        .unwrap_or_default();
    Json(json!({ "backends": list }))
}

async fn list_sessions(State(st): State<Arc<AppState>>) -> Json<Value> {
    let t0 = std::time::Instant::now();
    let list = tokio::task::spawn_blocking(|| {
        let mut all = sessions::scan_sessions();
        all.extend(acp::scan_acp_sessions());
        all.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));
        all
    })
    .await
    .unwrap_or_default();
    log(format!("扫描会话 {} 条，用时 {:?}", list.len(), t0.elapsed()));
    let running = st.running.lock().map(|r| r.clone()).unwrap_or_default();
    let side = st.side.lock().map(|r| r.clone()).unwrap_or_default();
    let mut arr: Vec<Value> = list
        .into_iter()
        .map(|s| serde_json::to_value(s).unwrap_or(Value::Null))
        .collect();
    for v in arr.iter_mut() {
        if let Some(o) = v.as_object_mut() {
            let f = o.get("file").and_then(|x| x.as_str()).unwrap_or("").to_string();
            o.insert("running".into(), json!(running.contains(&f.to_lowercase())));
            // 旧版侧聊会注入「[主对话上下文...]」前缀，标题以该前缀开头即判为侧聊，从主列表剔除
            let by_title = o
                .get("title")
                .and_then(|x| x.as_str())
                .map(|t| {
                    t.trim_start()
                        .starts_with("[\u{4e3b}\u{5bf9}\u{8bdd}\u{4e0a}\u{4e0b}\u{6587}")
                })
                .unwrap_or(false);
            o.insert(
                "side".into(),
                json!(side.contains(&f.to_lowercase()) || by_title),
            );
        }
    }
    Json(json!({ "sessions": arr }))
}

#[derive(Deserialize)]
struct SideQuery {
    #[serde(default)]
    parent: String,
}

/// 历史侧聊列表（对齐 T3 的 side chats 卡片）
async fn list_sidechats(State(st): State<Arc<AppState>>, Query(q): Query<SideQuery>) -> Response {
    let key = q.parent.to_lowercase();
    // 记录里的文件可能已被删（手动清理、purge、会话被删），返回前先剔除，顺手清盘
    let stale: Vec<String> = {
        let map = st.sidechats.lock().unwrap();
        map.get(&key)
            .map(|arr| {
                arr.iter()
                    // pi 新建会话是「懒落盘」的：文件要等第一条消息才写出，
                    // 所以只清理 10 分钟前就已经不存在的记录，避免把刚建的侧聊误删
                    .filter(|r| {
                        let stale = r
                            .get("file")
                            .and_then(|x| x.as_str())
                            .map(|f| !std::path::Path::new(f).exists())
                            .unwrap_or(true);
                        if !stale {
                            return false;
                        }
                        let now = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);
                        let last = r.get("lastAt").and_then(|v| v.as_u64()).unwrap_or(0);
                        now.saturating_sub(last) > 10 * 60 * 1000
                    })
                    .filter_map(|r| r.get("file").and_then(|x| x.as_str()).map(|f| f.to_string()))
                    .collect()
            })
            .unwrap_or_default()
    };
    if !stale.is_empty() {
        let mut set = st.side.lock().unwrap();
        let mut map = st.sidechats.lock().unwrap();
        for f in &stale {
            set.remove(&f.to_lowercase());
        }
        if let Some(arr) = map.get_mut(&key) {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            arr.retain(|r| {
                let exists = r
                    .get("file")
                    .and_then(|x| x.as_str())
                    .map(|f| std::path::Path::new(f).exists())
                    .unwrap_or(false);
                let last = r.get("lastAt").and_then(|v| v.as_u64()).unwrap_or(0);
                exists || now.saturating_sub(last) <= 10 * 60 * 1000
            });
        }
        map.retain(|_, v| !v.is_empty());
        side_save(&set, &map);
    }
    let map = st.sidechats.lock().unwrap();
    let mut arr = map.get(&key).cloned().unwrap_or_default();
    arr.sort_by(|a, b| {
        let x = a.get("lastAt").and_then(|v| v.as_u64()).unwrap_or(0);
        let y = b.get("lastAt").and_then(|v| v.as_u64()).unwrap_or(0);
        y.cmp(&x)
    });
    Json(json!({ "chats": arr })).into_response()
}

#[derive(Deserialize)]
struct SideRegReq {
    parent: String,
    file: String,
    #[serde(default)]
    title: Option<String>,
}

/// 登记一个已存在的侧聊（用于把浏览器里旧血缘表里的侧聊补进记录）
async fn register_sidechat(
    State(st): State<Arc<AppState>>,
    Json(req): Json<SideRegReq>,
) -> Response {
    if req.parent.is_empty() || req.file.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "参数缺失"}))).into_response();
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let last = std::fs::metadata(&req.file)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(now);
    let key = req.parent.to_lowercase();
    let mut set = st.side.lock().unwrap();
    let mut map = st.sidechats.lock().unwrap();
    set.insert(req.file.to_lowercase());
    let arr = map.entry(key).or_insert_with(Vec::new);
    if let Some(existing) = arr
        .iter_mut()
        .find(|r| r.get("file").and_then(|x| x.as_str()) == Some(req.file.as_str()))
    {
        if let Some(o) = existing.as_object_mut() {
            if let Some(t) = req.title.clone() {
                o.insert("title".into(), json!(t));
            }
            o.insert("lastAt".into(), json!(last));
        }
    } else {
        arr.push(json!({
            "file": req.file,
            "title": req.title.unwrap_or_else(|| "Side chat".to_string()),
            "createdAt": now,
            "lastAt": last,
            "status": "idle",
        }));
    }
    side_save(&set, &map);
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
struct SideDelReq {
    file: String,
    #[serde(default)]
    purge: bool,
}

/// 删除侧聊：从记录和纯集合里摘掉；purge=true 连磁盘文件一起删
async fn delete_sidechat(State(st): State<Arc<AppState>>, Json(req): Json<SideDelReq>) -> Response {
    let low = req.file.to_lowercase();
    {
        let mut set = st.side.lock().unwrap();
        let mut map = st.sidechats.lock().unwrap();
        set.remove(&low);
        for arr in map.values_mut() {
            arr.retain(|r| {
                r.get("file")
                    .and_then(|x| x.as_str())
                    .map(|f| f.to_lowercase() != low)
                    .unwrap_or(true)
            });
        }
        map.retain(|_, v| !v.is_empty());
        side_save(&set, &map);
    }
    if req.purge {
        let _ = std::fs::remove_file(&req.file);
        let _ = std::fs::remove_file(format!("{}.acp.json", req.file));
    }
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
struct OpenReq {
    file: String,
    #[serde(default)]
    before: Option<usize>,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(rename = "ifMtime", default)]
    if_mtime: Option<u64>,
    #[serde(rename = "ifSize", default)]
    if_size: Option<u64>,
}

async fn session_stats(Path(id): Path<String>) -> Response {
    let list = tokio::task::spawn_blocking(sessions::scan_sessions)
        .await
        .unwrap_or_default();
    let Some(s) = list.into_iter().find(|s| s.id == id) else {
        return (StatusCode::NOT_FOUND, Json(json!({"error":"会话不存在"}))).into_response();
    };
    let file = s.file.clone();
    let stats = tokio::task::spawn_blocking(move || sessions::full_stats(&file))
        .await
        .ok()
        .flatten();
    Json(json!({ "session": s, "stats": stats })).into_response()
}

fn msg_text_of(m: &Value) -> String {
    match m.get("content") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(|it| {
                if it.get("type").and_then(|t| t.as_str()) == Some("text") {
                    it.get("text").and_then(|t| t.as_str())
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join(""),
        _ => String::new(),
    }
}

async fn open_session(State(st): State<Arc<AppState>>, Json(req): Json<OpenReq>) -> Response {
    let file = req.file.clone();
    let limit = req.limit.unwrap_or(80).clamp(1, 1000);

    if acp::is_acp_file(&file) {
        let fl = file.to_lowercase();
        let is_running = st.running.lock().map(|r| r.contains(&fl)).unwrap_or(false);
        let before = req.before;
        let res = tokio::task::spawn_blocking(move || acp::open_acp_session(&file, limit, before, is_running)).await;
        return match res {
            Ok(Ok(v)) => Json(v).into_response(),
            Ok(Err(e)) if e == "会话不存在" => (StatusCode::NOT_FOUND, Json(json!({"error": e}))).into_response(),
            Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({"error": e}))).into_response(),
            Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": e.to_string()}))).into_response(),
        };
    }

    // 懒加载：只读磁盘（单遍流式 + 增量字节索引 LRU 缓存），绝不拉起 pi 进程。
    let t0 = std::time::Instant::now();

    // 向上分页加载更早消息：直接按缓存的字节偏移精准 seek，大文件也能毫秒级翻页
    if let Some(before) = req.before {
        let f = file.clone();
        let page = tokio::task::spawn_blocking(move || sessions::open_page_cached(&f, before, limit)).await;
        return match page {
            Ok(Ok(p)) => Json(json!({
                "messages": p.messages,
                "start": p.start,
                "total": p.total,
                "hasMore": p.has_more,
            }))
            .into_response(),
            Ok(Err(e)) if e == "会话不存在" => {
                (StatusCode::NOT_FOUND, Json(json!({"error": e}))).into_response()
            }
            Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({"error": e}))).into_response(),
            Err(e) => {
                (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": e.to_string()})))
                    .into_response()
            }
        };
    }

    let fl = file.to_lowercase();
    let is_running = st.running.lock().map(|r| r.contains(&fl)).unwrap_or(false);
    let is_spawning = st.spawning.lock().map(|s| s.contains(&fl)).unwrap_or(false);
    let has_pending = st
        .pending_prompts
        .lock()
        .map(|pp| pp.get(&fl).map(|l| !l.is_empty()).unwrap_or(false))
        .unwrap_or(false);

    // 条件同步：前端已有温缓存且文件 mtime+size 未变时直接返回 unchanged（< 1ms，零数据重传）
    if let (Some(im), Some(isz)) = (req.if_mtime, req.if_size) {
        if !is_running && !is_spawning && !has_pending {
            let f = file.clone();
            let unchanged =
                tokio::task::spawn_blocking(move || sessions::check_unchanged(&f, im, isz))
                    .await
                    .unwrap_or(false);
            if unchanged {
                return Json(json!({
                    "unchanged": true,
                    "running": false,
                    "spawning": false,
                }))
                .into_response();
            }
        }
    }

    let opened = tokio::task::spawn_blocking({
        let f = file.clone();
        move || sessions::open_cached(&f, limit)
    })
    .await;

    let opened = match opened {
        Ok(Ok(v)) => v,
        Ok(Err(e)) if e == "会话不存在" => {
            return (StatusCode::NOT_FOUND, Json(json!({"error": e}))).into_response()
        }
        Ok(Err(e)) => return (StatusCode::BAD_REQUEST, Json(json!({"error": e}))).into_response(),
        Err(e) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": e.to_string()})))
                .into_response()
        }
    };

    eprintln!(
        "[pi-desk] 读取会话 {} 用时 {:?}（缓存/增量，未拉起 pi）",
        opened.session.id,
        t0.elapsed()
    );

    let mut messages = opened.messages;
    let mut total = opened.total as u64;
    if let Ok(pp) = st.pending_prompts.lock() {
        if let Some(list) = pp.get(&fl) {
            for (_, pm) in list {
                let pt = msg_text_of(pm);
                let pt = pt.trim();
                let dup = messages.iter().rev().take(6).any(|m| {
                    m.get("role").and_then(|r| r.as_str()) == Some("user")
                        && msg_text_of(m).trim() == pt
                });
                if !dup {
                    messages.push(pm.clone());
                    total += 1;
                }
            }
        }
    }

    Json(json!({
        "session": opened.session,
        "state": { "model": opened.model, "thinkingLevel": opened.thinking },
        "messages": messages,
        "start": opened.start,
        "total": total,
        "stats": opened.stats,
        "todos": opened.todos,
        "sessionFile": file,
        "mtimeMs": opened.mtime_ms,
        "size": opened.size,
        "running": is_running,
        "spawning": is_spawning,
    }))
    .into_response()
}

/// 空闲多久杀掉 pi 进程（秒）。重开要付扩展加载成本（15–25 秒扩展加载），所以给足 1 小时
const IDLE_KILL_SECS: u64 = 3600;
/// 同时保留的进程上限（含多槽位项目温备进程，超过按 LRU 淘汰）
const MAX_PROCS: usize = 12;
/// 单个团队审阅期最多同时预热的 Pi 温备进程数
const TEAM_WARM_MAX: usize = 4;

fn spawn_refill_standby(pool: Arc<pi::Pool>, cwd: String) {
    tokio::spawn(async move {
        pool.warm_standby(&cwd, MAX_PROCS).await;
    });
}

/// 根据团队中尚未创建会话的 Pi 成员数，在审阅窗口后台预热对应数量的多槽位温备进程
fn spawn_warm_standby_for_team(pool: Arc<pi::Pool>, cwd: String, pending_pi_members: usize) {
    let desired = pending_pi_members.min(TEAM_WARM_MAX);
    if desired == 0 || cwd.trim().is_empty() {
        return;
    }
    tokio::spawn(async move {
        let already = pool.standby_count(&cwd).await;
        if already < desired {
            log(format!(
                "团队审阅期预热 Pi 温备池：{}（已有 {}，目标 {}）",
                cwd, already, desired
            ));
        }
        pool.warm_standby_n(&cwd, desired, MAX_PROCS).await;
    });
}

fn busy_files(st: &Arc<AppState>) -> Vec<String> {
    st.running
        .lock()
        .map(|r| r.iter().cloned().collect())
        .unwrap_or_default()
}

const MAX_DELEGATION_DEPTH: u8 = 3;

#[derive(Deserialize)]
struct CwdReq {
    #[serde(default)]
    cwd: String,
    /// 可选后端标识："pi"（默认）或 "acp:agy" / "acp:opencode" 等
    #[serde(default)]
    backend: Option<String>,
    #[serde(default)]
    refresh: bool,
    /// 侧聊用：给独立进程池键，避免 new_session 打断主会话正在跑的一轮
    #[serde(default)]
    isolate: Option<String>,
    /// 跨会话联动用：记录父会话路径（传给 pi RPC new_session.parentSession）
    #[serde(default, alias = "parentSession")]
    parent_session: Option<String>,
    /// 跨会话委派深度守卫（防循环调用）
    #[serde(default)]
    depth: Option<u8>,
}

async fn new_session(State(st): State<Arc<AppState>>, Json(req): Json<CwdReq>) -> Response {
    if req.depth.unwrap_or(0) > MAX_DELEGATION_DEPTH {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": format!("跨会话委派深度超过上限（最多 {} 层），已阻止以防循环调用", MAX_DELEGATION_DEPTH)})),
        )
            .into_response();
    }
    if let Some(b) = req.backend.as_deref().filter(|s| s.starts_with("acp:")) {
        return match st
            .acp
            .create_session(b, &req.cwd, req.parent_session.clone())
            .await
        {
            Ok(state) => Json(json!({ "state": state })).into_response(),
            Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
        };
    }
    // 优先领养同项目的温备进程；建完新会话后立刻升格为 sess:<sessionFile>，
    // 紧接着发第一句话时直接命中，彻底消灭「/new 起一个 + /prompt 再起一个」双重冷启动。
    let seq = st.pending_seq.fetch_add(1, Ordering::Relaxed);
    let tmp_key = match req.isolate.as_ref() {
        Some(s) => format!("side:{}:{}", s.to_lowercase(), seq),
        None => format!("new:{}", seq),
    };
    let (proc, adopted) = match st.pool.get_or_adopt(&req.cwd, &tmp_key).await {
        Ok(r) => r,
        Err(e) => return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    };
    if adopted {
        log(format!("领养温备 pi 进程用于新建会话：{}", req.cwd));
    }
    let mut new_cmd = json!({"type":"new_session"});
    if let Some(parent) = req.parent_session.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        new_cmd["parentSession"] = Value::String(parent.to_string());
    }
    if let Err(e) = proc.request(new_cmd, 60_000).await {
        st.pool.promote(&tmp_key, &pi::standby_key(&req.cwd), None).await;
        return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response();
    }
    *proc.session_file.lock().await = None;
    let state = match proc.request(json!({"type":"get_state"}), 30_000).await {
        Ok(v) => v.get("data").cloned().unwrap_or(Value::Null),
        Err(e) => {
            st.pool.promote(&tmp_key, &pi::standby_key(&req.cwd), None).await;
            return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response();
        }
    };
    if let Some(f) = state.get("sessionFile").and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
        st.pool
            .promote(&tmp_key, &sess_key(f), Some(f.to_string()))
            .await;
        spawn_refill_standby(st.pool.clone(), req.cwd.clone());
    } else {
        st.pool.promote(&tmp_key, &pi::standby_key(&req.cwd), None).await;
    }
    if let Some(parent) = req.isolate.as_ref() {
        if let Some(f) = state.get("sessionFile").and_then(|x| x.as_str()) {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let title = state
                .get("sessionName")
                .and_then(|x| x.as_str())
                .filter(|x| !x.is_empty())
                .unwrap_or("Side chat")
                .to_string();
            let key = parent.to_lowercase();
            let mut set = st.side.lock().unwrap();
            let mut map = st.sidechats.lock().unwrap();
            set.insert(f.to_lowercase());
            let arr = map.entry(key).or_insert_with(Vec::new);
            arr.retain(|r| r.get("file").and_then(|x| x.as_str()) != Some(f));
            arr.push(json!({
                "file": f,
                "title": title,
                "createdAt": now,
                "lastAt": now,
                "status": "idle",
            }));
            side_save(&set, &map);
        }
    }
    Json(json!({ "state": state })).into_response()
}

#[derive(Deserialize)]
struct PromptReq {
    cwd: String,
    text: String,
    #[serde(default)]
    images: Vec<Value>,
    /// 指定会话文件（侧聊/后台会话直接定向）；缺省按当前激活会话
    #[serde(default)]
    file: Option<String>,
    /// 指定本会话使用的模型
    #[serde(default)]
    model: Option<Value>,
    /// "prompt"（默认）/ "steer"（运行中引导）/ "follow_up"（本轮之后）
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    thinking: Option<String>,
    /// 跨会话委派深度守卫（防循环调用）
    #[serde(default)]
    depth: Option<u8>,
}

fn clear_spawning(st: &AppState, fl: &str) {
    if let Ok(mut s) = st.spawning.lock() {
        s.remove(fl);
    }
}

fn remove_pending_id(st: &AppState, fl: &str, pid: u64) {
    if let Ok(mut pp) = st.pending_prompts.lock() {
        if let Some(list) = pp.get_mut(fl) {
            list.retain(|(id, _)| *id != pid);
            if list.is_empty() {
                pp.remove(fl);
            }
        }
    }
}

async fn prompt(State(st): State<Arc<AppState>>, Json(req): Json<PromptReq>) -> Response {
    if req.depth.unwrap_or(0) > MAX_DELEGATION_DEPTH {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": format!("跨会话委派深度超过上限（最多 {} 层），已阻止以防循环调用", MAX_DELEGATION_DEPTH)})),
        )
            .into_response();
    }
    // 每个会话一个独立进程：并行对话互不打断
    // 显式指定 file 时优先（侧聊、后台会话）；否则跟随当前激活会话
    let sess_file = match req.file.clone() {
        Some(f) => Some(f),
        None => st
            .active
            .lock()
            .ok()
            .and_then(|mp| mp.get(&norm_cwd(&req.cwd)).cloned()),
    };
    if let Some(f) = sess_file.as_ref().filter(|s| acp::is_acp_file(s)) {
        let fl = f.to_lowercase();
        if let Ok(mut mp) = st.active.lock() {
            mp.insert(norm_cwd(&req.cwd), f.clone());
        }
        if let Ok(mut r) = st.running.lock() {
            r.insert(fl.clone());
        }
        let st_bg = st.clone();
        let file_bg = f.clone();
        let cwd_bg = req.cwd.clone();
        let text_bg = req.text.clone();
        let images_bg = req.images.clone();
        let model_id = req
            .model
            .as_ref()
            .and_then(|m| m.get("model"))
            .and_then(|x| x.as_str())
            .map(|s| s.to_string());
        tokio::spawn(async move {
            let res = st_bg
                .acp
                .run_prompt(file_bg.clone(), cwd_bg.clone(), text_bg, images_bg, model_id)
                .await;
            if let Err(e) = res {
                eprintln!("[acp] prompt 失败: {e}");
            }
            if !st_bg.acp.has_in_flight(&file_bg, &cwd_bg).await {
                if let Ok(mut r) = st_bg.running.lock() {
                    r.retain(|x| x.to_lowercase() != fl);
                }
            }
        });
        return Json(json!({"ok": true, "disposition": "started"})).into_response();
    }
    let trimmed_text = req.text.trim();
    if req.images.is_empty() && trimmed_text.eq_ignore_ascii_case("/reload") {
        let sk = sess_file.as_deref().map(sess_key);
        let killed = st.pool.reload_for(&req.cwd, sk.as_deref()).await;
        if let Some(path) = models_cache_path() {
            let _ = std::fs::remove_file(&path);
        }
        if let Some(f) = &sess_file {
            mark_idle(&st, f, &req.cwd);
        }
        spawn_refill_standby(st.pool.clone(), req.cwd.clone());
        return Json(json!({
            "ok": true,
            "disposition": "handled",
            "message": format!("已重载 Pi 进程（重置 {} 个实例，正在后台重新加载扩展与技能）", killed.max(1)),
        }))
        .into_response();
    }
    let fl_opt = sess_file.as_ref().map(|f| f.to_lowercase());
    let pending_id = st.pending_seq.fetch_add(1, Ordering::Relaxed);
    if let (Some(f), Some(fl)) = (&sess_file, &fl_opt) {
        if let Ok(mut mp) = st.active.lock() {
            mp.insert(norm_cwd(&req.cwd), f.clone());
        }
        // 进程冷启动要十几秒才发 agent_start，这里先点亮，避免列表看起来没动静
        if let Ok(mut r) = st.running.lock() {
            r.insert(fl.clone());
        }
        let mut content_blocks = Vec::new();
        if !req.text.trim().is_empty() || req.images.is_empty() {
            content_blocks.push(json!({"type": "text", "text": req.text}));
        }
        for img in &req.images {
            content_blocks.push(img.clone());
        }
        let pending_msg = json!({
            "role": "user",
            "content": content_blocks,
            "_local": true,
            "_steer": req.mode.as_deref() == Some("steer"),
        });
        if let Ok(mut pp) = st.pending_prompts.lock() {
            pp.entry(fl.clone()).or_default().push((pending_id, pending_msg));
        }
    }
    let key = match &sess_file {
        Some(f) => sess_key(f),
        None => String::new(),
    };
    if let Some(fl) = &fl_opt {
        if st.pool.peek(&key).await.is_none() && st.pool.peek_standby(&req.cwd).await.is_none() {
            if let Ok(mut s) = st.spawning.lock() {
                s.insert(fl.clone());
            }
        }
    }
    let (proc, adopted) = match st.pool.get_or_adopt(&req.cwd, &key).await {
        Ok(r) => r,
        Err(e) => {
            if let (Some(f), Some(fl)) = (&sess_file, &fl_opt) {
                clear_spawning(&st, fl);
                remove_pending_id(&st, fl, pending_id);
                mark_idle(&st, f, &req.cwd);
            }
            return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response();
        }
    };
    if adopted {
        log(format!("领养温备 pi 进程：{} -> {}", req.cwd, key));
        spawn_refill_standby(st.pool.clone(), req.cwd.clone());
    }
    eprintln!(
        "[prompt] cwd={} key={} file={:?} mode={:?} adopted={}",
        req.cwd, key, sess_file, req.mode, adopted
    );
    // 保证该进程已加载目标会话（大小写不敏感比对，避免 Windows 盘符大小写触发重复 switch_session）
    if let Some(f) = &sess_file {
        let need = {
            let cur = proc.session_file.lock().await;
            cur.as_deref().map(|x| x.to_lowercase()) != Some(f.to_lowercase())
        };
        if need {
            let cmd = json!({"type":"switch_session","sessionPath": f});
            if let Err(e) = proc.request(cmd, 120_000).await {
                if let Some(fl) = &fl_opt {
                    clear_spawning(&st, fl);
                    remove_pending_id(&st, fl, pending_id);
                }
                mark_idle(&st, f, &req.cwd);
                return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response();
            }
            *proc.session_file.lock().await = Some(f.clone());
        }
    }
    if let Some(fl) = &fl_opt {
        clear_spawning(&st, fl);
    }
    proc.touch().await;
    // prompt 是异步的：立即返回，流式结果走 WS
    if let Some(mv) = &req.model {
        let provider = mv.get("provider").and_then(|x| x.as_str()).unwrap_or("");
        let model = mv.get("model").and_then(|x| x.as_str()).unwrap_or("");
        if !provider.is_empty() && !model.is_empty() {
            let cmd = json!({"type":"set_model","provider": provider, "modelId": model});
            if let Err(e) = proc.request(cmd, 90_000).await {
                eprintln!("[pi-desk] set_model 失败: {e}");
            }
        }
    }
    // 会话自己的思考档也要还原（否则用 pi 全局默认）
    if let Some(t) = &req.thinking {
        if !t.is_empty() {
            let cmd = json!({"type":"set_thinking_level","level": t});
            if let Err(e) = proc.request(cmd, 90_000).await {
                eprintln!("[pi-desk] set_thinking_level 失败: {e}");
            }
        }
    }
    let kind = req.mode.as_deref().unwrap_or("prompt");
    let mut type_name = match kind {
        "steer" => "steer",
        "follow_up" => "follow_up",
        _ => "prompt",
    };
    if type_name != "prompt" {
        let streaming = match proc.request(json!({"type":"get_state"}), 10_000).await {
            Ok(v) => v
                .get("data")
                .and_then(|d| d.get("isStreaming"))
                .and_then(|x| x.as_bool())
                .unwrap_or(false),
            Err(_) => false,
        };
        if !streaming {
            eprintln!("[prompt] 会话未在运行，{type_name} 改为 prompt");
            type_name = "prompt";
        }
    }
    let mut cmd = json!({"type": type_name, "message": req.text});
    if !req.images.is_empty() {
        cmd["images"] = Value::Array(req.images);
    }
    // 用 request 取回 pi 的处置结果（disposition: handled/queued/started），
    // 扩展命令（/acp 等）返回 handled，前端据此提示；超时不影响已发出的 prompt
    let mut disposition = Value::Null;
    match proc.request(cmd, 10_000).await {
        Ok(v) => {
            let d = v.get("data").cloned().unwrap_or(Value::Null);
            let disp = d.get("disposition").and_then(|x| x.as_str()).unwrap_or("-");
            eprintln!("[prompt] disposition={disp}");
            disposition = json!(disp);
            if disp == "handled" {
                if let Some(f) = &sess_file {
                    mark_idle(&st, f, &req.cwd);
                }
            }
        }
        Err(e) => eprintln!("[prompt] response 未取到: {e}"),
    };
    Json(json!({"ok": true, "disposition": disposition})).into_response()
}

/// 取「会话级」执行进程（peek，不存在就返回 None，绝不 spawn）
/// 会话进程键：路径统一小写，避免同一会话因盘符大小写差异起两个 pi 进程
fn mark_idle(st: &AppState, file: &str, cwd: &str) {
    let fl = file.to_lowercase();
    if let Ok(mut r) = st.running.lock() {
        r.retain(|x| x.to_lowercase() != fl);
    }
    clear_spawning(st, &fl);
    if let Ok(mut pp) = st.pending_prompts.lock() {
        pp.remove(&fl);
    }
    let _ = st.hub.send(json!({
        "type": "agent_end",
        "file": file,
        "cwd": cwd,
        "synthetic": true,
    }));
}

fn sess_key(f: &str) -> String {
    format!("sess:{}", f.to_lowercase())
}

async fn sess_proc(st: &AppState, file: Option<&str>) -> Option<std::sync::Arc<pi::PiProc>> {
    let f = file?;
    st.pool.peek(&sess_key(f)).await
}

#[derive(Deserialize)]
struct AbortReq {
    cwd: String,
    #[serde(default)]
    file: Option<String>,
}

async fn ensure_proc_session(proc: &pi::PiProc, file: Option<&str>) -> Result<(), String> {
    let Some(f) = file.filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    let need = {
        let cur = proc.session_file.lock().await;
        cur.as_deref().map(|x| x.to_lowercase()) != Some(f.to_lowercase())
    };
    if need {
        proc.request(json!({"type":"switch_session","sessionPath": f}), 120_000)
            .await?;
        *proc.session_file.lock().await = Some(f.to_string());
    }
    Ok(())
}

async fn abort(State(st): State<Arc<AppState>>, Json(req): Json<AbortReq>) -> Response {
    if let Some(f) = req.file.as_deref().filter(|s| acp::is_acp_file(s)) {
        let _ = st.acp.cancel(f, &req.cwd).await;
        mark_idle(&st, f, &req.cwd);
        return Json(json!({"ok": true})).into_response();
    }
    // 停止操作绝不反向冷启动 pi 进程：如果会话进程已经退出，直接清理运行态即可
    if let Some(proc) = sess_proc(&st, req.file.as_deref()).await {
        let _ = proc.request(json!({"type":"abort"}), 10_000).await;
        let _ = proc.request(json!({"type":"clear_queue"}), 5_000).await;
    }
    if let Some(f) = &req.file {
        mark_idle(&st, f, &req.cwd);
    }
    Json(json!({"ok": true})).into_response()
}

/// 仅清空 pi 的待处理引导/后续消息队列，不中断当前正在跑的轮次（用于「移回输入框」撤回编辑）
async fn clear_queue_handler(State(st): State<Arc<AppState>>, Json(req): Json<AbortReq>) -> Response {
    if let Some(proc) = sess_proc(&st, req.file.as_deref()).await {
        match proc.request(json!({"type":"clear_queue"}), 10_000).await {
            Ok(_) => return Json(json!({"ok": true})).into_response(),
            Err(e) => return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
        }
    }
    Json(json!({"ok": true})).into_response()
}

#[derive(Deserialize)]
struct ModelReq {
    cwd: String,
    #[serde(default)]
    file: Option<String>,
    provider: String,
    model: String,
}

#[derive(Deserialize)]
struct ModeReq {
    cwd: String,
    file: String,
    mode: String,
}

async fn set_mode(State(st): State<Arc<AppState>>, Json(req): Json<ModeReq>) -> Response {
    if !acp::is_acp_file(&req.file) {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "仅 ACP 会话支持权限模式切换"}))).into_response();
    }
    match st.acp.set_mode(&req.file, &req.cwd, &req.mode).await {
        Ok(_) => Json(json!({"ok": true, "mode": req.mode})).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    }
}

async fn set_model(State(st): State<Arc<AppState>>, Json(req): Json<ModelReq>) -> Response {
    if let Some(f) = req.file.as_deref().filter(|s| acp::is_acp_file(s)) {
        return match st.acp.set_model(f, &req.cwd, &req.model).await {
            Ok(_) => Json(json!({"ok": true})).into_response(),
            Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
        };
    }
    let k = req
        .file
        .as_deref()
        .map(|f| sess_key(f))
        .unwrap_or_default();
    let (proc, adopted) = match st.pool.get_or_adopt(&req.cwd, &k).await {
        Ok(r) => r,
        Err(e) => return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    };
    if adopted {
        spawn_refill_standby(st.pool.clone(), req.cwd.clone());
    }
    if let Err(e) = ensure_proc_session(&proc, req.file.as_deref()).await {
        return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response();
    }
    let cmd = json!({"type":"set_model","provider": req.provider, "modelId": req.model});
    match proc.request(cmd, 90_000).await {
        Ok(v) => Json(json!({"ok": true, "data": v.get("data")})).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    }
}

#[derive(Deserialize)]
struct ThinkingReq {
    cwd: String,
    #[serde(default)]
    file: Option<String>,
    level: String,
}

async fn set_thinking(State(st): State<Arc<AppState>>, Json(req): Json<ThinkingReq>) -> Response {
    let k = req
        .file
        .as_deref()
        .map(|f| sess_key(f))
        .unwrap_or_default();
    let (proc, adopted) = match st.pool.get_or_adopt(&req.cwd, &k).await {
        Ok(r) => r,
        Err(e) => return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    };
    if adopted {
        spawn_refill_standby(st.pool.clone(), req.cwd.clone());
    }
    if let Err(e) = ensure_proc_session(&proc, req.file.as_deref()).await {
        return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response();
    }
    let cmd = json!({"type":"set_thinking_level","level": req.level});
    match proc.request(cmd, 90_000).await {
        Ok(v) => Json(json!({"ok": true, "data": v.get("data")})).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    }
}

#[derive(Deserialize)]
struct SlashReq {
    cwd: String,
    #[serde(default)]
    file: Option<String>,
    command: String,
}

/// 斜杠命令：精准路由到当前会话进程（sess:<file>），避免打错进程
async fn slash(State(st): State<Arc<AppState>>, Json(req): Json<SlashReq>) -> Response {
    let name = req.command.trim_start_matches('/').trim().to_lowercase();
    if name == "abort" || name == "stop" {
        if let Some(proc) = sess_proc(&st, req.file.as_deref()).await {
            let _ = proc.request(json!({"type":"abort"}), 10_000).await;
            let _ = proc.request(json!({"type":"clear_queue"}), 5_000).await;
        }
        if let Some(f) = &req.file {
            mark_idle(&st, f, &req.cwd);
        }
        return Json(json!({"ok": true})).into_response();
    }
    if name == "reload" {
        let sk = req.file.as_deref().filter(|s| !s.is_empty()).map(sess_key);
        let killed = st.pool.reload_for(&req.cwd, sk.as_deref()).await;
        if let Some(path) = models_cache_path() {
            let _ = std::fs::remove_file(&path);
        }
        if let Some(f) = &req.file {
            mark_idle(&st, f, &req.cwd);
        }
        spawn_refill_standby(st.pool.clone(), req.cwd.clone());
        return Json(json!({ "ok": true, "reloaded": killed })).into_response();
    }
    let rpc = match name.as_str() {
        "compact" => json!({"type":"compact"}),
        "new" | "clear" => json!({"type":"new_session"}),
        other => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": format!("命令 /{other} 暂不支持在 pi-desk 中执行")})),
            )
                .into_response();
        }
    };
    let key = req
        .file
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(sess_key)
        .unwrap_or_default();
    let (cmd, adopted) = match st.pool.get_or_adopt(&req.cwd, &key).await {
        Ok(r) => r,
        Err(_) => return (StatusCode::BAD_GATEWAY, Json(json!({"error":"进程不可用"}))).into_response(),
    };
    if adopted {
        spawn_refill_standby(st.pool.clone(), req.cwd.clone());
    }
    if name == "compact" {
        if let Err(e) = ensure_proc_session(&cmd, req.file.as_deref()).await {
            return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response();
        }
    }
    match cmd.request(rpc, 120_000).await {
        Ok(v) => Json(v.get("data").cloned().unwrap_or(Value::Null)).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    }
}

async fn commands(State(st): State<Arc<AppState>>, Query(q): Query<CwdReq>) -> Response {
    if let Some(b) = q.backend.as_deref().filter(|s| s.starts_with("acp:")) {
        let list = st.acp.list_commands(b, &q.cwd).await;
        return Json(json!({ "commands": list })).into_response();
    }
    let Ok(proc) = st.pool.get_any_for_cwd_or_spawn(&q.cwd).await else {
        return (StatusCode::BAD_GATEWAY, Json(json!({"error":"进程不可用"}))).into_response();
    };
    match proc.request(json!({"type":"get_commands"}), 90_000).await {
        Ok(v) => {
            let mut data = v.get("data").cloned().unwrap_or_else(|| json!({ "commands": [] }));
            let list_opt = if let Some(arr) = data.get_mut("commands").and_then(|x| x.as_array_mut()) {
                Some(arr)
            } else {
                data.as_array_mut()
            };
            if let Some(arr) = list_opt {
                let has_cmd = |target: &str| {
                    arr.iter().any(|c| {
                        c.get("name")
                            .and_then(|x| x.as_str())
                            .map(|s| s.trim_start_matches('/').eq_ignore_ascii_case(target))
                            .unwrap_or(false)
                    })
                };
                if !has_cmd("reload") {
                    arr.push(json!({
                        "name": "reload",
                        "description": "重新加载扩展、技能、提示词与模型配置",
                        "source": "builtin",
                    }));
                }
            }
            Json(data).into_response()
        }
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    }
}

// 模型列表：优先用已经活着的 pi 进程（含扩展注册的模型）；没有就读磁盘，绝不为此拉起 pi
async fn models(State(st): State<Arc<AppState>>, Query(q): Query<CwdReq>) -> Response {
    if let Some(b) = q.backend.as_deref().filter(|s| s.starts_with("acp:")) {
        let list = st.acp.list_models(b, &q.cwd, q.refresh).await;
        return Json(json!({"models": list})).into_response();
    }
    let _ = &q.cwd;
    for (_k, p) in st.pool.all_pairs().await {
        if let Ok(v) = p.request(json!({"type":"get_available_models"}), 20_000).await {
            if let Some(d) = v.get("data").cloned() {
                if let Some(path) = models_cache_path() {
                    let _ = std::fs::write(&path, d.to_string());
                }
                return Json(d).into_response();
            }
        }
    }
    if let Some(path) = models_cache_path() {
        if let Ok(t) = std::fs::read_to_string(&path) {
            if let Ok(v) = serde_json::from_str::<Value>(&t) {
                return Json(v).into_response();
            }
        }
    }
    Json(json!({"models": disk_models()})).into_response()
}

fn models_cache_path() -> Option<std::path::PathBuf> {
    let home = std::env::var("USERPROFILE").ok()?;
    let dir = std::path::Path::new(&home).join(".pi-desk");
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join("models.json"))
}

// 从 pi 自己的配置拼出模型列表（扩展注册的模型只有 pi 起来后才有，这里拿不到）
fn disk_models() -> Vec<Value> {
    let mut out = Vec::new();
    let home = match std::env::var("USERPROFILE") {
        Ok(h) => h,
        Err(_) => return out,
    };
    let agent = std::path::Path::new(&home).join(".pi").join("agent");
    let read = |name: &str| -> Option<Value> {
        let t = std::fs::read_to_string(agent.join(name)).ok()?;
        serde_json::from_str::<Value>(&t).ok()
    };
    if let Some(Value::Object(store)) = read("models-store.json") {
        for (prov, v) in store {
            if let Some(list) = v.get("models").and_then(|x| x.as_array()) {
                for m in list {
                    let mut m = m.clone();
                    m["provider"] = Value::String(prov.clone());
                    out.push(m);
                }
            }
        }
    }
    if let Some(cfg) = read("models.json") {
        if let Some(Value::Object(provs)) = cfg.get("providers") {
            for (prov, v) in provs {
                if let Some(list) = v.get("models").and_then(|x| x.as_array()) {
                    for m in list {
                        let mut m = m.clone();
                        m["provider"] = Value::String(prov.clone());
                        out.push(m);
                    }
                }
            }
        }
    }
    out
}

#[derive(Deserialize)]
struct UiReq {
    cwd: String,
    #[serde(default)]
    file: Option<String>,
    payload: Value,
}

async fn ui_response(State(st): State<Arc<AppState>>, Json(req): Json<UiReq>) -> Response {
    let req_id = req
        .payload
        .get("id")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let mark_resolved = |st: &Arc<AppState>| {
        if !req_id.is_empty() {
            if let Ok(mut list) = st.pending_ui_reqs.lock() {
                list.retain(|x| x.get("id").and_then(|v| v.as_str()) != Some(req_id.as_str()));
            }
            let _ = st.hub.send(json!({
                "type": "extension_ui_resolved",
                "id": req_id,
                "file": req.file,
            }));
        }
    };
    if let Some(f) = req.file.as_deref().filter(|s| acp::is_acp_file(s)) {
        return match st.acp.respond_permission(f, &req.cwd, &req.payload).await {
            Ok(_) => {
                mark_resolved(&st);
                Json(json!({"ok": true})).into_response()
            }
            Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
        };
    }
    // 对话框来自「会话进程」（sess:{file}），必须先按会话路由，否则回答会送到错误的进程
    let proc = match sess_proc(&st, req.file.as_deref()).await {
        Some(p) => p,
        None => {
            // 有 file 时按会话键拉起进程，保证「先设模型后发消息」落到同一个进程
            let k = req
                .file
                .as_deref()
                .map(|f| sess_key(&f))
                .unwrap_or_default();
            match st.pool.get_or_spawn(&req.cwd, &k).await {
                Ok(p) => p,
                Err(e) => {
                    return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response()
                }
            }
        }
    };
    match proc.send(&req.payload).await {
        Ok(_) => {
            mark_resolved(&st);
            Json(json!({"ok": true})).into_response()
        }
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    }
}

/// 返回当前所有待人工处理的事项（挂起的扩展审批对话框 + 待审批配对请求），供桌面端刷新或移动端冷启时恢复
async fn get_attention(State(st): State<Arc<AppState>>) -> impl IntoResponse {
    let ui_reqs = st
        .pending_ui_reqs
        .lock()
        .map(|l| l.clone())
        .unwrap_or_default();
    let now = now_ms();
    let pair_reqs: Vec<Value> = st
        .pair_reqs
        .lock()
        .map(|m| {
            m.values()
                .filter(|r| r.status == "pending" && now.saturating_sub(r.created_at) < 180_000)
                .map(|r| {
                    json!({
                        "id": r.id,
                        "name": r.name,
                        "ip": r.ip,
                        "createdAt": r.created_at,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Json(json!({
        "uiReqs": ui_reqs,
        "pairReqs": pair_reqs,
    }))
}

#[derive(Deserialize)]
struct MsgsReq {
    cwd: String,
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Deserialize)]
struct MediaQuery {
    path: String,
    #[serde(default)]
    cwd: Option<String>,
}

fn resolve_local_path(raw_path: &str, cwd: Option<&str>) -> std::path::PathBuf {
    let mut raw = raw_path.trim().to_string();
    if let Some((head, _)) = raw.split_once('?') {
        raw = head.to_string();
    }
    if let Some((head, _)) = raw.split_once('#') {
        raw = head.to_string();
    }
    if let Some(rest) = raw.strip_prefix("file://localhost/") {
        raw = rest.to_string();
    } else if let Some(rest) = raw.strip_prefix("file:///") {
        raw = rest.to_string();
    } else if let Some(rest) = raw.strip_prefix("file://") {
        raw = rest.to_string();
    }
    if raw.len() >= 3 && raw.starts_with('/') && raw.as_bytes()[2] == b':' {
        raw = raw[1..].to_string();
    }
    if raw == "~" || raw.starts_with("~/") || raw.starts_with("~\\") {
        if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
            let suffix = raw.trim_start_matches('~').trim_start_matches(['/', '\\']);
            raw = std::path::PathBuf::from(home)
                .join(suffix)
                .to_string_lossy()
                .to_string();
        }
    }
    let mut p = std::path::PathBuf::from(&raw);
    if !p.is_absolute() {
        if let Some(c) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
            p = std::path::PathBuf::from(c).join(&p);
        }
    }
    p
}

/// 预览 PDF / HTML / SVG 等浏览器原生可渲染文档（供右侧 FileViewer iframe 使用）
async fn read_doc_preview(Query(q): Query<MediaQuery>) -> Response {
    let p = resolve_local_path(&q.path, q.cwd.as_deref());
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let mime = match ext.as_str() {
        "pdf" => "application/pdf",
        "html" | "htm" => "text/html; charset=utf-8",
        "svg" => "image/svg+xml",
        "txt" | "log" | "csv" | "md" => "text/plain; charset=utf-8",
        _ => return (StatusCode::FORBIDDEN, "不支持内联预览此文件类型").into_response(),
    };
    let meta = match tokio::fs::metadata(&p).await {
        Ok(m) if m.is_file() => m,
        _ => return (StatusCode::NOT_FOUND, "文件不存在").into_response(),
    };
    if meta.len() > 64 * 1024 * 1024 {
        return (StatusCode::PAYLOAD_TOO_LARGE, "文件超过 64MB 限制").into_response();
    }
    match tokio::fs::read(&p).await {
        Ok(bytes) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::CONTENT_DISPOSITION, "inline"),
                (header::CACHE_CONTROL, "private, max-age=30"),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "读取文件失败").into_response(),
    }
}

#[derive(Deserialize)]
struct OpenFileReq {
    path: String,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    reveal: bool,
}

/// 调用本机系统默认应用打开文件，或在资源管理器中定位文件
async fn open_local_file(Json(req): Json<OpenFileReq>) -> Response {
    let p = resolve_local_path(&req.path, req.cwd.as_deref());
    if !p.exists() {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "文件不存在" }))).into_response();
    }
    let path_str = p.to_string_lossy().to_string();
    let reveal = req.reveal;
    let res = tokio::task::spawn_blocking(move || -> Result<(), String> {
        #[cfg(windows)]
        {
            use std::ffi::{c_void, OsStr};
            use std::os::windows::ffi::OsStrExt;

            #[link(name = "ole32")]
            extern "system" {
                fn CoInitializeEx(pv_reserved: *mut c_void, dw_co_init: u32) -> i32;
                fn CoUninitialize();
            }

            #[link(name = "shell32")]
            extern "system" {
                fn ShellExecuteW(
                    hwnd: *mut c_void,
                    lp_operation: *const u16,
                    lp_file: *const u16,
                    lp_parameters: *const u16,
                    lp_directory: *const u16,
                    n_show_cmd: i32,
                ) -> isize;
            }

            fn wide(s: &str) -> Vec<u16> {
                OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
            }

            const COINIT_APARTMENTTHREADED: u32 = 0x2;
            const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
            const SW_SHOWNORMAL: i32 = 1;

            let win_path = path_str.replace('/', "\\");
            let hr_init = unsafe {
                CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
            };
            let need_uninit = hr_init >= 0;

            let rc = unsafe {
                if reveal {
                    let op = wide("open");
                    let exe = wide("explorer.exe");
                    let params = wide(&format!("/select,\"{win_path}\""));
                    ShellExecuteW(
                        std::ptr::null_mut(),
                        op.as_ptr(),
                        exe.as_ptr(),
                        params.as_ptr(),
                        std::ptr::null(),
                        SW_SHOWNORMAL,
                    )
                } else {
                    let file = wide(&win_path);
                    ShellExecuteW(
                        std::ptr::null_mut(),
                        std::ptr::null(),
                        file.as_ptr(),
                        std::ptr::null(),
                        std::ptr::null(),
                        SW_SHOWNORMAL,
                    )
                }
            };

            if need_uninit {
                unsafe { CoUninitialize() };
            }

            if rc > 32 {
                Ok(())
            } else {
                Err(format!("Windows 打开文件失败（错误码 {rc}）"))
            }
        }
        #[cfg(target_os = "macos")]
        {
            let mut c = std::process::Command::new("open");
            if reveal {
                c.arg("-R");
            }
            c.arg(&path_str);
            c.spawn().map(|_| ()).map_err(|e| format!("打开失败：{e}"))
        }
        #[cfg(all(not(windows), not(target_os = "macos")))]
        {
            let target = if reveal {
                std::path::Path::new(&path_str)
                    .parent()
                    .map(|d| d.to_string_lossy().to_string())
                    .unwrap_or(path_str)
            } else {
                path_str
            };
            std::process::Command::new("xdg-open")
                .arg(&target)
                .spawn()
                .map(|_| ())
                .map_err(|e| format!("打开失败：{e}"))
        }
    })
    .await;
    match res {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

/// 读取本机系统剪贴板中已复制的文件/文件夹路径列表（仅限本机回环请求）
/// 解决浏览器/WebView 沙箱下无法直接从 ClipboardEvent 获取本地文件绝对路径的问题
async fn read_clipboard_files(ConnectInfo(addr): ConnectInfo<SocketAddr>) -> Response {
    if !is_loopback(&addr) {
        return Json(json!({ "paths": [] })).into_response();
    }
    let res = tokio::task::spawn_blocking(move || -> Result<Vec<String>, String> {
        #[cfg(windows)]
        {
            use std::ffi::c_void;
            use std::ptr;
            use std::time::Duration;

            const CF_HDROP: u32 = 15;

            #[link(name = "user32")]
            extern "system" {
                fn IsClipboardFormatAvailable(format: u32) -> i32;
                fn OpenClipboard(hwnd_new_owner: *mut c_void) -> i32;
                fn GetClipboardData(u_format: u32) -> *mut c_void;
                fn CloseClipboard() -> i32;
            }

            #[link(name = "shell32")]
            extern "system" {
                fn DragQueryFileW(
                    h_drop: *mut c_void,
                    i_file: u32,
                    lpsz_file: *mut u16,
                    cch: u32,
                ) -> u32;
            }

            struct ClipboardGuard;
            impl Drop for ClipboardGuard {
                fn drop(&mut self) {
                    unsafe {
                        CloseClipboard();
                    }
                }
            }

            unsafe {
                if IsClipboardFormatAvailable(CF_HDROP) == 0 {
                    return Ok(Vec::new());
                }
                let mut opened = false;
                for _ in 0..4 {
                    if OpenClipboard(ptr::null_mut()) != 0 {
                        opened = true;
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                if !opened {
                    return Ok(Vec::new());
                }
                let _guard = ClipboardGuard;
                let hdrop = GetClipboardData(CF_HDROP);
                if hdrop.is_null() {
                    return Ok(Vec::new());
                }
                let count = DragQueryFileW(hdrop, 0xFFFF_FFFF, ptr::null_mut(), 0);
                let mut paths = Vec::with_capacity(count as usize);
                for i in 0..count {
                    let len = DragQueryFileW(hdrop, i, ptr::null_mut(), 0);
                    if len == 0 {
                        continue;
                    }
                    let mut buf = vec![0u16; (len as usize) + 1];
                    let copied = DragQueryFileW(hdrop, i, buf.as_mut_ptr(), len + 1);
                    if copied > 0 {
                        let p = String::from_utf16_lossy(&buf[..copied as usize]);
                        if !p.is_empty() {
                            paths.push(p);
                        }
                    }
                }
                Ok(paths)
            }
        }
        #[cfg(target_os = "macos")]
        {
            // macOS：通过 osascript 读取 Finder 复制的文件 POSIX 路径
            let script = r#"
                use framework "AppKit"
                set pb to current application's NSPasteboard's generalPasteboard()
                set classes to {current application's NSURL}
                set urls to pb's readObjectsForClasses:classes options:(missing value)
                if urls is missing value then return ""
                set out to {}
                repeat with u in urls
                    if (u's isFileURL()) as boolean then
                        set end of out to (u's |path|()) as text
                    end if
                end repeat
                set AppleScript's text item delimiters to linefeed
                return out as text
            "#;
            let out = std::process::Command::new("osascript")
                .args(["-e", script])
                .output()
                .map_err(|e| format!("读取剪贴板失败：{e}"))?;
            let text = String::from_utf8_lossy(&out.stdout);
            let paths = text
                .lines()
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty())
                .collect();
            Ok(paths)
        }
        #[cfg(all(not(windows), not(target_os = "macos")))]
        {
            // Linux：尝试通过 wl-paste 或 xclip 读取 text/uri-list
            let out = std::process::Command::new("wl-paste")
                .args(["-t", "text/uri-list"])
                .output()
                .or_else(|_| {
                    std::process::Command::new("xclip")
                        .args(["-selection", "clipboard", "-t", "text/uri-list", "-o"])
                        .output()
                });
            let Ok(out) = out else {
                return Ok(Vec::new());
            };
            if !out.status.success() {
                return Ok(Vec::new());
            }
            let text = String::from_utf8_lossy(&out.stdout);
            let mut paths = Vec::new();
            for line in text.lines() {
                let l = line.trim();
                if l.is_empty() || l.starts_with('#') {
                    continue;
                }
                if let Some(rest) = l.strip_prefix("file://") {
                    let raw = rest.strip_prefix("localhost").unwrap_or(rest);
                    let bytes = raw.as_bytes();
                    let mut out = Vec::with_capacity(bytes.len());
                    let mut idx = 0;
                    while idx < bytes.len() {
                        if bytes[idx] == b'%' && idx + 2 < bytes.len() {
                            if let Ok(s) = std::str::from_utf8(&bytes[idx + 1..idx + 3]) {
                                if let Ok(v) = u8::from_str_radix(s, 16) {
                                    out.push(v);
                                    idx += 3;
                                    continue;
                                }
                            }
                        }
                        out.push(bytes[idx]);
                        idx += 1;
                    }
                    paths.push(String::from_utf8_lossy(&out).to_string());
                }
            }
            Ok(paths)
        }
    })
    .await;
    match res {
        Ok(Ok(paths)) => Json(json!({ "paths": paths })).into_response(),
        Ok(Err(e)) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

/// 仅允许读取本地图片文件，供对话中 Markdown / 路径引用的本地截图直接内联渲染
async fn read_media(Query(q): Query<MediaQuery>) -> Response {
    let mut raw = q.path.trim().to_string();
    if let Some((head, _)) = raw.split_once('?') {
        raw = head.to_string();
    }
    if let Some((head, _)) = raw.split_once('#') {
        raw = head.to_string();
    }
    if let Some(rest) = raw.strip_prefix("file://localhost/") {
        raw = rest.to_string();
    } else if let Some(rest) = raw.strip_prefix("file:///") {
        raw = rest.to_string();
    } else if let Some(rest) = raw.strip_prefix("file://") {
        raw = rest.to_string();
    }
    // 兼容盘符前带斜杠的 Windows 路径
    if raw.len() >= 3 && raw.starts_with('/') && raw.as_bytes()[2] == b':' {
        raw = raw[1..].to_string();
    }
    // 兼容 ~/... 家目录路径
    if raw == "~" || raw.starts_with("~/") || raw.starts_with("~\\") {
        if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
            let suffix = raw.trim_start_matches('~').trim_start_matches(['/', '\\']);
            raw = std::path::PathBuf::from(home)
                .join(suffix)
                .to_string_lossy()
                .to_string();
        }
    }
    let mut p = std::path::PathBuf::from(&raw);
    if !p.is_absolute() {
        if let Some(cwd) = q.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            p = std::path::PathBuf::from(cwd).join(&p);
        }
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        _ => return (StatusCode::FORBIDDEN, "仅允许访问图片文件").into_response(),
    };
    let meta = match tokio::fs::metadata(&p).await {
        Ok(m) if m.is_file() => m,
        _ => return (StatusCode::NOT_FOUND, "图片不存在").into_response(),
    };
    if meta.len() > 32 * 1024 * 1024 {
        return (StatusCode::PAYLOAD_TOO_LARGE, "图片超过 32MB 限制").into_response();
    }
    match tokio::fs::read(&p).await {
        Ok(bytes) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::CACHE_CONTROL, "private, max-age=60"),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "读取图片失败").into_response(),
    }
}

// ---------- 文件树 / git 状态（参考 pi-web 左侧栏） ----------
#[derive(Deserialize)]
struct DirQuery {
    cwd: String,
    #[serde(default)]
    path: String,
}

async fn list_files(Query(q): Query<DirQuery>) -> Response {
    let root = std::path::PathBuf::from(&q.cwd);
    let dir = if q.path.is_empty() {
        root.clone()
    } else {
        root.join(q.path.replace("\\", "/"))
    };
    let entries = match std::fs::read_dir(&dir) {
        Ok(rd) => rd,
        Err(e) => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": format!("读取目录失败：{e}") })))
                .into_response()
        }
    };
    let mut items: Vec<Value> = Vec::new();
    for ent in entries.flatten() {
        let name = ent.file_name().to_string_lossy().to_string();
        let is_dir = ent.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let size = ent.metadata().map(|m| m.len()).unwrap_or(0);
        items.push(json!({ "name": name, "dir": is_dir, "size": size }));
    }
    // 标记被 git 忽略的条目（前端「显示被忽略的文件」开关用）
    if !items.is_empty() {
        let names: Vec<String> = items
            .iter()
            .filter_map(|i| i.get("name").and_then(|v| v.as_str()).map(|s| s.to_string()))
            .collect();
        let mut ignored: HashSet<String> = HashSet::new();
        if let Ok(mut child) = std::process::Command::new("git")
            .arg("-C")
            .arg(&dir)
            .args(["check-ignore", "--stdin"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
        {
            {
                use std::io::Write;
                if let Some(mut si) = child.stdin.take() {
                    let _ = si.write_all(names.join("
").as_bytes());
                }
            }
            if let Ok(out) = child.wait_with_output() {
                for line in String::from_utf8_lossy(&out.stdout).lines() {
                    let n = line.trim();
                    if !n.is_empty() {
                        ignored.insert(n.replace('\\', "/"));
                    }
                }
            }
        }
        for it in items.iter_mut() {
            if let Some(obj) = it.as_object_mut() {
                let name = obj.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let ig = ignored.contains(&name);
                obj.insert("ignored".into(), json!(ig));
            }
        }
    }
    items.sort_by(|a, b| {
        let (da, db) = (
            a.get("dir").and_then(|v| v.as_bool()).unwrap_or(false),
            b.get("dir").and_then(|v| v.as_bool()).unwrap_or(false),
        );
        db.cmp(&da).then_with(|| {
            let na = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let nb = b.get("name").and_then(|v| v.as_str()).unwrap_or("");
            na.to_lowercase().cmp(&nb.to_lowercase())
        })
    });
    if items.len() > 4000 {
        items.truncate(4000);
    }
    Json(json!({ "path": q.path, "entries": items })).into_response()
}

#[derive(Deserialize)]
struct GitQuery {
    cwd: String,
}

fn parse_worktrees(raw: &str) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    let mut idx = 0usize;
    for block in raw.split("\n\n") {
        let mut wt_path = String::new();
        let mut head = String::new();
        let mut branch = String::new();
        let mut bare = false;
        let mut detached = false;
        for line in block.lines() {
            let line = line.trim();
            if let Some(rest) = line.strip_prefix("worktree ") {
                wt_path = clean_project_cwd(&rest.replace('/', "\\"));
            } else if let Some(rest) = line.strip_prefix("HEAD ") {
                head = rest.trim().chars().take(7).collect();
            } else if let Some(rest) = line.strip_prefix("branch ") {
                let b = rest.trim();
                branch = b.strip_prefix("refs/heads/").unwrap_or(b).to_string();
            } else if line == "bare" {
                bare = true;
            } else if line == "detached" {
                detached = true;
            }
        }
        if wt_path.is_empty() {
            continue;
        }
        let is_main = idx == 0;
        idx += 1;
        if bare {
            continue;
        }
        if branch.is_empty() {
            branch = if head.is_empty() {
                "detached".to_string()
            } else {
                format!("detached@{head}")
            };
            detached = true;
        }
        out.push(json!({
            "path": wt_path,
            "branch": branch,
            "head": head,
            "detached": detached,
            "main": is_main,
        }));
    }
    out
}

async fn git_status(Query(q): Query<GitQuery>) -> Response {
    let cwd = q.cwd.clone();
    let out = tokio::task::spawn_blocking(move || {
        let run = |args: &[&str], dir: &str| -> Option<String> {
            let mut cmd = std::process::Command::new("git");
            cmd.args(args).current_dir(dir);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000);
            }
            let o = cmd.output().ok()?;
            if !o.status.success() {
                return None;
            }
            Some(String::from_utf8_lossy(&o.stdout).to_string())
        };
        let root = run(&["rev-parse", "--show-toplevel"], &cwd)?.trim().to_string();
        let branch = run(&["branch", "--show-current"], &cwd)
            .map(|b| b.trim().to_string())
            .unwrap_or_default();
        let worktrees = run(&["worktree", "list", "--porcelain"], &root)
            .map(|s| parse_worktrees(&s.replace("\r\n", "\n")))
            .unwrap_or_default();
        // -unormal 把整个未跟踪目录折叠成一条，-z 避免非 ASCII 路径被加引号转义
        let status = run(&["status", "--porcelain=v1", "-unormal", "-z"], &root)?;
        let mut files = serde_json::Map::new();
        let mut truncated = false;
        for rec in status.split('\0') {
            if rec.len() < 4 {
                continue;
            }
            if files.len() >= 20000 {
                truncated = true;
                break;
            }
            let code = rec[..2].trim().to_string();
            let path = rec[3..].trim().to_string();
            if path.is_empty() {
                continue;
            }
            files.insert(path, json!(code));
        }
        Some((root, branch, Value::Object(files), truncated, worktrees))
    })
    .await
    .ok()
    .flatten();

    match out {
        Some((root, branch, files, truncated, worktrees)) => {
            Json(json!({
                "repo": true,
                "root": root,
                "branch": branch,
                "files": files,
                "truncated": truncated,
                "worktrees": worktrees
            }))
                .into_response()
        }
        None => Json(json!({ "repo": false })).into_response(),
    }
}

#[derive(Deserialize)]
struct FileQuery {
    cwd: String,
    path: String,
}

/// 读取单个文件内容（右栏文件查看器用）。超过 MAX 截断，二进制给提示。
async fn read_file(Query(q): Query<FileQuery>) -> impl IntoResponse {
    const MAX: u64 = 512 * 1024;
    let abs = resolve_local_path(&q.path, Some(&q.cwd));
    let meta = match std::fs::metadata(&abs) {
        Ok(m) => m,
        Err(e) => return (StatusCode::BAD_REQUEST, Json(json!({ "error": format!("读取文件失败：{}", e) }))).into_response(),
    };
    if meta.is_dir() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "这是个目录" }))).into_response();
    }
    let size = meta.len();
    let bytes = match std::fs::read(&abs) {
        Ok(b) => b,
        Err(e) => return (StatusCode::BAD_REQUEST, Json(json!({ "error": format!("读取失败：{}", e) }))).into_response(),
    };
    let head = &bytes[..bytes.len().min(4096)];
    if head.contains(&0u8) {
        return Json(json!({ "path": q.path, "size": size, "binary": true, "text": "" })).into_response();
    }
    let truncated = size > MAX;
    let slice = &bytes[..bytes.len().min(MAX as usize)];
    let text = String::from_utf8_lossy(slice).to_string();
    Json(json!({ "path": q.path, "size": size, "binary": false, "truncated": truncated, "text": text })).into_response()
}

#[derive(Deserialize)]
struct DiffQuery {
    cwd: String,
    path: String,
}

/// 取单个文件的 unified diff（未跟踪文件返回整份文件内容，全部标记为新增）
async fn read_diff(Query(q): Query<DiffQuery>) -> impl IntoResponse {
    let cwd = q.cwd.clone();
    let rel = q.path.replace('\\', "/");
    let out = tokio::task::spawn_blocking(move || {
        let run = |args: &[&str]| -> Result<String, String> {
            let o = std::process::Command::new("git").args(args).current_dir(&cwd).output();
            match o {
                Ok(o) if o.status.success() => Ok(String::from_utf8_lossy(&o.stdout).to_string()),
                Ok(o) => Err(String::from_utf8_lossy(&o.stderr).to_string()),
                Err(e) => Err(e.to_string()),
            }
        };
        // 先看是否有未暂存/暂存改动
        let d1 = run(&["diff", "--no-color", "--", rel.as_str()]).unwrap_or_default();
        let d2 = run(&["diff", "--cached", "--no-color", "--", rel.as_str()]).unwrap_or_default();
        let mut text = d1;
        if !d2.is_empty() {
            if !text.is_empty() { text.push('\n'); }
            text.push_str(&d2);
        }
        if text.trim().is_empty() {
            // 未跟踪文件：整份内容当作新增
            let abs = std::path::PathBuf::from(&cwd).join(&rel);
            if let Ok(bytes) = std::fs::read(&abs) {
                let s = String::from_utf8_lossy(&bytes[..bytes.len().min(256 * 1024)]).to_string();
                if !s.contains('\u{0}') {
                    let mut acc = String::new();
                    acc.push_str("--- /dev/null\n+++ b/");
                    acc.push_str(&rel);
                    acc.push_str("\n");
                    for line in s.lines() {
                        acc.push('+');
                        acc.push_str(line);
                        acc.push('\n');
                    }
                    return Ok::<String, String>(acc);
                }
            }
        }
        Ok(text)
    })
    .await;
    match out {
        Ok(Ok(text)) => Json(json!({ "path": q.path, "diff": text, "empty": text.trim().is_empty() })).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": format!("git 失败：{}", e) }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": format!("任务失败：{}", e) }))).into_response(),
    }
}

#[derive(Deserialize)]
struct GitRevertReq {
    cwd: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    all: bool,
}

/// 撤销单文件改动或全部已跟踪改动（支持未跟踪文件的单文件删除回滚）
async fn git_revert(Json(req): Json<GitRevertReq>) -> impl IntoResponse {
    let cwd = req.cwd.clone();
    let path_opt = req.path.clone();
    let revert_all = req.all;
    let out = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let run = |args: &[&str], dir: &str| -> Result<String, String> {
            let mut cmd = std::process::Command::new("git");
            cmd.args(args).current_dir(dir);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000);
            }
            let o = cmd.output().map_err(|e| e.to_string())?;
            if o.status.success() {
                Ok(String::from_utf8_lossy(&o.stdout).to_string())
            } else {
                Err(String::from_utf8_lossy(&o.stderr).trim().to_string())
            }
        };

        let root = run(&["rev-parse", "--show-toplevel"], &cwd)?.trim().to_string();
        if root.is_empty() {
            return Err("当前目录不是 Git 仓库".into());
        }

        if revert_all {
            let _ = run(&["reset", "HEAD", "--", "."], &root);
            run(&["checkout", "--", "."], &root)?;
            return Ok(());
        }

        let Some(raw_rel) = path_opt else {
            return Err("请指定 path 或 all: true".into());
        };
        let rel = raw_rel.trim().replace('\\', "/");
        if rel.is_empty() || rel.starts_with('/') || rel.contains("..") {
            return Err("非法文件路径".into());
        }

        let st = run(&["status", "--porcelain=v1", "--", rel.as_str()], &root).unwrap_or_default();
        let is_untracked = st.lines().any(|l| l.starts_with("??"));
        if is_untracked {
            let abs = std::path::PathBuf::from(&root).join(&rel);
            if abs.is_dir() {
                std::fs::remove_dir_all(&abs).map_err(|e| format!("删除未跟踪目录失败：{e}"))?;
            } else if abs.exists() {
                std::fs::remove_file(&abs).map_err(|e| format!("删除未跟踪文件失败：{e}"))?;
            }
            return Ok(());
        }

        let _ = run(&["reset", "HEAD", "--", rel.as_str()], &root);
        run(&["checkout", "--", rel.as_str()], &root)?;
        Ok(())
    })
    .await;

    match out {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": format!("任务失败：{e}") }))).into_response(),
    }
}

async fn list_worktrees_handler(Query(q): Query<GitQuery>) -> impl IntoResponse {
    let cwd = q.cwd.clone();
    match tokio::task::spawn_blocking(move || worktree::list_worktrees(&cwd)).await {
        Ok(Ok(res)) => Json(json!(res)).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

async fn worktree_sizes_handler(Query(q): Query<GitQuery>) -> impl IntoResponse {
    let cwd = q.cwd.clone();
    match tokio::task::spawn_blocking(move || worktree::worktree_sizes(&cwd)).await {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

async fn worktree_branches_handler(Query(q): Query<GitQuery>) -> impl IntoResponse {
    let cwd = q.cwd.clone();
    match tokio::task::spawn_blocking(move || worktree::list_branches(&cwd)).await {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

async fn create_worktree_handler(Json(req): Json<worktree::CreateWorktreeReq>) -> impl IntoResponse {
    match tokio::task::spawn_blocking(move || worktree::create_worktree(req)).await {
        Ok(Ok(res)) => Json(json!({
            "ok": true,
            "worktree": res.worktree,
            "mainRoot": res.main_root,
            "mainBranch": res.main_branch,
            "copiedFiles": res.copied_files,
            "setupRan": res.setup_ran,
            "setupOutput": res.setup_output,
            "setupError": res.setup_error,
        }))
        .into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

async fn diff_worktree_handler(Json(req): Json<worktree::WorktreeDiffReq>) -> impl IntoResponse {
    match tokio::task::spawn_blocking(move || worktree::diff_worktree(req)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

async fn merge_worktree_handler(Json(req): Json<worktree::MergeWorktreeReq>) -> impl IntoResponse {
    match tokio::task::spawn_blocking(move || worktree::merge_worktree(req)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => {
            if let Some(msg) = e.strip_prefix("NEEDS_COMMIT:") {
                (
                    StatusCode::CONFLICT,
                    Json(json!({ "error": msg, "needsCommit": true })),
                )
                    .into_response()
            } else {
                (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response()
            }
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

async fn remove_worktree_handler(Json(req): Json<worktree::RemoveWorktreeReq>) -> impl IntoResponse {
    match tokio::task::spawn_blocking(move || worktree::remove_worktree(req)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

fn user_home_dir() -> std::path::PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    std::path::PathBuf::from(home)
}

fn mcp_config_path() -> std::path::PathBuf {
    user_home_dir().join(".pi").join("agent").join("mcp.json")
}

/// 读取 ~/.pi/agent/mcp.json（返回启用中的 mcpServers 与已禁用的 disabledMcpServers）
async fn get_mcp_config() -> impl IntoResponse {
    let path = mcp_config_path();
    let (servers, disabled) = match std::fs::read_to_string(&path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(v) => (
                v.get("mcpServers").cloned().unwrap_or_else(|| json!({})),
                v.get("disabledMcpServers").cloned().unwrap_or_else(|| json!({})),
            ),
            Err(_) => (json!({}), json!({})),
        },
        Err(_) => (json!({}), json!({})),
    };
    Json(json!({
        "path": path.display().to_string(),
        "servers": servers,
        "disabled": disabled,
    }))
}

#[derive(Deserialize)]
struct SaveMcpReq {
    servers: Value,
    #[serde(default)]
    disabled: Option<Value>,
}

/// 保存 ~/.pi/agent/mcp.json（保留原有其他顶层字段）
async fn save_mcp_config(Json(req): Json<SaveMcpReq>) -> impl IntoResponse {
    if !req.servers.is_object() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "servers 必须是对象" }))).into_response();
    }
    let path = mcp_config_path();
    let mut root = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| json!({}));

    if let Some(obj) = root.as_object_mut() {
        obj.insert("mcpServers".into(), req.servers);
        if let Some(dis) = req.disabled {
            if dis.as_object().map(|m| !m.is_empty()).unwrap_or(false) {
                obj.insert("disabledMcpServers".into(), dis);
            } else {
                obj.remove("disabledMcpServers");
            }
        }
    }

    if let Some(parent) = path.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": format!("创建目录失败：{e}") }))).into_response();
        }
    }
    let pretty = match serde_json::to_string_pretty(&root) {
        Ok(s) => s,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": format!("序列化失败：{e}") }))).into_response(),
    };
    let tmp = path.with_extension("json.tmp");
    if let Err(e) = std::fs::write(&tmp, &pretty).and_then(|_| std::fs::rename(&tmp, &path)) {
        // Windows 上 rename 覆盖已有文件可能失败，退回直接写入
        if let Err(e2) = std::fs::write(&path, &pretty) {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": format!("写入失败：{e} / {e2}") }))).into_response();
        }
        let _ = std::fs::remove_file(&tmp);
    }
    Json(json!({ "ok": true, "path": path.display().to_string() })).into_response()
}

fn backends_config_path() -> std::path::PathBuf {
    user_home_dir().join(".pi-desk").join("backends.json")
}

/// 读取内置与 ~/.pi-desk/backends.json 自定义的后端引擎配置
async fn get_backends_config() -> impl IntoResponse {
    let path = backends_config_path();
    let builtin: Vec<Value> = acp::builtin_acp_specs().into_iter().map(|spec| {
        json!({
            "id": spec.id, "name": spec.name, "short_name": spec.short_name,
            "type": "acp", "command": spec.command, "args": spec.args,
            "available": acp::command_available(&spec.command),
        })
    }).collect();
    let custom: Vec<Value> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.get("backends").and_then(|a| a.as_array()).cloned())
        .unwrap_or_default()
        .into_iter()
        .map(|mut item| {
            let cmd = item.get("command").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let avail = acp::command_available(&cmd);
            if let Some(obj) = item.as_object_mut() {
                obj.insert("available".into(), json!(avail));
            }
            item
        })
        .collect();
    Json(json!({
        "path": path.display().to_string(),
        "builtin": builtin,
        "custom": custom,
        "effective": acp::list_backends(),
    }))
}

#[derive(Deserialize)]
struct SaveBackendsReq {
    backends: Vec<Value>,
}

/// 保存 ~/.pi-desk/backends.json 并返回最新生效的后端列表
async fn save_backends_config(Json(req): Json<SaveBackendsReq>) -> impl IntoResponse {
    let path = backends_config_path();
    if let Some(parent) = path.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": format!("创建目录失败：{e}") }))).into_response();
        }
    }
    // 清理前端附带的只读字段 available
    let cleaned: Vec<Value> = req
        .backends
        .into_iter()
        .map(|mut item| {
            if let Some(obj) = item.as_object_mut() {
                obj.remove("available");
            }
            item
        })
        .collect();
    let payload = json!({ "backends": cleaned });
    let pretty = match serde_json::to_string_pretty(&payload) {
        Ok(s) => s,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": format!("序列化失败：{e}") }))).into_response(),
    };
    if let Err(e) = std::fs::write(&path, &pretty) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": format!("写入失败：{e}") }))).into_response();
    }
    Json(json!({
        "ok": true,
        "path": path.display().to_string(),
        "effective": acp::list_backends(),
    }))
    .into_response()
}

/// 返回后端当前活跃/运行中/启动中的会话快照，供右侧活动面板展示
async fn get_activity(State(st): State<Arc<AppState>>) -> impl IntoResponse {
    let running: Vec<String> = st.running.lock().unwrap().iter().cloned().collect();
    let spawning: Vec<String> = st.spawning.lock().unwrap().iter().cloned().collect();
    let active_cwds: HashMap<String, String> = st.active.lock().unwrap().clone();
    Json(json!({
        "running": running,
        "spawning": spawning,
        "active_cwds": active_cwds,
    }))
}

#[derive(Deserialize)]
struct RenameReq {
    cwd: String,
    file: String,
    name: String,
}

/// 重命名会话：走 pi 的 set_session_name（会写进 jsonl），再同步 pi-web 的索引标题。
async fn rename_session(State(st): State<Arc<AppState>>, Json(req): Json<RenameReq>) -> Response {
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "标题不能为空" }))).into_response();
    }
    if name.chars().count() > 120 {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "标题过长（上限 120 字）" }))).into_response();
    }
    if acp::is_acp_file(&req.file) {
        return match acp::rename_acp_session(&req.file, &name) {
            Ok(_) => Json(json!({ "ok": true, "name": name })).into_response(),
            Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        };
    }
    let key = sess_key(&req.file);
    let (proc, adopted) = match st.pool.get_or_adopt(&req.cwd, &key).await {
        Ok(r) => r,
        Err(e) => return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    };
    if adopted {
        spawn_refill_standby(st.pool.clone(), req.cwd.clone());
    }
    if let Err(e) = ensure_proc_session(&proc, Some(&req.file)).await {
        return (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))).into_response();
    }
    if let Err(e) = proc
        .request(
            json!({ "type": "set_session_name", "name": name }),
            90_000,
        )
        .await
    {
        return (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))).into_response();
    }
    sessions::piweb_set_title(&req.file, &name);
    Json(json!({ "ok": true, "name": name })).into_response()
}

fn archived_path() -> std::path::PathBuf {
    let home = std::env::var("USERPROFILE").unwrap_or_else(|_| ".".into());
    std::path::Path::new(&home).join(".pi-desk").join("archived.json")
}

fn archived_load() -> HashSet<String> {
    let Ok(text) = std::fs::read_to_string(archived_path()) else {
        return HashSet::new();
    };
    let Ok(v) = serde_json::from_str::<Value>(&text) else {
        return HashSet::new();
    };
    v.get("files")
        .and_then(|f| f.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default()
}

fn side_path() -> std::path::PathBuf {
    let home = std::env::var("USERPROFILE").unwrap_or_default();
    std::path::Path::new(&home).join(".pi-desk").join("side.json")
}

/// 侧聊记录：parent(小写路径) -> [{file,title,createdAt,lastAt,status}]
type SideChats = std::collections::HashMap<String, Vec<Value>>;

fn side_load() -> (HashSet<String>, SideChats) {
    let mut set: HashSet<String> = HashSet::new();
    let mut map: SideChats = std::collections::HashMap::new();
    let Ok(text) = std::fs::read_to_string(side_path()) else {
        return (set, map);
    };
    let Ok(v) = serde_json::from_str::<Value>(&text) else {
        return (set, map);
    };
    // 旧格式 {"files":[...]} 照旧读，平滑迁移
    if let Some(a) = v.get("files").and_then(|f| f.as_array()) {
        for x in a {
            if let Some(f) = x.as_str() {
                set.insert(f.to_lowercase());
            }
        }
    }
    if let Some(o) = v.get("chats").and_then(|c| c.as_object()) {
        for (parent, arr) in o {
            let mut recs: Vec<Value> = Vec::new();
            for r in arr.as_array().cloned().unwrap_or_default() {
                if let Some(f) = r.get("file").and_then(|x| x.as_str()) {
                    set.insert(f.to_lowercase());
                }
                recs.push(r);
            }
            if !recs.is_empty() {
                map.insert(parent.clone(), recs);
            }
        }
    }
    (set, map)
}

fn side_save(set: &HashSet<String>, map: &SideChats) {
    let path = side_path();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let mut files: Vec<&String> = set.iter().collect();
    files.sort();
    let _ = std::fs::write(&path, json!({ "files": files, "chats": map }).to_string());
}

fn archived_save(set: &HashSet<String>) {
    let path = archived_path();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let mut files: Vec<&String> = set.iter().collect();
    files.sort();
    let body = json!({ "files": files });
    let _ = std::fs::write(&path, body.to_string());
}

async fn list_archived(State(st): State<Arc<AppState>>) -> Response {
    let set = st.archived.lock().unwrap();
    let mut files: Vec<String> = set.iter().cloned().collect();
    files.sort();
    Json(json!({ "files": files })).into_response()
}

#[derive(Deserialize)]
struct ArchiveReq {
    #[serde(default)]
    file: String,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    archived: bool,
}

async fn set_archive(State(st): State<Arc<AppState>>, Json(req): Json<ArchiveReq>) -> Response {
    {
        let mut set = st.archived.lock().unwrap();
        let targets: Vec<String> = if !req.files.is_empty() {
            req.files.into_iter().filter(|f| !f.trim().is_empty()).collect()
        } else if !req.file.trim().is_empty() {
            vec![req.file]
        } else {
            Vec::new()
        };
        for f in targets {
            if req.archived {
                set.insert(f);
            } else {
                set.remove(&f);
            }
        }
        archived_save(&set);
    }
    Json(json!({ "ok": true })).into_response()
}

fn projects_path() -> std::path::PathBuf {
    let home = std::env::var("USERPROFILE").unwrap_or_else(|_| ".".into());
    std::path::Path::new(&home).join(".pi-desk").join("projects.json")
}

fn projects_load() -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(projects_path()) else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_str::<Value>(&text) else {
        return Vec::new();
    };
    v.get("projects")
        .and_then(|f| f.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn projects_save(list: &[String]) {
    let path = projects_path();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let body = json!({ "projects": list });
    let _ = std::fs::write(&path, body.to_string());
}

fn clean_project_cwd(raw: &str) -> String {
    let mut s = raw.trim().trim_matches('"').trim_matches('\'').trim().to_string();
    if s.len() > 3 {
        while s.ends_with('\\') || s.ends_with('/') {
            s.pop();
        }
    }
    // 盘符统一大写
    let mut chars = s.chars();
    if let (Some(first), Some(':')) = (chars.next(), chars.next()) {
        if first.is_ascii_lowercase() {
            s = format!("{}{}", first.to_ascii_uppercase(), &s[1..]);
        }
    }
    s
}

async fn list_projects(State(st): State<Arc<AppState>>) -> Response {
    let list = st.projects.lock().unwrap().clone();
    Json(json!({ "projects": list })).into_response()
}

#[derive(Deserialize)]
struct AddProjectReq {
    cwd: String,
    #[serde(default)]
    create: bool,
}

async fn add_project(State(st): State<Arc<AppState>>, Json(req): Json<AddProjectReq>) -> Response {
    let cwd = clean_project_cwd(&req.cwd);
    if cwd.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "请输入项目文件夹路径" }))).into_response();
    }
    let p = std::path::Path::new(&cwd);
    if p.exists() {
        if !p.is_dir() {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "该路径是文件而不是文件夹" }))).into_response();
        }
    } else if req.create {
        if let Err(e) = std::fs::create_dir_all(p) {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": format!("创建文件夹失败：{e}") }))).into_response();
        }
    } else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "该文件夹不存在，可勾选自动创建后重试", "notFound": true })),
        )
            .into_response();
    }
    let key = cwd.to_lowercase();
    let list = {
        let mut guard = st.projects.lock().unwrap();
        guard.retain(|x| x.to_lowercase() != key);
        guard.insert(0, cwd.clone());
        projects_save(&guard);
        guard.clone()
    };
    Json(json!({ "ok": true, "cwd": cwd, "projects": list })).into_response()
}

#[derive(Deserialize)]
struct RemoveProjectReq {
    cwd: String,
}

async fn remove_project(State(st): State<Arc<AppState>>, Json(req): Json<RemoveProjectReq>) -> Response {
    let key = clean_project_cwd(&req.cwd).to_lowercase();
    let list = {
        let mut guard = st.projects.lock().unwrap();
        guard.retain(|x| x.to_lowercase() != key);
        projects_save(&guard);
        guard.clone()
    };
    Json(json!({ "ok": true, "projects": list })).into_response()
}

#[derive(Deserialize)]
struct DirsQuery {
    #[serde(default)]
    path: String,
}

async fn list_project_dirs(Query(q): Query<DirsQuery>) -> Response {
    let raw_path = clean_project_cwd(&q.path);
    let res = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        if raw_path.is_empty() {
            let mut dirs = Vec::new();
            if let Ok(home) = std::env::var("USERPROFILE") {
                if std::path::Path::new(&home).is_dir() {
                    dirs.push(json!({ "name": format!("主目录 ({home})"), "path": home }));
                }
            }
            for c in b'A'..=b'Z' {
                let drive = format!("{}:\\", c as char);
                if std::path::Path::new(&drive).is_dir() {
                    dirs.push(json!({ "name": drive, "path": drive }));
                }
            }
            return Ok(json!({ "path": "", "parent": Value::Null, "dirs": dirs }));
        }
        let target = std::path::Path::new(&raw_path);
        // 如果输入的路径还不存在，退回它的父目录便于补全浏览
        let (base, prefix) = if target.is_dir() {
            (target.to_path_buf(), String::new())
        } else if let Some(par) = target.parent() {
            if par.is_dir() {
                let pref = target
                    .file_name()
                    .and_then(|x| x.to_str())
                    .unwrap_or("")
                    .to_lowercase();
                (par.to_path_buf(), pref)
            } else {
                return Ok(json!({ "path": raw_path, "parent": Value::Null, "dirs": [] }));
            }
        } else {
            return Ok(json!({ "path": raw_path, "parent": Value::Null, "dirs": [] }));
        };
        let parent = base.parent().map(|x| x.to_string_lossy().to_string());
        let mut dirs: Vec<(String, String)> = Vec::new();
        if let Ok(rd) = std::fs::read_dir(&base) {
            for ent in rd.flatten() {
                let Ok(ft) = ent.file_type() else { continue };
                if !ft.is_dir() {
                    continue;
                }
                let name = ent.file_name().to_string_lossy().to_string();
                if name.starts_with('$') || name == "System Volume Information" || name == "node_modules" {
                    continue;
                }
                if !prefix.is_empty() && !name.to_lowercase().contains(&prefix) {
                    continue;
                }
                let full = ent.path().to_string_lossy().to_string();
                dirs.push((name, full));
            }
        }
        dirs.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
        dirs.truncate(80);
        let items: Vec<Value> = dirs
            .into_iter()
            .map(|(name, path)| json!({ "name": name, "path": path }))
            .collect();
        Ok(json!({
            "path": base.to_string_lossy().to_string(),
            "parent": parent,
            "dirs": items,
        }))
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

async fn pick_project_folder() -> Response {
    let res = tokio::task::spawn_blocking(|| -> Result<Option<String>, String> {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let script = r#"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = '选择项目文件夹'; $f.ShowNewFolderButton = $true; $top = New-Object System.Windows.Forms.Form; $top.TopMost = $true; if ($f.ShowDialog($top) -eq 'OK') { [Console]::Write($f.SelectedPath) }"#;
            let out = std::process::Command::new("powershell")
                .args(["-NoProfile", "-STA", "-Command", script])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| format!("无法打开系统文件夹选择器：{e}"))?;
            let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if path.is_empty() {
                Ok(None)
            } else {
                Ok(Some(clean_project_cwd(&path)))
            }
        }
        #[cfg(not(windows))]
        {
            Err("当前系统暂不支持原生文件夹选择器，请直接输入路径".into())
        }
    })
    .await;
    match res {
        Ok(Ok(Some(cwd))) => Json(json!({ "cwd": cwd })).into_response(),
        Ok(Ok(None)) => Json(json!({ "cancelled": true })).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

// 只返回尾部 limit 条，避免大会话几 MB 的 JSON 传输与解析（切换会话的主要耗时）
async fn get_messages(State(st): State<Arc<AppState>>, Json(req): Json<MsgsReq>) -> Response {
    let proc = match st.pool.get_or_spawn(&req.cwd, "").await {
        Ok(p) => p,
        Err(e) => return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    };
    let limit = req.limit.unwrap_or(80).clamp(1, 100_000);
    let version = st.msg_version.load(Ordering::Relaxed);
    let key = format!("{}#{}", req.cwd, limit);

    // 缓存命中：pi 的 get_messages 对 40MB 会话要 1.7s，切回来时直接给
    let hit = {
        let cache = st.msg_cache.lock().unwrap();
        cache.get(&key).and_then(|(v, msgs, total)| {
            let keep = limit.min(*total);
            if *v == version && msgs.len() >= keep {
                let mut tail = msgs.clone();
                let cut = tail.len() - keep;
                tail.drain(..cut);
                Some((tail, *total))
            } else {
                None
            }
        })
    };
    if let Some((tail, total)) = hit {
        return Json(json!({ "messages": tail, "total": total, "truncated": total > tail.len() }))
            .into_response();
    }

    match proc.request(json!({"type":"get_messages"}), 60_000).await {
        Ok(v) => {
            let data = v.get("data").cloned().unwrap_or(Value::Null);
            let all: Vec<Value> = data
                .get("messages")
                .and_then(|m| m.as_array())
                .cloned()
                .unwrap_or_default();
            let total = all.len();
            let cache_len = limit.max(MSG_CACHE_MAX).min(total);
            let cached_msgs: Vec<Value> = all[total - cache_len..].to_vec();
            {
                let mut cache = st.msg_cache.lock().unwrap();
                if cache.len() > 8 {
                    cache.clear();
                }
                cache.insert(key, (version, cached_msgs.clone(), total));
            }
            let mut tail = cached_msgs;
            let cut = tail.len() - limit.min(tail.len());
            tail.drain(..cut);
            Json(json!({ "messages": tail, "total": total, "truncated": total > tail.len() })).into_response()
        }
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    }
}

async fn get_session_stats(State(st): State<Arc<AppState>>, Json(req): Json<CwdReq>) -> Response {
    let proc = match st.pool.get_or_spawn(&req.cwd, "").await {
        Ok(p) => p,
        Err(e) => return (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    };
    match proc.request(json!({"type":"get_session_stats"}), 30_000).await {
        Ok(v) => Json(v.get("data").cloned().unwrap_or(Value::Null)).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
    }
}

// ---------- 跨会话联动：上下文摘要、即时 Fork、等待会话完成 ----------

#[derive(Deserialize)]
struct ContextReq {
    file: String,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default, alias = "maxChars")]
    max_chars: Option<usize>,
    #[serde(default, alias = "maxPerMsg")]
    max_per_msg: Option<usize>,
}

async fn session_context(Json(req): Json<ContextReq>) -> Response {
    let f = req.file.trim().to_string();
    if f.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "缺少 file 参数"}))).into_response();
    }
    let limit = req.limit.unwrap_or(12);
    let max_chars = req.max_chars.unwrap_or(6000);
    let max_per_msg = req.max_per_msg.unwrap_or(800);
    let res = tokio::task::spawn_blocking(move || {
        if acp::is_acp_file(&f) {
            acp::read_acp_context(&f, limit, max_chars, max_per_msg)
        } else {
            sessions::read_context(&f, limit, max_chars, max_per_msg)
        }
    })
    .await;
    match res {
        Ok(Ok(ctx)) => Json(json!(ctx)).into_response(),
        Ok(Err(e)) if e == "会话不存在" => (StatusCode::NOT_FOUND, Json(json!({"error": e}))).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({"error": e}))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": e.to_string()}))).into_response(),
    }
}

#[derive(Deserialize)]
struct ForkReq {
    file: String,
    /// 可选：截断到第几条消息（含，0-based）；缺省复制整条会话
    #[serde(default, alias = "upToIndex")]
    up_to_index: Option<usize>,
    #[serde(default)]
    title: Option<String>,
}

async fn fork_session_handler(Json(req): Json<ForkReq>) -> Response {
    let f = req.file.trim().to_string();
    if f.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "缺少 file 参数"}))).into_response();
    }
    let up_to = req.up_to_index;
    let title = req.title;
    let res = tokio::task::spawn_blocking(move || {
        sessions::fork_session(&f, up_to, title.as_deref())
    })
    .await;
    match res {
        Ok(Ok(r)) => Json(json!({
            "ok": true,
            "session": r.session,
            "file": r.file,
            "parentFile": r.parent_file,
            "copiedMessages": r.copied_messages,
        }))
        .into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({"error": e}))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": e.to_string()}))).into_response(),
    }
}

#[derive(Deserialize)]
struct WaitReq {
    file: String,
    #[serde(default, alias = "timeoutSec")]
    timeout_sec: Option<u64>,
}

async fn wait_session(State(st): State<Arc<AppState>>, Json(req): Json<WaitReq>) -> Response {
    let f = req.file.trim().to_string();
    if f.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "缺少 file 参数"}))).into_response();
    }
    let fl = f.to_lowercase();
    let timeout_sec = req.timeout_sec.unwrap_or(120).clamp(1, 600);
    // 先订阅 hub 再检查状态，避免竞态漏掉 agent_settled
    let mut rx = st.hub.subscribe();
    let is_busy = || {
        let r = st.running.lock().map(|s| s.contains(&fl)).unwrap_or(false);
        let sp = st.spawning.lock().map(|s| s.contains(&fl)).unwrap_or(false);
        r || sp
    };

    let mut settled = false;
    let mut timed_out = false;
    let already_idle = !is_busy();

    if already_idle {
        settled = true;
    } else {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(timeout_sec);
        loop {
            tokio::select! {
                _ = tokio::time::sleep_until(deadline) => {
                    timed_out = true;
                    break;
                }
                msg = rx.recv() => {
                    match msg {
                        Ok(ev) => {
                            let ev_file = ev.get("file").and_then(|x| x.as_str()).unwrap_or("").to_lowercase();
                            if ev_file != fl {
                                continue;
                            }
                            let ty = ev.get("type").and_then(|x| x.as_str()).unwrap_or("");
                            let synthetic = ev.get("synthetic").and_then(|x| x.as_bool()).unwrap_or(false);
                            if ty == "agent_settled" || ty == "host_pi_exited" || (ty == "agent_end" && synthetic) {
                                settled = true;
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => {
                            if !is_busy() {
                                settled = true;
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Closed) => {
                            break;
                        }
                    }
                }
            }
        }
    }

    let still_running = is_busy();
    let f_read = f.clone();
    let ctx = tokio::task::spawn_blocking(move || {
        if acp::is_acp_file(&f_read) {
            acp::read_acp_context(&f_read, 4, 8000, 4000)
        } else {
            sessions::read_context(&f_read, 4, 8000, 4000)
        }
    })
    .await
    .ok()
    .and_then(|r| r.ok());
    let last_assistant = ctx.as_ref().and_then(|c| c.last_assistant.clone());
    let title = ctx.as_ref().map(|c| c.session.title.clone());

    Json(json!({
        "ok": true,
        "file": f,
        "title": title,
        "settled": settled,
        "alreadyIdle": already_idle,
        "timedOut": timed_out,
        "running": still_running,
        "lastAssistant": last_assistant,
    }))
    .into_response()
}

// ---------- 多 Agent 协作团队控制面（支持 Pi / AGY 混编 + AGY 原生 /swarm 投影） ----------

fn emit_team_update(st: &AppState, team_id: &str) {
    let _ = st.hub.send(json!({
        "type": "team_update",
        "teamId": team_id,
        "timestamp": teams::now_ms(),
    }));
}

fn running_snapshot(st: &AppState) -> HashSet<String> {
    st.running.lock().map(|r| r.clone()).unwrap_or_default()
}

/// 根据团队 permission_mode 同步 AGY 成员的 ACP mode 与免审批开关
async fn apply_acp_team_permission(st: &AppState, sf: &str, cwd: &str, permission_mode: &str) {
    if !acp::is_acp_file(sf) {
        return;
    }
    let (acp_mode, auto_approve) = match permission_mode {
        "auto" => ("auto", false),
        "default" => ("default", false),
        "plan" => ("plan", false),
        _ => ("auto", true), // "bypass" 免审批全自动
    };
    let _ = st.acp.set_mode(sf, cwd, acp_mode).await;
    let _ = st.acp.set_auto_approve(sf, cwd, auto_approve).await;
}

/// 为团队成员创建/复用真实会话（支持 pi 与 acp:agy）并发送一条消息
async fn dispatch_team_member_prompt(
    st: Arc<AppState>,
    team_id: String,
    member_id: String,
    prompt_text: String,
    is_initial: bool,
) -> Result<String, String> {
    let Some(team) = teams::load_fries_team(&team_id) else {
        return Err("团队不存在".into());
    };
    let Some(member) = team.members.iter().find(|m| m.id == member_id).cloned() else {
        return Err("成员不存在".into());
    };
    let mut cwd = member.cwd.clone().unwrap_or_else(|| team.cwd.clone());
    let perm_mode = team.permission_mode.clone();
    let backend = member.backend.clone();
    let model_ref = member.model.clone();
    let mut session_file = member.session_file.clone();

    // 若该成员开启了 Git Worktree 隔离且尚未分配独立目录，则自动创建隔离 Worktree（同步 .worktreeinclude + setup）
    if member.workspace_mode.as_deref() == Some("worktree") && member.cwd.is_none() {
        let wt_req = worktree::CreateWorktreeReq {
            cwd: team.cwd.clone(),
            name: Some(format!("{}-{}", team.name, member.name)),
            base_branch: None,
            run_setup: Some(true),
        };
        let created_wt = tokio::task::spawn_blocking(move || worktree::create_worktree(wt_req))
            .await
            .map_err(|e| format!("创建隔离 Worktree 任务异常：{e}"))??;
        cwd = created_wt.worktree.path.clone();
        let wt_branch = created_wt.worktree.branch.clone();
        if let Some(mut fresh) = teams::load_fries_team(&team_id) {
            if let Some(m) = fresh.members.iter_mut().find(|x| x.id == member_id) {
                m.cwd = Some(cwd.clone());
                m.worktree_branch = Some(wt_branch.clone());
            }
            fresh.updated_at = teams::now_ms();
            let _ = teams::save_fries_team(&fresh);
            let copied_note = if created_wt.copied_files.is_empty() {
                String::new()
            } else {
                format!("，已同步 {}", created_wt.copied_files.join("、"))
            };
            let _ = teams::append_team_message(
                &team_id,
                "system",
                &member.name,
                "system",
                &format!("已为 {} 创建隔离 Worktree（分支 {}）{}", member.name, wt_branch, copied_note),
            );
            emit_team_update(&st, &team_id);
        }
    }

    // 先立刻标为 starting（冷启动中），避免 Pi 冷启动数十秒期间界面一直显示「待启动」
    if session_file.is_none() {
        if let Some(mut fresh) = teams::load_fries_team(&team_id) {
            if let Some(m) = fresh.members.iter_mut().find(|x| x.id == member_id) {
                m.status = "starting".into();
                m.error = None;
            }
            fresh.state = "running".into();
            fresh.updated_at = teams::now_ms();
            let _ = teams::save_fries_team(&fresh);
            emit_team_update(&st, &team_id);
        }
    }

    // 1. 尚无会话时，按成员指定的 backend（pi 或 acp:agy）创建真实会话
    if session_file.is_none() {
        let created_file = if backend.starts_with("acp:") {
            let created = st
                .acp
                .create_session(&backend, &cwd, team.lead_file.clone())
                .await?;
            let sf = created
                .get("sessionFile")
                .and_then(|x| x.as_str())
                .ok_or("创建 ACP 成员会话未返回 sessionFile")?
                .to_string();
            let title = format!("[{}] {}", team.name, member.name);
            let _ = acp::rename_acp_session(&sf, &title);
            if let Some(ref mr) = model_ref {
                let _ = st.acp.set_model(&sf, &cwd, &mr.id).await;
            }
            apply_acp_team_permission(&st, &sf, &cwd, &perm_mode).await;
            sf
        } else {
            // Pi 后端：优先领养同项目温备进程
            let seq = st.pending_seq.fetch_add(1, Ordering::Relaxed);
            let tmp_key = format!("team:{}:{}", team_id, seq);
            let (proc, adopted) = st.pool.get_or_adopt(&cwd, &tmp_key).await?;
            if adopted {
                spawn_refill_standby(st.pool.clone(), cwd.clone());
            }
            let mut new_cmd = json!({"type": "new_session"});
            if let Some(parent) = team.lead_file.as_deref().filter(|s| !s.trim().is_empty()) {
                new_cmd["parentSession"] = json!(parent);
            }
            proc.request(new_cmd, 60_000).await?;
            *proc.session_file.lock().await = None;
            let state_res = proc.request(json!({"type": "get_state"}), 30_000).await?;
            let sf = state_res
                .get("data")
                .and_then(|d| d.get("sessionFile"))
                .and_then(|x| x.as_str())
                .ok_or("创建 Pi 成员会话未返回 sessionFile")?
                .to_string();
            let sk = sess_key(&sf);
            st.pool.promote(&tmp_key, &sk, Some(sf.clone())).await;
            let title = format!("[{}] {}", team.name, member.name);
            let _ = proc.request(json!({"type": "set_session_name", "name": title}), 15_000).await;
            sf
        };
        session_file = Some(created_file.clone());

        // 写回 session_file 与运行态
        if let Some(mut fresh) = teams::load_fries_team(&team_id) {
            let ts = teams::now_ms();
            if let Some(m) = fresh.members.iter_mut().find(|x| x.id == member_id) {
                m.session_file = Some(created_file.clone());
                m.status = "running".into();
                m.error = None;
                if m.started_at.is_none() {
                    m.started_at = Some(ts);
                }
            }
            if is_initial {
                for t in &mut fresh.tasks {
                    if t.owner_id.as_deref() == Some(member_id.as_str()) && t.status == "pending" {
                        t.status = "in_progress".into();
                        t.updated_at = ts;
                    }
                }
            }
            fresh.state = "running".into();
            fresh.updated_at = ts;
            let _ = teams::save_fries_team(&fresh);
            emit_team_update(&st, &team_id);
        }
    } else if let Some(mut fresh) = teams::load_fries_team(&team_id) {
        let ts = teams::now_ms();
        if let Some(m) = fresh.members.iter_mut().find(|x| x.id == member_id) {
            m.status = "running".into();
            m.error = None;
            if m.started_at.is_none() {
                m.started_at = Some(ts);
            }
        }
        fresh.state = "running".into();
        fresh.updated_at = ts;
        let _ = teams::save_fries_team(&fresh);
        emit_team_update(&st, &team_id);
    }

    let sf = session_file.ok_or("成员会话路径为空")?;
    let fl = sf.to_lowercase();
    if let Ok(mut r) = st.running.lock() {
        r.insert(fl.clone());
    }

    // 2. 向成员会话投递消息（ACP 非阻塞并发支持；Pi 支持空闲 prompt / 运行中 steer）
    if acp::is_acp_file(&sf) {
        apply_acp_team_permission(&st, &sf, &cwd, &perm_mode).await;
        let st_bg = st.clone();
        let sf_bg = sf.clone();
        let cwd_bg = cwd.clone();
        let tid_bg = team_id.clone();
        let mid_bg = member_id.clone();
        let model_id = model_ref.map(|m| m.id);
        tokio::spawn(async move {
            let res = st_bg
                .acp
                .run_prompt(sf_bg.clone(), cwd_bg.clone(), prompt_text, Vec::new(), model_id)
                .await;
            if let Err(e) = res {
                eprintln!("[teams] ACP 成员 {mid_bg} 执行失败: {e}");
                if let Some(mut fresh) = teams::load_fries_team(&tid_bg) {
                    if let Some(m) = fresh.members.iter_mut().find(|x| x.id == mid_bg) {
                        m.status = "failed".into();
                        m.error = Some(e.clone());
                    }
                    fresh.updated_at = teams::now_ms();
                    let _ = teams::save_fries_team(&fresh);
                    emit_team_update(&st_bg, &tid_bg);
                }
            }
            if !st_bg.acp.has_in_flight(&sf_bg, &cwd_bg).await {
                if let Ok(mut r) = st_bg.running.lock() {
                    r.retain(|x| x.to_lowercase() != fl);
                }
            }
        });
    } else {
        let st_bg = st.clone();
        let sf_bg = sf.clone();
        let cwd_bg = cwd.clone();
        let tid_bg = team_id.clone();
        let mid_bg = member_id.clone();
        tokio::spawn(async move {
            let sk = sess_key(&sf_bg);
            let proc_res = st_bg.pool.get_or_adopt(&cwd_bg, &sk).await;
            let (proc, adopted) = match proc_res {
                Ok(v) => v,
                Err(e) => {
                    mark_idle(&st_bg, &sf_bg, &cwd_bg);
                    if let Some(mut fresh) = teams::load_fries_team(&tid_bg) {
                        if let Some(m) = fresh.members.iter_mut().find(|x| x.id == mid_bg) {
                            m.status = "failed".into();
                            m.error = Some(e);
                        }
                        fresh.updated_at = teams::now_ms();
                        let _ = teams::save_fries_team(&fresh);
                        emit_team_update(&st_bg, &tid_bg);
                    }
                    return;
                }
            };
            if adopted {
                spawn_refill_standby(st_bg.pool.clone(), cwd_bg.clone());
            }
            let need_switch = {
                let cur = proc.session_file.lock().await;
                cur.as_deref().map(|x| x.to_lowercase()) != Some(sf_bg.to_lowercase())
            };
            if need_switch {
                if let Err(e) = proc
                    .request(json!({"type": "switch_session", "sessionPath": sf_bg}), 120_000)
                    .await
                {
                    mark_idle(&st_bg, &sf_bg, &cwd_bg);
                    if let Some(mut fresh) = teams::load_fries_team(&tid_bg) {
                        if let Some(m) = fresh.members.iter_mut().find(|x| x.id == mid_bg) {
                            m.status = "failed".into();
                            m.error = Some(e);
                        }
                        fresh.updated_at = teams::now_ms();
                        let _ = teams::save_fries_team(&fresh);
                        emit_team_update(&st_bg, &tid_bg);
                    }
                    return;
                }
                *proc.session_file.lock().await = Some(sf_bg.clone());
            }
            proc.touch().await;
            if let Some(ref mr) = model_ref {
                if !mr.provider.is_empty() && !mr.id.is_empty() {
                    let _ = proc
                        .request(
                            json!({"type": "set_model", "provider": mr.provider, "modelId": mr.id}),
                            60_000,
                        )
                        .await;
                }
            }
            let streaming = proc
                .request(json!({"type": "get_state"}), 10_000)
                .await
                .ok()
                .and_then(|v| v.get("data")?.get("isStreaming")?.as_bool())
                .unwrap_or(false);
            let cmd_type = if streaming { "steer" } else { "prompt" };
            if let Err(e) = proc
                .request(json!({"type": cmd_type, "message": prompt_text}), 15_000)
                .await
            {
                eprintln!("[teams] Pi 成员 {mid_bg} prompt 响应异常: {e}");
            }
        });
    }

    Ok(sf)
}

async fn launch_fries_team_members(st: Arc<AppState>, team_id: String, only_member: Option<String>) -> Result<(), String> {
    let Some(team) = teams::load_fries_team(&team_id) else {
        return Err("团队不存在".into());
    };
    let targets: Vec<teams::TeamMember> = team
        .members
        .iter()
        .filter(|m| {
            if let Some(ref target_id) = only_member {
                m.id == *target_id || m.name == *target_id
            } else {
                matches!(m.status.as_str(), "pending" | "paused" | "stopped" | "failed")
            }
        })
        .cloned()
        .collect();

    if targets.is_empty() {
        return Ok(());
    }

    if let Some(mut fresh) = teams::load_fries_team(&team_id) {
        fresh.state = "running".into();
        let ts = teams::now_ms();
        for m in &mut fresh.members {
            if targets.iter().any(|t| t.id == m.id) && m.session_file.is_none() {
                m.status = "starting".into();
                m.error = None;
            }
        }
        fresh.updated_at = ts;
        let _ = teams::save_fries_team(&fresh);
    }
    let names: Vec<String> = targets.iter().map(|m| m.name.clone()).collect();
    let _ = teams::append_team_message(
        &team_id,
        "system",
        "all",
        "system",
        &format!("已启动成员：{}", names.join("、")),
    );
    emit_team_update(&st, &team_id);

    for m in targets {
        let initial_prompt = teams::build_member_initial_prompt(&team, &m);
        let st_c = st.clone();
        let tid_c = team_id.clone();
        let mid_c = m.id.clone();
        tokio::spawn(async move {
            if let Err(e) = dispatch_team_member_prompt(st_c.clone(), tid_c.clone(), mid_c.clone(), initial_prompt, true).await {
                if let Some(mut fresh) = teams::load_fries_team(&tid_c) {
                    if let Some(mm) = fresh.members.iter_mut().find(|x| x.id == mid_c) {
                        mm.status = "failed".into();
                        mm.error = Some(e);
                    }
                    fresh.updated_at = teams::now_ms();
                    let _ = teams::save_fries_team(&fresh);
                    emit_team_update(&st_c, &tid_c);
                }
            }
        });
    }
    Ok(())
}

async fn list_teams_handler(State(st): State<Arc<AppState>>) -> impl IntoResponse {
    let running = running_snapshot(&st);
    let list = tokio::task::spawn_blocking(move || teams::list_all_teams(&running))
        .await
        .unwrap_or_default();
    Json(json!({ "teams": list }))
}

async fn create_team_handler(
    State(st): State<Arc<AppState>>,
    Json(req): Json<teams::CreateTeamInput>,
) -> Response {
    let auto_launch = req.auto_launch;
    let res = tokio::task::spawn_blocking(move || teams::create_fries_team(req)).await;
    let team = match res {
        Ok(Ok(t)) => t,
        Ok(Err(e)) => return (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() })))
                .into_response()
        }
    };
    let team_id = team.id.clone();
    emit_team_update(&st, &team_id);
    if auto_launch {
        let _ = launch_fries_team_members(st.clone(), team_id.clone(), None).await;
    } else {
        let pending_pi = team
            .members
            .iter()
            .filter(|m| !m.backend.starts_with("acp:") && m.session_file.is_none())
            .count();
        spawn_warm_standby_for_team(st.pool.clone(), team.cwd.clone(), pending_pi);
    }
    let running = running_snapshot(&st);
    let tid_read = team_id.clone();
    let snap = tokio::task::spawn_blocking(move || teams::get_team_snapshot(&tid_read, &running))
        .await
        .ok()
        .flatten();
    Json(json!({ "ok": true, "team": snap })).into_response()
}

async fn get_team_handler(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Response {
    let running = running_snapshot(&st);
    let id_c = id.clone();
    let snap = tokio::task::spawn_blocking(move || teams::get_team_snapshot(&id_c, &running))
        .await
        .ok()
        .flatten();
    match snap {
        Some(s) => Json(json!({ "team": s })).into_response(),
        None => (StatusCode::NOT_FOUND, Json(json!({ "error": "团队不存在" }))).into_response(),
    }
}

async fn update_team_handler(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<teams::UpdateTeamInput>,
) -> Response {
    let id_c = id.clone();
    let res = tokio::task::spawn_blocking(move || teams::update_fries_team(&id_c, req)).await;
    match res {
        Ok(Ok(updated)) => {
            // 将最新权限策略与模型即时同步给已创建的 ACP 成员会话
            for m in &updated.members {
                let m_cwd = m.cwd.as_deref().unwrap_or(&updated.cwd);
                if let Some(ref sf) = m.session_file {
                    if acp::is_acp_file(sf) {
                        apply_acp_team_permission(&st, sf, m_cwd, &updated.permission_mode).await;
                        if let Some(ref mr) = m.model {
                            let _ = st.acp.set_model(sf, m_cwd, &mr.id).await;
                        }
                    }
                }
            }
            // 审阅期修改团队配置（如新增 Pi 成员或切换后端为 Pi）时，同步补齐温备池槽位
            let pending_pi = updated
                .members
                .iter()
                .filter(|m| !m.backend.starts_with("acp:") && m.session_file.is_none())
                .count();
            if pending_pi > 0 {
                spawn_warm_standby_for_team(st.pool.clone(), updated.cwd.clone(), pending_pi);
            }
            emit_team_update(&st, &id);
            let running = running_snapshot(&st);
            let id_r = id.clone();
            let snap = tokio::task::spawn_blocking(move || teams::get_team_snapshot(&id_r, &running))
                .await
                .ok()
                .flatten();
            Json(json!({ "ok": true, "team": snap })).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct LaunchTeamReq {
    #[serde(default)]
    member_id: Option<String>,
}

async fn launch_team_handler(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    body: Option<Json<LaunchTeamReq>>,
) -> Response {
    if teams::is_agy_swarm_id(&id) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Antigravity 原生 /swarm 由主会话自动托管，可通过发消息直接引导成员" }))).into_response();
    }
    let only_member = body.and_then(|b| b.0.member_id);
    match launch_fries_team_members(st.clone(), id.clone(), only_member).await {
        Ok(()) => {
            let running = running_snapshot(&st);
            let id_r = id.clone();
            let snap = tokio::task::spawn_blocking(move || teams::get_team_snapshot(&id_r, &running))
                .await
                .ok()
                .flatten();
            Json(json!({ "ok": true, "team": snap })).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn pause_team_handler(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Response {
    if let Some(native_sid) = teams::native_sid_from_swarm_id(&id) {
        let lead_file = acp::make_acp_file("acp:agy", native_sid);
        let cwd = acp::load_stored_session("acp:agy", native_sid)
            .map(|s| s.cwd)
            .unwrap_or_default();
        let _ = st.acp.cancel(&lead_file, &cwd).await;
        mark_idle(&st, &lead_file, &cwd);
        emit_team_update(&st, &id);
        return Json(json!({ "ok": true })).into_response();
    }

    let Some(mut team) = teams::load_fries_team(&id) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "团队不存在" }))).into_response();
    };
    let cwd = team.cwd.clone();
    for m in &mut team.members {
        let m_cwd = m.cwd.as_deref().unwrap_or(&cwd);
        if let Some(ref sf) = m.session_file {
            if acp::is_acp_file(sf) {
                let _ = st.acp.cancel(sf, m_cwd).await;
            } else if let Some(proc) = sess_proc(&st, Some(sf.as_str())).await {
                let _ = proc.request(json!({"type": "abort"}), 10_000).await;
                let _ = proc.request(json!({"type": "clear_queue"}), 5_000).await;
            }
            mark_idle(&st, sf, m_cwd);
        }
        if m.status == "running" {
            m.status = "paused".into();
        }
    }
    team.state = "paused".into();
    team.updated_at = teams::now_ms();
    let _ = teams::save_fries_team(&team);
    let _ = teams::append_team_message(&id, "system", "all", "status", "已暂停团队运行");
    emit_team_update(&st, &id);

    let running = running_snapshot(&st);
    let id_r = id.clone();
    let snap = tokio::task::spawn_blocking(move || teams::get_team_snapshot(&id_r, &running))
        .await
        .ok()
        .flatten();
    Json(json!({ "ok": true, "team": snap })).into_response()
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ResumeTeamReq {
    #[serde(default)]
    member_id: Option<String>,
    #[serde(default)]
    prompt: Option<String>,
}

async fn resume_team_handler(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    body: Option<Json<ResumeTeamReq>>,
) -> Response {
    let req = body.map(|b| b.0).unwrap_or_default();
    let resume_text = req
        .prompt
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "请继续完成你刚才暂停的任务，并汇报进展。".into());

    if let Some(native_sid) = teams::native_sid_from_swarm_id(&id) {
        let lead_file = acp::make_acp_file("acp:agy", native_sid);
        let cwd = acp::load_stored_session("acp:agy", native_sid)
            .map(|s| s.cwd)
            .unwrap_or_default();
        if cwd.is_empty() {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "无法定位该 AGY Swarm 的工作目录" }))).into_response();
        }
        let st_bg = st.clone();
        let id_bg = id.clone();
        tokio::spawn(async move {
            let _ = st_bg.acp.run_prompt(lead_file, cwd, resume_text, Vec::new(), None).await;
            emit_team_update(&st_bg, &id_bg);
        });
        return Json(json!({ "ok": true })).into_response();
    }

    let Some(team) = teams::load_fries_team(&id) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "团队不存在" }))).into_response();
    };
    let targets: Vec<teams::TeamMember> = team
        .members
        .iter()
        .filter(|m| {
            if let Some(ref mid) = req.member_id {
                m.id == *mid || m.name == *mid
            } else {
                matches!(m.status.as_str(), "paused" | "stopped" | "pending" | "failed")
            }
        })
        .cloned()
        .collect();

    if let Some(mut fresh) = teams::load_fries_team(&id) {
        fresh.state = "running".into();
        fresh.updated_at = teams::now_ms();
        let _ = teams::save_fries_team(&fresh);
    }
    let _ = teams::append_team_message(&id, "system", "all", "status", "已恢复团队运行");
    emit_team_update(&st, &id);

    for m in targets {
        let msg = if m.session_file.is_none() {
            teams::build_member_initial_prompt(&team, &m)
        } else {
            resume_text.clone()
        };
        let is_init = m.session_file.is_none();
        let st_c = st.clone();
        let tid_c = id.clone();
        let mid_c = m.id.clone();
        tokio::spawn(async move {
            let _ = dispatch_team_member_prompt(st_c, tid_c, mid_c, msg, is_init).await;
        });
    }

    let running = running_snapshot(&st);
    let id_r = id.clone();
    let snap = tokio::task::spawn_blocking(move || teams::get_team_snapshot(&id_r, &running))
        .await
        .ok()
        .flatten();
    Json(json!({ "ok": true, "team": snap })).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TeamMessageReq {
    #[serde(default = "default_msg_to")]
    to: String,
    text: String,
    #[serde(default)]
    from: Option<String>,
}

fn default_msg_to() -> String {
    "all".into()
}

async fn team_message_handler(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<TeamMessageReq>,
) -> Response {
    let text = req.text.trim().to_string();
    if text.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "消息内容不能为空" }))).into_response();
    }
    let to = req.to.trim().to_string();
    let from = req
        .from
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("user")
        .to_string();

    // AGY 原生 /swarm：把发给成员的消息格式化为 "@<memberName> <text>" 路由给活跃的 ACP 主会话
    if let Some(native_sid) = teams::native_sid_from_swarm_id(&id) {
        let lead_file = acp::make_acp_file("acp:agy", native_sid);
        let cwd = acp::load_stored_session("acp:agy", native_sid)
            .map(|s| s.cwd)
            .unwrap_or_default();
        if cwd.is_empty() {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "未找到该 AGY Swarm 对应的 Fries 会话 cwd" }))).into_response();
        }
        let formatted = if to.eq_ignore_ascii_case("all") || to.is_empty() {
            text.clone()
        } else {
            format!("@{to} {text}")
        };
        let fl = lead_file.to_lowercase();
        if let Ok(mut r) = st.running.lock() {
            r.insert(fl.clone());
        }
        let st_bg = st.clone();
        let id_bg = id.clone();
        let lf_bg = lead_file.clone();
        let cwd_bg = cwd.clone();
        tokio::spawn(async move {
            let _ = st_bg.acp.run_prompt(lf_bg.clone(), cwd_bg.clone(), formatted, Vec::new(), None).await;
            if !st_bg.acp.has_in_flight(&lf_bg, &cwd_bg).await {
                if let Ok(mut r) = st_bg.running.lock() {
                    r.retain(|x| x.to_lowercase() != fl);
                }
            }
            emit_team_update(&st_bg, &id_bg);
        });
        return Json(json!({ "ok": true, "routed": true, "target": to })).into_response();
    }

    let Some(team) = teams::load_fries_team(&id) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "团队不存在" }))).into_response();
    };
    let kind = if from == "user" { "steer" } else { "chat" };
    let msg = match teams::append_team_message(&id, &from, &to, kind, &text) {
        Ok(m) => m,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    };
    emit_team_update(&st, &id);

    // 投递给目标成员（单个成员或广播全体）
    let targets: Vec<teams::TeamMember> = if to.eq_ignore_ascii_case("all") || to.is_empty() {
        team.members
            .iter()
            .filter(|m| !m.name.eq_ignore_ascii_case(&from))
            .cloned()
            .collect()
    } else {
        team.members
            .iter()
            .filter(|m| m.id == to || m.name.eq_ignore_ascii_case(&to))
            .cloned()
            .collect()
    };

    let formatted = format!("[团队消息 · 来自 {from}]\n{text}");
    for m in targets {
        let is_init = m.session_file.is_none();
        let payload = if is_init {
            format!("{}\n\n{}", teams::build_member_initial_prompt(&team, &m), formatted)
        } else {
            formatted.clone()
        };
        let st_c = st.clone();
        let tid_c = id.clone();
        let mid_c = m.id.clone();
        tokio::spawn(async move {
            let _ = dispatch_team_member_prompt(st_c, tid_c, mid_c, payload, is_init).await;
        });
    }

    Json(json!({ "ok": true, "message": msg })).into_response()
}

async fn team_tasks_handler(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<teams::UpsertTaskInput>,
) -> Response {
    let id_c = id.clone();
    let res = tokio::task::spawn_blocking(move || teams::upsert_fries_task(&id_c, req)).await;
    match res {
        Ok(Ok(updated)) => {
            // 将最新权限策略与模型即时同步给已创建的 ACP 成员会话
            for m in &updated.members {
                let m_cwd = m.cwd.as_deref().unwrap_or(&updated.cwd);
                if let Some(ref sf) = m.session_file {
                    if acp::is_acp_file(sf) {
                        apply_acp_team_permission(&st, sf, m_cwd, &updated.permission_mode).await;
                        if let Some(ref mr) = m.model {
                            let _ = st.acp.set_model(sf, m_cwd, &mr.id).await;
                        }
                    }
                }
            }
            emit_team_update(&st, &id);
            let running = running_snapshot(&st);
            let id_r = id.clone();
            let snap = tokio::task::spawn_blocking(move || teams::get_team_snapshot(&id_r, &running))
                .await
                .ok()
                .flatten();
            Json(json!({ "ok": true, "team": snap })).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

async fn team_member_transcript_handler(
    State(st): State<Arc<AppState>>,
    Path((id, member_id)): Path<(String, String)>,
) -> Response {
    let running = running_snapshot(&st);
    let res = tokio::task::spawn_blocking(move || {
        teams::read_member_transcript(&id, &member_id, &running, 120)
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::NOT_FOUND, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

async fn delete_team_handler(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Response {
    let team_snap = teams::load_fries_team(&id);
    let default_cwd = team_snap.as_ref().map(|t| t.cwd.clone()).unwrap_or_default();
    let mut cwd_by_file: HashMap<String, String> = HashMap::new();
    if let Some(ref t) = team_snap {
        for m in &t.members {
            if let Some(ref sf) = m.session_file {
                cwd_by_file.insert(sf.clone(), m.cwd.clone().unwrap_or_else(|| t.cwd.clone()));
            }
        }
    }
    let id_c = id.clone();
    let res = tokio::task::spawn_blocking(move || teams::delete_fries_team(&id_c)).await;
    match res {
        Ok(Ok(files)) => {
            for sf in files {
                let m_cwd = cwd_by_file.get(&sf).map(|s| s.as_str()).unwrap_or(&default_cwd);
                if acp::is_acp_file(&sf) {
                    let _ = st.acp.cancel(&sf, m_cwd).await;
                } else if let Some(proc) = sess_proc(&st, Some(sf.as_str())).await {
                    let _ = proc.request(json!({"type": "abort"}), 5_000).await;
                }
                mark_idle(&st, &sf, m_cwd);
            }
            emit_team_update(&st, &id);
            Json(json!({ "ok": true })).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct WaitTeamReq {
    #[serde(default)]
    timeout_sec: Option<u64>,
}

async fn wait_team_handler(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    body: Option<Json<WaitTeamReq>>,
) -> Response {
    let timeout = body
        .and_then(|b| b.0.timeout_sec)
        .unwrap_or(180)
        .clamp(5, 600);
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(timeout);
    let mut rx = st.hub.subscribe();

    loop {
        let running = running_snapshot(&st);
        let id_c = id.clone();
        let snap = tokio::task::spawn_blocking(move || teams::get_team_snapshot(&id_c, &running))
            .await
            .ok()
            .flatten();
        let Some(s) = snap else {
            return (StatusCode::NOT_FOUND, Json(json!({ "error": "团队不存在" }))).into_response();
        };
        if s.running_count == 0 {
            return Json(json!({ "ok": true, "timedOut": false, "team": s })).into_response();
        }
        if tokio::time::Instant::now() >= deadline {
            return Json(json!({ "ok": true, "timedOut": true, "team": s })).into_response();
        }
        let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
        let step = rem.min(std::time::Duration::from_secs(2));
        let _ = tokio::time::timeout(step, rx.recv()).await;
    }
}

/// 后台轮询检测 Antigravity 原生 /swarm 磁盘变更并实时推送 team_update 到前端
fn spawn_team_watcher(st: Arc<AppState>) {
    tokio::spawn(async move {
        let mut last_fp = String::new();
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(2500)).await;
            let fp = tokio::task::spawn_blocking(teams::agy_swarms_fingerprint)
                .await
                .unwrap_or_default();
            if fp != last_fp {
                last_fp = fp;
                emit_team_update(&st, "agy-swarm");
            }
        }
    });
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(st): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQ>,
) -> Response {
    if !authorized(&st, &addr, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "需要配对 token").into_response();
    }
    ws.on_upgrade(move |socket| ws_loop(socket, st))
}

fn event_file(st: &AppState, v: &Value) -> Option<String> {
    v.get("file")
        .and_then(|x| x.as_str())
        .map(|x| x.to_string())
        .or_else(|| {
            v.get("cwd").and_then(|x| x.as_str()).and_then(|cw| {
                st.active
                    .lock()
                    .ok()
                    .and_then(|mp| mp.get(&norm_cwd(cw)).cloned())
            })
        })
}

/// 后台唯一监听 hub 事件，维护 running / spawning / pending_prompts 与消息缓存版本号
fn spawn_hub_tracker(st: Arc<AppState>) {
    let mut rx = st.hub.subscribe();
    tokio::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(v) => {
                    st.msg_version.fetch_add(1, Ordering::Relaxed);
                    let kind = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
                    if kind == "extension_ui_resolved" {
                        if let Some(id) = v.get("id").and_then(|x| x.as_str()) {
                            if let Ok(mut list) = st.pending_ui_reqs.lock() {
                                list.retain(|x| x.get("id").and_then(|s| s.as_str()) != Some(id));
                            }
                        }
                        continue;
                    }
                    if let Some(f) = event_file(&st, &v) {
                        let fl = f.to_lowercase();
                        match kind {
                            "agent_start" => {
                                clear_spawning(&st, &fl);
                                if let Ok(mut r) = st.running.lock() {
                                    r.insert(fl);
                                }
                            }
                            "agent_end" => {
                                if !v.get("willRetry").and_then(|x| x.as_bool()).unwrap_or(false) {
                                    clear_spawning(&st, &fl);
                                    if let Ok(mut r) = st.running.lock() {
                                        r.remove(&fl);
                                    }
                                    if let Ok(mut pp) = st.pending_prompts.lock() {
                                        pp.remove(&fl);
                                    }
                                }
                            }
                            "extension_ui_request" => {
                                let method = v.get("method").and_then(|x| x.as_str()).unwrap_or("");
                                if matches!(method, "select" | "confirm" | "input" | "editor") {
                                    if let Some(id) = v.get("id").and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
                                        let mut item = v.clone();
                                        if let Some(obj) = item.as_object_mut() {
                                            obj.entry("file").or_insert_with(|| Value::String(f.clone()));
                                            obj.entry("createdAt").or_insert_with(|| json!(now_ms()));
                                        }
                                        if let Ok(mut list) = st.pending_ui_reqs.lock() {
                                            if !list.iter().any(|x| x.get("id").and_then(|s| s.as_str()) == Some(id)) {
                                                list.push(item);
                                                if list.len() > 64 {
                                                    let drop_n = list.len() - 64;
                                                    list.drain(0..drop_n);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            "extension_ui_resolved" => {
                                if let Some(id) = v.get("id").and_then(|x| x.as_str()) {
                                    if let Ok(mut list) = st.pending_ui_reqs.lock() {
                                        list.retain(|x| x.get("id").and_then(|s| s.as_str()) != Some(id));
                                    }
                                }
                            }
                            "agent_settled" | "host_pi_exited" => {
                                clear_spawning(&st, &fl);
                                if let Ok(mut r) = st.running.lock() {
                                    r.remove(&fl);
                                }
                                if let Ok(mut pp) = st.pending_prompts.lock() {
                                    pp.remove(&fl);
                                }
                                if let Ok(mut list) = st.pending_ui_reqs.lock() {
                                    list.retain(|x| {
                                        x.get("file")
                                            .and_then(|s| s.as_str())
                                            .map(|s| s.to_lowercase() != fl)
                                            .unwrap_or(true)
                                    });
                                }
                                // 同步 Fries 多 Agent 团队成员完成态、真实 LLM 报错与最后回复摘要
                                let st_t = st.clone();
                                let f_t = f.clone();
                                let is_fail = kind == "host_pi_exited";
                                tokio::spawn(async move {
                                    let tid_opt = tokio::task::spawn_blocking(move || {
                                        if teams::find_fries_member_by_session(&f_t).is_none() {
                                            return None;
                                        }
                                        let (last_reply, err_msg) = teams::read_last_assistant_outcome(&f_t);
                                        teams::sync_member_turn_settled(&f_t, last_reply, err_msg, is_fail)
                                    })
                                    .await
                                    .ok()
                                    .flatten();
                                    if let Some(tid) = tid_opt {
                                        emit_team_update(&st_t, &tid);
                                    }
                                });
                            }
                            "message_start" | "message_end" => {
                                if let Some(msg) = v.get("message") {
                                    if msg.get("role").and_then(|r| r.as_str()) == Some("user") {
                                        let mt = msg_text_of(msg);
                                        let mt = mt.trim();
                                        if let Ok(mut pp) = st.pending_prompts.lock() {
                                            if let Some(list) = pp.get_mut(&fl) {
                                                list.retain(|(_, pm)| msg_text_of(pm).trim() != mt);
                                                if list.is_empty() {
                                                    pp.remove(&fl);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            }
        }
    });
}

async fn ws_loop(mut socket: WebSocket, st: Arc<AppState>) {
    let mut rx = st.hub.subscribe();
    eprintln!("[ws] 客户端已连接");
    loop {
        tokio::select! {
            ev = rx.recv() => {
                match ev {
                    Ok(v) => {
                        let text = v.to_string();
                        if socket.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(n)) => {
                        let _ = socket.send(Message::Text(json!({"type":"host_lagged","skipped":n}).to_string().into())).await;
                    }
                    Err(_) => break,
                }
            }
            incoming = socket.recv() => {
                if incoming.is_none() { break; }
            }
        }
    }
}

fn web_dir() -> std::path::PathBuf {
    if let Ok(p) = std::env::var("PI_DESK_WEB_DIR") {
        return std::path::PathBuf::from(p);
    }
    // 从 exe 所在目录逐级向上找含 index.html 的 web/dist（开发期 exe 在 host/target/release）
    let exe = std::env::current_exe().unwrap_or_default();
    let mut dir = exe.parent().map(|p| p.to_path_buf());
    for _ in 0..6 {
        let Some(d) = dir else { break };
        let candidate = d.join("web").join("dist");
        if candidate.join("index.html").is_file() {
            return candidate;
        }
        dir = d.parent().map(|p| p.to_path_buf());
    }
    std::path::PathBuf::from("web").join("dist")
}

async fn raw_body(body: Bytes) -> Bytes {
    body
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mut port: u16 = 7788;
    let mut binds: Vec<String> = vec!["127.0.0.1".into()];
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--port" | "-p" => {
                if let Some(v) = args.get(i + 1) {
                    port = v.parse().unwrap_or(port);
                }
                i += 2;
            }
            "--host" | "-H" => {
                if let Some(v) = args.get(i + 1) {
                    binds = v.split(',').map(|s| s.trim().to_string()).collect();
                }
                i += 2;
            }
            _ => i += 1,
        }
    }

    let (hub, _rx) = broadcast::channel::<Value>(8192);
    let (master_token, paired_devices) = auth_load();
    let st = Arc::new(AppState {
        pool: Arc::new(pi::Pool::new(hub.clone())),
        acp: Arc::new(acp::AcpManager::new(hub.clone())),
        hub: hub.clone(),
        token: master_token,
        msg_version: Arc::new(AtomicU64::new(0)),
        msg_cache: Arc::new(Mutex::new(HashMap::new())),
        archived: Arc::new(Mutex::new(archived_load())),
        projects: Arc::new(Mutex::new(projects_load())),
        devices: Arc::new(Mutex::new(paired_devices)),
        pair_code: Arc::new(Mutex::new(None)),
        pair_reqs: Arc::new(Mutex::new(HashMap::new())),
        running: Arc::new(Mutex::new(HashSet::new())),
        spawning: Arc::new(Mutex::new(HashSet::new())),
        pending_prompts: Arc::new(Mutex::new(HashMap::new())),
        pending_seq: AtomicU64::new(1),
        side: Arc::new(Mutex::new(side_load().0)),
        sidechats: Arc::new(Mutex::new(side_load().1)),
        active: Arc::new(Mutex::new(HashMap::new())),
        pending_ui_reqs: Arc::new(Mutex::new(Vec::new())),
    });
    spawn_hub_tracker(st.clone());
    spawn_team_watcher(st.clone());

    // 温备池预热：按大小写无关去重，把最近用过的 2 个项目提前拉起为 standby:<cwd>，
    // 首次发消息或新建会话时直接原子领养（升格为 sess:<file>），省掉 15~25s 冷启动。
    {
        let pool = st.pool.clone();
        tokio::spawn(async move {
            let mut seen: HashSet<String> = HashSet::new();
            let mut cwds: Vec<String> = Vec::new();
            let list = tokio::task::spawn_blocking(sessions::scan_sessions)
                .await
                .unwrap_or_default();
            for s in list {
                let norm = pi::normalize_cwd(&s.cwd);
                if norm.is_empty() || !seen.insert(norm) {
                    continue;
                }
                if !std::path::Path::new(&s.cwd).is_dir() {
                    continue;
                }
                cwds.push(s.cwd);
                if cwds.len() >= 2 {
                    break;
                }
            }
            for cwd in cwds {
                log(format!("预热温备 pi 进程：{}", cwd));
                pool.warm_standby(&cwd, MAX_PROCS).await;
            }
        });

    // 后台回收：每 60 秒扫一次，空闲超 IDLE_KILL_SECS 或超过 MAX_PROCS 的进程被淘汰
    {
        let st = st.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                let killed = st
                    .pool
                    .reap(
                        std::time::Duration::from_secs(IDLE_KILL_SECS),
                        MAX_PROCS,
                        &busy_files(&st),
                    )
                    .await;
                for k in killed {
                    log(format!("回收 pi 进程 {k}"));
                }
            }
        });
    }

    }

    let web = web_dir();
    log(format!("前端目录：{}（/）", web.display()));

    let api = Router::new()
        .route("/health", get(health))
        .route("/backends", get(list_backends_handler))
        .route("/sessions", get(list_sessions))
        .route("/sessions/{id}/stats", get(session_stats))
        .route("/open", post(open_session))
        .route("/session/context", post(session_context))
        .route("/fork", post(fork_session_handler))
        .route("/wait", post(wait_session))
        .route("/new", post(new_session))
        .route("/prompt", post(prompt))
        .route("/abort", post(abort))
        .route("/clear-queue", post(clear_queue_handler))
        .route("/model", post(set_model))
        .route("/mode", post(set_mode))
        .route("/thinking", post(set_thinking))
        .route("/models", get(models))
        .route("/commands", get(commands))
        .route("/slash", post(slash))
        .route("/messages", post(get_messages))
        .route("/sessionstats", post(get_session_stats))
        .route("/ui", post(ui_response))
        .route("/raw", post(raw_body))
        .route("/token", get(token_handler))
        .route("/devices", get(list_devices))
        .route("/devices/code", post(create_pair_code))
        .route("/devices/approve", post(approve_pair_request))
        .route("/devices/revoke", post(revoke_device))
        .route("/archived", get(list_archived))
        .route("/projects", get(list_projects))
        .route("/projects/add", post(add_project))
        .route("/projects/remove", post(remove_project))
        .route("/projects/dirs", get(list_project_dirs))
        .route("/projects/pick", post(pick_project_folder))
        .route("/rename", post(rename_session))
        .route("/archive", post(set_archive))
        .route("/sidechats", get(list_sidechats))
        .route("/sidechat/register", post(register_sidechat))
        .route("/sidechat/delete", post(delete_sidechat))
        .route("/files", get(list_files))
        .route("/git", get(git_status))
        .route("/git/revert", post(git_revert))
        .route("/worktrees", get(list_worktrees_handler))
        .route("/worktree/sizes", get(worktree_sizes_handler))
        .route("/worktree/branches", get(worktree_branches_handler))
        .route("/worktree/create", post(create_worktree_handler))
        .route("/worktree/diff", post(diff_worktree_handler))
        .route("/worktree/merge", post(merge_worktree_handler))
        .route("/worktree/remove", post(remove_worktree_handler))
        .route("/attention", get(get_attention))
        .route("/file", get(read_file))
        .route("/file/open", post(open_local_file))
        .route("/clipboard/files", get(read_clipboard_files))
        .route("/doc-preview", get(read_doc_preview))
        .route("/media", get(read_media))
        .route("/diff", get(read_diff))
        .route("/mcp", get(get_mcp_config).post(save_mcp_config))
        .route("/backends/config", get(get_backends_config).post(save_backends_config))
        .route("/activity", get(get_activity))
        .route("/teams", get(list_teams_handler).post(create_team_handler))
        .route("/teams/{id}", get(get_team_handler))
        .route("/teams/{id}/update", post(update_team_handler))
        .route("/teams/{id}/launch", post(launch_team_handler))
        .route("/teams/{id}/pause", post(pause_team_handler))
        .route("/teams/{id}/resume", post(resume_team_handler))
        .route("/teams/{id}/message", post(team_message_handler))
        .route("/teams/{id}/tasks", post(team_tasks_handler))
        .route("/teams/{id}/member/{member_id}/transcript", get(team_member_transcript_handler))
        .route("/teams/{id}/delete", post(delete_team_handler))
        .route("/teams/{id}/wait", post(wait_team_handler))
        .with_state(st.clone())
        .layer(axum::extract::DefaultBodyLimit::max(32 * 1024 * 1024))
        .layer(middleware::from_fn_with_state(st.clone(), api_guard));

    let index = web.join("index.html");
    if !index.is_file() {
        log(format!("警告：未找到 {}，请先在 web/ 目录执行 pnpm build", index.display()));
    }
    let pair_api = Router::new()
        .route("/status", get(pair_status))
        .route("/code", post(pair_with_code))
        .route("/request", post(pair_request_start))
        .route("/poll", get(pair_request_poll))
        .with_state(st.clone());

    let app = Router::new()
        .nest("/api/pair", pair_api)
        .nest("/api", api)
        .route("/ws", get(ws_handler))
        .fallback_service(ServeDir::new(web).fallback(tower_http::services::ServeFile::new(index)));
    let app = app
        // 静态 UI 不缓存：改了 CSS/JS 刷新即生效
        .layer(middleware::from_fn(no_cache_static))
        .with_state(st.clone());

    log(format!("配对 token：{}", st.token));
    // 可选额外监听端口（通过环境变量 PI_DESK_PORT2 指定）
    let mut ports = vec![port];
    if let Ok(p2) = std::env::var("PI_DESK_PORT2") {
        if let Ok(n) = p2.trim().parse::<u16>() {
            if !ports.contains(&n) {
                ports.push(n);
            }
        }
    }
    for b in &binds {
      for port in &ports {
        let addr = format!("{}:{}", b, port);
        let listener = match tokio::net::TcpListener::bind(&addr).await {
            Ok(l) => l,
            Err(e) => {
                log(format!("绑定 {addr} 失败：{e}"));
                continue;
            }
        };
        log(format!("监听 http://{addr}/"));
        let app = app.clone();
        tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        });
      }
    }

    // 等待 Ctrl+C
    let _ = tokio::signal::ctrl_c().await;
    log("退出中，关闭 pi 子进程…");
    let killed = st
        .pool
        .reap(
            std::time::Duration::from_secs(IDLE_KILL_SECS),
            MAX_PROCS,
            &busy_files(&st),
        )
        .await;
    for k in killed {
        log(format!("回收 pi 进程 {k}"));
    }
    st.pool.shutdown_all().await;
    st.acp.shutdown_all().await;
}
