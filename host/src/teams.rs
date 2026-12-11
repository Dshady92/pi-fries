// 多 Agent 协作引擎（统一管理 Fries 原生跨后端团队 Pi+AGY + Antigravity 原生 /swarm 只读投影）
//
// 存储结构：
//   - Fries 原生团队：~/.pi-desk/teams/{team_id}/team.json + messages.jsonl
//   - AGY 原生 /swarm（严格只读）：~/.gemini/antigravity(-cli)/brain/{sid}/.system_generated/swarm/{swarm.json,members.json,board.jsonl}

use crate::acp;
use crate::sessions;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

pub const AGY_SWARM_PREFIX: &str = "agy-swarm-";

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct TeamModelRef {
    pub provider: String,
    pub id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TeamMember {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub role: String,
    /// "pi" | "acp:agy" | 其他 ACP 后端
    #[serde(default = "default_backend")]
    pub backend: String,
    #[serde(default)]
    pub model: Option<TeamModelRef>,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub session_file: Option<String>,
    /// "pending" | "running" | "idle" | "paused" | "completed" | "failed" | "stopped"
    #[serde(default = "default_member_status")]
    pub status: String,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub started_at: Option<u64>,
    #[serde(default)]
    pub finished_at: Option<u64>,
    #[serde(default)]
    pub last_summary: Option<String>,
    /// 工作区模式："inherit"（共享主目录）| "worktree"（自动隔离 Git Worktree）| AGY 原生模式
    #[serde(default)]
    pub workspace_mode: Option<String>,
    /// 该成员实际运行的独立工作目录（开启 worktree 隔离后指向独立 worktree 路径）
    #[serde(default)]
    pub cwd: Option<String>,
    /// 该成员对应的隔离 Worktree 分支名
    #[serde(default)]
    pub worktree_branch: Option<String>,
    #[serde(default)]
    pub native_conversation_id: Option<String>,
}

fn default_backend() -> String {
    "acp:agy".into()
}
fn default_member_status() -> String {
    "pending".into()
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TeamTask {
    pub id: String,
    pub subject: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub owner_id: Option<String>,
    /// "pending" | "in_progress" | "completed" | "failed"
    #[serde(default = "default_task_status")]
    pub status: String,
    #[serde(default)]
    pub dependencies: Vec<String>,
    #[serde(default)]
    pub result: Option<String>,
    #[serde(default)]
    pub updated_at: u64,
}

fn default_task_status() -> String {
    "pending".into()
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TeamMessage {
    pub id: String,
    pub seq: u64,
    pub from: String,
    /// "all" | 成员名 | "lead"
    pub to: String,
    /// "chat" | "task" | "status" | "system" | "result" | "steer"
    pub kind: String,
    pub text: String,
    pub timestamp: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TeamRecord {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub goal: String,
    pub cwd: String,
    /// "fries" | "agy-swarm"
    #[serde(default = "default_source")]
    pub source: String,
    /// "draft" | "review_pending" | "running" | "paused" | "completed" | "failed"
    #[serde(default = "default_team_state")]
    pub state: String,
    #[serde(default)]
    pub lead_file: Option<String>,
    /// 团队 AGY 成员权限策略："bypass"（免审批全自动）| "auto"（自动审批）| "default"（逐条询问）| "plan"（只读规划）
    #[serde(default = "default_permission_mode")]
    pub permission_mode: String,
    #[serde(default)]
    pub members: Vec<TeamMember>,
    #[serde(default)]
    pub tasks: Vec<TeamTask>,
    pub created_at: u64,
    pub updated_at: u64,
}

fn default_source() -> String {
    "fries".into()
}
fn default_team_state() -> String {
    "review_pending".into()
}
fn default_permission_mode() -> String {
    "bypass".into()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TeamSummary {
    pub id: String,
    pub name: String,
    pub goal: String,
    pub cwd: String,
    pub source: String,
    pub state: String,
    pub lead_file: Option<String>,
    pub permission_mode: String,
    pub member_count: usize,
    pub running_count: usize,
    pub task_total: usize,
    pub task_done: usize,
    pub backends: Vec<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TeamSnapshot {
    #[serde(flatten)]
    pub team: TeamRecord,
    pub messages: Vec<TeamMessage>,
    pub running_count: usize,
    pub task_done: usize,
    pub task_total: usize,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateMemberInput {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default = "default_backend")]
    pub backend: String,
    #[serde(default)]
    pub model: Option<TeamModelRef>,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub workspace_mode: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateTaskInput {
    pub id: Option<String>,
    pub subject: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub owner_id: Option<String>,
    #[serde(default)]
    pub dependencies: Vec<String>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateTeamInput {
    pub name: String,
    #[serde(default)]
    pub goal: String,
    pub cwd: String,
    #[serde(default)]
    pub lead_file: Option<String>,
    #[serde(default)]
    pub permission_mode: Option<String>,
    #[serde(default)]
    pub members: Vec<CreateMemberInput>,
    #[serde(default)]
    pub tasks: Vec<CreateTaskInput>,
    #[serde(default)]
    pub auto_launch: bool,
    /// 一键为所有成员开启独立 Git Worktree 隔离
    #[serde(default)]
    pub isolate_worktrees: bool,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTeamInput {
    pub name: Option<String>,
    pub goal: Option<String>,
    pub permission_mode: Option<String>,
    pub members: Option<Vec<CreateMemberInput>>,
    pub tasks: Option<Vec<CreateTaskInput>>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UpsertTaskInput {
    pub id: Option<String>,
    pub subject: Option<String>,
    pub description: Option<String>,
    pub owner_id: Option<String>,
    pub status: Option<String>,
    pub dependencies: Option<Vec<String>>,
    pub result: Option<String>,
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn home_dir() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home)
}

fn teams_root() -> PathBuf {
    home_dir().join(".pi-desk").join("teams")
}

fn sanitize_id(s: &str) -> String {
    let clean: String = s
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if clean.is_empty() {
        format!("team-{}", now_ms())
    } else {
        clean
    }
}

fn team_dir(id: &str) -> PathBuf {
    teams_root().join(sanitize_id(id))
}

fn team_json_path(id: &str) -> PathBuf {
    team_dir(id).join("team.json")
}

fn team_messages_path(id: &str) -> PathBuf {
    team_dir(id).join("messages.jsonl")
}

pub fn is_agy_swarm_id(id: &str) -> bool {
    id.starts_with(AGY_SWARM_PREFIX) && id.len() > AGY_SWARM_PREFIX.len()
}

pub fn native_sid_from_swarm_id(id: &str) -> Option<&str> {
    let sid = id.strip_prefix(AGY_SWARM_PREFIX)?;
    if sid.is_empty() || sid.contains('/') || sid.contains('\\') || sid.contains("..") {
        return None;
    }
    Some(sid)
}

fn gen_short_id(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{}-{n}", now_ms())
}

// ---------- Fries 原生团队读写 ----------

pub fn load_fries_team(id: &str) -> Option<TeamRecord> {
    if is_agy_swarm_id(id) {
        return None;
    }
    let raw = fs::read_to_string(team_json_path(id)).ok()?;
    serde_json::from_str::<TeamRecord>(&raw).ok()
}

pub fn save_fries_team(team: &TeamRecord) -> Result<(), String> {
    let dir = team_dir(&team.id);
    fs::create_dir_all(&dir).map_err(|e| format!("创建团队目录失败：{e}"))?;
    let path = team_json_path(&team.id);
    let tmp = dir.join(format!("team.{}.tmp", now_ms()));
    let text = serde_json::to_string_pretty(team).map_err(|e| e.to_string())?;
    fs::write(&tmp, text).map_err(|e| format!("写入团队配置失败：{e}"))?;
    if fs::rename(&tmp, &path).is_err() {
        // Windows 偶发短暂读锁，回退直接覆盖写
        let _ = fs::remove_file(&tmp);
        fs::write(&path, serde_json::to_string_pretty(team).map_err(|e| e.to_string())?)
            .map_err(|e| format!("保存团队配置失败：{e}"))?;
    }
    Ok(())
}

pub fn read_fries_messages(id: &str, limit: usize) -> Vec<TeamMessage> {
    let Ok(raw) = fs::read_to_string(team_messages_path(id)) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if let Ok(m) = serde_json::from_str::<TeamMessage>(t) {
            out.push(m);
        }
    }
    if out.len() > limit {
        out.drain(0..out.len() - limit);
    }
    out
}

pub fn append_team_message(
    team_id: &str,
    from: &str,
    to: &str,
    kind: &str,
    text: &str,
) -> Result<TeamMessage, String> {
    let dir = team_dir(team_id);
    fs::create_dir_all(&dir).map_err(|e| format!("创建团队目录失败：{e}"))?;
    let existing = read_fries_messages(team_id, 5000);
    let next_seq = existing.last().map(|m| m.seq + 1).unwrap_or(1);
    let msg = TeamMessage {
        id: gen_short_id("msg"),
        seq: next_seq,
        from: from.to_string(),
        to: to.to_string(),
        kind: kind.to_string(),
        text: text.to_string(),
        timestamp: now_ms(),
    };
    let mut line = serde_json::to_string(&msg).map_err(|e| e.to_string())?;
    line.push('\n');
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(team_messages_path(team_id))
        .map_err(|e| format!("打开团队消息日志失败：{e}"))?;
    f.write_all(line.as_bytes())
        .map_err(|e| format!("写入团队消息失败：{e}"))?;
    Ok(msg)
}

pub fn create_fries_team(input: CreateTeamInput) -> Result<TeamRecord, String> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err("团队名称不能为空".into());
    }
    let cwd = input.cwd.trim();
    if cwd.is_empty() {
        return Err("工作目录 cwd 不能为空".into());
    }
    let ts = now_ms();
    let id = gen_short_id("team");

    let mut members = Vec::new();
    for (idx, m) in input.members.into_iter().enumerate() {
        let mname = m.name.trim();
        if mname.is_empty() {
            continue;
        }
        let mid = m
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("m-{}", idx + 1));
        let ws_mode = m
            .workspace_mode
            .as_deref()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| matches!(s.as_str(), "worktree" | "inherit"))
            .or_else(|| {
                if input.isolate_worktrees {
                    Some("worktree".into())
                } else {
                    None
                }
            });
        members.push(TeamMember {
            id: mid,
            name: mname.to_string(),
            role: if m.role.trim().is_empty() {
                mname.to_string()
            } else {
                m.role.trim().to_string()
            },
            backend: if m.backend.trim().is_empty() {
                "acp:agy".into()
            } else {
                m.backend.trim().to_string()
            },
            model: m.model.filter(|mr| !mr.id.trim().is_empty()),
            prompt: m.prompt.trim().to_string(),
            session_file: None,
            status: "pending".into(),
            error: None,
            started_at: None,
            finished_at: None,
            last_summary: None,
            workspace_mode: ws_mode,
            cwd: None,
            worktree_branch: None,
            native_conversation_id: None,
        });
    }

    let mut tasks = Vec::new();
    for (idx, t) in input.tasks.into_iter().enumerate() {
        let subj = t.subject.trim();
        if subj.is_empty() {
            continue;
        }
        let tid = t
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("t-{}", idx + 1));
        tasks.push(TeamTask {
            id: tid,
            subject: subj.to_string(),
            description: t.description.trim().to_string(),
            owner_id: t.owner_id.filter(|s| !s.trim().is_empty()),
            status: "pending".into(),
            dependencies: t.dependencies,
            result: None,
            updated_at: ts,
        });
    }

    let perm_mode = input
        .permission_mode
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| matches!(s.as_str(), "bypass" | "auto" | "default" | "plan"))
        .unwrap_or_else(|| "bypass".into());

    let team = TeamRecord {
        id: id.clone(),
        name: name.to_string(),
        goal: input.goal.trim().to_string(),
        cwd: cwd.to_string(),
        source: "fries".into(),
        state: if input.auto_launch {
            "running".into()
        } else {
            "review_pending".into()
        },
        lead_file: input.lead_file.filter(|s| !s.trim().is_empty()),
        permission_mode: perm_mode,
        members,
        tasks,
        created_at: ts,
        updated_at: ts,
    };
    save_fries_team(&team)?;
    let _ = append_team_message(
        &id,
        "system",
        "all",
        "system",
        &format!(
            "已创建团队「{}」（{} 名成员，{} 项任务）",
            team.name,
            team.members.len(),
            team.tasks.len()
        ),
    );
    Ok(team)
}

pub fn update_fries_team(team_id: &str, input: UpdateTeamInput) -> Result<TeamRecord, String> {
    let mut team = load_fries_team(team_id).ok_or_else(|| "团队不存在".to_string())?;
    if let Some(n) = input.name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        team.name = n;
    }
    if let Some(g) = input.goal {
        team.goal = g.trim().to_string();
    }
    if let Some(pm) = input
        .permission_mode
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| matches!(s.as_str(), "bypass" | "auto" | "default" | "plan"))
    {
        team.permission_mode = pm;
    }
    if let Some(new_members) = input.members {
        let prev_map: HashMap<String, TeamMember> =
            team.members.into_iter().map(|m| (m.id.clone(), m)).collect();
        let mut rebuilt = Vec::new();
        for (idx, m) in new_members.into_iter().enumerate() {
            let mname = m.name.trim();
            if mname.is_empty() {
                continue;
            }
            let mid = m
                .id
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("m-{}", idx + 1));
            let prev = prev_map.get(&mid);
            let next_backend = if m.backend.trim().is_empty() {
                prev.map(|p| p.backend.clone()).unwrap_or_else(|| "acp:agy".into())
            } else {
                m.backend.trim().to_string()
            };
            let next_model = m.model.filter(|mr| !mr.id.trim().is_empty());
            let backend_changed = prev.map(|p| p.backend != next_backend).unwrap_or(false);
            let model_changed = prev
                .map(|p| {
                    p.model.as_ref().map(|x| (&x.provider, &x.id))
                        != next_model.as_ref().map(|x| (&x.provider, &x.id))
                })
                .unwrap_or(false);
            // 切换了后端时清空旧会话，下次启动用新后端重建；更换了模型且之前失败时清掉错误标记
            let kept_session = if backend_changed {
                None
            } else {
                prev.and_then(|p| p.session_file.clone())
            };
            let kept_status = if backend_changed {
                "pending".into()
            } else if model_changed && prev.map(|p| p.status == "failed").unwrap_or(false) {
                "paused".into()
            } else {
                prev.map(|p| p.status.clone()).unwrap_or_else(|| "pending".into())
            };
            let kept_error = if backend_changed || model_changed {
                None
            } else {
                prev.and_then(|p| p.error.clone())
            };
            let next_ws_mode = m
                .workspace_mode
                .as_deref()
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| matches!(s.as_str(), "worktree" | "inherit"))
                .or_else(|| prev.and_then(|p| p.workspace_mode.clone()));
            rebuilt.push(TeamMember {
                id: mid,
                name: mname.to_string(),
                role: if m.role.trim().is_empty() {
                    mname.to_string()
                } else {
                    m.role.trim().to_string()
                },
                backend: next_backend,
                model: next_model,
                prompt: m.prompt.trim().to_string(),
                session_file: kept_session,
                status: kept_status,
                error: kept_error,
                started_at: if backend_changed { None } else { prev.and_then(|p| p.started_at) },
                finished_at: if backend_changed { None } else { prev.and_then(|p| p.finished_at) },
                last_summary: if backend_changed { None } else { prev.and_then(|p| p.last_summary.clone()) },
                workspace_mode: next_ws_mode,
                cwd: prev.and_then(|p| p.cwd.clone()),
                worktree_branch: prev.and_then(|p| p.worktree_branch.clone()),
                native_conversation_id: None,
            });
        }
        team.members = rebuilt;
    }
    if let Some(new_tasks) = input.tasks {
        let ts = now_ms();
        let prev_map: HashMap<String, TeamTask> =
            team.tasks.into_iter().map(|t| (t.id.clone(), t)).collect();
        let mut rebuilt = Vec::new();
        for (idx, t) in new_tasks.into_iter().enumerate() {
            let subj = t.subject.trim();
            if subj.is_empty() {
                continue;
            }
            let tid = t
                .id
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("t-{}", idx + 1));
            let prev = prev_map.get(&tid);
            rebuilt.push(TeamTask {
                id: tid,
                subject: subj.to_string(),
                description: t.description.trim().to_string(),
                owner_id: t.owner_id.filter(|s| !s.trim().is_empty()),
                status: prev.map(|p| p.status.clone()).unwrap_or_else(|| "pending".into()),
                dependencies: t.dependencies,
                result: prev.and_then(|p| p.result.clone()),
                updated_at: ts,
            });
        }
        team.tasks = rebuilt;
    }
    team.updated_at = now_ms();
    save_fries_team(&team)?;
    Ok(team)
}

