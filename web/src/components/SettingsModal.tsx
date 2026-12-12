import { useEffect, useRef, useState } from "react";
import {
  Bell,
  Check,
  Code2,
  Cpu,
  Download,
  Grid2x2,
  Image,
  KeyRound,
  Layers,
  Loader2,
  Monitor,
  Moon,
  Paintbrush,
  Palette,
  Plug,
  RefreshCw,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Type,
  Upload,
  X,
} from "lucide-react";
import { api } from "../api";
import {
  MONO_PRESETS,
  SANS_PRESETS,
  THEME_PRESETS,
  useSettings,
  type BgStyle,
  type ThemePreset,
} from "../settings";
import { useStore } from "../store";
import {
  dispatchAttentionNotify,
  getNotificationPermission,
  requestNotificationPermission,
} from "../lib/notify";
import { McpSettingsTab } from "./McpSettingsTab";
import { BackendsSettingsTab } from "./BackendsSettingsTab";
import { ModelsSettingsTab } from "./ModelsSettingsTab";

interface PairedDeviceItem {
  id: string;
  name: string;
  ip: string;
  createdAt: number;
}

interface DevicesResp {
  devices: PairedDeviceItem[];
  pairCode: { code: string; expiresAt: number } | null;
  pending: PairedDeviceItem[];
}

const ACCENT_SWATCHES = [
  { label: "主题默认", value: "" },
  { label: "柔雾蓝 (pi-web)", value: "#a4c2f4" },
  { label: "冰青 (Slate)", value: "#8ccfe0" },
  { label: "鼠尾草 (Pine)", value: "#acccb7" },
  { label: "薰衣草 (Dusk)", value: "#cdb4f0" },
  { label: "柔琥珀 (Ember)", value: "#e8b27a" },
  { label: "经典蓝 (Light)", value: "#245bce" },
  { label: "墨玉绿 (Mist)", value: "#1e6559" },
  { label: "梅子红 (Rose)", value: "#914360" },
];

const BG_OPTIONS: { id: BgStyle; label: string; icon: React.ReactNode }[] = [
  { id: "obsidian-prism", label: "棱镜极光", icon: <Sparkles size={13} /> },
  { id: "minimal", label: "纯净无饰", icon: <Square size={13} /> },
  { id: "aurora-dots", label: "极光点阵", icon: <Sparkles size={13} /> },
  { id: "aurora", label: "柔和极光", icon: <Moon size={13} /> },
  { id: "grid", label: "建筑网格", icon: <Grid2x2 size={13} /> },
  { id: "custom-color", label: "自定义纯色", icon: <Paintbrush size={13} /> },
  { id: "custom-image", label: "自定义壁纸", icon: <Image size={13} /> },
];

const CHAT_WIDTHS = [
  { label: "专注 720", value: 720 },
  { label: "标准 820", value: 820 },
  { label: "宽屏 960", value: 960 },
  { label: "超宽 1160", value: 1160 },
];

