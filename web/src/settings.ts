import { create } from "zustand";

export type BgStyle = "obsidian-prism" | "aurora-dots" | "aurora" | "grid" | "minimal" | "custom-color" | "custom-image";
export type Density = "comfortable" | "compact";
export type MotionMode = "full" | "reduced";

export interface ThemePreset {
  id: string;
  name: string;
  desc: string;
  scheme: "dark" | "light";
  /** [bg, panel/surface, userBg, accent] 用于设置页色卡直观预览 */
  preview: [string, string, string, string];
  vars: Record<string, string>;
}

/**
 * 配色体系完整参考 @agegr/pi-web 主题调色板：
 * 低饱和、柔和护眼、精确区分背景/面板/气泡/边框与强调色对比文字色（--color-accent-contrast）。
 */
export const THEME_PRESETS: ThemePreset[] = [
  // ---------- 深色主题（Dark） ----------
  {
    id: "dark",
    name: "石墨暗灰",
    desc: "pi-web 默认 · 中性炭灰与柔蓝",
    scheme: "dark",
    preview: ["#1a1a1a", "#242424", "#292929", "#a4c2f4"],
    vars: {
      "--color-bg": "#1a1a1a",
      "--color-surface": "#222222",
      "--color-surface-2": "#2a2a2a",
      "--color-user-bg": "#2e2e2e",
      "--color-hover": "#ffffff0d",
      "--color-fg": "#e8e8e8",
      "--color-fg-2": "#b7b7b7",
      "--color-fg-3": "#8e8e8e",
      "--color-line": "#ffffff18",
      "--color-line-strong": "#454545",
      "--color-accent": "#a4c2f4",
      "--color-accent-2": "#8ab4f8",
      "--color-accent-contrast": "#182234",
    },
  },
  {
    id: "slate",
    name: "青灰岩",
    desc: "pi-web Slate · 沉稳青灰与冰青",
    scheme: "dark",
    preview: ["#161b26", "#1d2331", "#232c3f", "#8ccfe0"],
    vars: {
      "--color-bg": "#161b26",
      "--color-surface": "#1b2130",
      "--color-surface-2": "#232c3f",
      "--color-user-bg": "#253045",
      "--color-hover": "#c8d7f50d",
      "--color-fg": "#e3e8f2",
      "--color-fg-2": "#bcc5d6",
      "--color-fg-3": "#8a96ad",
      "--color-line": "#c8d7f51a",
      "--color-line-strong": "#435069",
      "--color-accent": "#8ccfe0",
      "--color-accent-2": "#74b9d6",
      "--color-accent-contrast": "#0f2229",
    },
  },
  {
    id: "pine",
    name: "松影绿",
    desc: "pi-web Pine · 墨松深绿与鼠尾草",
    scheme: "dark",
    preview: ["#19201f", "#212b28", "#25382f", "#acccb7"],
    vars: {
      "--color-bg": "#19201f",
      "--color-surface": "#202a27",
      "--color-surface-2": "#273530",
      "--color-user-bg": "#25382f",
      "--color-hover": "#d2ecdb0d",
      "--color-fg": "#e6ede8",
      "--color-fg-2": "#c3d0c6",
      "--color-fg-3": "#8fa697",
      "--color-line": "#d2ecdb1a",
      "--color-line-strong": "#4a5f52",
      "--color-accent": "#acccb7",
      "--color-accent-2": "#8fc2a3",
      "--color-accent-contrast": "#182b20",
    },
  },
  {
    id: "dusk",
    name: "暮霭紫",
    desc: "pi-web Dusk · 温柔暮紫与薰衣草",
    scheme: "dark",
    preview: ["#1e1a24", "#26212e", "#2e2638", "#cdb4f0"],
    vars: {
      "--color-bg": "#1e1a24",
      "--color-surface": "#241f2b",
      "--color-surface-2": "#2e2738",
      "--color-user-bg": "#32293e",
      "--color-hover": "#e1d2f50d",
      "--color-fg": "#ebe6f0",
      "--color-fg-2": "#c9c0d4",
      "--color-fg-3": "#9a8fad",
      "--color-line": "#e1d2f51a",
      "--color-line-strong": "#54496a",
      "--color-accent": "#cdb4f0",
      "--color-accent-2": "#b799e8",
      "--color-accent-contrast": "#261a38",
    },
  },
  {
    id: "ember",
    name: "余烬暖木",
    desc: "pi-web Ember · 烘焙咖啡与柔琥珀",
    scheme: "dark",
    preview: ["#1f1a16", "#28211c", "#33291f", "#e8b27a"],
    vars: {
      "--color-bg": "#1f1a16",
      "--color-surface": "#251f1a",
      "--color-surface-2": "#302721",
      "--color-user-bg": "#352a20",
      "--color-hover": "#f5dcbe0d",
      "--color-fg": "#ede4da",
      "--color-fg-2": "#cfc0b0",
      "--color-fg-3": "#a4917e",
      "--color-line": "#f5dcbe1a",
      "--color-line-strong": "#5a4a3d",
      "--color-accent": "#e8b27a",
      "--color-accent-2": "#dfa064",
      "--color-accent-contrast": "#2b1a0c",
    },
  },
  {
    id: "zenburn",
    name: "Zenburn 护眼",
    desc: "pi-web Zenburn · 经典低对比护眼灰",
    scheme: "dark",
    preview: ["#3f3f3f", "#383838", "#4a4a42", "#f0dfaf"],
    vars: {
      "--color-bg": "#3f3f3f",
      "--color-surface": "#383838",
      "--color-surface-2": "#484848",
      "--color-user-bg": "#4c4c43",
      "--color-hover": "#dcdccc12",
      "--color-fg": "#dcdccc",
      "--color-fg-2": "#cfcfbf",
      "--color-fg-3": "#a8a898",
      "--color-line": "#dcdccc22",
      "--color-line-strong": "#6f6f6f",
      "--color-accent": "#f0dfaf",
      "--color-accent-2": "#dfaf8f",
      "--color-accent-contrast": "#31312c",
    },
  },
  {
    id: "obsidian",
    name: "极夜曜石",
    desc: "深邃 OLED 黑与钴蓝微光",
    scheme: "dark",
    preview: ["#07080c", "#10131a", "#182030", "#60a5fa"],
    vars: {
      "--color-bg": "#07080c",
      "--color-surface": "#0f1219",
      "--color-surface-2": "#171c26",
      "--color-user-bg": "#1a2233",
      "--color-hover": "#ffffff0c",
      "--color-fg": "#f1f4f9",
      "--color-fg-2": "#a6b0c0",
      "--color-fg-3": "#6c7689",
      "--color-line": "#ffffff14",
      "--color-line-strong": "#ffffff29",
      "--color-accent": "#60a5fa",
      "--color-accent-2": "#818cf8",
      "--color-accent-contrast": "#0b1426",
    },
  },
  {
    id: "contrast-dark",
    name: "高对比暗黑",
    desc: "pi-web Contrast Dark · 纯黑与亮金",
    scheme: "dark",
    preview: ["#000000", "#0f0f0f", "#1a1a1a", "#ffd60a"],
    vars: {
      "--color-bg": "#000000",
      "--color-surface": "#0e0e0e",
      "--color-surface-2": "#1b1b1b",
      "--color-user-bg": "#1f1f1f",
      "--color-hover": "#ffffff14",
      "--color-fg": "#ffffff",
      "--color-fg-2": "#e5e5e5",
      "--color-fg-3": "#b8b8b8",
      "--color-line": "#ffffff30",
      "--color-line-strong": "#8c8c8c",
      "--color-accent": "#ffd60a",
      "--color-accent-2": "#ffe566",
      "--color-accent-contrast": "#000000",
    },
  },

  // ---------- 浅色主题（Light） ----------
  {
    id: "light",
    name: "纯净浅白",
    desc: "pi-web Light · 干净明亮与经典钴蓝",
    scheme: "light",
    preview: ["#ffffff", "#f5f5f5", "#eff6ff", "#245bce"],
    vars: {
      "--color-bg": "#ffffff",
      "--color-surface": "#f7f8fa",
      "--color-surface-2": "#eff1f5",
      "--color-user-bg": "#eff6ff",
      "--color-hover": "#0000000a",
      "--color-fg": "#1a1a1a",
      "--color-fg-2": "#515c6b",
      "--color-fg-3": "#6c7584",
      "--color-line": "#e2e5ea",
      "--color-line-strong": "#cbd2dc",
      "--color-accent": "#245bce",
      "--color-accent-2": "#1d4ed8",
      "--color-accent-contrast": "#ffffff",
    },
  },
  {
    id: "sand",
    name: "暖沙纸",
    desc: "pi-web Sand · 暖米纸感与焦糖棕",
    scheme: "light",
    preview: ["#faf6ee", "#f1ebdf", "#f2e8d5", "#7a4f10"],
    vars: {
      "--color-bg": "#faf6ee",
      "--color-surface": "#f5efe4",
      "--color-surface-2": "#eee6d8",
      "--color-user-bg": "#f1e6d2",
      "--color-hover": "#5c461e0d",
      "--color-fg": "#2e2a22",
      "--color-fg-2": "#5c5243",
      "--color-fg-3": "#7a6e5c",
      "--color-line": "#dfd4c0",
      "--color-line-strong": "#cdbfa6",
      "--color-accent": "#8c5a14",
      "--color-accent-2": "#72490f",
      "--color-accent-contrast": "#ffffff",
    },
  },
  {
    id: "mist",
    name: "青岚薄雾",
    desc: "pi-web Mist · 淡青薄雾与墨玉绿",
    scheme: "light",
    preview: ["#f4f8f7", "#e9f0ee", "#e0efeb", "#1e6559"],
    vars: {
      "--color-bg": "#f4f8f7",
      "--color-surface": "#ecf3f0",
      "--color-surface-2": "#e2ece8",
      "--color-user-bg": "#dcedea",
      "--color-hover": "#1841320d",
      "--color-fg": "#202e2b",
      "--color-fg-2": "#455f56",
      "--color-fg-3": "#617b72",
      "--color-line": "#cde0d8",
      "--color-line-strong": "#afc4ba",
      "--color-accent": "#1e6559",
      "--color-accent-2": "#174f46",
      "--color-accent-contrast": "#ffffff",
    },
  },
  {
    id: "rose",
    name: "蔷薇浅粉",
    desc: "pi-web Rose · 柔和樱灰与梅子红",
    scheme: "light",
    preview: ["#fcf7f8", "#f3edef", "#f3e4eb", "#914360"],
    vars: {
      "--color-bg": "#fcf7f8",
      "--color-surface": "#f7eef2",
      "--color-surface-2": "#efe3e8",
      "--color-user-bg": "#f2e1e9",
      "--color-hover": "#59273e0d",
      "--color-fg": "#34282e",
      "--color-fg-2": "#65505a",
      "--color-fg-3": "#806a74",
      "--color-line": "#e4d2da",
      "--color-line-strong": "#cdb5bf",
      "--color-accent": "#914360",
      "--color-accent-2": "#76324d",
      "--color-accent-contrast": "#ffffff",
    },
  },
  {
    id: "lilac",
    name: "丁香浅紫",
    desc: "pi-web Lilac · 清雅淡紫与鸢尾紫",
    scheme: "light",
    preview: ["#f8f6fc", "#efebf6", "#ece4f7", "#6a43a8"],
    vars: {
      "--color-bg": "#f8f6fc",
      "--color-surface": "#f3eff9",
      "--color-surface-2": "#eae4f4",
      "--color-user-bg": "#eae0f7",
      "--color-hover": "#3c1e6e0d",
      "--color-fg": "#2b2635",
      "--color-fg-2": "#574d68",
      "--color-fg-3": "#736885",
      "--color-line": "#dcd3ea",
      "--color-line-strong": "#c4b8d8",
      "--color-accent": "#6a43a8",
      "--color-accent-2": "#56348c",
      "--color-accent-contrast": "#ffffff",
    },
  },
];