pub fn upsert_fries_task(team_id: &str, input: UpsertTaskInput) -> Result<TeamRecord, String> {
    let mut team = load_fries_team(team_id).ok_or_else(|| "团队不存在".to_string())?;
    let ts = now_ms();
    if let Some(tid) = input.id.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if let Some(existing) = team.tasks.iter_mut().find(|t| t.id == tid) {
            if let Some(s) = input.subject.map(|x| x.trim().to_string()).filter(|x| !x.is_empty()) {
                existing.subject = s;
            }
            if let Some(d) = input.description {
                existing.description = d.trim().to_string();
            }
            if let Some(o) = input.owner_id {
                existing.owner_id = if o.trim().is_empty() { None } else { Some(o.trim().to_string()) };
            }
            if let Some(st) = input.status.map(|x| x.trim().to_lowercase()) {
                if matches!(st.as_str(), "pending" | "in_progress" | "completed" | "failed") {
                    existing.status = st;
                }
            }
            if let Some(deps) = input.dependencies {
                existing.dependencies = deps;
            }
            if let Some(res) = input.result {
                existing.result = if res.trim().is_empty() { None } else { Some(res) };
            }
            existing.updated_at = ts;
            let msg_text = format!(
                "任务「{}」状态更新为 {}{}",
                existing.subject,
                existing.status,
                existing
                    .result
                    .as_deref()
                    .map(|r| format!("：{}", r.chars().take(180).collect::<String>()))
                    .unwrap_or_default()
            );
            team.updated_at = ts;
            save_fries_team(&team)?;
            let _ = append_team_message(team_id, "system", "all", "task", &msg_text);
            return Ok(team);
        }
    }
    let subj = input
        .subject
        .map(|x| x.trim().to_string())
        .filter(|x| !x.is_empty())
        .ok_or_else(|| "新建任务必须提供 subject".to_string())?;
    let tid = input
        .id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("t-{}", team.tasks.len() + 1));
    team.tasks.push(TeamTask {
        id: tid,
        subject: subj.clone(),
        description: input.description.unwrap_or_default().trim().to_string(),
        owner_id: input.owner_id.filter(|s| !s.trim().is_empty()),
        status: input
            .status
            .filter(|s| matches!(s.as_str(), "pending" | "in_progress" | "completed" | "failed"))
            .unwrap_or_else(|| "pending".into()),
        dependencies: input.dependencies.unwrap_or_default(),
        result: input.result.filter(|s| !s.trim().is_empty()),
        updated_at: ts,
    });
    team.updated_at = ts;
    save_fries_team(&team)?;
    let _ = append_team_message(team_id, "system", "all", "task", &format!("新增任务「{subj}」"));
    Ok(team)
}

