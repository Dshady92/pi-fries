// pi 子进程管理：会话级独立进程 + 项目温备池领养（--mode rpc，NDJSON over stdio）
use serde_json::{json, Value};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{broadcast, oneshot, Mutex};

pub type Event = Value;

#[cfg(windows)]
pub(crate) mod win_job {
    use std::ffi::c_void;

    type Handle = *mut c_void;
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    const PROCESS_SET_QUOTA: u32 = 0x0100;
    const PROCESS_TERMINATE: u32 = 0x0001;

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(lp_job_attributes: *mut c_void, lp_name: *const u16) -> Handle;
        fn SetInformationJobObject(
            h_job: Handle,
            job_object_information_class: u32,
            lp_job_object_information: *const c_void,
            cb_job_object_information_length: u32,
        ) -> i32;
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> Handle;
        fn AssignProcessToJobObject(h_job: Handle, h_process: Handle) -> i32;
        fn TerminateJobObject(h_job: Handle, u_exit_code: u32) -> i32;
        fn CloseHandle(h_object: Handle) -> i32;
    }

    /// 绑定到单个 pi 子进程树的 Windows Job Object：
    /// 1) 主动 kill 或 Drop 时 TerminateJobObject 连同 MCP/shell 子进程整树清理
    /// 2) host 意外退出时 KILL_ON_JOB_CLOSE 由内核自动回收全部子进程
    pub struct ProcessJob(Handle);

    unsafe impl Send for ProcessJob {}
    unsafe impl Sync for ProcessJob {}

    impl ProcessJob {
        pub fn attach(pid: u32) -> Option<Self> {
            unsafe {
                let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
                if job.is_null() {
                    return None;
                }
                let mut info = JobObjectExtendedLimitInformation::default();
                info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    job,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                    (&info as *const JobObjectExtendedLimitInformation).cast(),
                    std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
                );
                if ok == 0 {
                    CloseHandle(job);
                    return None;
                }
                let proc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
                if proc.is_null() {
                    CloseHandle(job);
                    return None;
                }
                let assigned = AssignProcessToJobObject(job, proc);
                CloseHandle(proc);
                if assigned == 0 {
                    CloseHandle(job);
                    return None;
                }
                Some(Self(job))
            }
        }

        pub fn terminate(&self) {
            unsafe {
                if !self.0.is_null() {
                    TerminateJobObject(self.0, 1);
                }
            }
        }
    }

    impl Drop for ProcessJob {
        fn drop(&mut self) {
            unsafe {
                if !self.0.is_null() {
                    CloseHandle(self.0);
                    self.0 = std::ptr::null_mut();
                }
            }
        }
    }
}

pub struct PiProc {
    pub cwd: String,
    stdin: Mutex<ChildStdin>,
    child: Mutex<Child>,
    #[cfg(windows)]
    job: Mutex<Option<win_job::ProcessJob>>,
    pending: Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>>,
    pub events: broadcast::Sender<Event>,
    next_id: AtomicU64,
    /// 最近一次 switch_session / new_session 绑定的文件路径
    pub session_file: Mutex<Option<String>>,
    /// 进程标识：sess:<会话文件> / standby:<项目> / side:<父会话>。领养后可原子切换
    key: RwLock<String>,
    pub alive: AtomicU64, // 1 = alive, 0 = dead
    /// 最近一次被使用的时间（LRU / 空闲回收）
    pub last_used: Mutex<std::time::Instant>,
}