// 兼容旧版保存过的主题 ID，平滑映射到新调色板
const LEGACY_THEME_MAP: Record<string, string> = {
  "t3-chat": "dusk",
  ocean: "slate",
  grove: "pine",
  iris: "slate",
  "paper-light": "light",
};

export const SANS_PRESETS: { id: string; label: string; value: string }[] = [
  { id: "system", label: "系统默认 (Segoe UI / 微软雅黑)", value: '"Segoe UI", "Microsoft YaHei", system-ui, -apple-system, sans-serif' },
  { id: "modern", label: "现代无衬线 (Inter / PingFang)", value: '"Inter", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif' },
  { id: "harmony", label: "鸿蒙 / 思源黑体 (HarmonyOS / Noto)", value: '"HarmonyOS Sans SC", "MiSans", "Noto Sans SC", "Microsoft YaHei", sans-serif' },
  { id: "serif", label: "静谧衬线阅读 (霞鹜文楷 / 宋体)", value: '"LXGW WenKai", "Noto Serif SC", Georgia, "Songti SC", serif' },
];

export const MONO_PRESETS: { id: string; label: string; value: string }[] = [
  { id: "cascadia", label: "Cascadia Mono（默认）", value: '"Cascadia Mono", Consolas, ui-monospace, monospace' },
  { id: "jetbrains", label: "JetBrains Mono", value: '"JetBrains Mono", "Cascadia Mono", Consolas, monospace' },
  { id: "fira", label: "Fira Code", value: '"Fira Code", "Cascadia Mono", Consolas, monospace' },
  { id: "consolas", label: "Consolas / Menlo", value: 'Consolas, Menlo, Monaco, ui-monospace, monospace' },
];

