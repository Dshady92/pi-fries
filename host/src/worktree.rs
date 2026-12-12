// Git Worktree 一等隔离引擎：创建、.worktreeinclude 同步、可选 Setup 脚本、状态汇总、合并与清理
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeEntry {
    pub path: String,
    pub branch: String,
    pub head: String,
    pub detached: bool,
    pub main: bool,
    pub managed: bool,
    pub dirty_count: usize,
    pub ahead: usize,
    pub behind: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeListResult {
    pub repo: bool,
    pub main_root: String,
    pub main_branch: String,
    pub worktrees: Vec<WorktreeEntry>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateWorktreeReq {
    pub cwd: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub base_branch: Option<String>,
    #[serde(default)]
    pub run_setup: Option<bool>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateWorktreeResult {
    pub worktree: WorktreeEntry,
    pub main_root: String,
    pub main_branch: String,
    pub copied_files: Vec<String>,
    pub setup_ran: bool,
    pub setup_output: Option<String>,
    pub setup_error: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MergeWorktreeReq {
    pub cwd: String,
    pub worktree_path: String,
    #[serde(default)]
    pub target_branch: Option<String>,
    /// "merge" | "squash"
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub auto_commit: bool,
    #[serde(default)]
    pub commit_message: Option<String>,
    #[serde(default)]
    pub cleanup: bool,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RemoveWorktreeReq {
    pub cwd: String,
    pub worktree_path: String,
    #[serde(default)]
    pub delete_branch: bool,
    #[serde(default)]
    pub force: bool,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeDiffReq {
    pub cwd: String,
    pub worktree_path: String,
    #[serde(default)]
    pub target_branch: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct FriesWorktreeConfig {
    #[serde(default)]
    copy: Vec<String>,
    #[serde(default)]
    setup: Option<String>,
    /// Rust 项目是否让 worktree 共享主仓 target/（默认 true）；也可写 `shareCargoTarget`
    #[serde(default)]
    share_cargo_target: Option<bool>,
    /// 自定义共享 CARGO_TARGET_DIR（相对路径按主仓根目录解析）
    #[serde(default)]
    cargo_target_dir: Option<String>,
    /// 自定义托管 Worktree 存放根目录
    #[serde(default)]
    worktrees_dir: Option<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn user_home_dir() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home)
}

/// 旧版默认托管目录（~/.pi-desk/worktrees），仍视为托管目录以兼容已创建的 worktree
pub fn managed_worktrees_root() -> PathBuf {
    user_home_dir().join(".pi-desk").join("worktrees")
}

fn env_worktrees_root() -> Option<PathBuf> {
    std::env::var("PI_DESK_WORKTREES_DIR")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

/// Windows 下与主仓库同盘符的托管目录
fn same_drive_root(main_root: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let b = main_root.as_bytes();
        if b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic() {
            return Some(PathBuf::from(format!("{}:\\", b[0] as char)).join(".fries-worktrees"));
        }
    }
    let _ = main_root;
    None
}

/// 创建新 worktree 时使用的根目录。优先级：
/// .fries/worktree.json 的 worktreesDir > 环境变量 PI_DESK_WORKTREES_DIR > 主仓同盘符目录 > ~/.pi-desk/worktrees
fn managed_roots(main_root: &str, cfg: &FriesWorktreeConfig) -> Vec<PathBuf> {
    let mut cands: Vec<PathBuf> = Vec::new();
    if let Some(d) = cfg.worktrees_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(d);
        cands.push(if p.is_absolute() { p } else { Path::new(main_root).join(p) });
    }
    if let Some(p) = env_worktrees_root() {
        cands.push(if p.is_absolute() { p } else { Path::new(main_root).join(p) });
    }
    if let Some(p) = same_drive_root(main_root) {
        cands.push(p);
    }
    cands.push(managed_worktrees_root());
    cands
}

fn repo_bucket(main_root: &str) -> String {
    let name = Path::new(main_root)
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| sanitize_slug(s, "repo"))
        .unwrap_or_else(|| "repo".into());
    format!("{name}-{}", fnv1a_hex8(&norm_path_key(main_root)))
}

fn native_path_str(p: &str) -> String {
    let trimmed = p.trim();
    #[cfg(windows)]
    {
        let s = trimmed.replace('/', "\\");
        s.trim_end_matches('\\').to_string()
    }
    #[cfg(not(windows))]
    {
        let s = trimmed.replace('\\', "/");
        if s == "/" {
            s
        } else {
            s.trim_end_matches('/').to_string()
        }
    }
}

pub fn norm_path_key(p: &str) -> String {
    p.trim()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}

fn fnv1a_hex8(input: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    for b in input.as_bytes() {
        h ^= *b as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    format!("{:08x}", h)
}

fn sanitize_slug(raw: &str, fallback: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if (ch == '-' || ch == '/' || ch == ' ' || ch == '.') && !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
        if out.len() >= 36 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    }
}

fn run_git(dir: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.args(args).current_dir(dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| format!("执行 git 失败：{e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let msg = if !stderr.is_empty() { stderr } else { stdout };
        Err(if msg.is_empty() {
            format!("git {} 执行失败", args.join(" "))
        } else {
            msg
        })
    }
}

struct RawWorktree {
    path: String,
    branch: String,
    head: String,
    detached: bool,
    main: bool,
}

fn parse_porcelain(raw: &str) -> Vec<RawWorktree> {
    let mut out = Vec::new();
    let mut idx = 0usize;
    let normalized = raw.replace("\r\n", "\n");
    for block in normalized.split("\n\n") {
        let mut wt_path = String::new();
        let mut head = String::new();
        let mut branch = String::new();
        let mut bare = false;
        let mut detached = false;
        for line in block.lines() {
            let line = line.trim();
            if let Some(rest) = line.strip_prefix("worktree ") {
                wt_path = native_path_str(rest);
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
                "detached".into()
            } else {
                format!("detached@{head}")
            };
            detached = true;
        }
        out.push(RawWorktree {
            path: wt_path,
            branch,
            head,
            detached,
            main: is_main,
        });
    }
    out
}

fn count_dirty(dir: &str) -> usize {
    let Ok(raw) = run_git(dir, &["status", "--porcelain=v1", "-unormal", "-z"]) else {
        return 0;
    };
    raw.split('\0').filter(|rec| rec.len() >= 4).count()
}

fn ahead_behind(dir: &str, base_ref: &str) -> (usize, usize) {
    if base_ref.is_empty() || base_ref.starts_with("detached") {
        return (0, 0);
    }
    let range = format!("{base_ref}...HEAD");
    let Ok(raw) = run_git(dir, &["rev-list", "--left-right", "--count", &range]) else {
        return (0, 0);
    };
    let mut parts = raw.split_whitespace();
    let behind = parts.next().and_then(|s| s.parse::<usize>().ok()).unwrap_or(0);
    let ahead = parts.next().and_then(|s| s.parse::<usize>().ok()).unwrap_or(0);
    (ahead, behind)
}

pub fn list_worktrees(cwd: &str) -> Result<WorktreeListResult, String> {
    let root = match run_git(cwd, &["rev-parse", "--show-toplevel"]) {
        Ok(r) => native_path_str(&r),
        Err(_) => {
            return Ok(WorktreeListResult {
                repo: false,
                main_root: String::new(),
                main_branch: String::new(),
                worktrees: Vec::new(),
            });
        }
    };
    let raw = run_git(&root, &["worktree", "list", "--porcelain"])?;
    let parsed = parse_porcelain(&raw);
    let main_wt = parsed.iter().find(|w| w.main).or_else(|| parsed.first());
    let main_root = main_wt.map(|w| w.path.clone()).unwrap_or_else(|| root.clone());
    let main_branch = main_wt.map(|w| w.branch.clone()).unwrap_or_default();

    let cfg = load_fries_config(Path::new(&main_root));
    let bucket = repo_bucket(&main_root);
    let buckets: Vec<_> = managed_roots(&main_root, &cfg)
        .into_iter()
        .map(|root| root.join(&bucket))
        .collect();
    let mut entries = Vec::with_capacity(parsed.len());
    for w in parsed {
        let dirty_count = count_dirty(&w.path);
        let (ahead, behind) = if w.main {
            (0, 0)
        } else {
            ahead_behind(&w.path, &main_branch)
        };
        let managed = !w.main && Path::new(&w.path).parent().is_some_and(|parent| {
            buckets.iter().any(|dir| {
                dir == parent || matches!((dir.canonicalize(), parent.canonicalize()), (Ok(a), Ok(b)) if a == b)
            })
        });
        entries.push(WorktreeEntry {
            path: w.path,
            branch: w.branch,
            head: w.head,
            detached: w.detached,
            main: w.main,
            managed,
            dirty_count,
            ahead,
            behind,
        });
    }

    Ok(WorktreeListResult {
        repo: true,
        main_root,
        main_branch,
        worktrees: entries,
    })
}

/// 简单通配符匹配（支持 `*` 和 `?`）
fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_p: Option<usize> = None;
    let mut star_t: usize = 0;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_p = Some(pi);
            star_t = ti;
            pi += 1;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn copy_entry_recursive(src: &Path, dst: &Path, depth: usize) -> Result<bool, String> {
    if depth > 12 {
        return Ok(false);
    }
    let meta = fs::symlink_metadata(src).map_err(|e| e.to_string())?;
    // 跳过符号链接，避免循环引用或把整个外部大目录复制进来
    if meta.file_type().is_symlink() {
        return Ok(false);
    }
    if meta.is_file() {
        if dst.exists() {
            return Ok(false);
        }
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::copy(src, dst).map_err(|e| e.to_string())?;
        return Ok(true);
    }
    if meta.is_dir() {
        let name = src.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if name == ".git" {
            return Ok(false);
        }
        fs::create_dir_all(dst).map_err(|e| e.to_string())?;
        let mut any = false;
        let entries = fs::read_dir(src).map_err(|e| e.to_string())?;
        for ent in entries.flatten() {
            let child_src = ent.path();
            let child_dst = dst.join(ent.file_name());
            if copy_entry_recursive(&child_src, &child_dst, depth + 1).unwrap_or(false) {
                any = true;
            }
        }
        return Ok(any);
    }
    Ok(false)
}

fn load_fries_config(main_root: &Path) -> FriesWorktreeConfig {
    let p = main_root.join(".fries").join("worktree.json");
    fs::read_to_string(&p)
        .ok()
        .and_then(|raw| serde_json::from_str::<FriesWorktreeConfig>(&raw).ok())
        .unwrap_or_default()
}

fn read_include_patterns(main_root: &Path, cfg: &FriesWorktreeConfig) -> (Vec<String>, bool) {
    let mut patterns = Vec::new();
    let mut explicit = false;

    let include_file = main_root.join(".worktreeinclude");
    if let Ok(raw) = fs::read_to_string(&include_file) {
        explicit = true;
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('!') {
                continue;
            }
            let clean = trimmed
                .replace('\\', "/")
                .trim_start_matches("./")
                .trim_start_matches('/')
                .trim_end_matches('/')
                .to_string();
            if !clean.is_empty() && !clean.contains("..") {
                patterns.push(clean);
            }
        }
    }

    if !cfg.copy.is_empty() {
        explicit = true;
        for item in &cfg.copy {
            let clean = item
                .trim()
                .replace('\\', "/")
                .trim_start_matches("./")
                .trim_start_matches('/')
                .trim_end_matches('/')
                .to_string();
            if !clean.is_empty() && !clean.contains("..") {
                patterns.push(clean);
            }
        }
    }

    if !explicit {
        // 默认安全兜底：自动同步根目录常见本地环境变量文件（不覆盖 git 已跟踪文件）
        for def in [
            ".env",
            ".env.local",
            ".env.development",
            ".env.development.local",
            ".env.test.local",
        ] {
            patterns.push(def.into());
        }
    }

    (patterns, explicit)
}

fn sync_included_files(main_root: &Path, wt_root: &Path, cfg: &FriesWorktreeConfig) -> Vec<String> {
    let (patterns, _) = read_include_patterns(main_root, cfg);
    let mut copied = Vec::new();

    for pat in patterns {
        if pat.contains('*') || pat.contains('?') {
            // 按父目录 + 文件名通配匹配（如 ".env*" 或 "config/*.local.json"）
            let (dir_rel, file_pat) = match pat.rsplit_once('/') {
                Some((d, f)) => (d, f),
                None => ("", pat.as_str()),
            };
            let scan_dir = if dir_rel.is_empty() {
                main_root.to_path_buf()
            } else {
                main_root.join(dir_rel)
            };
            let Ok(rd) = fs::read_dir(&scan_dir) else {
                continue;
            };
            for ent in rd.flatten() {
                let fname = ent.file_name().to_string_lossy().to_string();
                if fname == ".git" || !wildcard_match(file_pat, &fname) {
                    continue;
                }
                let rel = if dir_rel.is_empty() {
                    fname.clone()
                } else {
                    format!("{dir_rel}/{fname}")
                };
                let src = ent.path();
                let dst = wt_root.join(&rel);
                if copy_entry_recursive(&src, &dst, 0).unwrap_or(false) && !copied.contains(&rel) {
                    copied.push(rel);
                }
            }
        } else {
            let src = main_root.join(&pat);
            if !src.exists() {
                continue;
            }
            let dst = wt_root.join(&pat);
            if copy_entry_recursive(&src, &dst, 0).unwrap_or(false) && !copied.contains(&pat) {
                copied.push(pat);
            }
        }
    }

    copied
}

fn run_setup_script(
    main_root: &Path,
    wt_root: &Path,
    branch: &str,
    cfg: &FriesWorktreeConfig,
) -> (bool, Option<String>, Option<String>) {
    let mut cmd_spec: Option<(String, Vec<String>)> = None;

    if let Some(ref script) = cfg.setup {
        let s = script.trim();
        if !s.is_empty() {
            #[cfg(windows)]
            {
                cmd_spec = Some((
                    "powershell.exe".into(),
                    vec!["-NoProfile".into(), "-Command".into(), s.to_string()],
                ));
            }
            #[cfg(not(windows))]
            {
                cmd_spec = Some(("sh".into(), vec!["-lc".into(), s.to_string()]));
            }
        }
    } else {
        #[cfg(windows)]
        {
            let ps1 = main_root.join(".fries").join("setup.ps1");
            if ps1.exists() {
                cmd_spec = Some((
                    "powershell.exe".into(),
                    vec![
                        "-NoProfile".into(),
                        "-ExecutionPolicy".into(),
                        "Bypass".into(),
                        "-File".into(),
                        ps1.to_string_lossy().to_string(),
                    ],
                ));
            }
        }
        #[cfg(not(windows))]
        {
            let sh = main_root.join(".fries").join("setup.sh");
            if sh.exists() {
                cmd_spec = Some(("sh".into(), vec![sh.to_string_lossy().to_string()]));
            }
        }
    }

    let Some((prog, args)) = cmd_spec else {
        return (false, None, None);
    };

    let mut cmd = Command::new(&prog);
    cmd.args(&args)
        .current_dir(wt_root)
        .env("FRIES_MAIN_REPO", main_root)
        .env("FRIES_WORKTREE_PATH", wt_root)
        .env("FRIES_WORKTREE_BRANCH", branch)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return (true, None, Some(format!("启动初始化脚本失败：{e}"))),
    };

    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                let output = match child.wait_with_output() {
                    Ok(o) => o,
                    Err(e) => return (true, None, Some(format!("读取初始化脚本输出失败：{e}"))),
                };
                let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                let combined = match (stdout.is_empty(), stderr.is_empty()) {
                    (true, true) => None,
                    (false, true) => Some(stdout),
                    (true, false) => Some(stderr),
                    (false, false) => Some(format!("{stdout}\n{stderr}")),
                };
                if output.status.success() {
                    return (true, combined, None);
                } else {
                    return (
                        true,
                        combined.clone(),
                        Some(combined.unwrap_or_else(|| format!("初始化脚本退出码：{}", output.status))),
                    );
                }
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return (true, None, Some("初始化脚本执行超过 60 秒，已中止".into()));
                }
                std::thread::sleep(Duration::from_millis(120));
            }
            Err(e) => return (true, None, Some(format!("等待初始化脚本失败：{e}"))),
        }
    }
}

