import { useCallback, useEffect, useState } from "react";
import { Check, Edit3, Loader2, Plug, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { api } from "../api";
import { useStore } from "../store";

interface McpServerConfig {
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  url?: string;
  transport?: string;
  headers?: Record<string, string>;
  timeout?: number;
  description?: string;
  [k: string]: unknown;
}

interface McpResp {
  path: string;
  servers: Record<string, McpServerConfig>;
  disabled?: Record<string, McpServerConfig>;
}

interface FormState {
  originalName: string | null;
  wasEnabled: boolean;
  name: string;
  mode: "stdio" | "http";
  command: string;
  argsText: string;
  cwd: string;
  url: string;
  envText: string;
  timeout: string;
  description: string;
}

const EMPTY_FORM: FormState = {
  originalName: null,
  wasEnabled: true,
  name: "",
  mode: "stdio",
  command: "node",
  argsText: "",
  cwd: "",
  url: "",
  envText: "",
  timeout: "120",
  description: "",
};

function envToText(env?: Record<string, string>): string {
  if (!env || typeof env !== "object") return "";
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

function textToEnv(text: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || !line.includes("=")) continue;
    const idx = line.indexOf("=");
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export function McpSettingsTab() {
  const toast = useStore((s) => s.toast);
  const [path, setPath] = useState("");
  const [servers, setServers] = useState<Record<string, McpServerConfig>>({});
  const [disabled, setDisabled] = useState<Record<string, McpServerConfig>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api<McpResp>("/mcp");
      setPath(r.path || "");
      setServers(r.servers || {});
      setDisabled(r.disabled || {});
    } catch (e) {
      toast("读取 MCP 配置失败：" + (e as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const persist = async (
    nextServers: Record<string, McpServerConfig>,
    nextDisabled: Record<string, McpServerConfig>,
    msg = "MCP 配置已保存（新会话生效）"
  ) => {
    setSaving(true);
    try {
      await api("/mcp", { servers: nextServers, disabled: nextDisabled });
      setServers(nextServers);
      setDisabled(nextDisabled);
      toast(msg);
    } catch (e) {
      toast("保存 MCP 配置失败：" + (e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };

  const toggleServer = (name: string, currentlyEnabled: boolean) => {
    const nextS = { ...servers };
    const nextD = { ...disabled };
    if (currentlyEnabled) {
      const cfg = nextS[name];
      delete nextS[name];
      if (cfg) nextD[name] = cfg;
      void persist(nextS, nextD, `已禁用 MCP：${name}`);
    } else {
      const cfg = nextD[name];
      delete nextD[name];
      if (cfg) nextS[name] = cfg;
      void persist(nextS, nextD, `已启用 MCP：${name}`);
    }
  };

  const deleteServer = (name: string, enabled: boolean) => {
    const nextS = { ...servers };
    const nextD = { ...disabled };
    if (enabled) delete nextS[name];
    else delete nextD[name];
    void persist(nextS, nextD, `已删除 MCP：${name}`);
  };

  const openEdit = (name: string, cfg: McpServerConfig, enabled: boolean) => {
    const isHttp = !!cfg.url && !cfg.command;
    setForm({
      originalName: name,
      wasEnabled: enabled,
      name,
      mode: isHttp ? "http" : "stdio",
      command: cfg.command || "",
      argsText: Array.isArray(cfg.args) ? cfg.args.join("\n") : "",
      cwd: cfg.cwd || "",
      url: cfg.url || "",
      envText: envToText(cfg.env),
      timeout: cfg.timeout != null ? String(cfg.timeout) : "120",
      description: cfg.description || "",
    });
  };

  const submitForm = () => {
    if (!form) return;
    const name = form.name.trim();
    if (!name) {
      toast("请填写 MCP 服务器名称", "error");
      return;
    }
    const cfg: McpServerConfig = {};
    if (form.mode === "stdio") {
      if (!form.command.trim()) {
        toast("STDIO 模式必须填写启动命令", "error");
        return;
      }
      cfg.command = form.command.trim();
      const args = form.argsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (args.length) cfg.args = args;
      if (form.cwd.trim()) cfg.cwd = form.cwd.trim();
    } else {
      if (!form.url.trim()) {
        toast("HTTP / SSE 模式必须填写 URL", "error");
        return;
      }
      cfg.url = form.url.trim();
    }
    const env = textToEnv(form.envText);
    if (env) cfg.env = env;
    const t = Number(form.timeout);
    if (Number.isFinite(t) && t > 0) cfg.timeout = t;
    if (form.description.trim()) cfg.description = form.description.trim();

    const nextS = { ...servers };
    const nextD = { ...disabled };
    if (form.originalName && form.originalName !== name) {
      delete nextS[form.originalName];
      delete nextD[form.originalName];
    }
    if (form.wasEnabled) {
      delete nextD[name];
      nextS[name] = cfg;
    } else {
      delete nextS[name];
      nextD[name] = cfg;
    }
    setForm(null);
    void persist(nextS, nextD);
  };

  const allItems: { name: string; cfg: McpServerConfig; enabled: boolean }[] = [
    ...Object.entries(servers).map(([name, cfg]) => ({ name, cfg, enabled: true })),
    ...Object.entries(disabled).map(([name, cfg]) => ({ name, cfg, enabled: false })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <section className="settings-sec">
      <div className="settings-sec-title flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5">
          <Plug size={14} style={{ color: "var(--color-accent)" }} />
          <span>MCP 服务器管理</span>
        </span>
        <div className="flex items-center gap-1.5">
          <button type="button" className="btn-ghost text-[12px] py-1 px-2" onClick={() => void load()}>
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            className="btn-primary text-[12px] py-1 px-2.5"
            onClick={() => setForm({ ...EMPTY_FORM })}
          >
            <Plus size={12} />
            <span>添加服务器</span>
          </button>
        </div>
      </div>
      <div className="settings-sec-desc">
        可视化读写 <code className="font-mono text-[11px]">{path || "~/.pi/agent/mcp.json"}</code>；禁用会暂存配置而不丢失参数，修改后新启动的会话生效。
      </div>

      {form && (
        <div className="cfg-form-card">
          <div className="cfg-form-head">
            <span>{form.originalName ? `编辑 MCP：${form.originalName}` : "新增 MCP 服务器"}</span>
            <button type="button" className="icon-btn" onClick={() => setForm(null)}>
              <X size={13} />
            </button>
          </div>
          <div className="cfg-grid">
            <label className="cfg-field">
              <span>名称</span>
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="例如：github / postgres / elk"
              />
            </label>
            <label className="cfg-field">
              <span>传输方式</span>
              <select
                value={form.mode}
                onChange={(e) => setForm({ ...form, mode: e.target.value as "stdio" | "http" })}
              >
                <option value="stdio">STDIO（本地命令行）</option>
                <option value="http">HTTP / SSE（远程端点）</option>
              </select>
            </label>
          </div>

          {form.mode === "stdio" ? (
            <>
              <div className="cfg-grid">
                <label className="cfg-field">
                  <span>命令 (command)</span>
                  <input
                    value={form.command}
                    onChange={(e) => setForm({ ...form, command: e.target.value })}
                    placeholder="node / npx / python / uvx"
                  />
                </label>
                <label className="cfg-field">
                  <span>工作目录 (cwd，可选)</span>
                  <input
                    value={form.cwd}
                    onChange={(e) => setForm({ ...form, cwd: e.target.value })}
                    placeholder="C:/projects/my-mcp"
                  />
                </label>
              </div>
              <label className="cfg-field">
                <span>参数 (args，每行一个)</span>
                <textarea
                  rows={2}
                  value={form.argsText}
                  onChange={(e) => setForm({ ...form, argsText: e.target.value })}
                  placeholder={"src/index.js\n--port\n8080"}
                />
              </label>
            </>
          ) : (
            <label className="cfg-field">
              <span>服务地址 (url)</span>
              <input
                value={form.url}
                onChange={(e) => setForm({ ...form, url: e.target.value })}
                placeholder="http://127.0.0.1:8080/mcp"
              />
            </label>
          )}

          <div className="cfg-grid">
            <label className="cfg-field">
              <span>环境变量 (KEY=VALUE，每行一个，可选)</span>
              <textarea
                rows={2}
                value={form.envText}
                onChange={(e) => setForm({ ...form, envText: e.target.value })}
                placeholder="API_KEY=xxx"
              />
            </label>
            <label className="cfg-field">
              <span>超时（秒）</span>
              <input
                type="number"
                value={form.timeout}
                onChange={(e) => setForm({ ...form, timeout: e.target.value })}
              />
            </label>
          </div>

          <label className="cfg-field">
            <span>说明（可选）</span>
            <input
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="用途备注"
            />
          </label>

          <div className="flex justify-end gap-2 mt-2">
            <button type="button" className="btn-ghost text-[12px] py-1 px-3" onClick={() => setForm(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn-primary text-[12px] py-1 px-3"
              disabled={saving}
              onClick={submitForm}
            >
              {saving ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
              <span>保存</span>
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="py-6 text-center text-fg-3 text-[12px]">
          <Loader2 size={15} className="animate-spin inline mr-1.5" />
          读取中…
        </div>
      ) : allItems.length === 0 ? (
        <div className="py-6 text-center text-fg-3 text-[12px]">
          暂未配置任何 MCP 服务器，点击右上角「添加服务器」开始配置。
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {allItems.map(({ name, cfg, enabled }) => {
            const isHttp = !!cfg.url && !cfg.command;
            const summary = isHttp
              ? cfg.url
              : [cfg.command, ...(Array.isArray(cfg.args) ? cfg.args : [])].filter(Boolean).join(" ");
            return (
              <div key={name} className={"cfg-item-card" + (enabled ? "" : " muted")}>
                <div className="cfg-item-top">
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="font-medium text-[13px] text-fg truncate">{name}</span>
                    <span className="wb-tag">{isHttp ? "HTTP/SSE" : "STDIO"}</span>
                    {!enabled && <span className="wb-tag off">已禁用</span>}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      className={"cfg-switch" + (enabled ? " on" : "")}
                      title={enabled ? "点击禁用" : "点击启用"}
                      disabled={saving}
                      onClick={() => toggleServer(name, enabled)}
                    >
                      <span />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title="编辑"
                      onClick={() => openEdit(name, cfg, enabled)}
                    >
                      <Edit3 size={12} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn hover:text-rose-400"
                      title="删除"
                      onClick={() => deleteServer(name, enabled)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
                <div className="font-mono text-[11px] text-fg-3 truncate mt-1" title={summary}>
                  {summary}
                </div>
                {cfg.description && (
                  <div className="text-[11.5px] text-fg-2 line-clamp-2 mt-1">{cfg.description}</div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