export type SettingsTab = "appearance" | "typography" | "interface" | "mcp" | "backends" | "models" | "devices" | "advanced";

export function modelVisibilityKey(provider: string, id: string): string {
  return `${provider}|${id}`;
}

export interface UserSettings {
  /** "system" 或 THEME_PRESETS 中的 id */
  theme: string;
  accentOverride: string;
  bgStyle: BgStyle;
  customBgColor: string;
  customBgImage: string;
  bgOpacity: number;
  bgBlur: number;
  sansPreset: string;
  customSans: string;
  monoPreset: string;
  customMono: string;
  fontSize: number;
  codeSize: number;
  lineHeight: number;
  chatWidth: number;
  density: Density;
  motion: MotionMode;
  showMinimap: boolean;
  /** 桌面/浏览器系统通知（权限审批、后台完成、团队审阅） */
  desktopNotify: boolean;
  /** 轻提示音（Web Audio 合成，无需外部音频文件） */
  notifySound: boolean;
  /** 仅在窗口处于后台时触发系统通知 */
  notifyOnlyHidden: boolean;
  customCss: string;
  /** 按 CLI 后端记录不展示在对话模型选择器中的模型键（格式: `${provider}|${id}`） */
  hiddenModels: Record<string, string[]>;
}

export const DEFAULT_SETTINGS: UserSettings = {
  theme: "slate",
  accentOverride: "",
  bgStyle: "minimal",
  customBgColor: "#1a1a1a",
  customBgImage: "",
  bgOpacity: 0.24,
  bgBlur: 8,
  sansPreset: "system",
  customSans: "",
  monoPreset: "cascadia",
  customMono: "",
  fontSize: 13.5,
  codeSize: 12.5,
  lineHeight: 1.72,
  chatWidth: 820,
  density: "comfortable",
  motion: "full",
  showMinimap: true,
  desktopNotify: true,
  notifySound: true,
  notifyOnlyHidden: false,
  customCss: "",
  hiddenModels: {},
};