fn branch_exists(main_root: &str, branch: &str) -> bool {
    let ref_name = format!("refs/heads/{branch}");
    run_git(main_root, &["show-ref", "--verify", "--quiet", &ref_name]).is_ok()
}

pub fn create_worktree(req: CreateWorktreeReq) -> Result<CreateWorktreeResult, String> {
    let list = list_worktrees(&req.cwd)?;
    if !list.repo || list.main_root.is_empty() {
        return Err("当前目录不是 Git 仓库，无法创建隔离 Worktree".into());
    }
    let main_root_str = list.main_root.clone();
    let main_root = PathBuf::from(&main_root_str);
    let main_branch = list.main_branch.clone();

    let raw_name = req.name.as_deref().unwrap_or("").trim();
    let base_slug = if raw_name.is_empty() {
        format!("task-{}", (now_ms() / 1000) % 100_000)
    } else {
        sanitize_slug(raw_name, "task")
    };

    let cfg = load_fries_config(&main_root);
    let bucket = repo_bucket(&main_root_str);
    let bucket_dir = managed_roots(&main_root_str, &cfg)
        .into_iter()
        .map(|root| root.join(&bucket))
        .find(|dir| fs::create_dir_all(dir).is_ok())
        .ok_or("无法创建 Worktree 目录，请检查目录权限")?;

    let mut slug = base_slug.clone();
    let mut wt_dir = bucket_dir.join(&slug);
    let mut branch = format!("fries/{slug}");
    if wt_dir.exists() || branch_exists(&main_root_str, &branch) {
        let suffix = format!("{:04x}", (now_ms() & 0xffff) as u16);
        slug = format!("{base_slug}-{suffix}");
        wt_dir = bucket_dir.join(&slug);
        branch = format!("fries/{slug}");
    }

    let wt_str = native_path_str(&wt_dir.to_string_lossy());
    let base_ref = req
        .base_branch
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("HEAD");

    // 如果当前 cwd 在非主仓库目录，依然以 req.cwd 的 HEAD 或显式 base_branch 为基线
    let base_commit = run_git(
        &req.cwd,
        &["rev-parse", "--verify", "--end-of-options", &format!("{base_ref}^{{commit}}")],
    )
    .map_err(|_| format!("无法解析基线 {base_ref}，请刷新后重新选择"))?;
    let base_commit = base_commit.trim().to_string();

    run_git(
        &main_root_str,
        &["worktree", "add", "-b", &branch, &wt_str, &base_commit],
    )?;

    // 与 git worktree list 保持相同的路径，避免配置中的 .. 影响后续合并和移除。
    let wt_str = run_git(&wt_str, &["rev-parse", "--show-toplevel"])
        .map(|root| native_path_str(&root))
        .unwrap_or(wt_str);
    let copied_files = sync_included_files(&main_root, &wt_dir, &cfg);

    let (setup_ran, setup_output, setup_error) = if req.run_setup.unwrap_or(true) {
        run_setup_script(&main_root, &wt_dir, &branch, &cfg)
    } else {
        (false, None, None)
    };

    let head = run_git(&wt_str, &["rev-parse", "--short", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let dirty_count = count_dirty(&wt_str);
    let (ahead, behind) = ahead_behind(&wt_str, &main_branch);

    Ok(CreateWorktreeResult {
        worktree: WorktreeEntry {
            path: wt_str,
            branch,
            head,
            detached: false,
            main: false,
            managed: true,
            dirty_count,
            ahead,
            behind,
        },
        main_root: main_root_str,
        main_branch,
        copied_files,
        setup_ran,
        setup_output,
        setup_error,
    })
}

pub fn diff_worktree(req: WorktreeDiffReq) -> Result<Value, String> {
    let list = list_worktrees(&req.cwd)?;
    if !list.repo {
        return Err("当前目录不是 Git 仓库".into());
    }
    let target_key = norm_path_key(&req.worktree_path);
    let wt = list
        .worktrees
        .iter()
        .find(|w| norm_path_key(&w.path) == target_key)
        .ok_or_else(|| "未找到指定的 Worktree".to_string())?;
    let target_branch = req
        .target_branch
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(&list.main_branch)
        .to_string();

    let range = format!("{target_branch}...{}", wt.branch);
    let commits_raw = run_git(
        &list.main_root,
        &["log", "--oneline", "--max-count=30", &range],
    )
    .unwrap_or_default();
    let commits: Vec<String> = commits_raw
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();
    let stat = run_git(&list.main_root, &["diff", "--stat", &range]).unwrap_or_default();
    let mut diff = run_git(&list.main_root, &["diff", &range]).unwrap_or_default();
    let truncated = diff.len() > 200_000;
    if truncated {
        let mut end = 200_000;
        while !diff.is_char_boundary(end) && end > 0 {
            end -= 1;
        }
        diff.truncate(end);
    }

    Ok(json!({
        "worktree": wt,
        "targetBranch": target_branch,
        "commits": commits,
        "stat": stat.trim(),
        "diff": diff,
        "truncated": truncated,
    }))
}

pub fn merge_worktree(req: MergeWorktreeReq) -> Result<Value, String> {
    let list = list_worktrees(&req.cwd)?;
    if !list.repo {
        return Err("当前目录不是 Git 仓库".into());
    }
    let wt_key = norm_path_key(&req.worktree_path);
    let wt = list
        .worktrees
        .iter()
        .find(|w| norm_path_key(&w.path) == wt_key)
        .cloned()
        .ok_or_else(|| "未找到指定的 Worktree".to_string())?;
    if wt.main {
        return Err("不能合并主 Worktree 到自身".into());
    }
    if wt.detached {
        return Err("当前 Worktree 处于 detached HEAD 状态，请先切到分支后再合并".into());
    }

    let main_root = list.main_root.clone();
    let target_branch = req
        .target_branch
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(&list.main_branch)
        .to_string();

    if target_branch.is_empty() || target_branch.starts_with("detached") {
        return Err("主仓库处于 detached HEAD，无法确定目标合并分支".into());
    }
    if target_branch == wt.branch {
        return Err("目标分支与当前 Worktree 分支相同".into());
    }

    // 1. 检查主仓库是否干净，防止合并覆盖主目录未提交改动
    let main_dirty = count_dirty(&main_root);
    if main_dirty > 0 {
        return Err(format!(
            "主仓库（{}）有 {} 个未提交改动，请先提交或暂存后再合并",
            target_branch, main_dirty
        ));
    }

    // 2. 处理子 Worktree 中的未提交改动
    let wt_dirty = count_dirty(&wt.path);
    let mut committed_auto = false;
    if wt_dirty > 0 {
        if !req.auto_commit {
            return Err(format!(
                "NEEDS_COMMIT:该 Worktree 还有 {} 个未提交改动，请勾选「自动提交未暂存改动」或先手动提交后再合并",
                wt_dirty
            ));
        }
        run_git(&wt.path, &["add", "-A"])?;
        let msg = req
            .commit_message
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("chore: commit changes from {}", wt.branch));
        run_git(&wt.path, &["commit", "-m", &msg])?;
        committed_auto = true;
    }

    // 检查是否确实有领先提交
    let (ahead, _) = ahead_behind(&wt.path, &target_branch);
    if ahead == 0 {
        return Err(format!(
            "分支 {} 相对 {} 没有新的提交可合并",
            wt.branch, target_branch
        ));
    }

    // 3. 确保主仓库位于目标分支
    let cur_main_branch = run_git(&main_root, &["branch", "--show-current"])
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if cur_main_branch != target_branch {
        run_git(&main_root, &["checkout", &target_branch])?;
    }

    // 4. 执行合并（冲突时自动中止，确保主分支不被搞脏）
    let mode = req.mode.as_deref().unwrap_or("merge");
    let merge_res = if mode == "squash" {
        match run_git(&main_root, &["merge", "--squash", &wt.branch]) {
            Ok(_) => {
                let msg = req
                    .commit_message
                    .as_deref()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| format!("merge: squash branch {}", wt.branch));
                run_git(&main_root, &["commit", "-m", &msg])
            }
            Err(e) => {
                let conflicts = run_git(&main_root, &["diff", "--name-only", "--diff-filter=U"])
                    .unwrap_or_default();
                let _ = run_git(&main_root, &["reset", "--merge"]);
                if !conflicts.trim().is_empty() {
                    Err(format!(
                        "合并发生冲突（已自动回滚保持主分支干净）：\n{}",
                        conflicts.trim()
                    ))
                } else {
                    Err(format!("Squash 合并失败：{e}"))
                }
            }
        }
    } else {
        let msg = req
            .commit_message
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("merge: branch {} into {}", wt.branch, target_branch));
        match run_git(&main_root, &["merge", "--no-ff", "-m", &msg, &wt.branch]) {
            Ok(out) => Ok(out),
            Err(e) => {
                let conflicts = run_git(&main_root, &["diff", "--name-only", "--diff-filter=U"])
                    .unwrap_or_default();
                let _ = run_git(&main_root, &["merge", "--abort"]);
                if !conflicts.trim().is_empty() {
                    Err(format!(
                        "合并发生冲突（已自动中止保持主分支干净）：\n{}",
                        conflicts.trim()
                    ))
                } else {
                    Err(format!("合并失败：{e}"))
                }
            }
        }
    };

    merge_res?;

    // 5. 可选清理 Worktree 与分支
    let mut cleaned = false;
    let mut cleanup_error: Option<String> = None;
    if req.cleanup {
        match remove_worktree(RemoveWorktreeReq {
            cwd: main_root.clone(),
            worktree_path: wt.path.clone(),
            delete_branch: true,
            force: true,
        }) {
            Ok(_) => cleaned = true,
            Err(e) => cleanup_error = Some(e),
        }
    }

    Ok(json!({
        "ok": true,
        "branch": wt.branch,
        "targetBranch": target_branch,
        "mode": mode,
        "committedAuto": committed_auto,
        "cleaned": cleaned,
        "cleanupError": cleanup_error,
    }))
}