fn pi_cli_path() -> (String, bool) {
    if let Ok(p) = std::env::var("PI_DESK_PI_CLI") {
        let is_rpc_entry = p.to_ascii_lowercase().ends_with("rpc-entry.js");
        return (p, is_rpc_entry);
    }
    // 1. Pi 托管安装（~/.pi/agent/install/releases/<current-version>/...）
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let agent_dir = std::path::PathBuf::from(home).join(".pi").join("agent");
        let current_file = agent_dir.join("install").join("current-version");
        if let Ok(ver) = std::fs::read_to_string(&current_file) {
            let ver = ver.trim();
            if !ver.is_empty() && !ver.contains('/') && !ver.contains('\\') && ver != "." && ver != ".." {
                let bundle = agent_dir
                    .join("install")
                    .join("releases")
                    .join(ver)
                    .join("node_modules")
                    .join("@earendil-works")
                    .join("pi-coding-agent")
                    .join("dist")
                    .join("bundle");
                let rpc_entry = bundle.join("rpc-entry.js");
                if rpc_entry.is_file() {
                    return (rpc_entry.to_string_lossy().to_string(), true);
                }
                let cli = bundle.join("cli.js");
                if cli.is_file() {
                    return (cli.to_string_lossy().to_string(), false);
                }
            }
        }
        let launcher = agent_dir.join("bin").join("pi-launcher.js");
        if launcher.is_file() {
            return (launcher.to_string_lossy().to_string(), false);
        }
    }
    // 2. npm 全局安装（Windows %APPDATA%\npm\...）
    if let Ok(appdata) = std::env::var("APPDATA") {
        let base = format!(
            "{}\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle",
            appdata
        );
        let rpc_entry = format!("{base}\\rpc-entry.js");
        if std::path::Path::new(&rpc_entry).exists() {
            return (rpc_entry, true);
        }
        let cli = format!("{base}\\cli.js");
        if std::path::Path::new(&cli).exists() {
            return (cli, false);
        }
    }
    // 3. 兜底：交给 PATH 里的 pi
    ("pi".to_string(), false)
}

/// 为 Node 22+ 生成零侵入 ESM 重定向 Hook：
/// 避免扩展 import "@earendil-works/pi-coding-agent" 时加载未打包的 dist/index.js（13.8s）或父目录遗留旧版本（5.5s），
/// 直接复用到与 rpc-entry.js 共享内存 chunk 缓存的 dist/bundle/index.js，可为全量启动立省 ~12s。
fn ensure_pi_fast_hook() -> Option<String> {
    let dir = std::env::var("LOCALAPPDATA")
        .map(|p| std::path::PathBuf::from(p).join("pi-desk"))
        .unwrap_or_else(|_| std::env::temp_dir().join("pi-desk"));
    let _ = std::fs::create_dir_all(&dir);
    let hook_path = dir.join("pi-fast-hook.mjs");
    const HOOK_SRC: &str = r#"import { pathToFileURL } from "node:url";
const target = process.env.PI_DESK_BUNDLE_INDEX;
if (target) {
  try {
    const mod = await import("node:module");
    if (typeof mod.registerHooks === "function") {
      const bundleUrl = pathToFileURL(target).href;
      mod.registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "@earendil-works/pi-coding-agent") {
            return { url: bundleUrl, shortCircuit: true };
          }
          return nextResolve(specifier, context);
        },
      });
    }
  } catch {}
}
"#;
    let need_write = std::fs::read_to_string(&hook_path)
        .map(|s| s != HOOK_SRC)
        .unwrap_or(true);
    if need_write && std::fs::write(&hook_path, HOOK_SRC).is_err() {
        return None;
    }
    let norm = hook_path.to_string_lossy().replace('\\', "/");
    let url = if norm.starts_with('/') {
        format!("file://{norm}")
    } else {
        format!("file:///{norm}")
    };
    Some(url)
}