const STORAGE_KEY = "pd-settings-v1";

function normalizeHiddenModels(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [backendId, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const clean = Array.from(new Set(list.filter((x): x is string => typeof x === "string" && x.length > 0)));
    if (clean.length > 0) out[backendId] = clean;
  }
  return out;
}

function loadSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS, hiddenModels: {} };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_SETTINGS, hiddenModels: {} };
    const merged: UserSettings = {
      ...DEFAULT_SETTINGS,
      ...parsed,
      hiddenModels: normalizeHiddenModels((parsed as Record<string, unknown>).hiddenModels),
    };
    if (merged.theme in LEGACY_THEME_MAP) {
      merged.theme = LEGACY_THEME_MAP[merged.theme];
    }
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS, hiddenModels: {} };
  }
}

function saveSettings(s: UserSettings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // 空间不足时忽略
  }
}

function sanitizeCss(css: string): string {
  return css.replace(/@import\s+[^;]+;?/gi, "/* @import blocked */");
}

function resolveTheme(id: string): ThemePreset {
  if (id === "system") {
    const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
    const fallbackId = prefersDark ? "dark" : "light";
    return THEME_PRESETS.find((t) => t.id === fallbackId) || THEME_PRESETS[0];
  }
  const mapped = LEGACY_THEME_MAP[id] || id;
  return THEME_PRESETS.find((t) => t.id === mapped) || THEME_PRESETS[0];
}