pub fn remove_worktree(req: RemoveWorktreeReq) -> Result<Value, String> {
    let list = list_worktrees(&req.cwd)?;
    if !list.repo {
        return Err("当前目录不是 Git 仓库".into());
    }
    let wt_key = norm_path_key(&req.worktree_path);
    let wt = list
        .worktrees
        .iter()
        .find(|w| norm_path_key(&w.path) == wt_key)
        .cloned()
        .ok_or_else(|| "未找到指定的 Worktree".to_string())?;
    if wt.main {
        return Err("不能删除主仓库 Worktree".into());
    }

    if !req.force && wt.dirty_count > 0 {
        return Err(format!(
            "该 Worktree 有 {} 个未提交改动，如需强行删除请确认强制清理",
            wt.dirty_count
        ));
    }

    let mut args = vec!["worktree", "remove"];
    if req.force {
        args.push("--force");
    }
    args.push(&wt.path);
    run_git(&list.main_root, &args)?;
    let _ = run_git(&list.main_root, &["worktree", "prune"]);

    let mut branch_deleted = false;
    let mut branch_error: Option<String> = None;
    if req.delete_branch && !wt.detached && wt.branch != list.main_branch {
        let flag = if req.force { "-D" } else { "-d" };
        match run_git(&list.main_root, &["branch", flag, &wt.branch]) {
            Ok(_) => branch_deleted = true,
            Err(e) => branch_error = Some(e),
        }
    }

    Ok(json!({
        "ok": true,
        "removedPath": wt.path,
        "branch": wt.branch,
        "branchDeleted": branch_deleted,
        "branchError": branch_error,
    }))
}