pub fn delete_fries_team(team_id: &str) -> Result<Vec<String>, String> {
    if is_agy_swarm_id(team_id) {
        return Err("Antigravity 原生 /swarm 为只读映射，无法直接删除".into());
    }
    let team = load_fries_team(team_id).ok_or_else(|| "团队不存在".to_string())?;
    let session_files: Vec<String> = team
        .members
        .iter()
        .filter_map(|m| m.session_file.clone())
        .collect();
    let dir = team_dir(team_id);
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| format!("删除团队目录失败：{e}"))?;
    }
    Ok(session_files)
}

pub fn scan_fries_teams() -> Vec<TeamRecord> {
    let root = teams_root();
    let Ok(entries) = fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path().join("team.json");
        if let Ok(raw) = fs::read_to_string(&p) {
            if let Ok(t) = serde_json::from_str::<TeamRecord>(&raw) {
                out.push(t);
            }
        }
    }
    out
}

/// 根据成员会话文件路径反查所属 Fries 团队与成员 ID
pub fn find_fries_member_by_session(session_file: &str) -> Option<(String, String, String)> {
    let target = session_file.trim().to_lowercase();
    if target.is_empty() {
        return None;
    }
    for team in scan_fries_teams() {
        for m in &team.members {
            if let Some(sf) = &m.session_file {
                if sf.to_lowercase() == target {
                    return Some((team.id.clone(), m.id.clone(), m.name.clone()));
                }
            }
        }
    }
    None
}

