//! pi-desk 桌面壳：只负责开窗口、托盘、单实例，并在需要时拉起 pi-desk-host。
//! 界面和接口都由 host 提供（与 Verre 的做法一致：窗口加载核心服务的本地地址）。

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::webview::NewWindowResponse;
use tauri::{Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};

const PORT: u16 = 7788;
const DEFAULT_HOSTS: &str = "127.0.0.1";

/// 本壳拉起的 host；复用已在运行的 host 时为 None，退出时不会杀掉别人启动的进程
struct HostChild(Mutex<Option<Child>>);

/// 极简 HTTP GET，只用于探活和取 token，避免引入 HTTP 客户端依赖
fn http_get(path: &str) -> Option<String> {
    let addr: SocketAddr = ([127, 0, 0, 1], PORT).into();
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(800)).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    write!(s, "GET {path} HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").ok()?;
    let mut raw = Vec::new();
    s.read_to_end(&mut raw).ok()?;
    let text = String::from_utf8_lossy(&raw).to_string();
    let (head, body) = text.split_once("\r\n\r\n")?;
    let ok = head.lines().next().map(|l| l.contains(" 200 ")).unwrap_or(false);
    if ok {
        Some(body.to_string())
    } else {
        None
    }
}

/// 找 host 可执行文件：环境变量 > 与壳同目录 > 向上找 host/target/release
fn host_exe() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("PI_DESK_HOST_EXE") {
        let p = PathBuf::from(p);
        if p.exists() {
            return Some(p);
        }
    }
    let exe = std::env::current_exe().ok()?;
    let side = exe.with_file_name("pi-desk-host.exe");
    if side.exists() {
        return Some(side);
    }
    for anc in exe.ancestors() {
        let c = anc.join("host").join("target").join("release").join("pi-desk-host.exe");
        if c.exists() {
            return Some(c);
        }
    }
    None
}

/// host 已在运行就复用；否则拉起并等它就绪（最多 30 秒）
fn ensure_host() -> Result<Option<Child>, String> {
    if http_get("/api/health").is_some() {
        return Ok(None);
    }
    let exe = host_exe().ok_or_else(|| {
        "找不到 pi-desk-host.exe。请先在 host/ 目录执行 cargo build --release，或设置 PI_DESK_HOST_EXE。".to_string()
    })?;
    // 工程目录（含 web/dist/）作为工作目录和日志位置；找不到就用 host 所在目录
    let root = exe
        .ancestors()
        .find(|p| p.join("web").join("dist").join("index.html").exists())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| exe.parent().map(|p| p.to_path_buf()).unwrap_or_default());
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(root.join("host.log"))
        .map_err(|e| format!("打开 host.log 失败：{e}"))?;
    let log2 = log.try_clone().map_err(|e| e.to_string())?;
    let port = PORT.to_string();
    let hosts = std::env::var("PI_DESK_HOSTS")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_HOSTS.to_string());
    let mut cmd = Command::new(&exe);
    cmd.args(["--port", port.as_str(), "--host", hosts.as_str()])
        .current_dir(&root)
        .stdin(Stdio::null())
        .stdout(log)
        .stderr(log2);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("启动 host 失败：{e}"))?;
    let t0 = Instant::now();
    while t0.elapsed() < Duration::from_secs(30) {
        if http_get("/api/health").is_some() {
            return Ok(Some(child));
        }
        if let Ok(Some(st)) = child.try_wait() {
            return Err(format!("host 启动后立即退出（{st}），详见 host.log"));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    let _ = child.kill();
    Err("host 30 秒内未就绪，详见 host.log".into())
}

fn token() -> String {
    http_get("/api/token")
        .and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok())
        .and_then(|v| v.get("token").and_then(|t| t.as_str()).map(String::from))
        .unwrap_or_default()
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// 判断是否属于 Fries 自身界面或内置协议（允许在主窗口内直接导航）
fn is_app_url(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "about" | "blob" | "data" => true,
        "http" | "https" => {
            let host = url.host_str().unwrap_or("");
            if host.eq_ignore_ascii_case("tauri.localhost") {
                return true;
            }
            (host == "127.0.0.1" || host.eq_ignore_ascii_case("localhost")) && url.port() == Some(PORT)
        }
        _ => false,
    }
}

/// 仅允许安全外部协议，交给系统默认浏览器/邮件客户端打开
fn open_external_url(url: &Url) {
    if !matches!(url.scheme(), "http" | "https" | "mailto") {
        return;
    }
    let target = url.as_str().to_string();
    std::thread::spawn(move || {
        #[cfg(windows)]
        {
            use std::ffi::{c_void, OsStr};
            use std::os::windows::ffi::OsStrExt;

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

            let op: Vec<u16> = OsStr::new("open").encode_wide().chain(std::iter::once(0)).collect();
            let wide_url: Vec<u16> = OsStr::new(&target).encode_wide().chain(std::iter::once(0)).collect();
            const SW_SHOWNORMAL: i32 = 1;
            unsafe {
                ShellExecuteW(
                    std::ptr::null_mut(),
                    op.as_ptr(),
                    wide_url.as_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    SW_SHOWNORMAL,
                );
            }
        }
        #[cfg(target_os = "macos")]
        {
            let _ = Command::new("open").arg(&target).spawn();
        }
        #[cfg(all(not(windows), not(target_os = "macos")))]
        {
            let _ = Command::new("xdg-open").arg(&target).spawn();
        }
    });
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .manage(HostChild(Mutex::new(None)))
        .setup(|app| {
            // 先显示本地加载页，host 就绪后再跳到 host 的地址
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Fries")
                .inner_size(1400.0, 900.0)
                .min_inner_size(900.0, 600.0)
                .on_new_window(|url, _features| {
                    open_external_url(&url);
                    NewWindowResponse::Deny
                })
                .on_navigation(|url| {
                    if is_app_url(url) {
                        true
                    } else {
                        open_external_url(url);
                        false
                    }
                })
                .build()?;

            let show = MenuItem::with_id(app, "show", "显示窗口", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("Fries")
                .menu(&menu)
                .on_menu_event(|app, ev| match ev.id().as_ref() {
                    "show" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            let handle = app.handle().clone();
            std::thread::spawn(move || match ensure_host() {
                Ok(child) => {
                    if let Some(c) = child {
                        *handle.state::<HostChild>().0.lock().unwrap() = Some(c);
                    }
                    let t = token();
                    let url = if t.is_empty() {
                        format!("http://127.0.0.1:{PORT}/")
                    } else {
                        format!("http://127.0.0.1:{PORT}/?token={t}")
                    };
                    if let (Ok(u), Some(w)) = (url.parse::<Url>(), handle.get_webview_window("main")) {
                        let _ = w.navigate(u);
                    }
                }
                Err(e) => {
                    if let Some(w) = handle.get_webview_window("main") {
                        let msg = serde_json::to_string(&e).unwrap_or_default();
                        let _ = w.eval(&format!("window.__piDeskError && window.__piDeskError({msg})"));
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("pi-desk 启动失败");

    app.run(|app, ev| {
        // 只关掉本壳自己拉起的 host
        if let RunEvent::Exit = ev {
            if let Some(mut c) = app.state::<HostChild>().0.lock().unwrap().take() {
                let _ = c.kill();
            }
        }
    });
}