// ───────────── Rust 共享 target、目录大小、分支列表 ─────────────

/// 为运行在 linked worktree 中的 Agent 子进程计算需注入的环境变量。
/// 仅当：cwd 位于 linked worktree、主仓根存在 Cargo.toml、未被配置关闭、且用户环境未自行设置 CARGO_TARGET_DIR。
pub fn agent_env(cwd: &str) -> Vec<(String, String)> {
    if std::env::var_os("CARGO_TARGET_DIR").is_some() {
        return Vec::new();
    }
    let Ok(top) = run_git(cwd, &["rev-parse", "--show-toplevel"]) else {
        return Vec::new();
    };
    let Ok(raw) = run_git(cwd, &["worktree", "list", "--porcelain"]) else {
        return Vec::new();
    };
    let parsed = parse_porcelain(&raw);
    let Some(main) = parsed.iter().find(|w| w.main) else {
        return Vec::new();
    };
    if norm_path_key(&native_path_str(&top)) == norm_path_key(&main.path) {
        return Vec::new(); // 主仓自身使用默认 target/
    }
    let main_root = PathBuf::from(&main.path);
    if !main_root.join("Cargo.toml").is_file() {
        return Vec::new();
    }
    let cfg = load_fries_config(&main_root);
    if cfg.share_cargo_target == Some(false) {
        return Vec::new();
    }
    let target = match cfg.cargo_target_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(d) => {
            let p = PathBuf::from(d);
            if p.is_absolute() { p } else { main_root.join(p) }
        }
        None => main_root.join("target"),
    };
    vec![("CARGO_TARGET_DIR".into(), target.to_string_lossy().to_string())]
}