/** 把本地选择的壁纸图片压缩为适合 localStorage 存储的 Data URL */
function compressImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const img = new window.Image();
      img.onerror = () => reject(new Error("无法解析该图片格式"));
      img.onload = () => {
        const maxSide = 1600;
        let w = img.width;
        let h = img.height;
        if (w > maxSide || h > maxSide) {
          const r = Math.min(maxSide / w, maxSide / h);
          w = Math.round(w * r);
          h = Math.round(h * r);
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(String(reader.result || ""));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}

function ThemeTile({
  t,
  active,
  onPick,
}: {
  t: ThemePreset;
  active: boolean;
  onPick: () => void;
}) {
  const [bg, panel, userBg, accent] = t.preview;
  return (
    <button
      type="button"
      className={"theme-tile" + (active ? " on" : "")}
      aria-pressed={active}
      title={`${t.name} · ${t.desc}`}
      onClick={onPick}
    >
      <div className="theme-swatch" aria-hidden style={{ background: bg, color: t.vars["--color-fg"] }}>
        <div className="theme-swatch-side" style={{ background: panel }}>
          <span style={{ background: accent }} />
          <span />
          <span />
        </div>
        <div className="theme-swatch-main">
          <span className="theme-swatch-bubble" style={{ background: userBg }}>Aa</span>
          <div className="theme-swatch-bar">
            <span className="theme-swatch-pill" style={{ background: t.vars["--color-fg-2"] }} />
            <span className="theme-swatch-dot" style={{ background: accent }} />
          </div>
        </div>
      </div>
      <div className="theme-name">
        <span className="truncate">{t.name}</span>
        {active && <Check size={13} style={{ color: "var(--color-accent)" }} className="shrink-0" />}
      </div>
      <div className="theme-desc">{t.desc}</div>
    </button>
  );
}

export function SettingsModal() {
  const open = useSettings((s) => s.open);
  const setOpen = useSettings((s) => s.setOpen);
  const tab = useSettings((s) => s.tab);
  const setTab = useSettings((s) => s.setTab);
  const settings = useSettings((s) => s.settings);
  const update = useSettings((s) => s.update);
  const reset = useSettings((s) => s.reset);
  const importJson = useSettings((s) => s.importJson);
  const toast = useStore((s) => s.toast);

  const imgInputRef = useRef<HTMLInputElement>(null);
  const jsonInputRef = useRef<HTMLInputElement>(null);
  const [devData, setDevData] = useState<DevicesResp | null>(null);
  const [devLoading, setDevLoading] = useState(false);
  const [genLoading, setGenLoading] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | "unsupported">(() => getNotificationPermission());
  const approvePair = useStore((s) => s.approvePair);

  const loadDevices = async () => {
    setDevLoading(true);
    try {
      setDevData(await api<DevicesResp>("/devices"));
    } catch {
      // 忽略
    } finally {
      setDevLoading(false);
    }
  };

  useEffect(() => {
    if (!open || tab !== "devices") return;
    loadDevices();
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [open, tab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  const darkThemes = THEME_PRESETS.filter((t) => t.scheme === "dark");
  const lightThemes = THEME_PRESETS.filter((t) => t.scheme === "light");

  const exportConfig = () => {
    const blob = new Blob([JSON.stringify(settings, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "fries-settings.json";
    a.click();
    URL.revokeObjectURL(url);
    toast("已导出配置 fries-settings.json");
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="settings-card" role="dialog" aria-modal="true" aria-label="偏好设置">
        <div className="modal-head">
          <span className="modal-icon">
            <Settings size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="modal-title">偏好设置</div>
            <div className="modal-sub">外观设置会实时生效并自动保存</div>
          </div>
          <button type="button" className="icon-btn" title="关闭 (Esc)" onClick={() => setOpen(false)}>
            <X size={15} />
          </button>
        </div>

        <div className="settings-shell">
          <nav className="settings-nav" aria-label="设置分类">
            <button
              type="button"
              className={"settings-nav-btn" + (tab === "appearance" ? " on" : "")}
              onClick={() => setTab("appearance")}
            >
              <Palette size={14} />
              <span>外观与背景</span>
            </button>
            <button
              type="button"
              className={"settings-nav-btn" + (tab === "typography" ? " on" : "")}
              onClick={() => setTab("typography")}
            >
              <Type size={14} />
              <span>字体与排版</span>
            </button>
            <button
              type="button"
              className={"settings-nav-btn" + (tab === "interface" ? " on" : "")}
              onClick={() => setTab("interface")}
            >
              <SlidersHorizontal size={14} />
              <span>界面与动效</span>
            </button>
            <button
              type="button"
              className={"settings-nav-btn" + (tab === "mcp" ? " on" : "")}
              onClick={() => setTab("mcp")}
            >
              <Plug size={14} />
              <span>MCP 服务器</span>
            </button>
            <button
              type="button"
              className={"settings-nav-btn" + (tab === "backends" ? " on" : "")}
              onClick={() => setTab("backends")}
            >
              <Cpu size={14} />
              <span>后端引擎</span>
            </button>
            <button
              type="button"
              className={"settings-nav-btn" + (tab === "models" ? " on" : "")}
              onClick={() => setTab("models")}
            >
              <Layers size={14} />
              <span>模型显示</span>
            </button>
            <button
              type="button"
              className={"settings-nav-btn" + (tab === "devices" ? " on" : "")}
              onClick={() => setTab("devices")}
            >
              <Smartphone size={14} />
              <span>设备配对</span>
            </button>
            <button
              type="button"
              className={"settings-nav-btn" + (tab === "advanced" ? " on" : "")}
              onClick={() => setTab("advanced")}
            >
              <Code2 size={14} />
              <span>自定义 CSS</span>
            </button>

            <div className="settings-nav-foot">
              <div>
                <kbd>Ctrl</kbd> + <kbd>,</kbd> 打开设置
              </div>
              <div>
                <kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>A</kbd> 外观
              </div>
            </div>
          </nav>

          <div className="settings-pane">
            {tab === "appearance" && (
              <>
                <section className="settings-sec">
                  <div className="settings-sec-title">
                    <span>主题配色</span>
                  </div>
                  <div className="settings-sec-desc">
                    切换主题会重置自定义强调色和自定义纯色背景。
                  </div>

                  <button
                    type="button"
                    className={"theme-system-row" + (settings.theme === "system" ? " on" : "")}
                    onClick={() => update({ theme: "system", accentOverride: "" })}
                  >
                    <span className="inline-flex items-center gap-2 text-[12.5px] font-medium text-fg">
                      <Monitor size={14} style={{ color: "var(--color-accent)" }} />
                      <span>跟随系统明暗（深空灰 / 云瓷白）</span>
                    </span>
                    {settings.theme === "system" && <Check size={14} style={{ color: "var(--color-accent)" }} />}
                  </button>

                  <div className="theme-group-label">
                    <Moon size={11} />
                    <span>深色主题 · {darkThemes.length}</span>
                  </div>
                  <div className="theme-grid">
                    {darkThemes.map((t) => (
                      <ThemeTile
                        key={t.id}
                        t={t}
                        active={settings.theme === t.id}
                        onPick={() =>
                          update({
                            theme: t.id,
                            accentOverride: "",
                            ...(settings.bgStyle === "custom-color" ? { bgStyle: "minimal" } : {}),
                          })
                        }
                      />
                    ))}
                  </div>

                  <div className="theme-group-label">
                    <Sun size={11} />
                    <span>浅色主题 · {lightThemes.length}</span>
                  </div>
                  <div className="theme-grid">
                    {lightThemes.map((t) => (
                      <ThemeTile
                        key={t.id}
                        t={t}
                        active={settings.theme === t.id}
                        onPick={() =>
                          update({
                            theme: t.id,
                            accentOverride: "",
                            ...(settings.bgStyle === "custom-color" ? { bgStyle: "minimal" } : {}),
                          })
                        }
                      />
                    ))}
                  </div>
                </section>

                <section className="settings-sec">
                  <div className="settings-sec-title">
                    <span>微调强调色（Accent）</span>
                    {settings.accentOverride && (
                      <button
                        type="button"
                        className="text-[11px] text-fg-3 hover:text-fg cursor-pointer bg-transparent border-0"
                        onClick={() => update({ accentOverride: "" })}
                      >
                        恢复主题默认
                      </button>
                    )}
                  </div>
                  <div className="swatch-row">
                    {ACCENT_SWATCHES.map((sw) => {
                      const on = settings.accentOverride.toLowerCase() === sw.value.toLowerCase();
                      return (
                        <button
                          type="button"
                          key={sw.label}
                          title={sw.label}
                          className={"accent-dot" + (on ? " on" : "")}
                          style={{
                            background: sw.value || "conic-gradient(#a4c2f4, #cdb4f0, #acccb7, #e8b27a, #a4c2f4)",
                            color: sw.value || "var(--color-accent)",
                          }}
                          onClick={() => update({ accentOverride: sw.value })}
                        />
                      );
                    })}
                    <label
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-line bg-surface-2 text-[11px] text-fg-2 cursor-pointer"
                      title="自定义任意强调色"
                    >
                      <input
                        type="color"
                        className="w-3.5 h-3.5 p-0 border-0 bg-transparent cursor-pointer"
                        value={settings.accentOverride || "#a4c2f4"}
                        onChange={(e) => update({ accentOverride: e.target.value })}
                      />
                      <span>自选色</span>
                    </label>
                  </div>
                </section>

                <section className="settings-sec">
                  <div className="settings-sec-title">
                    <span>聊天区背景风格</span>
                  </div>
                  <div className="bg-grid">
                    {BG_OPTIONS.map((opt) => (
                      <button
                        type="button"
                        key={opt.id}
                        className={"bg-tile" + (settings.bgStyle === opt.id ? " on" : "")}
                        onClick={() => update({ bgStyle: opt.id })}
                      >
                        {opt.icon}
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>

                  {settings.bgStyle === "custom-color" && (
                    <div className="flex items-center gap-2.5 pt-1">
                      <input
                        type="color"
                        className="w-8 h-8 rounded border border-line bg-transparent cursor-pointer"
                        value={settings.customBgColor}
                        onChange={(e) => update({ customBgColor: e.target.value })}
                      />
                      <input
                        className="modal-input max-w-[160px]"
                        value={settings.customBgColor}
                        placeholder="#1a1a1a"
                        onChange={(e) => update({ customBgColor: e.target.value })}
                      />
                    </div>
                  )}

                  {settings.bgStyle === "custom-image" && (
                    <div className="flex flex-col gap-2.5 pt-1">
                      <div className="modal-input-row">
                        <input
                          className="modal-input"
                          value={settings.customBgImage.startsWith("data:") ? "[已载入本地壁纸图片]" : settings.customBgImage}
                          placeholder="输入图片 URL，或点击右侧选择本地图片"
                          onChange={(e) => update({ customBgImage: e.target.value })}
                        />
                        <input
                          ref={imgInputRef}
                          type="file"
                          accept="image/*"
                          hidden
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            e.target.value = "";
                            if (!f) return;
                            try {
                              const dataUrl = await compressImage(f);
                              update({ customBgImage: dataUrl, bgStyle: "custom-image" });
                              toast("已应用本地背景壁纸");
                            } catch (err) {
                              toast((err as Error).message, "error");
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="modal-browse-btn"
                          onClick={() => imgInputRef.current?.click()}
                        >
                          <Upload size={13} />
                          <span>本地图片</span>
                        </button>
                        {settings.customBgImage && (
                          <button
                            type="button"
                            className="icon-btn"
                            title="清除壁纸"
                            onClick={() => update({ customBgImage: "" })}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                      <div className="range-row">
                        <label>背景透明度</label>
                        <input
                          type="range"
                          min={0.08}
                          max={0.7}
                          step={0.02}
                          value={settings.bgOpacity}
                          onChange={(e) => update({ bgOpacity: Number(e.target.value) })}
                        />
                        <span className="range-val">{Math.round(settings.bgOpacity * 100)}%</span>
                      </div>
                      <div className="range-row">
                        <label>背景模糊度</label>
                        <input
                          type="range"
                          min={0}
                          max={24}
                          step={1}
                          value={settings.bgBlur}
                          onChange={(e) => update({ bgBlur: Number(e.target.value) })}
                        />
                        <span className="range-val">{settings.bgBlur}px</span>
                      </div>
                    </div>
                  )}
                </section>
              </>
            )}

            {tab === "typography" && (
              <>
                <section className="settings-sec">
                  <div className="settings-sec-title">
                    <span>实时排版预览</span>
                  </div>
                  <div className="typo-preview">
                    <div className="typo-preview-text">
                      Fries 支持实时调整界面字体（--font-sans）、代码字体（--font-mono）、字号与行高。The quick brown fox jumps over the lazy dog. 0123456789
                    </div>
                    <pre className="typo-preview-code">
                      {`const theme = { fontSans: "var(--font-sans)", size: ${settings.fontSize} };`}
                    </pre>
                  </div>
                </section>

                <section className="settings-sec">
                  <div className="settings-sec-title">
                    <span>界面与正文字体（--font-sans）</span>
                  </div>
                  <select
                    className="settings-select"
                    value={settings.sansPreset}
                    onChange={(e) => update({ sansPreset: e.target.value })}
                  >
                    {SANS_PRESETS.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                  <input
                    className="modal-input"
                    value={settings.customSans}
                    placeholder="可选：优先使用本机字体名（如 MiSans、LXGW WenKai、HarmonyOS Sans SC）"
                    onChange={(e) => update({ customSans: e.target.value })}
                  />
                </section>

                <section className="settings-sec">
                  <div className="settings-sec-title">
                    <span>代码与等宽字体（--font-mono）</span>
                  </div>
                  <select
                    className="settings-select"
                    value={settings.monoPreset}
                    onChange={(e) => update({ monoPreset: e.target.value })}
                  >
                    {MONO_PRESETS.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                  <input
                    className="modal-input"
                    value={settings.customMono}
                    placeholder="可选：优先使用本机等宽字体（如 Maple Mono、Sarasa Mono SC）"
                    onChange={(e) => update({ customMono: e.target.value })}
                  />
                </section>

                <section className="settings-sec">
                  <div className="settings-sec-title">
                    <span>字号、行高与正文宽度</span>
                  </div>
                  <div className="range-row">
                    <label>正文字号</label>
                    <input
                      type="range"
                      min={12}
                      max={18}
                      step={0.5}
                      value={settings.fontSize}
                      onChange={(e) => update({ fontSize: Number(e.target.value) })}
                    />
                    <span className="range-val">{settings.fontSize}px</span>
                  </div>
                  <div className="range-row">
                    <label>代码字号</label>
                    <input
                      type="range"
                      min={11}
                      max={16}
                      step={0.5}
                      value={settings.codeSize}
                      onChange={(e) => update({ codeSize: Number(e.target.value) })}
                    />
                    <span className="range-val">{settings.codeSize}px</span>
                  </div>
                  <div className="range-row">
                    <label>正文行高</label>
                    <input
                      type="range"
                      min={1.45}
                      max={1.95}
                      step={0.05}
                      value={settings.lineHeight}
                      onChange={(e) => update({ lineHeight: Number(e.target.value) })}
                    />
                    <span className="range-val">{settings.lineHeight.toFixed(2)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3 pt-1 flex-wrap">
                    <span className="text-xs text-fg-2">聊天区最大宽度</span>
                    <div className="seg-group">
                      {CHAT_WIDTHS.map((w) => (
                        <button
                          type="button"
                          key={w.value}
                          className={"seg-btn" + (settings.chatWidth === w.value ? " on" : "")}
                          onClick={() => update({ chatWidth: w.value })}
                        >
                          {w.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </section>
              </>
            )}

            {tab === "interface" && (
              <>
                <section className="settings-sec">
                  <div className="settings-sec-title">
                    <span>布局与视觉体验</span>
                  </div>
                  <div className="toggle-row">
                    <div>
                      <div className="text-[12.5px] font-medium text-fg">消息列表密度</div>
                      <div className="text-[11px] text-fg-3">紧凑模式适合一屏浏览更多对话与工具调用</div>
                    </div>
                    <div className="seg-group">
                      <button
                        type="button"
                        className={"seg-btn" + (settings.density === "comfortable" ? " on" : "")}
                        onClick={() => update({ density: "comfortable" })}
                      >
                        舒适
                      </button>
                      <button
                        type="button"
                        className={"seg-btn" + (settings.density === "compact" ? " on" : "")}
                        onClick={() => update({ density: "compact" })}
                      >
                        紧凑
                      </button>
                    </div>
                  </div>

                  <div className="toggle-row">
                    <div>
                      <div className="text-[12.5px] font-medium text-fg">界面动效强度</div>
                      <div className="text-[11px] text-fg-3">精简动效将关闭呼吸光晕、流光边框等循环动画</div>
                    </div>
                    <div className="seg-group">
                      <button
                        type="button"
                        className={"seg-btn" + (settings.motion === "full" ? " on" : "")}
                        onClick={() => update({ motion: "full" })}
                      >
                        完整动效
                      </button>
                      <button
                        type="button"
                        className={"seg-btn" + (settings.motion === "reduced" ? " on" : "")}
                        onClick={() => update({ motion: "reduced" })}
                      >
                        精简动效
                      </button>
                    </div>
                  </div>

                  <div className="toggle-row">
                    <div>
                      <div className="text-[12.5px] font-medium text-fg">左侧对话波形导览条</div>
                      <div className="text-[11px] text-fg-3">在宽屏左侧空白区展示按轮次排列的快速跳转时间轴</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.showMinimap}
                      className={"toggle-switch" + (settings.showMinimap ? " on" : "")}
                      onClick={() => update({ showMinimap: !settings.showMinimap })}
                    />
                  </div>
                </section>

                <section className="settings-sec">
                  <div className="settings-sec-title">
                    <span className="inline-flex items-center gap-1.5">
                      <Bell size={13} style={{ color: "var(--color-accent)" }} />
                      <span>注意力队列与系统通知</span>
                    </span>
                    <button
                      type="button"
                      className="uidlg-btn"
                      onClick={async () => {
                        let perm = getNotificationPermission();
                        if (perm === "default") {
                          perm = await requestNotificationPermission();
                          setNotifPerm(perm);
                        }
                        dispatchAttentionNotify({
                          kind: "approval",
                          title: "Fries 通知测试",
                          body: "当 Agent 等待权限确认或后台任务完成时，你会收到这类提醒。",
                          force: true,
                        });
                        toast("已触发测试提醒");
                      }}
                    >
                      测试通知
                    </button>
                  </div>
                  <div className="settings-sec-desc">
                    当后台会话完成、团队待审阅或 Agent 弹出权限审批时，自动置顶到侧栏「待你处理」并发送系统提醒。
                  </div>

                  <div className="toggle-row">
                    <div>
                      <div className="text-[12.5px] font-medium text-fg">桌面 / 浏览器系统通知</div>
                      <div className="text-[11px] text-fg-3">
                        {notifPerm === "granted"
                          ? "已获得系统通知权限，点击通知可直接聚焦并跳转会话"
                          : notifPerm === "denied"
                            ? "当前浏览器已拒绝通知权限，请在浏览器地址栏或系统设置中放行"
                            : notifPerm === "unsupported"
                              ? "当前环境不支持 Web Notification，将自动降级为提示音与标题徽标"
                              : "首次使用需授权系统通知权限"}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {notifPerm === "default" && (
                        <button
                          type="button"
                          className="uidlg-btn primary"
                          onClick={async () => {
                            const p = await requestNotificationPermission();
                            setNotifPerm(p);
                            if (p === "granted") toast("已开启系统通知权限");
                          }}
                        >
                          授权通知
                        </button>
                      )}
                      <button
                        type="button"
                        role="switch"
                        aria-checked={settings.desktopNotify}
                        className={"toggle-switch" + (settings.desktopNotify ? " on" : "")}
                        onClick={async () => {
                          const next = !settings.desktopNotify;
                          update({ desktopNotify: next });
                          if (next && getNotificationPermission() === "default") {
                            setNotifPerm(await requestNotificationPermission());
                          }
                        }}
                      />
                    </div>
                  </div>

                  <div className="toggle-row">
                    <div>
                      <div className="text-[12.5px] font-medium text-fg">轻提示音</div>
                      <div className="text-[11px] text-fg-3">审批确认与后台完成分别使用柔和双音提醒</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.notifySound}
                      className={"toggle-switch" + (settings.notifySound ? " on" : "")}
                      onClick={() => update({ notifySound: !settings.notifySound })}
                    />
                  </div>

                  <div className="toggle-row">
                    <div>
                      <div className="text-[12.5px] font-medium text-fg">仅在窗口处于后台时提醒</div>
                      <div className="text-[11px] text-fg-3">开启后，当前正在前台浏览 Fries 时不弹系统通知和提示音</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.notifyOnlyHidden}
                      className={"toggle-switch" + (settings.notifyOnlyHidden ? " on" : "")}
                      onClick={() => update({ notifyOnlyHidden: !settings.notifyOnlyHidden })}
                    />
                  </div>
                </section>
              </>
            )}

            {tab === "devices" && (
              <>
                <section className="settings-sec">
                  <div className="settings-sec-title">
                    <span>一次性 6 位配对码</span>
                    <button
                      type="button"
                      className="uidlg-btn primary inline-flex items-center gap-1.5"
                      disabled={genLoading}
                      onClick={async () => {
                        setGenLoading(true);
                        try {
                          const r = await api<{ code: string; expiresAt: number }>("/devices/code", {});
                          setDevData((prev) => ({
                            devices: prev?.devices || [],
                            pending: prev?.pending || [],
                            pairCode: r,
                          }));
                        } catch (e) {
                          toast("生成配对码失败：" + (e as Error).message, "error");
                        } finally {
                          setGenLoading(false);
                        }
                      }}
                    >
                      {genLoading ? <Loader2 size={12} className="spin" /> : <KeyRound size={12} />}
                      <span>{devData?.pairCode ? "重新生成" : "生成配对码"}</span>
                    </button>
                  </div>
                  <div className="settings-sec-desc">
                    手机直接访问干净地址（无需拼 ?token=），点「一键配对」在本机点允许，或输入下方 6 位配对码即可永久记住（重启服务也不失效）。
                  </div>
                  {devData?.pairCode && devData.pairCode.expiresAt > nowMs && (
                    <div className="pair-code-box">
                      <div className="pair-code-digits">
                        {devData.pairCode.code.slice(0, 3)} {devData.pairCode.code.slice(3)}
                      </div>
                      <div className="text-[11.5px] text-fg-3 font-mono">
                        剩余 {Math.max(0, Math.ceil((devData.pairCode.expiresAt - nowMs) / 1000))} 秒有效 · 一次使用后失效
                      </div>
                    </div>
                  )}
                </section>

                {devData?.pending && devData.pending.length > 0 && (
                  <section className="settings-sec">
                    <div className="settings-sec-title">
                      <span>待审批配对请求（{devData.pending.length}）</span>
                    </div>
                    <div className="flex flex-col gap-2">
                      {devData.pending.map((p) => (
                        <div key={p.id} className="toggle-row">
                          <div className="min-w-0">
                            <div className="text-[12.5px] font-medium text-fg truncate">{p.name}</div>
                            <div className="text-[11px] text-fg-3 font-mono">{p.ip}</div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              className="uidlg-btn"
                              onClick={async () => {
                                await approvePair(p.id, false);
                                loadDevices();
                              }}
                            >
                              拒绝
                            </button>
                            <button
                              type="button"
                              className="uidlg-btn primary"
                              onClick={async () => {
                                await approvePair(p.id, true);
                                loadDevices();
                              }}
                            >
                              允许
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                <section className="settings-sec">
                  <div className="settings-sec-title">
                    <span>已配对设备（{devData?.devices.length ?? 0}）</span>
                    <button
                      type="button"
                      className="icon-btn"
                      title="刷新设备列表"
                      onClick={loadDevices}
                    >
                      <RefreshCw size={13} className={devLoading ? "spin" : ""} />
                    </button>
                  </div>
                  <div className="settings-sec-desc">
                    凭证保存在电脑 ~/.pi-desk/auth.json 与手机浏览器中；移除设备后该设备将立即失去访问权限。
                  </div>
                  {!devLoading && (!devData || devData.devices.length === 0) ? (
                    <div className="toggle-row text-fg-3 text-xs justify-center py-5">
                      还没有配对任何外部设备（本机 127.0.0.1 默认免配对）
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {(devData?.devices || []).map((d) => (
                        <div key={d.id} className="toggle-row">
                          <div className="min-w-0">
                            <div className="text-[12.5px] font-medium text-fg truncate">{d.name}</div>
                            <div className="text-[11px] text-fg-3 font-mono">
                              {d.ip} · {new Date(d.createdAt).toLocaleString("zh-CN")}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="uidlg-btn inline-flex items-center gap-1 text-red-400 shrink-0"
                            onClick={async () => {
                              try {
                                await api("/devices/revoke", { id: d.id });
                                toast("已移除设备：" + d.name);
                                loadDevices();
                              } catch (e) {
                                toast("移除失败：" + (e as Error).message, "error");
                              }
                            }}
                          >
                            <Trash2 size={12} />
                            <span>移除</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}

            {tab === "advanced" && (
              <>
                <section className="settings-sec">
                  <div className="settings-sec-title">
                    <span>Custom CSS（参考 T3 Code 主题覆盖）</span>
                  </div>
                  <div className="settings-sec-desc">
                    可直接覆盖 CSS 变量或组件样式（出于安全考虑会自动屏蔽外部 @import），修改实时生效
                  </div>
                  <textarea
                    className="css-editor"
                    value={settings.customCss}
                    spellCheck={false}
                    placeholder={`/* 示例：微调气泡圆角或自定义颜色 */\n:root {\n  /* --color-accent: #8ccfe0; */\n}\n.bubble-u {\n  /* border-radius: 18px; */\n}`}
                    onChange={(e) => update({ customCss: e.target.value })}
                  />
                </section>

                <section className="settings-sec">
                  <div className="settings-sec-title">
                    <span>配置导入 / 导出与重置</span>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <button type="button" className="uidlg-btn inline-flex items-center gap-1.5" onClick={exportConfig}>
                      <Download size={12} />
                      <span>导出配置 JSON</span>
                    </button>
                    <input
                      ref={jsonInputRef}
                      type="file"
                      accept="application/json,.json"
                      hidden
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (!f) return;
                        f.text().then((txt) => {
                          const res = importJson(txt);
                          if (res.ok) toast("已导入偏好设置");
                          else toast(res.error || "导入失败", "error");
                        });
                      }}
                    />
                    <button
                      type="button"
                      className="uidlg-btn inline-flex items-center gap-1.5"
                      onClick={() => jsonInputRef.current?.click()}
                    >
                      <Upload size={12} />
                      <span>导入配置 JSON</span>
                    </button>
                    <button
                      type="button"
                      className="uidlg-btn inline-flex items-center gap-1.5 text-red-400"
                      onClick={() => {
                        reset();
                        toast("已恢复默认设置");
                      }}
                    >
                      <RotateCcw size={12} />
                      <span>恢复全部默认</span>
                    </button>
                  </div>
                </section>
              </>
            )}
            {tab === "mcp" && <McpSettingsTab />}
            {tab === "backends" && <BackendsSettingsTab />}
            {tab === "models" && <ModelsSettingsTab />}
          </div>
        </div>

        <div className="modal-foot">
          <button
            type="button"
            className="uidlg-btn inline-flex items-center gap-1.5 mr-auto"
            onClick={() => {
              reset();
              toast("已恢复默认外观与字体设置");
            }}
          >
            <RotateCcw size={12} />
            <span>恢复默认</span>
          </button>
          <button type="button" className="uidlg-btn primary" onClick={() => setOpen(false)}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