impl PiProc {
    pub async fn spawn(
        cwd: &str,
        key: &str,
        hub: broadcast::Sender<Value>,
    ) -> std::io::Result<Arc<Self>> {
        // 只有真正需要冷启动会话/侧聊进程时才通知前端；温备进程（standby:*）静默拉起
        if key.starts_with("sess:") || key.starts_with("side:") {
            let _ = hub.send(json!({
                "type": "host_spawning",
                "cwd": cwd.to_string(),
                "key": key.to_string(),
            }));
        }
        let (cli, is_rpc_entry) = pi_cli_path();
        let mut bundle_index_env: Option<String> = None;
        let mut cmd = if cli.ends_with(".js") {
            let mut c = Command::new(std::env::var("PI_DESK_NODE").unwrap_or_else(|_| "node".into()));
            if is_rpc_entry {
                if let Some(parent) = std::path::Path::new(&cli).parent() {
                    let bundle_idx = parent.join("index.js");
                    if bundle_idx.is_file() {
                        if let Some(hook_url) = ensure_pi_fast_hook() {
                            c.arg("--import").arg(hook_url);
                            bundle_index_env = Some(bundle_idx.to_string_lossy().to_string());
                        }
                    }
                }
            }
            c.arg(&cli);
            c
        } else {
            Command::new(&cli)
        };
        if !is_rpc_entry {
            cmd.arg("--mode").arg("rpc");
        }
        cmd.current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env("NO_COLOR", "1");
        if let Some(idx) = bundle_index_env {
            cmd.env("PI_DESK_BUNDLE_INDEX", idx);
        }
        // Rust 项目：worktree 内的 Agent 共享主仓 CARGO_TARGET_DIR，避免多份 target/ 撑爆磁盘
        for (k, v) in crate::worktree::agent_env(cwd) {
            cmd.env(k, v);
        }
        if std::env::var_os("NODE_COMPILE_CACHE").is_none() {
            let cache_dir = std::env::var("LOCALAPPDATA")
                .map(|p| std::path::PathBuf::from(p).join("pi-desk").join("node-compile-cache"))
                .unwrap_or_else(|_| std::env::temp_dir().join("pi-desk-node-compile-cache"));
            let _ = std::fs::create_dir_all(&cache_dir);
            cmd.env("NODE_COMPILE_CACHE", cache_dir);
        }
        #[cfg(windows)]
        {
            // 避免弹出控制台窗口
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn()?;
        #[cfg(windows)]
        let job = child.id().and_then(win_job::ProcessJob::attach);

        let stdin = child.stdin.take().expect("stdin");
        let stdout = child.stdout.take().expect("stdout");
        let stderr = child.stderr.take().expect("stderr");

        let (tx, _rx) = broadcast::channel::<Event>(4096);
        let proc = Arc::new(PiProc {
            cwd: cwd.to_string(),
            stdin: Mutex::new(stdin),
            child: Mutex::new(child),
            #[cfg(windows)]
            job: Mutex::new(job),
            pending: Arc::new(Mutex::new(HashMap::new())),
            events: tx.clone(),
            next_id: AtomicU64::new(1),
            session_file: Mutex::new(None),
            key: RwLock::new(key.to_string()),
            alive: AtomicU64::new(1),
            last_used: Mutex::new(std::time::Instant::now()),
        });

        // stdout 读取
        {
            let p = proc.clone();
            let tx = tx.clone();
            let cwd_for_task = cwd.to_string();
            let hub = hub.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let line = line.trim();
                    if line.is_empty() {
                        continue;
                    }
                    let Ok(v) = serde_json::from_str::<Value>(line) else {
                        let _ = tx.send(json!({"type":"host_log","stream":"stdout","text":line}));
                        continue;
                    };
                    p.touch().await;
                    if v.get("type").and_then(|t| t.as_str()) == Some("response") {
                        let id = v.get("id").and_then(|i| i.as_str()).unwrap_or("").to_string();
                        let sender = p.pending.lock().await.remove(&id);
                        if let Some(s) = sender {
                            let _ = s.send(v);
                        } else {
                            let _ = tx.send(v);
                        }
                        continue;
                    }
                    let tagged = {
                        let mut t = v.clone();
                        let cur_key = p.key();
                        let sf = p
                            .session_file
                            .lock()
                            .await
                            .clone()
                            .or_else(|| cur_key.strip_prefix("sess:").map(|x| x.to_string()));
                        if let Some(o) = t.as_object_mut() {
                            o.insert("cwd".into(), Value::String(cwd_for_task.clone()));
                            if let Some(f) = sf {
                                o.insert("file".into(), Value::String(f));
                            }
                        }
                        t
                    };
                    let _ = tx.send(v);
                    let _ = hub.send(tagged);
                }
                p.alive.store(0, Ordering::SeqCst);
                let _ = tx.send(json!({"type":"host_pi_exited"}));
                let cur_key = p.key();
                let sf = p
                    .session_file
                    .lock()
                    .await
                    .clone()
                    .or_else(|| cur_key.strip_prefix("sess:").map(|x| x.to_string()));
                let mut exited = json!({"type":"host_pi_exited","cwd":cwd_for_task});
                if let (Some(o), Some(f)) = (exited.as_object_mut(), sf) {
                    o.insert("file".into(), Value::String(f));
                }
                let _ = hub.send(exited);
            });
        }

        // stderr 读取：作为启动进度输出
        {
            let tx = tx.clone();
            let hub2 = hub.clone();
            let cwd2 = cwd.to_string();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let _ = tx.send(json!({"type":"host_log","stream":"stderr","text":line}));
                    let _ = hub2.send(
                        json!({"type":"host_log","stream":"stderr","text":line,"cwd":cwd2.clone()}),
                    );
                }
            });
        }

        Ok(proc)
    }

    pub fn key(&self) -> String {
        self.key.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn set_key(&self, new_key: &str) {
        if let Ok(mut g) = self.key.write() {
            *g = new_key.to_string();
        }
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst) == 1
    }

    /// 记录一次使用
    pub async fn touch(&self) {
        *self.last_used.lock().await = std::time::Instant::now();
    }

    /// 空闲了多久
    pub async fn idle_for(&self) -> std::time::Duration {
        self.last_used.lock().await.elapsed()
    }

    /// 发送命令并等待对应 response
    pub async fn request(&self, mut cmd: Value, timeout_ms: u64) -> Result<Value, String> {
        if !self.is_alive() {
            return Err("pi 进程未运行".into());
        }
        let id = format!("r{}", self.next_id.fetch_add(1, Ordering::SeqCst));
        if let Some(obj) = cmd.as_object_mut() {
            obj.insert("id".into(), Value::String(id.clone()));
        }
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id.clone(), tx);
        self.write_line(&cmd).await?;
        match tokio::time::timeout(std::time::Duration::from_millis(timeout_ms), rx).await {
            Ok(Ok(v)) => {
                if v.get("success").and_then(|s| s.as_bool()) == Some(false) {
                    Err(v
                        .get("error")
                        .and_then(|e| e.as_str())
                        .unwrap_or("未知错误")
                        .to_string())
                } else {
                    Ok(v)
                }
            }
            Ok(Err(_)) => Err("响应通道已关闭".into()),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                Err(format!(
                    "等待 {} 响应超时（{}ms）",
                    cmd.get("type").and_then(|t| t.as_str()).unwrap_or("?"),
                    timeout_ms
                ))
            }
        }
    }

    /// 不等待响应，直接发送（如 extension_ui_response）
    pub async fn send(&self, cmd: &Value) -> Result<(), String> {
        self.write_line(cmd).await
    }

    async fn write_line(&self, cmd: &Value) -> Result<(), String> {
        let mut line = serde_json::to_string(cmd).map_err(|e| e.to_string())?;
        line.push('\n');
        let mut g = self.stdin.lock().await;
        g.write_all(line.as_bytes())
            .await
            .map_err(|e| format!("写入 pi stdin 失败: {e}"))?;
        g.flush().await.map_err(|e| format!("flush 失败: {e}"))?;
        Ok(())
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

/// 统一 cwd 写法：正斜杠转反斜杠、去尾部分隔符、统一小写
pub fn normalize_cwd(cwd: &str) -> String {
    let s = cwd.trim().replace('/', "\\");
    s.trim_end_matches('\\').to_ascii_lowercase()
}

pub fn standby_key(cwd: &str) -> String {
    format!("standby:{}", normalize_cwd(cwd))
}

pub fn standby_slot_key(cwd: &str, slot: usize) -> String {
    if slot == 0 {
        standby_key(cwd)
    } else {
        format!("standby:{}#{}", normalize_cwd(cwd), slot)
    }
}

pub fn is_standby_key_for(key: &str, cwd: &str) -> bool {
    let base = standby_key(cwd);
    if key == base {
        return true;
    }
    key.strip_prefix(&base)
        .map(|rest| rest.starts_with('#'))
        .unwrap_or(false)
}

/// 进程池：
/// - `sess:<file>`：会话级执行进程，并行对话互不打断
/// - `standby:<norm_cwd>`：项目温备进程，被 `/prompt` 或 `/new` 领养后立即升格为 `sess:<file>`
/// - `side:<parent>`：侧聊新建中临时键，建完立即升格为 `sess:<side_file>`
pub struct Pool {
    procs: Mutex<HashMap<String, Arc<PiProc>>>,
    spawning: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    hub: broadcast::Sender<Value>,
}

impl Pool {
    pub fn new(hub: broadcast::Sender<Value>) -> Self {
        Self {
            procs: Mutex::new(HashMap::new()),
            spawning: Mutex::new(HashMap::new()),
            hub,
        }
    }

    async fn spawn_lock(&self, key: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut g = self.spawning.lock().await;
        g.entry(key.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    /// 在已持锁的 map 中挑选并原子领养同项目的任意存活温备进程（优先最早拉起的槽位，命中率更高）
    fn take_standby_locked(
        g: &mut HashMap<String, Arc<PiProc>>,
        cwd: &str,
        target: &str,
    ) -> Option<Arc<PiProc>> {
        if is_standby_key_for(target, cwd) {
            return None;
        }
        let mut standby_keys: Vec<String> = g
            .keys()
            .filter(|k| is_standby_key_for(k, cwd))
            .cloned()
            .collect();
        standby_keys.sort();
        for sb_key in standby_keys {
            if let Some(p) = g.remove(&sb_key) {
                if p.is_alive() {
                    p.set_key(target);
                    g.insert(target.to_string(), p.clone());
                    return Some(p);
                }
            }
        }
        None
    }

    /// 获取目标进程；若目标不存在，优先原子领养同项目的任意 `standby:<cwd>[#slot]` 温备进程，
    /// 省掉 15~25s 冷启动。返回 `(proc, adopted_standby)`。
    pub async fn get_or_adopt(&self, cwd: &str, key: &str) -> Result<(Arc<PiProc>, bool), String> {
        let owned = if key.trim().is_empty() {
            standby_key(cwd)
        } else {
            key.trim().to_string()
        };
        let target = owned.as_str();

        // 1) 快速路径：命中已有进程或直接领养任意同项目温备进程
        {
            let mut g = self.procs.lock().await;
            if let Some(p) = g.get(target) {
                if p.is_alive() {
                    let p = p.clone();
                    drop(g);
                    p.touch().await;
                    return Ok((p, false));
                }
                g.remove(target);
            }
            if let Some(p) = Self::take_standby_locked(&mut g, cwd, target) {
                drop(g);
                p.touch().await;
                return Ok((p, true));
            }
        }

        // 2) 防止同 key 并发重复启动
        let lock = self.spawn_lock(target).await;
        let _guard = lock.lock().await;
        {
            let mut g = self.procs.lock().await;
            if let Some(p) = g.get(target) {
                if p.is_alive() {
                    let p = p.clone();
                    drop(g);
                    p.touch().await;
                    return Ok((p, false));
                }
                g.remove(target);
            }
            if let Some(p) = Self::take_standby_locked(&mut g, cwd, target) {
                drop(g);
                p.touch().await;
                return Ok((p, true));
            }
        }

        let p = PiProc::spawn(cwd, target, self.hub.clone())
            .await
            .map_err(|e| format!("启动 pi 失败: {e}"))?;
        self.procs.lock().await.insert(target.to_string(), p.clone());
        Ok((p, false))
    }

    pub async fn get_or_spawn(&self, cwd: &str, key: &str) -> Result<Arc<PiProc>, String> {
        self.get_or_adopt(cwd, key).await.map(|(p, _)| p)
    }

    /// 优先复用同项目任意已存活进程（适合 /commands 等只读元信息查询），否则拉起温备进程
    pub async fn get_any_for_cwd_or_spawn(&self, cwd: &str) -> Result<Arc<PiProc>, String> {
        let target_cwd = normalize_cwd(cwd);
        {
            let g = self.procs.lock().await;
            // 优先选同项目温备进程，避免打扰正在流式输出的会话进程
            for (k, p) in g.iter() {
                if is_standby_key_for(k, cwd) && p.is_alive() {
                    return Ok(p.clone());
                }
            }
            for p in g.values() {
                if p.is_alive() && normalize_cwd(&p.cwd) == target_cwd {
                    return Ok(p.clone());
                }
            }
        }
        self.get_or_spawn(cwd, "").await
    }

    /// 将进程从临时/温备键原子升格为正式会话键（例如 `/new` 建完直接绑定 `sess:<file>`）
    pub async fn promote(&self, from_key: &str, to_key: &str, session_file: Option<String>) {
        if from_key == to_key {
            if let Some(p) = self.peek(to_key).await {
                *p.session_file.lock().await = session_file;
            }
            return;
        }
        let moved = {
            let mut g = self.procs.lock().await;
            if let Some(p) = g.remove(from_key) {
                if p.is_alive() {
                    p.set_key(to_key);
                    g.insert(to_key.to_string(), p.clone());
                    Some(p)
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some(p) = moved {
            *p.session_file.lock().await = session_file;
            p.touch().await;
        }
    }

    /// 静默预热指定项目的单个温备槽位（若已存在或总数已达上限则跳过）
    pub async fn warm_standby_slot(&self, cwd: &str, slot: usize, max_procs: usize) {
        if cwd.trim().is_empty() || !std::path::Path::new(cwd).is_dir() {
            return;
        }
        let sb_key = standby_slot_key(cwd, slot);
        {
            let g = self.procs.lock().await;
            if let Some(p) = g.get(&sb_key) {
                if p.is_alive() {
                    return;
                }
            }
            let alive_cnt = g.values().filter(|p| p.is_alive()).count();
            if alive_cnt >= max_procs {
                return;
            }
        }
        let lock = self.spawn_lock(&sb_key).await;
        let Ok(_guard) = lock.try_lock() else {
            return;
        };
        {
            let g = self.procs.lock().await;
            if let Some(p) = g.get(&sb_key) {
                if p.is_alive() {
                    return;
                }
            }
            let alive_cnt = g.values().filter(|p| p.is_alive()).count();
            if alive_cnt >= max_procs {
                return;
            }
        }
        if let Ok(p) = PiProc::spawn(cwd, &sb_key, self.hub.clone()).await {
            self.procs.lock().await.insert(sb_key, p);
        }
    }

    /// 静默预热指定项目的默认温备进程（slot 0）
    pub async fn warm_standby(&self, cwd: &str, max_procs: usize) {
        self.warm_standby_slot(cwd, 0, max_procs).await;
    }

    /// 批量并行预热指定项目的多个温备槽位（如多 Agent 团队审阅期按 Pi 成员数提前备好）
    pub async fn warm_standby_n(self: &Arc<Self>, cwd: &str, desired: usize, max_procs: usize) {
        if desired == 0 || cwd.trim().is_empty() || !std::path::Path::new(cwd).is_dir() {
            return;
        }
        let target_n = desired.min(max_procs);
        let mut handles = Vec::new();
        for slot in 0..target_n {
            let pool = self.clone();
            let cwd_c = cwd.to_string();
            handles.push(tokio::spawn(async move {
                pool.warm_standby_slot(&cwd_c, slot, max_procs).await;
            }));
        }
        for h in handles {
            let _ = h.await;
        }
    }

    /// 当前指定项目已存活的温备进程数
    pub async fn standby_count(&self, cwd: &str) -> usize {
        let g = self.procs.lock().await;
        g.iter()
            .filter(|(k, p)| is_standby_key_for(k, cwd) && p.is_alive())
            .count()
    }

    /// 是否已有可立即领养的温备进程
    pub async fn peek_standby(&self, cwd: &str) -> Option<Arc<PiProc>> {
        let g = self.procs.lock().await;
        g.iter()
            .find(|(k, p)| is_standby_key_for(k, cwd) && p.is_alive())
            .map(|(_, p)| p.clone())
    }

    /// 已存在的进程（不会 spawn）
    pub async fn peek(&self, key: &str) -> Option<Arc<PiProc>> {
        let g = self.procs.lock().await;
        g.get(key).filter(|p| p.is_alive()).cloned()
    }

    pub async fn all_pairs(&self) -> Vec<(String, Arc<PiProc>)> {
        self.procs
            .lock()
            .await
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect()
    }

    /// 结束并移除当前会话及同项目全部温备进程，用于 /reload 重新加载扩展/技能/配置
    pub async fn reload_for(&self, cwd: &str, session_key: Option<&str>) -> usize {
        let mut to_kill = Vec::new();
        {
            let mut g = self.procs.lock().await;
            let mut keys: Vec<String> = g
                .keys()
                .filter(|k| is_standby_key_for(k, cwd))
                .cloned()
                .collect();
            if let Some(sk) = session_key.filter(|s| !s.is_empty()) {
                if !keys.iter().any(|k| k == sk) {
                    keys.push(sk.to_string());
                }
            }
            for k in &keys {
                if let Some(p) = g.remove(k) {
                    to_kill.push(p);
                }
            }
        }
        let n = to_kill.len();
        for p in to_kill {
            p.kill().await;
        }
        n
    }

    /// 回收：空闲超过 idle 的杀掉；进程数超过 max 时按 LRU 淘汰
    /// busy 里列出的会话正在跑，永不回收
    pub async fn reap(&self, idle: std::time::Duration, max: usize, busy: &[String]) -> Vec<String> {
        let mut killed = Vec::new();
        // (key, proc, idle_for, is_busy, is_standby, already_killed)
        let mut candidates: Vec<(String, Arc<PiProc>, std::time::Duration, bool, bool, bool)> =
            Vec::new();
        for (k, p) in self.all_pairs().await {
            if !p.is_alive() {
                killed.push(k.clone());
                continue;
            }
            let idle_for = p.idle_for().await;
            let is_standby = k.starts_with("standby:");
            // 刚用过的会话进程 180s 内绝不回收，防止流式/工具执行间隙误杀
            let recently_used = !is_standby && idle_for < std::time::Duration::from_secs(180);
            let kl = k.to_lowercase();
            let is_busy = recently_used || busy.iter().any(|f| kl.contains(&f.to_lowercase()));
            candidates.push((k, p, idle_for, is_busy, is_standby, false));
        }
        // 1) 空闲超时
        for c in candidates.iter_mut() {
            if !c.3 && c.2 >= idle {
                c.1.kill().await;
                c.5 = true;
                killed.push(c.0.clone());
            }
        }
        // 2) 数量上限：优先淘汰空闲温备进程，再按空闲时长倒序淘汰普通会话进程
        let alive: Vec<&(String, Arc<PiProc>, std::time::Duration, bool, bool, bool)> =
            candidates.iter().filter(|c| !c.5).collect();
        if alive.len() > max {
            let mut sorted = alive;
            sorted.sort_by(|a, b| b.4.cmp(&a.4).then_with(|| b.2.cmp(&a.2)));
            let mut overflow = sorted.len() - max;
            for c in sorted {
                if overflow == 0 {
                    break;
                }
                if c.3 {
                    continue;
                }
                c.1.kill().await;
                killed.push(c.0.clone());
                overflow -= 1;
            }
        }
        if !killed.is_empty() {
            let mut g = self.procs.lock().await;
            for k in &killed {
                g.remove(k);
            }
        }
        killed
    }

    pub async fn shutdown_all(&self) {
        for (_, p) in self.all_pairs().await {
            p.kill().await;
        }
        self.procs.lock().await.clear();
    }
}