fn dir_size(path: &Path, deadline: Instant, depth: usize) -> u64 {
    if depth > 64 || Instant::now() > deadline {
        return 0;
    }
    let Ok(rd) = fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0u64;
    for ent in rd.flatten() {
        if Instant::now() > deadline { break; }
        let Ok(ft) = ent.file_type() else { continue };
        if ft.is_symlink() {
            continue;
        }
        if ft.is_dir() {
            total += dir_size(&ent.path(), deadline, depth + 1);
        } else if let Ok(m) = ent.metadata() {
            total += m.len();
        }
    }
    total
}

/// 统计各 worktree 目录大小（主仓库也统计，便于对比）；整体 20 秒时间预算，超时的项返回 null
pub fn worktree_sizes(cwd: &str) -> Result<Value, String> {
    let raw = run_git(cwd, &["worktree", "list", "--porcelain"])?;
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut map = serde_json::Map::new();
    for w in parse_porcelain(&raw) {
        if Instant::now() > deadline {
            map.insert(w.path.clone(), Value::Null);
            continue;
        }
        let size = dir_size(Path::new(&w.path), deadline, 0);
        map.insert(w.path.clone(), if Instant::now() > deadline { Value::Null } else { json!(size) });
    }
    Ok(json!({ "sizes": map }))
}

