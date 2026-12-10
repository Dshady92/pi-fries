#!/usr/bin/env node
/**
 * pi-desk 跨会话联动 MCP Server（零依赖，标准 JSON-RPC 2.0 over stdio）
 *
 * 直连本机 pi-desk host（默认 http://127.0.0.1:7788，loopback 免鉴权），
 * 暴露 6 个跨会话编排工具：
 *   - list_sessions    列出会话（可按项目/关键词过滤）
 *   - read_session     读取目标会话精简上下文摘要
 *   - send_to_session  向目标会话发消息（空闲自动唤醒，运行中支持 steer / follow_up，可选同步等待）
 *   - spawn_session    在指定目录启动子会话并发送初始任务（记录 parentSession，可选同步等待）
 *   - wait_session     等待目标会话完成当前轮并返回最后回复
 *   - fork_session     从目标会话分叉出新会话
 *
 * 环境变量：
 *   PI_DESK_URL   控制面地址，默认 http://127.0.0.1:7788
 *   PI_DESK_TOKEN 若连非本机地址，可提供 Bearer token
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const BASE_URL = (process.env.PI_DESK_URL || "http://127.0.0.1:7788").replace(/\/+$/, "");
const TOKEN = (process.env.PI_DESK_TOKEN || "").trim();

const TOOLS = [
  {
    name: "list_sessions",
    description: "列出 pi-desk 中的会话（包含标题、文件路径 file、项目目录 cwd、运行状态 running、父会话 parent_session、更新时间）。",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string", description: "可选，只看指定项目目录下的会话（大小写不敏感）" },
        query: { type: "string", description: "可选，按标题或路径关键词过滤" },
        runningOnly: { type: "boolean", description: "可选，为 true 时只返回正在运行的会话" },
        limit: { type: "number", description: "最多返回条数，默认 20，最大 100" },
      },
    },
  },
  {
    name: "read_session",
    description: "读取目标会话最近 N 条用户/助手对话的精简摘要（自动剥离重复引用前缀并按字符预算截断）。",
    inputSchema: {
      type: "object",
      required: ["file"],
      properties: {
        file: { type: "string", description: "目标会话 .jsonl 或 acp:// 路径（从 list_sessions 获取）" },
        limit: { type: "number", description: "最多读取多少条 user/assistant 消息，默认 12" },
        maxChars: { type: "number", description: "总字符预算，默认 6000" },
        maxPerMsg: { type: "number", description: "单条消息截断上限，默认 800" },
      },
    },
  },
  {
    name: "search_session",
    description: "在目标会话的完整历史中按关键词搜索上下文（支持 pi .jsonl 与 acp:// 会话），返回命中的消息索引、角色与上下文片段。",
    inputSchema: {
      type: "object",
      required: ["file", "query"],
      properties: {
        file: { type: "string", description: "目标会话 .jsonl 或 acp:// 路径（从 list_sessions 获取）" },
        query: { type: "string", description: "搜索关键词（不区分大小写）" },
        maxHits: { type: "number", description: "最多返回命中条数，默认 10（最大 30）" },
        contextChars: { type: "number", description: "每条命中前后截取字符数，默认 220" },
      },
    },
  },
  {
    name: "send_to_session",
    description: "向目标会话发送消息。目标会话空闲时会自动唤醒；运行中可传 mode=steer（插入引导）或 follow_up（本轮后排队）。可选 wait=true 阻塞等待其完成并返回回复。",
    inputSchema: {
      type: "object",
      required: ["file", "message"],
      properties: {
        file: { type: "string", description: "目标会话 .jsonl 文件路径" },
        cwd: { type: "string", description: "可选，目标会话所属项目目录；省略时自动从列表查" },
        message: { type: "string", description: "要发送给目标会话的指令或问题" },
        mode: { type: "string", enum: ["prompt", "steer", "follow_up"], description: "发送模式，默认 prompt" },
        wait: { type: "boolean", description: "是否等待目标会话本轮完成并返回回复，默认 false" },
        timeoutSec: { type: "number", description: "wait=true 时的等待超时秒数，默认 120（最大 600）" },
        depth: { type: "number", description: "委派嵌套深度（防止循环调用，最大 3）" },
      },
    },
  },
  {
    name: "spawn_session",
    description: "在指定项目目录创建一个新的子会话并立即发送初始任务（支持指定 pi 或 acp:agy 后端及模型，记录 parentSession 血缘）。可选 wait=true 同步等待子会话完成并返回结果。",
    inputSchema: {
      type: "object",
      required: ["cwd", "message"],
      properties: {
        cwd: { type: "string", description: "子会话工作目录（绝对路径）" },
        message: { type: "string", description: "发给子会话的初始任务指令" },
        backend: { type: "string", description: "可选，后端标识：'pi' 或 'acp:agy'（默认 pi）" },
        model: {
          type: "object",
          description: "可选，指定模型 { provider, model }",
          properties: {
            provider: { type: "string" },
            model: { type: "string" },
          },
        },
        parentFile: { type: "string", description: "可选，父会话 .jsonl 或 acp:// 路径（用于记录血缘）" },
        title: { type: "string", description: "可选，为子会话设置易读标题" },
        wait: { type: "boolean", description: "是否同步等待子会话完成并返回回复，默认 false" },
        timeoutSec: { type: "number", description: "wait=true 时的等待超时秒数，默认 120（最大 600）" },
        depth: { type: "number", description: "委派嵌套深度（防止循环调用，最大 3）" },
      },
    },
  },
  {
    name: "wait_session",
    description: "阻塞等待目标会话完成当前轮（监听 agent_settled），返回是否完成及最后一条助手回复。",
    inputSchema: {
      type: "object",
      required: ["file"],
      properties: {
        file: { type: "string", description: "目标会话 .jsonl 或 acp:// 文件路径" },
        timeoutSec: { type: "number", description: "超时秒数，默认 120（最大 600）" },
      },
    },
  },
  {
    name: "fork_session",
    description: "基于已有会话即时分叉出一个独立新会话（可指定截断到某条消息索引，保留完整上下文但不影响原会话）。",
    inputSchema: {
      type: "object",
      required: ["file"],
      properties: {
        file: { type: "string", description: "源会话 .jsonl 或 acp:// 文件路径" },
        upToIndex: { type: "number", description: "可选，截断到第几条消息（0-based，含）；省略则复制整条会话" },
        title: { type: "string", description: "可选，新分支会话标题" },
      },
    },
  },
  {
    name: "list_models",
    description: "列出 Fries 本地可用的 Pi 与 Antigravity (acp:agy) 模型清单，便于在创建多 Agent 团队时为不同成员挑选最合适的后端与模型。",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string", description: "可选，项目目录" },
        backend: { type: "string", description: "可选，'pi' 或 'acp:agy'；省略时同时返回两者" },
      },
    },
  },
  {
    name: "team_create",
    description: "创建一个多 Agent 协作团队（支持 Pi 与 acp:agy 混编，每个成员可配独立后端、模型、角色和初始任务指令，并支持任务列表与依赖）。autoLaunch=false 时进入待审阅状态供用户在 Fries 协作工作台微调后批准启动；autoLaunch=true 时立即并行拉起全部成员。",
    inputSchema: {
      type: "object",
      required: ["name", "cwd", "members"],
      properties: {
        name: { type: "string", description: "团队名称" },
        goal: { type: "string", description: "团队总体目标" },
        cwd: { type: "string", description: "项目工作目录（绝对路径）" },
        leadFile: { type: "string", description: "可选，主导会话路径" },
        permissionMode: {
          type: "string",
          enum: ["bypass", "auto", "default", "plan"],
          description: "可选，AGY 成员权限审批策略：'bypass'（免审批全自动，默认）| 'auto'（自动审批常规操作）| 'default'（逐条询问）| 'plan'（只读规划）",
        },
        autoLaunch: { type: "boolean", description: "是否创建后立即启动所有成员，默认 false（先审阅）" },
        members: {
          type: "array",
          description: "团队成员列表（1~8 名）",
          items: {
            type: "object",
            required: ["name", "prompt"],
            properties: {
              id: { type: "string" },
              name: { type: "string", description: "成员名称（如 architect / backend / frontend / reviewer）" },
              role: { type: "string", description: "角色说明" },
              backend: { type: "string", description: "后端：'acp:agy' 或 'pi'" },
              model: {
                type: "object",
                properties: {
                  provider: { type: "string" },
                  id: { type: "string" },
                },
              },
              prompt: { type: "string", description: "分配给该成员的具体任务指令" },
            },
          },
        },
        tasks: {
          type: "array",
          description: "可选，团队任务清单",
          items: {
            type: "object",
            required: ["subject"],
            properties: {
              id: { type: "string" },
              subject: { type: "string" },
              description: { type: "string" },
              ownerId: { type: "string" },
              dependencies: { type: "array", items: { type: "string" } },
            },
          },
        },
      },
    },
  },
  {
    name: "team_list",
    description: "列出 Fries 中的全部多 Agent 团队（包含 Fries 原生 Pi+AGY 混编团队以及自动发现的 Antigravity 原生 /swarm）。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "team_status",
    description: "查看指定团队的完整实时快照（成员运行状态、任务进度、通信板消息流）。",
    inputSchema: {
      type: "object",
      required: ["teamId"],
      properties: {
        teamId: { type: "string", description: "团队 ID（从 team_list 或 team_create 获取）" },
      },
    },
  },
  {
    name: "team_message",
    description: "在团队通信板发送消息并实时投递给指定成员（或广播给 all）。支持 Fries 团队与 AGY 原生 /swarm（自动转 @成员 引导）。",
    inputSchema: {
      type: "object",
      required: ["teamId", "text"],
      properties: {
        teamId: { type: "string" },
        to: { type: "string", description: "目标成员名称/ID，或 'all' 广播全体（默认 all）" },
        text: { type: "string", description: "消息或指令内容" },
        from: { type: "string", description: "发送者标识，默认 agent" },
      },
    },
  },
  {
    name: "team_task_update",
    description: "新增或更新团队任务的状态、负责人与结果摘要。",
    inputSchema: {
      type: "object",
      required: ["teamId"],
      properties: {
        teamId: { type: "string" },
        id: { type: "string", description: "更新已有任务时传入任务 ID；省略则新增任务" },
        subject: { type: "string" },
        description: { type: "string" },
        ownerId: { type: "string" },
        status: { type: "string", enum: ["pending", "in_progress", "completed", "failed"] },
        result: { type: "string" },
      },
    },
  },
  {
    name: "team_wait",
    description: "等待团队内当前运行中的所有成员完成本轮工作并返回完整团队快照与成员摘要。",
    inputSchema: {
      type: "object",
      required: ["teamId"],
      properties: {
        teamId: { type: "string" },
        timeoutSec: { type: "number", description: "超时秒数，默认 180（最大 600）" },
      },
    },
  },
  {
    name: "team_control",
    description: "控制团队生命周期：launch（启动/批准）、pause（暂停全队）、resume（恢复）、delete（删除）。",
    inputSchema: {
      type: "object",
      required: ["teamId", "action"],
      properties: {
        teamId: { type: "string" },
        action: { type: "string", enum: ["launch", "pause", "resume", "delete"] },
        memberId: { type: "string", description: "可选，launch/resume 时只作用于单个成员" },
        prompt: { type: "string", description: "可选，resume 时附带的续接指令" },
      },
    },
  },
];

async function apiCall(path, body) {
  const headers = { "Content-Type": "application/json" };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  const res = await fetch(`${BASE_URL}/api${path}`, {
    method: body !== undefined ? "POST" : "GET",
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return data;
}

function normPath(p) {
  return String(p || "").trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

async function resolveCwdForFile(file) {
  const data = await apiCall("/sessions");
  const fl = file.toLowerCase();
  const hit = (data.sessions || []).find((s) => String(s.file || "").toLowerCase() === fl);
  if (hit?.cwd) return hit.cwd;
  const ctx = await apiCall("/session/context", { file, limit: 1 });
  return ctx?.session?.cwd || "";
}

async function callTool(name, args = {}) {
  switch (name) {
    case "list_sessions": {
      const data = await apiCall("/sessions");
      const cwdFilter = args.cwd ? normPath(args.cwd) : "";
      const q = String(args.query || "").trim().toLowerCase();
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      let list = (data.sessions || []).filter((s) => !s.side);
      if (cwdFilter) list = list.filter((s) => normPath(s.cwd) === cwdFilter);
      if (args.runningOnly) list = list.filter((s) => !!s.running);
      if (q) {
        list = list.filter((s) =>
          `${s.title || ""} ${s.cwd || ""} ${s.file || ""}`.toLowerCase().includes(q),
        );
      }
      const items = list.slice(0, limit).map((s) => ({
        id: s.id,
        title: s.title,
        file: s.file,
        cwd: s.cwd,
        running: !!s.running,
        parent_session: s.parent_session || undefined,
        mtime_ms: s.mtime_ms,
      }));
      return { total: list.length, sessions: items };
    }

    case "read_session": {
      const file = String(args.file || "").trim();
      if (!file) throw new Error("缺少 file 参数");
      return await apiCall("/session/context", {
        file,
        limit: args.limit ?? 12,
        maxChars: args.maxChars ?? 6000,
        maxPerMsg: args.maxPerMsg ?? 800,
      });
    }

    case "search_session": {
      const file = String(args.file || "").trim();
      const query = String(args.query || "").trim();
      if (!file || !query) throw new Error("缺少 file 或 query 参数");
      const maxHits = Math.max(1, Math.min(30, Number(args.maxHits) || 10));
      const ctxChars = Math.max(60, Math.min(800, Number(args.contextChars) || 220));
      const qLow = query.toLowerCase();
      const extractText = (content) => {
        if (typeof content === "string") return content;
        if (!Array.isArray(content)) return "";
        return content
          .filter((b) => b && (b.type === "text" || b.type === "thinking"))
          .map((b) => b.text || b.thinking || "")
          .join("\n");
      };
      const messages = [];
      if (file.startsWith("acp://")) {
        const rest = file.slice("acp://".length);
        const slash = rest.indexOf("/");
        if (slash < 0) throw new Error("无效的 acp:// 路径");
        const sanitize = (s) => s.replace(/[^a-zA-Z0-9_-]/g, "_");
        const p = path.join(
          os.homedir(),
          ".pi-desk",
          "acp-sessions",
          sanitize(rest.slice(0, slash)),
          `${sanitize(rest.slice(slash + 1))}.json`,
        );
        const data = JSON.parse(fs.readFileSync(p, "utf8"));
        for (const m of data.messages || []) messages.push(m);
      } else {
        const raw = fs.readFileSync(file, "utf8");
        for (const line of raw.split("\n")) {
          const t = line.trim();
          if (!t || !t.includes('"message"')) continue;
          try {
            const v = JSON.parse(t);
            if (v.type === "message" && v.message) messages.push(v.message);
          } catch {}
        }
      }
      const hits = [];
      for (let i = messages.length - 1; i >= 0 && hits.length < maxHits; i--) {
        const m = messages[i];
        const role = m?.role || "";
        if (role !== "user" && role !== "assistant") continue;
        const txt = extractText(m.content);
        const pos = txt.toLowerCase().indexOf(qLow);
        if (pos < 0) continue;
        const start = Math.max(0, pos - ctxChars);
        const end = Math.min(txt.length, pos + query.length + ctxChars);
        const snippet = (start > 0 ? "…" : "") + txt.slice(start, end).trim() + (end < txt.length ? "…" : "");
        hits.push({ index: i, role, snippet });
      }
      hits.reverse();
      return { file, query, totalMessages: messages.length, hitCount: hits.length, hits };
    }

    case "send_to_session": {
      const file = String(args.file || "").trim();
      const message = String(args.message || "").trim();
      if (!file || !message) throw new Error("缺少 file 或 message 参数");
      const cwd = String(args.cwd || "").trim() || (await resolveCwdForFile(file));
      if (!cwd) throw new Error("无法解析目标会话的 cwd，请显式传入 cwd 参数");
      const depth = Number(args.depth || 1);
      const sendRes = await apiCall("/prompt", {
        cwd,
        file,
        text: message,
        mode: args.mode || "prompt",
        depth,
      });
      if (args.wait) {
        const waitRes = await apiCall("/wait", {
          file,
          timeoutSec: args.timeoutSec ?? 120,
        });
        return { sent: sendRes, ...waitRes };
      }
      return { ok: true, file, cwd, ...sendRes };
    }

    case "spawn_session": {
      const cwd = String(args.cwd || "").trim();
      const message = String(args.message || "").trim();
      if (!cwd || !message) throw new Error("缺少 cwd 或 message 参数");
      const depth = Number(args.depth || 1);
      const backend = String(args.backend || "").trim() || undefined;
      const created = await apiCall("/new", {
        cwd,
        backend,
        parentSession: args.parentFile || undefined,
        depth,
      });
      const file = created?.state?.sessionFile;
      if (!file) throw new Error("新建会话成功但未返回 sessionFile");
      if (args.title && String(args.title).trim()) {
        await apiCall("/rename", { cwd, file, name: String(args.title).trim() }).catch(() => {});
      }
      const promptReq = {
        cwd,
        file,
        text: message,
        mode: "prompt",
        depth,
      };
      if (args.model && typeof args.model === "object" && args.model.model) {
        promptReq.model = {
          provider: args.model.provider || backend || "pi",
          model: args.model.model,
        };
      }
      const sendRes = await apiCall("/prompt", promptReq);
      if (args.wait) {
        const waitRes = await apiCall("/wait", {
          file,
          timeoutSec: args.timeoutSec ?? 120,
        });
        return { ok: true, file, cwd, backend: backend || "pi", sent: sendRes, ...waitRes };
      }
      return { ok: true, file, cwd, backend: backend || "pi", sent: sendRes };
    }

    case "wait_session": {
      const file = String(args.file || "").trim();
      if (!file) throw new Error("缺少 file 参数");
      return await apiCall("/wait", {
        file,
        timeoutSec: args.timeoutSec ?? 120,
      });
    }

    case "fork_session": {
      const file = String(args.file || "").trim();
      if (!file) throw new Error("缺少 file 参数");
      return await apiCall("/fork", {
        file,
        upToIndex: args.upToIndex,
        title: args.title,
      });
    }

    case "list_models": {
      const cwd = encodeURIComponent(String(args.cwd || ""));
      const want = String(args.backend || "").trim();
      let piSettings = {};
      try {
        const sp = path.join(os.homedir(), ".pi", "agent", "settings.json");
        piSettings = JSON.parse(fs.readFileSync(sp, "utf8"));
      } catch {}
      const enabledPatterns = Array.isArray(piSettings.enabledModels) ? piSettings.enabledModels : [];
      const defaultPiModel =
        piSettings.defaultProvider && piSettings.defaultModel
          ? { provider: piSettings.defaultProvider, id: piSettings.defaultModel }
          : null;
      const filterPiModels = (list) => {
        if (!Array.isArray(list)) return [];
        if (enabledPatterns.length === 0) return list;
        const matched = list.filter((m) => {
          const full = `${m.provider}/${m.id}`;
          return enabledPatterns.some((pat) => {
            const p = String(pat || "").trim();
            if (!p) return false;
            if (p.endsWith("/*")) return m.provider === p.slice(0, -2);
            return full === p;
          });
        });
        const out = matched.length > 0 ? matched : list;
        if (defaultPiModel) {
          out.sort((a, b) => {
            const aDef = a.provider === defaultPiModel.provider && a.id === defaultPiModel.id ? 0 : 1;
            const bDef = b.provider === defaultPiModel.provider && b.id === defaultPiModel.id ? 0 : 1;
            return aDef - bDef;
          });
        }
        return out;
      };
      if (want) {
        const res = await apiCall(`/models?cwd=${cwd}&backend=${encodeURIComponent(want)}`);
        if (want === "pi") {
          return {
            defaultPiModel,
            models: filterPiModels(res.models || []),
          };
        }
        return res;
      }
      const [piRes, agyRes] = await Promise.all([
        apiCall(`/models?cwd=${cwd}&backend=pi`).catch(() => ({ models: [] })),
        apiCall(`/models?cwd=${cwd}&backend=${encodeURIComponent("acp:agy")}`).catch(() => ({ models: [] })),
      ]);
      return {
        defaultPiModel,
        hint: "为 Pi 成员选模型时请优先使用 defaultPiModel 或 pi 列表中已启用的模型（如 kiro-subscription-personal/*）",
        pi: filterPiModels(piRes.models || []),
        "acp:agy": agyRes.models || [],
      };
    }

    case "team_create": {
      return await apiCall("/teams", {
        name: args.name,
        goal: args.goal || "",
        cwd: args.cwd,
        leadFile: args.leadFile || undefined,
        permissionMode: args.permissionMode || "bypass",
        autoLaunch: !!args.autoLaunch,
        members: Array.isArray(args.members) ? args.members : [],
        tasks: Array.isArray(args.tasks) ? args.tasks : [],
      });
    }

    case "team_list": {
      return await apiCall("/teams");
    }

    case "team_status": {
      const id = String(args.teamId || "").trim();
      if (!id) throw new Error("缺少 teamId 参数");
      return await apiCall(`/teams/${encodeURIComponent(id)}`);
    }

    case "team_message": {
      const id = String(args.teamId || "").trim();
      const text = String(args.text || "").trim();
      if (!id || !text) throw new Error("缺少 teamId 或 text 参数");
      return await apiCall(`/teams/${encodeURIComponent(id)}/message`, {
        to: String(args.to || "all").trim(),
        text,
        from: String(args.from || "agent").trim(),
      });
    }

    case "team_task_update": {
      const id = String(args.teamId || "").trim();
      if (!id) throw new Error("缺少 teamId 参数");
      return await apiCall(`/teams/${encodeURIComponent(id)}/tasks`, {
        id: args.id,
        subject: args.subject,
        description: args.description,
        ownerId: args.ownerId,
        status: args.status,
        result: args.result,
      });
    }

    case "team_wait": {
      const id = String(args.teamId || "").trim();
      if (!id) throw new Error("缺少 teamId 参数");
      return await apiCall(`/teams/${encodeURIComponent(id)}/wait`, {
        timeoutSec: args.timeoutSec ?? 180,
      });
    }

    case "team_control": {
      const id = String(args.teamId || "").trim();
      const action = String(args.action || "").trim();
      if (!id || !action) throw new Error("缺少 teamId 或 action 参数");
      if (action === "launch") {
        return await apiCall(`/teams/${encodeURIComponent(id)}/launch`, {
          memberId: args.memberId || undefined,
        });
      }
      if (action === "pause") {
        return await apiCall(`/teams/${encodeURIComponent(id)}/pause`, {});
      }
      if (action === "resume") {
        return await apiCall(`/teams/${encodeURIComponent(id)}/resume`, {
          memberId: args.memberId || undefined,
          prompt: args.prompt || undefined,
        });
      }
      if (action === "delete") {
        return await apiCall(`/teams/${encodeURIComponent(id)}/delete`, {});
      }
      throw new Error(`未知 action: ${action}`);
    }

    default:
      throw new Error(`未知工具: ${name}`);
  }
}

function sendMsg(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handleRequest(req) {
  const { id, method, params } = req || {};
  // Notifications have no id
  if (id === undefined || id === null) return;

  try {
    if (method === "initialize") {
      sendMsg({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "pi-desk-mcp", version: "0.1.0" },
        },
      });
      return;
    }
    if (method === "ping") {
      sendMsg({ jsonrpc: "2.0", id, result: {} });
      return;
    }
    if (method === "tools/list") {
      sendMsg({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }
    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const out = await callTool(toolName, toolArgs);
        sendMsg({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
          },
        });
      } catch (err) {
        sendMsg({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: `错误: ${err?.message || String(err)}` }],
          },
        });
      }
      return;
    }
    sendMsg({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    sendMsg({
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message: err?.message || String(err) },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }
  void handleRequest(req);
});