/// 读取成员会话最后一条助手消息的结果（正文摘要 & 是否发生 LLM 报错）
pub fn read_last_assistant_outcome(session_file: &str) -> (Option<String>, Option<String>) {
    let msgs: Vec<Value> = if acp::is_acp_file(session_file) {
        acp::parse_acp_file(session_file)
            .and_then(|(b, sid)| acp::load_stored_session(&b, &sid))
            .map(|s| s.messages)
            .unwrap_or_default()
    } else {
        sessions::open_cached(session_file, 16)
            .map(|s| s.messages)
            .unwrap_or_default()
    };

    for m in msgs.iter().rev() {
        if m.get("role").and_then(|r| r.as_str()) != Some("assistant") {
            continue;
        }
        let stop_err = m.get("stopReason").and_then(|s| s.as_str()) == Some("error");
        let err_msg = m
            .get("errorMessage")
            .and_then(|e| e.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let text = match m.get("content") {
            Some(Value::String(s)) => s.trim().to_string(),
            Some(Value::Array(arr)) => arr
                .iter()
                .filter_map(|b| {
                    if b.get("type").and_then(|t| t.as_str()) == Some("text") {
                        b.get("text").and_then(|t| t.as_str()).map(|s| s.to_string())
                    } else {
                        None
                    }
                })
                .collect::<Vec<_>>()
                .join("\n")
                .trim()
                .to_string(),
            _ => String::new(),
        };
        let err = if stop_err || err_msg.is_some() {
            Some(err_msg.unwrap_or_else(|| "模型调用失败（stopReason=error）".into()))
        } else {
            None
        };
        let reply = if text.is_empty() { None } else { Some(text) };
        return (reply, err);
    }
    (None, None)
}

/// 当某个团队成员会话完成一轮（agent_settled / agent_end）时同步状态、报错与摘要
pub fn sync_member_turn_settled(
    session_file: &str,
    last_reply: Option<String>,
    error_msg: Option<String>,
    failed: bool,
) -> Option<String> {
    let (team_id, member_id, member_name) = find_fries_member_by_session(session_file)?;
    let mut team = load_fries_team(&team_id)?;
    let ts = now_ms();
    let is_failed = failed || error_msg.is_some();
    let mut changed = false;

    for m in &mut team.members {
        if m.id == member_id {
            if m.status != "paused" && m.status != "stopped" {
                m.status = if is_failed { "failed".into() } else { "completed".into() };
                m.finished_at = Some(ts);
                changed = true;
            }
            if let Some(ref err) = error_msg {
                m.error = Some(err.chars().take(500).collect());
                changed = true;
            } else if !is_failed {
                m.error = None;
            }
            if let Some(ref reply) = last_reply {
                let clean = reply.trim();
                if !clean.is_empty() {
                    m.last_summary = Some(clean.chars().take(500).collect());
                    changed = true;
                }
            }
        }
    }

    // 同步该成员名下 in_progress 的任务
    for t in &mut team.tasks {
        if t.owner_id.as_deref() == Some(member_id.as_str()) && t.status == "in_progress" {
            t.status = if is_failed { "failed".into() } else { "completed".into() };
            t.updated_at = ts;
            if let Some(ref err) = error_msg {
                t.result = Some(format!("执行失败：{}", err.chars().take(360).collect::<String>()));
            } else if let Some(ref reply) = last_reply {
                let clean = reply.trim();
                if !clean.is_empty() {
                    t.result = Some(clean.chars().take(400).collect());
                }
            }
            changed = true;
        }
    }

    // 如果团队内所有成员都非 running/starting/pending/paused，收敛团队总状态
    if team.state == "running" {
        let any_active = team
            .members
            .iter()
            .any(|m| matches!(m.status.as_str(), "running" | "starting" | "pending" | "paused"));
        if !any_active && !team.members.is_empty() {
            let any_failed = team.members.iter().any(|m| m.status == "failed");
            team.state = if any_failed { "failed".into() } else { "completed".into() };
            changed = true;
        }
    }

    if changed {
        team.updated_at = ts;
        let _ = save_fries_team(&team);
    }

    if let Some(err) = error_msg {
        let snippet: String = err.chars().take(600).collect();
        let _ = append_team_message(
            &team_id,
            &member_name,
            "lead",
            "status",
            &format!("执行失败：{snippet}"),
        );
    } else if let Some(reply) = last_reply {
        let clean = reply.trim();
        if !clean.is_empty() {
            let snippet: String = clean.chars().take(800).collect();
            let _ = append_team_message(
                &team_id,
                &member_name,
                "lead",
                if is_failed { "status" } else { "result" },
                &snippet,
            );
        }
    }

    Some(team_id)
}

/// 构造发给 Fries 团队成员的系统协作前缀，使其清晰知道角色、队友与汇报方式
pub fn build_member_initial_prompt(team: &TeamRecord, member: &TeamMember) -> String {
    let roster: Vec<String> = team
        .members
        .iter()
        .map(|m| {
            let model_tag = m
                .model
                .as_ref()
                .map(|mr| format!("{}/{}", mr.provider, mr.id))
                .unwrap_or_else(|| m.backend.clone());
            let mark = if m.id == member.id { "（你）" } else { "" };
            format!("- {} [{}] ({}){}", m.name, m.role, model_tag, mark)
        })
        .collect();

    let my_tasks: Vec<String> = team
        .tasks
        .iter()
        .filter(|t| t.owner_id.as_deref() == Some(member.id.as_str()))
        .map(|t| {
            if t.description.is_empty() {
                format!("- [{}] {}", t.id, t.subject)
            } else {
                format!("- [{}] {}: {}", t.id, t.subject, t.description)
            }
        })
        .collect();

    let mut out = format!(
        "[Fries 多 Agent 协作上下文]\n团队：{} (ID: {})\n总体目标：{}\n你的身份：{}（角色：{}）\n团队花名册：\n{}\n",
        team.name,
        team.id,
        if team.goal.is_empty() { "(未指定)" } else { &team.goal },
        member.name,
        member.role,
        roster.join("\n"),
    );
    if !my_tasks.is_empty() {
        out.push_str(&format!("分配给你的任务：\n{}\n", my_tasks.join("\n")));
    }
    out.push_str(
        "协作指引：如需与其他成员通信，可调用 pi-desk MCP 的 `team_message` / `team_status` / `team_task_update`；完成后请给出清晰的结果摘要。\n\n[你的任务指令]\n",
    );
    if !member.prompt.is_empty() {
        out.push_str(&member.prompt);
    } else if !team.goal.is_empty() {
        out.push_str(&team.goal);
    } else {
        out.push_str("请根据上述团队目标与分配的任务开始工作。");
    }
    out
}

// ---------- Antigravity 原生 /swarm 只读投影适配器 ----------

fn agy_brain_roots() -> Vec<PathBuf> {
    let h = home_dir();
    vec![
        h.join(".gemini").join("antigravity-cli").join("brain"),
        h.join(".gemini").join("antigravity").join("brain"),
    ]
}

fn find_agy_brain_dir(native_sid: &str) -> Option<PathBuf> {
    if native_sid.is_empty()
        || native_sid.contains('/')
        || native_sid.contains('\\')
        || native_sid.contains("..")
    {
        return None;
    }
    for root in agy_brain_roots() {
        let p = root.join(native_sid);
        if p.is_dir() {
            return Some(p);
        }
    }
    None
}

fn parse_ts_ms(v: Option<&Value>, fallback: u64) -> u64 {
    let Some(val) = v else {
        return fallback;
    };
    if let Some(n) = val.as_u64() {
        return if n < 10_000_000_000 { n * 1000 } else { n };
    }
    if let Some(f) = val.as_f64() {
        let n = f as u64;
        return if n < 10_000_000_000 { n * 1000 } else { n };
    }
    fallback
}

fn file_mtime_ms(p: &Path) -> u64 {
    fs::metadata(p)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn map_agy_swarm_member_status(obj: &serde_json::Map<String, Value>) -> String {
    if obj.get("killed").and_then(|x| x.as_bool()).unwrap_or(false) {
        return "stopped".into();
    }
    let phase = obj
        .get("phase")
        .or_else(|| obj.get("state"))
        .or_else(|| obj.get("desired_state"))
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let wake_mode = obj
        .get("wake_mode")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match phase.as_str() {
        "killed" | "stopped" => "stopped".into(),
        "failed" | "error" => "failed".into(),
        "completed" | "done" => "completed".into(),
        "working" | "active" => "running".into(),
        // AGY /swarm 里 phase="RUNNING" 只代表成员存活未 kill；
        // wake_mode="working" 才是真正在跑这一轮，mentions/anything 表示已休眠待命（0 消耗）
        "running" => {
            if wake_mode == "working" {
                "running".into()
            } else {
                "idle".into()
            }
        }
        "waiting" | "idle" | "ready" => "idle".into(),
        _ => "idle".into(),
    }
}

pub fn read_agy_swarm_snapshot(native_sid: &str, running_files: &HashSet<String>) -> Option<TeamSnapshot> {
    let brain = find_agy_brain_dir(native_sid)?;
    let swarm_dir = brain.join(".system_generated").join("swarm");
    let swarm_json_p = swarm_dir.join("swarm.json");
    let members_json_p = swarm_dir.join("members.json");
    if !swarm_json_p.is_file() && !members_json_p.is_file() {
        return None;
    }

    let raw_swarm: Value = fs::read_to_string(&swarm_json_p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null);
    let raw_members: Value = fs::read_to_string(&members_json_p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null);

    let stored_acp = acp::load_stored_session("acp:agy", native_sid);
    let cwd = stored_acp
        .as_ref()
        .map(|s| s.cwd.clone())
        .unwrap_or_default();
    let lead_file = Some(acp::make_acp_file("acp:agy", native_sid));

    let title = raw_members
        .get("title")
        .and_then(|x| x.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            stored_acp
                .as_ref()
                .map(|s| s.title.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| format!("AGY Swarm · {}", &native_sid[..native_sid.len().min(8)]));

    let created_at = parse_ts_ms(
        raw_swarm.get("created_at"),
        file_mtime_ms(&swarm_json_p).max(file_mtime_ms(&members_json_p)),
    );
    let mut updated_at = file_mtime_ms(&members_json_p)
        .max(file_mtime_ms(&swarm_json_p))
        .max(file_mtime_ms(&swarm_dir.join("board.jsonl")));

    let mut members = Vec::new();
    if let Some(map) = raw_members.get("members").and_then(|x| x.as_object()) {
        for (name, val) in map {
            let Some(obj) = val.as_object() else {
                continue;
            };
            let conv_id = obj
                .get("conversation_id")
                .and_then(|x| x.as_str())
                .map(|s| s.to_string());
            let role = obj
                .get("role")
                .and_then(|x| x.as_str())
                .unwrap_or(name)
                .to_string();
            let model_id = obj
                .get("applied_model")
                .or_else(|| obj.get("desired_model"))
                .or_else(|| obj.get("model"))
                .and_then(|x| x.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let status = map_agy_swarm_member_status(obj);
            let err = obj
                .get("last_error")
                .or_else(|| obj.get("error"))
                .and_then(|x| x.as_str())
                .map(|s| s.to_string());
            let ws_mode = obj
                .get("workspace_mode")
                .and_then(|x| x.as_str())
                .map(|s| s.to_string());
            members.push(TeamMember {
                id: name.clone(),
                name: name.clone(),
                role,
                backend: "acp:agy".into(),
                model: model_id.map(|id| TeamModelRef {
                    provider: "acp:agy".into(),
                    id,
                }),
                prompt: String::new(),
                session_file: conv_id
                    .as_deref()
                    .map(|cid| acp::make_acp_file("acp:agy", cid)),
                status,
                error: err,
                started_at: Some(created_at),
                finished_at: None,
                last_summary: None,
                workspace_mode: ws_mode,
                cwd: None,
                worktree_branch: None,
                native_conversation_id: conv_id,
            });
        }
    }
    members.sort_by(|a, b| a.name.cmp(&b.name));

    let mut messages = Vec::new();
    let board_path = swarm_dir.join("board.jsonl");
    if let Ok(raw_board) = fs::read_to_string(&board_path) {
        let mut seq_fallback = 0u64;
        for line in raw_board.lines() {
            let t = line.trim();
            if t.is_empty() {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(t) else {
                continue;
            };
            seq_fallback += 1;
            let seq = v.get("seq").and_then(|x| x.as_u64()).unwrap_or(seq_fallback);
            let agent = v
                .get("agent")
                .and_then(|x| x.as_str())
                .unwrap_or("system")
                .to_string();
            let text = v
                .get("text")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let kind = v
                .get("kind")
                .and_then(|x| x.as_str())
                .unwrap_or("chat")
                .to_string();
            let ts = parse_ts_ms(v.get("time"), updated_at);
            if ts > updated_at {
                updated_at = ts;
            }
            if !text.trim().is_empty() {
                messages.push(TeamMessage {
                    id: format!("board-{seq}"),
                    seq,
                    from: agent,
                    to: "all".into(),
                    kind,
                    text,
                    timestamp: ts,
                });
            }
        }
    }
    if messages.len() > 200 {
        messages.drain(0..messages.len() - 200);
    }

    let lead_running = lead_file
        .as_deref()
        .map(|lf| running_files.contains(&lf.to_lowercase()))
        .unwrap_or(false);
    if lead_running {
        for m in &mut members {
            if m.name == "coordinator" && m.status == "idle" {
                m.status = "running".into();
            }
        }
    }

    let running_count = members.iter().filter(|m| m.status == "running").count();
    let workers: Vec<&TeamMember> = members
        .iter()
        .filter(|m| m.name != "coordinator" && m.name != "monitor")
        .collect();
    let all_workers_done = !workers.is_empty()
        && workers
            .iter()
            .all(|m| matches!(m.status.as_str(), "stopped" | "completed"));
    let state = if running_count > 0 {
        "running".into()
    } else if all_workers_done {
        "completed".into()
    } else {
        "idle".into()
    };

    let team = TeamRecord {
        id: format!("{AGY_SWARM_PREFIX}{native_sid}"),
        name: title,
        goal: "Antigravity 原生 /swarm 蜂群协作（支持 @成员 直接引导）".into(),
        cwd,
        source: "agy-swarm".into(),
        state,
        lead_file,
        permission_mode: "auto".into(),
        members,
        tasks: Vec::new(),
        created_at,
        updated_at,
    };

    Some(TeamSnapshot {
        team,
        messages,
        running_count,
        task_done: 0,
        task_total: 0,
    })
}

pub fn scan_agy_swarms(running_files: &HashSet<String>) -> Vec<TeamSnapshot> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for root in agy_brain_roots() {
        let Ok(dirs) = fs::read_dir(&root) else {
            continue;
        };
        for entry in dirs.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(sid) = entry.file_name().to_str().map(|s| s.to_string()) else {
                continue;
            };
            if !seen.insert(sid.clone()) {
                continue;
            }
            let swarm_dir = path.join(".system_generated").join("swarm");
            if swarm_dir.join("swarm.json").is_file() || swarm_dir.join("members.json").is_file() {
                if let Some(snap) = read_agy_swarm_snapshot(&sid, running_files) {
                    out.push(snap);
                }
            }
        }
    }
    out
}

/// 计算磁盘上 AGY /swarm 状态指纹（供 watcher 2.5s 轮询增量检测，无变化不推 WS）
pub fn agy_swarms_fingerprint() -> String {
    let mut parts = Vec::new();
    let mut seen = HashSet::new();
    for root in agy_brain_roots() {
        let Ok(dirs) = fs::read_dir(&root) else {
            continue;
        };
        for entry in dirs.flatten() {
            let path = entry.path();
            let Some(sid) = entry.file_name().to_str().map(|s| s.to_string()) else {
                continue;
            };
            if !seen.insert(sid.clone()) {
                continue;
            }
            let swarm_dir = path.join(".system_generated").join("swarm");
            let mp = swarm_dir.join("members.json");
            let bp = swarm_dir.join("board.jsonl");
            if mp.is_file() || swarm_dir.join("swarm.json").is_file() {
                let m_len = fs::metadata(&mp).map(|m| m.len()).unwrap_or(0);
                let m_mt = file_mtime_ms(&mp);
                let b_len = fs::metadata(&bp).map(|m| m.len()).unwrap_or(0);
                let b_mt = file_mtime_ms(&bp);
                parts.push(format!("{sid}:{m_len}:{m_mt}:{b_len}:{b_mt}"));
            }
        }
    }
    parts.sort();
    parts.join("|")
}

/// 严格只读解析 Antigravity brain transcript.jsonl 为 Fries MessageList 兼容的消息数组
pub fn read_agy_brain_transcript(native_conv_id: &str, limit: usize) -> Vec<Value> {
    let Some(brain) = find_agy_brain_dir(native_conv_id) else {
        return Vec::new();
    };
    let path = brain
        .join(".system_generated")
        .join("logs")
        .join("transcript.jsonl");
    let Ok(meta) = fs::metadata(&path) else {
        return Vec::new();
    };
    if meta.len() > 24 * 1024 * 1024 {
        return Vec::new();
    }
    let Ok(raw) = fs::read_to_string(&path) else {
        return Vec::new();
    };

    let mut msgs = Vec::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(t) else {
            continue;
        };
        let role = v
            .get("role")
            .or_else(|| v.get("type"))
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let ts = parse_ts_ms(v.get("timestamp").or_else(|| v.get("time")), 0);

        if role == "user" || role == "assistant" || role == "model" {
            let norm_role = if role == "model" { "assistant" } else { role.as_str() };
            let mut blocks = Vec::new();
            if let Some(txt) = v.get("text").or_else(|| v.get("content")).and_then(|x| x.as_str()) {
                if !txt.trim().is_empty() {
                    blocks.push(json!({ "type": "text", "text": txt }));
                }
            } else if let Some(arr) = v
                .get("content")
                .or_else(|| v.get("parts"))
                .and_then(|x| x.as_array())
            {
                for part in arr {
                    if let Some(s) = part.as_str() {
                        if !s.trim().is_empty() {
                            blocks.push(json!({ "type": "text", "text": s }));
                        }
                        continue;
                    }
                    if let Some(txt) = part.get("text").and_then(|x| x.as_str()) {
                        let is_thought = part.get("thought").and_then(|x| x.as_bool()).unwrap_or(false)
                            || part.get("type").and_then(|x| x.as_str()) == Some("thinking");
                        if !txt.trim().is_empty() {
                            if is_thought {
                                blocks.push(json!({ "type": "thinking", "thinking": txt }));
                            } else {
                                blocks.push(json!({ "type": "text", "text": txt }));
                            }
                        }
                    } else if let Some(fc) = part.get("functionCall").or_else(|| part.get("toolCall")) {
                        let name = fc.get("name").and_then(|x| x.as_str()).unwrap_or("tool");
                        let args = fc
                            .get("args")
                            .or_else(|| fc.get("arguments"))
                            .cloned()
                            .unwrap_or_else(|| json!({}));
                        let id = fc
                            .get("id")
                            .and_then(|x| x.as_str())
                            .unwrap_or("call")
                            .to_string();
                        blocks.push(json!({
                            "type": "toolCall",
                            "id": id,
                            "name": name,
                            "arguments": args,
                        }));
                    }
                }
            }
            if !blocks.is_empty() {
                msgs.push(json!({
                    "role": norm_role,
                    "content": blocks,
                    "provider": "acp:agy",
                    "timestamp": ts,
                }));
            }
        }
    }

    if msgs.len() > limit {
        msgs.drain(0..msgs.len() - limit);
    }
    msgs
}

// ---------- 统一查询接口（Fries 原生团队 + AGY 原生 /swarm） ----------

fn enrich_fries_snapshot(mut team: TeamRecord, running_files: &HashSet<String>) -> TeamSnapshot {
    let mut running_count = 0usize;
    for m in &mut team.members {
        let is_live = m
            .session_file
            .as_deref()
            .map(|sf| running_files.contains(&sf.to_lowercase()))
            .unwrap_or(false);
        if is_live {
            m.status = "running".into();
            running_count += 1;
        } else if m.status == "starting" {
            running_count += 1;
        } else if m.status == "running" {
            // 进程已不在 running 集合里但持久化状态还停在 running（例如重启后），回落为 idle
            m.status = "idle".into();
        }
    }
    let task_total = team.tasks.len();
    let task_done = team.tasks.iter().filter(|t| t.status == "completed").count();
    let messages = read_fries_messages(&team.id, 200);
    TeamSnapshot {
        team,
        messages,
        running_count,
        task_done,
        task_total,
    }
}

fn summary_from_snapshot(snap: &TeamSnapshot) -> TeamSummary {
    let mut backends = Vec::new();
    for m in &snap.team.members {
        if !backends.contains(&m.backend) {
            backends.push(m.backend.clone());
        }
    }
    TeamSummary {
        id: snap.team.id.clone(),
        name: snap.team.name.clone(),
        goal: snap.team.goal.clone(),
        cwd: snap.team.cwd.clone(),
        source: snap.team.source.clone(),
        state: snap.team.state.clone(),
        lead_file: snap.team.lead_file.clone(),
        permission_mode: snap.team.permission_mode.clone(),
        member_count: snap.team.members.len(),
        running_count: snap.running_count,
        task_total: snap.task_total,
        task_done: snap.task_done,
        backends,
        created_at: snap.team.created_at,
        updated_at: snap.team.updated_at,
    }
}

pub fn list_all_teams(running_files: &HashSet<String>) -> Vec<TeamSummary> {
    let mut list = Vec::new();
    for t in scan_fries_teams() {
        let snap = enrich_fries_snapshot(t, running_files);
        list.push(summary_from_snapshot(&snap));
    }
    for snap in scan_agy_swarms(running_files) {
        list.push(summary_from_snapshot(&snap));
    }
    list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    list
}

pub fn get_team_snapshot(team_id: &str, running_files: &HashSet<String>) -> Option<TeamSnapshot> {
    if let Some(sid) = native_sid_from_swarm_id(team_id) {
        return read_agy_swarm_snapshot(sid, running_files);
    }
    let team = load_fries_team(team_id)?;
    Some(enrich_fries_snapshot(team, running_files))
}

pub fn read_member_transcript(
    team_id: &str,
    member_id: &str,
    running_files: &HashSet<String>,
    limit: usize,
) -> Result<Value, String> {
    let snap = get_team_snapshot(team_id, running_files).ok_or_else(|| "团队不存在".to_string())?;
    let member = snap
        .team
        .members
        .iter()
        .find(|m| m.id == member_id || m.name == member_id)
        .ok_or_else(|| "团队成员不存在".to_string())?;

    if snap.team.source == "agy-swarm" {
        let msgs = member
            .native_conversation_id
            .as_deref()
            .map(|cid| read_agy_brain_transcript(cid, limit))
            .unwrap_or_default();
        return Ok(json!({
            "member": member,
            "messages": msgs,
            "running": member.status == "running",
        }));
    }

    let Some(sf) = member.session_file.as_deref() else {
        return Ok(json!({
            "member": member,
            "messages": [],
            "running": false,
        }));
    };
    let is_running = running_files.contains(&sf.to_lowercase());
    if acp::is_acp_file(sf) {
        let opened = acp::open_acp_session(sf, limit, None, is_running)?;
        Ok(json!({
            "member": member,
            "messages": opened.get("messages").cloned().unwrap_or_else(|| json!([])),
            "stats": opened.get("stats").cloned().unwrap_or(Value::Null),
            "running": is_running,
        }))
    } else {
        let opened = sessions::open_cached(sf, limit)?;
        Ok(json!({
            "member": member,
            "messages": opened.messages,
            "stats": opened.stats,
            "running": is_running,
        }))
    }
}