/// 列出可作为基线的本地 / 远程分支
pub fn list_branches(cwd: &str) -> Result<Value, String> {
    let raw = run_git(
        cwd,
        &["for-each-ref", "--sort=-committerdate", "--format=%(refname)", "refs/heads", "refs/remotes"],
    )?;
    let mut local = Vec::new();
    let mut remote = Vec::new();
    for line in raw.lines() {
        let l = line.trim();
        if let Some(b) = l.strip_prefix("refs/heads/") {
            local.push(b.to_string());
        } else if let Some(b) = l.strip_prefix("refs/remotes/") {
            if !b.ends_with("/HEAD") {
                remote.push(b.to_string());
            }
        }
    }
    let current = run_git(cwd, &["branch", "--show-current"])
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    Ok(json!({ "current": current, "local": local, "remote": remote }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_wildcard_and_slug() {
        assert!(wildcard_match(".env*", ".env"));
        assert!(wildcard_match(".env*", ".env.local"));
        assert!(!wildcard_match(".env*", "foo.env"));
        assert!(wildcard_match("*.local.json", "dev.local.json"));
        assert_eq!(sanitize_slug("Fix Auth / Bug #12!", "wt"), "fix-auth-bug-12");
        assert_eq!(sanitize_slug("   ", "fallback"), "fallback");
    }

    #[test]
    fn test_cargo_target_sharing_env() {
        if std::env::var_os("CARGO_TARGET_DIR").is_some() {
            return;
        }
        let base = std::env::temp_dir().join(format!("fries-wt-cargo-{}", now_ms()));
        let repo = base.join("repo");
        fs::create_dir_all(&repo).unwrap();
        let repo_str = native_path_str(&repo.to_string_lossy());
        run_git(&repo_str, &["init"]).unwrap();
        run_git(&repo_str, &["config", "user.email", "t@fries.local"]).unwrap();
        run_git(&repo_str, &["config", "user.name", "T"]).unwrap();
        fs::write(repo.join("Cargo.toml"), "[workspace]\n").unwrap();
        run_git(&repo_str, &["add", "Cargo.toml"]).unwrap();
        run_git(&repo_str, &["commit", "-m", "init"]).unwrap();

        fs::create_dir_all(repo.join(".fries")).unwrap();
        fs::write(repo.join(".fries/worktree.json"), r#"{"worktreesDir":"../linked"}"#).unwrap();
        run_git(&repo_str, &["branch", "baseline"]).unwrap();
        assert!(list_branches(&repo_str).unwrap()["local"].as_array().unwrap().iter().any(|v| v == "baseline"));
        assert!(agent_env(&repo_str).is_empty(), "main repo keeps default target");
        assert!(create_worktree(CreateWorktreeReq {
            cwd: repo_str.clone(),
            name: Some("invalid-base".into()),
            base_branch: Some("refs/heads/missing".into()),
            run_setup: Some(false),
        }).is_err());
        let created = create_worktree(CreateWorktreeReq {
            cwd: repo_str.clone(),
            name: Some("cargo-share".into()),
            base_branch: Some("refs/heads/baseline".into()),
            run_setup: Some(false),
        })
        .unwrap();
        assert!(created.worktree.managed, "new worktree should be recognised as managed");
        let listed = list_worktrees(&repo_str).unwrap();
        let linked = listed.worktrees.iter().find(|w| !w.main).unwrap();
        assert!(linked.managed);
        assert_eq!(linked.path, created.worktree.path);
        assert!(linked.path.contains("linked"));
        assert!(worktree_sizes(&repo_str).unwrap()["sizes"][&linked.path].as_u64().unwrap() > 0);
        let env = agent_env(&created.worktree.path);
        assert_eq!(env.len(), 1);
        assert_eq!(env[0].0, "CARGO_TARGET_DIR");
        assert!(norm_path_key(&env[0].1).ends_with("/repo/target"));

        // 配置关闭后不再注入
        fs::create_dir_all(repo.join(".fries")).unwrap();
        fs::write(repo.join(".fries").join("worktree.json"), r#"{"shareCargoTarget":false}"#).unwrap();
        assert!(agent_env(&created.worktree.path).is_empty());

        remove_worktree(RemoveWorktreeReq {
            cwd: repo_str.clone(),
            worktree_path: created.worktree.path.clone(),
            delete_branch: true,
            force: true,
        }).unwrap();
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_worktree_lifecycle_end_to_end() {
        let base = std::env::temp_dir().join(format!("fries-wt-test-{}", now_ms()));
        let repo = base.join("repo");
        fs::create_dir_all(&repo).unwrap();
        let repo_str = native_path_str(&repo.to_string_lossy());

        run_git(&repo_str, &["init"]).unwrap();
        run_git(&repo_str, &["config", "user.email", "test@fries.local"]).unwrap();
        run_git(&repo_str, &["config", "user.name", "Fries Test"]).unwrap();
        fs::write(repo.join("README.md"), "hello\n").unwrap();
        fs::write(repo.join(".gitignore"), ".env*\nconfig/*.local.json\n").unwrap();
        fs::write(repo.join(".worktreeinclude"), ".env*\nconfig/*.local.json\n").unwrap();
        fs::write(repo.join(".env.local"), "DEMO_FLAG=1\n").unwrap();
        fs::create_dir_all(repo.join("config")).unwrap();
        fs::write(repo.join("config").join("dev.local.json"), "{\"ok\":true}\n").unwrap();

        run_git(&repo_str, &["add", "README.md", ".gitignore", ".worktreeinclude"]).unwrap();
        run_git(&repo_str, &["commit", "-m", "init"]).unwrap();

        let created = create_worktree(CreateWorktreeReq {
            cwd: repo_str.clone(),
            name: Some("feat-demo".into()),
            base_branch: None,
            run_setup: Some(false),
        })
        .expect("create_worktree failed");

        let wt_path = PathBuf::from(&created.worktree.path);
        assert!(wt_path.join(".env.local").exists(), ".env.local should be copied");
        assert!(
            wt_path.join("config").join("dev.local.json").exists(),
            "config/dev.local.json should be copied"
        );
        assert!(created.copied_files.iter().any(|f| f == ".env.local"));

        // 在隔离 worktree 中新增文件并用 auto_commit + cleanup 合并回主分支
        fs::write(wt_path.join("feature.txt"), "from worktree\n").unwrap();

        let merged = merge_worktree(MergeWorktreeReq {
            cwd: repo_str.clone(),
            worktree_path: created.worktree.path.clone(),
            target_branch: None,
            mode: Some("merge".into()),
            auto_commit: true,
            commit_message: Some("feat: add feature.txt".into()),
            cleanup: true,
        })
        .expect("merge_worktree failed");

        assert_eq!(merged.get("ok").and_then(|v| v.as_bool()), Some(true));
        assert_eq!(merged.get("cleaned").and_then(|v| v.as_bool()), Some(true));
        assert!(repo.join("feature.txt").exists(), "merged file should exist in main repo");
        assert!(!wt_path.exists(), "worktree dir should be cleaned up");

        let _ = fs::remove_dir_all(&base);
    }
}