/** 粗略计算 HEX 颜色亮度，用于自定义强调色时自动选择黑/白反差文字色 */
function contrastForHex(hex: string): string {
  const m = hex.trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) return "#ffffff";
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.62 ? "#161b22" : "#ffffff";
}

export function applySettings(s: UserSettings) {
  const root = document.documentElement;
  const preset = resolveTheme(s.theme);

  root.dataset.theme = preset.id;
  root.dataset.scheme = preset.scheme;
  root.dataset.bgStyle = s.bgStyle;
  root.dataset.density = s.density;
  root.dataset.motion = s.motion;
  root.classList.toggle("dark", preset.scheme === "dark");

  for (const [k, v] of Object.entries(preset.vars)) {
    root.style.setProperty(k, v);
  }
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta && preset.vars["--color-bg"]) {
    themeMeta.setAttribute("content", s.bgStyle === "custom-color" && s.customBgColor.trim() ? s.customBgColor.trim() : preset.vars["--color-bg"]);
  }
  if (s.accentOverride.trim()) {
    const ac = s.accentOverride.trim();
    root.style.setProperty("--color-accent", ac);
    root.style.setProperty("--color-accent-2", ac);
    root.style.setProperty("--color-accent-contrast", contrastForHex(ac));
  }

  // 自定义纯色背景直接统一驱动底色与表面层级，避免表格/代码块色偏突兀
  if (s.bgStyle === "custom-color" && s.customBgColor.trim()) {
    const c = s.customBgColor.trim();
    const mix = preset.scheme === "light" ? "#0f172a" : "#ffffff";
    root.style.setProperty("--pd-stage-custom-bg", c);
    root.style.setProperty("--color-bg", c);
    root.style.setProperty("--color-surface", `color-mix(in srgb, ${c} 93%, ${mix})`);
    root.style.setProperty("--color-surface-2", `color-mix(in srgb, ${c} 86%, ${mix})`);
    root.style.setProperty("--color-user-bg", `color-mix(in srgb, ${c} 84%, var(--color-accent) 16%)`);
  } else {
    root.style.removeProperty("--pd-stage-custom-bg");
  }

  // 自定义背景图（URL 或 data:image）
  if (s.bgStyle === "custom-image" && s.customBgImage.trim()) {
    const safeUrl = s.customBgImage.trim().replace(/"/g, '\\"');
    root.style.setProperty("--pd-bg-image", `url("${safeUrl}")`);
  } else {
    root.style.setProperty("--pd-bg-image", "none");
  }
  root.style.setProperty("--pd-bg-opacity", String(Math.max(0.05, Math.min(0.85, s.bgOpacity))));
  root.style.setProperty("--pd-bg-blur", Math.max(0, Math.min(32, s.bgBlur)) + "px");

  // 字体（对齐 T3 Code / pi-web：--font-sans / --font-mono）
  const sansBase = SANS_PRESETS.find((f) => f.id === s.sansPreset)?.value || SANS_PRESETS[0].value;
  const sans = s.customSans.trim() ? `"${s.customSans.trim()}", ${sansBase}` : sansBase;
  const monoBase = MONO_PRESETS.find((f) => f.id === s.monoPreset)?.value || MONO_PRESETS[0].value;
  const mono = s.customMono.trim() ? `"${s.customMono.trim()}", ${monoBase}` : monoBase;

  root.style.setProperty("--font-sans", sans);
  root.style.setProperty("--font-mono", mono);
  root.style.setProperty("--pd-font-size", Math.max(11, Math.min(20, s.fontSize)) + "px");
  root.style.setProperty("--pd-code-size", Math.max(10, Math.min(18, s.codeSize)) + "px");
  root.style.setProperty("--pd-line-height", String(Math.max(1.35, Math.min(2.1, s.lineHeight))));
  root.style.setProperty("--pd-chat-w", Math.max(620, Math.min(1400, s.chatWidth)) + "px");

  // 注入 Custom CSS
  let styleEl = document.getElementById("pd-custom-css") as HTMLStyleElement | null;
  if (s.customCss.trim()) {
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = "pd-custom-css";
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = sanitizeCss(s.customCss);
  } else if (styleEl) {
    styleEl.remove();
  }
}

