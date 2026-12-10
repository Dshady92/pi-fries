import { useCallback, useEffect, useState } from "react";
import { Check, Cpu, Edit3, Loader2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { api } from "../api";
import { useStore } from "../store";

interface BackendCfgItem {
  id: string;
  name: string;
  short_name?: string;
  type?: string;
  command: string;
  args: string[];
  enabled?: boolean;
  available?: boolean;
}

interface BackendsConfigResp {
  path: string;
  builtin: BackendCfgItem[];
  custom: BackendCfgItem[];
}

interface FormState {
  originalId: string | null;
  id: string;
  name: string;
  short_name: string;
  command: string;
  argsText: string;
  enabled: boolean;
}

const EMPTY_FORM: FormState = {
  originalId: null,
  id: "acp:",
  name: "",
  short_name: "",
  command: "",
  argsText: "",
  enabled: true,
};

export function BackendsSettingsTab() {
  const toast = useStore((s) => s.toast);
  const refreshBackends = useStore((s) => s.refreshBackends);
  const [path, setPath] = useState("");
  const [builtin, setBuiltin] = useState<BackendCfgItem[]>([]);
  const [custom, setCustom] = useState<BackendCfgItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api<BackendsConfigResp>("/backends/config");
      setPath(r.path || "");
      setBuiltin(r.builtin || []);
      setCustom(r.custom || []);
    } catch (e) {
      toast("读取后端引擎配置失败：" + (e as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const persist = async (nextCustom: BackendCfgItem[], msg = "后端引擎配置已保存并立即生效") => {
    setSaving(true);
    try {
      await api("/backends/config", { backends: nextCustom });
      await Promise.all([load(), refreshBackends()]);
      toast(msg);
    } catch (e) {
      toast("保存失败：" + (e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };

  const customMap = new Map(custom.map((c) => [c.id, c]));

  const toggleBuiltin = (b: BackendCfgItem, currentlyEnabled: boolean) => {
    const next = custom.filter((c) => c.id !== b.id);
    if (currentlyEnabled) {
      // 显式写入 enabled: false 覆盖内置项
      next.push({
        id: b.id,
        name: b.name,
        short_name: b.short_name,
        type: "acp",
        command: b.command,
        args: b.args,
        enabled: false,
      });
    }
    void persist(next, currentlyEnabled ? `已隐藏引擎：${b.name}` : `已恢复引擎：${b.name}`);
  };

  const deleteCustom = (id: string) => {
    const next = custom.filter((c) => c.id !== id);
    void persist(next, `已删除自定义引擎：${id}`);
  };

  const submitForm = () => {
    if (!form) return;
    const id = form.id.trim();
    const name = form.name.trim();
    const command = form.command.trim();
    if (!id || !name || !command) {
      toast("请填写 ID、显示名称和启动命令", "error");
      return;
    }
    const args = form.argsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const entry: BackendCfgItem = {
      id: id.startsWith("acp:") ? id : `acp:${id}`,
      name,
      short_name: form.short_name.trim() || name.slice(0, 3).toUpperCase(),
      type: "acp",
      command,
      args,
      enabled: form.enabled,
    };
    const next = custom.filter((c) => c.id !== (form.originalId || entry.id) && c.id !== entry.id);
    next.push(entry);
    setForm(null);
    void persist(next);
  };

  const pureCustom = custom.filter((c) => !builtin.some((b) => b.id === c.id));

  return (
    <section className="settings-sec">
      <div className="settings-sec-title flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5">
          <Cpu size={14} style={{ color: "var(--color-accent)" }} />
          <span>CLI 后端引擎</span>
        </span>
        <div className="flex items-center gap-1.5">
          <button type="button" className="btn-ghost text-[12px] py-1 px-2" onClick={() => void load()}>
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
            <span>重新探测</span>
          </button>
          <button
            type="button"
            className="btn-primary text-[12px] py-1 px-2.5"
            onClick={() => setForm({ ...EMPTY_FORM })}
          >
            <Plus size={12} />
            <span>添加 ACP 引擎</span>
          </button>
        </div>
      </div>
      <div className="settings-sec-desc">
        管理 Fries 自动探测的内置 CLI 与 <code className="font-mono text-[11px]">{path || "~/.pi-desk/backends.json"}</code> 自定义 ACP 引擎；保存后新建会话选择器立即更新。
      </div>

      {form && (
        <div className="cfg-form-card">
          <div className="cfg-form-head">
            <span>{form.originalId ? `编辑引擎：${form.originalId}` : "新增 ACP 后端引擎"}</span>
            <button type="button" className="icon-btn" onClick={() => setForm(null)}>
              <X size={13} />
            </button>
          </div>
          <div className="cfg-grid">
            <label className="cfg-field">
              <span>引擎 ID</span>
              <input
                value={form.id}
                onChange={(e) => setForm({ ...form, id: e.target.value })}
                placeholder="acp:my-agent"
              />
            </label>
            <label className="cfg-field">
              <span>徽章缩写 (2-4字)</span>
              <input
                value={form.short_name}
                onChange={(e) => setForm({ ...form, short_name: e.target.value })}
                placeholder="AGY / CC / GM"
              />
            </label>
          </div>
          <div className="cfg-grid">
            <label className="cfg-field">
              <span>显示名称</span>
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="例如：Claude Code ACP"
              />
            </label>
            <label className="cfg-field">
              <span>启动命令 (command)</span>
              <input
                value={form.command}
                onChange={(e) => setForm({ ...form, command: e.target.value })}
                placeholder="agy / opencode / claude"
              />
            </label>
          </div>
          <label className="cfg-field">
            <span>命令参数 (args，每行一个)</span>
            <textarea
              rows={2}
              value={form.argsText}
              onChange={(e) => setForm({ ...form, argsText: e.target.value })}
              placeholder={"acp\n--stdio"}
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
          探测本机 CLI 中…
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {/* 原生 Pi 引擎（始终内置） */}
          <div className="cfg-item-card">
            <div className="cfg-item-top">
              <div className="min-w-0 flex items-center gap-2">
                <span className="wb-tag">PI</span>
                <span className="font-medium text-[13px] text-fg">Pi Coding Agent</span>
                <span className="wb-tag ok">内置默认</span>
              </div>
            </div>
            <div className="font-mono text-[11px] text-fg-3 mt-1">pi --mode rpc（原生进程池 + 温备预热）</div>
          </div>

          {builtin.map((b) => {
            const ov = customMap.get(b.id);
            const enabled = ov ? ov.enabled !== false : true;
            const cmdLine = [b.command, ...(b.args || [])].join(" ");
            return (
              <div key={b.id} className={"cfg-item-card" + (enabled ? "" : " muted")}>
                <div className="cfg-item-top">
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="wb-tag">{b.short_name || "ACP"}</span>
                    <span className="font-medium text-[13px] text-fg truncate">{b.name}</span>
                    {b.available ? (
                      <span className="wb-tag ok">已检测到命令</span>
                    ) : (
                      <span className="wb-tag off">未安装 / 不在 PATH</span>
                    )}
                  </div>
                  <button
                    type="button"
                    className={"cfg-switch" + (enabled ? " on" : "")}
                    title={enabled ? "隐藏该内置引擎" : "启用该内置引擎"}
                    disabled={saving}
                    onClick={() => toggleBuiltin(b, enabled)}
                  >
                    <span />
                  </button>
                </div>
                <div className="font-mono text-[11px] text-fg-3 truncate mt-1">{cmdLine}</div>
              </div>
            );
          })}

          {pureCustom.map((c) => {
            const enabled = c.enabled !== false;
            const cmdLine = [c.command, ...(c.args || [])].join(" ");
            return (
              <div key={c.id} className={"cfg-item-card" + (enabled ? "" : " muted")}>
                <div className="cfg-item-top">
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="wb-tag">{c.short_name || "ACP"}</span>
                    <span className="font-medium text-[13px] text-fg truncate">{c.name}</span>
                    {c.available ? (
                      <span className="wb-tag ok">可用</span>
                    ) : (
                      <span className="wb-tag off">未检测到命令</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      className="icon-btn"
                      title="编辑"
                      onClick={() =>
                        setForm({
                          originalId: c.id,
                          id: c.id,
                          name: c.name,
                          short_name: c.short_name || "",
                          command: c.command,
                          argsText: (c.args || []).join("\n"),
                          enabled,
                        })
                      }
                    >
                      <Edit3 size={12} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn hover:text-rose-400"
                      title="删除"
                      onClick={() => deleteCustom(c.id)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
                <div className="font-mono text-[11px] text-fg-3 truncate mt-1">{cmdLine}</div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