interface SettingsStore {
  settings: UserSettings;
  open: boolean;
  tab: SettingsTab;
  setOpen: (v: boolean) => void;
  setTab: (tab: SettingsTab) => void;
  openTab: (tab: SettingsTab) => void;
  update: (patch: Partial<UserSettings>) => void;
  setHiddenModelsForBackend: (backendId: string, hiddenKeys: string[]) => void;
  reset: () => void;
  importJson: (text: string) => { ok: boolean; error?: string };
}

const initial = loadSettings();

export const useSettings = create<SettingsStore>((set, get) => ({
  settings: initial,
  open: false,
  tab: "appearance",
  setOpen(v) {
    set({ open: v });
  },
  setTab(tab) {
    set({ tab });
  },
  openTab(tab) {
    set({ open: true, tab });
  },
  update(patch) {
    const next = { ...get().settings, ...patch };
    saveSettings(next);
    applySettings(next);
    set({ settings: next });
  },
  setHiddenModelsForBackend(backendId, hiddenKeys) {
    const cur = get().settings.hiddenModels || {};
    const clean = Array.from(new Set(hiddenKeys.filter(Boolean)));
    const nextMap: Record<string, string[]> = { ...cur };
    if (clean.length > 0) {
      nextMap[backendId] = clean;
    } else {
      delete nextMap[backendId];
    }
    const next = { ...get().settings, hiddenModels: nextMap };
    saveSettings(next);
    set({ settings: next });
  },
  reset() {
    const next: UserSettings = { ...DEFAULT_SETTINGS, hiddenModels: {} };
    saveSettings(next);
    applySettings(next);
    set({ settings: next });
  },
  importJson(text) {
    try {
      const obj = JSON.parse(text);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
        return { ok: false, error: "JSON 格式无效，需要配置对象" };
      }
      const next: UserSettings = { ...DEFAULT_SETTINGS, hiddenModels: {} };
      (Object.keys(DEFAULT_SETTINGS) as (keyof UserSettings)[]).forEach((k) => {
        if (k === "hiddenModels") {
          if ("hiddenModels" in obj) {
            next.hiddenModels = normalizeHiddenModels(obj.hiddenModels);
          }
          return;
        }
        if (k in obj && typeof obj[k] === typeof DEFAULT_SETTINGS[k]) {
          // @ts-expect-error runtime type checked above
          next[k] = obj[k];
        }
      });
      saveSettings(next);
      applySettings(next);
      set({ settings: next });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: "解析 JSON 失败：" + (e as Error).message };
    }
  },
}));

// 当选择「跟随系统」时，监听操作系统明暗切换实时响应
if (typeof window !== "undefined" && window.matchMedia) {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    const cur = useSettings.getState().settings;
    if (cur.theme === "system") applySettings(cur);
  });
}
