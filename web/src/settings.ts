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

// 保留原有 ID，已保存的主题和跟随系统的设置可直接沿用。
export const THEME_PRESETS: ThemePreset[] = [
  // ---------- 深色主题（Dark） ----------
  {
    id: "space-gray",
    name: "深空灰",
    desc: "石墨 · 天蓝",
    scheme: "dark",
    preview: ["#111113", "#1d1d20", "#173455", "#70baff"],
    vars: {
      "--color-bg": "#111113",
      "--color-surface": "#1d1d20",
      "--color-surface-2": "#28282c",
      "--color-user-bg": "#173455",
      "--color-hover": "#ffffff10",
      "--color-fg": "#f5f5f7",
      "--color-fg-2": "#c7c7cd",
      "--color-fg-3": "#a1a1aa",
      "--color-line": "#353539",
      "--color-line-strong": "#515157",
      "--color-accent": "#70baff",
      "--color-accent-2": "#82caff",
      "--color-accent-contrast": "#071931",
    },
  },
  {
    id: "dark",
    name: "黑白银盐",
    desc: "炭黑 · 亮银",
    scheme: "dark",
    preview: ["#090909", "#151515", "#303030", "#ffffff"],
    vars: {
      "--color-bg": "#090909",
      "--color-surface": "#151515",
      "--color-surface-2": "#222222",
      "--color-user-bg": "#303030",
      "--color-hover": "#ffffff12",
      "--color-fg": "#f7f7f7",
      "--color-fg-2": "#d1d1d1",
      "--color-fg-3": "#a6a6a6",
      "--color-line": "#343434",
      "--color-line-strong": "#565656",
      "--color-accent": "#ffffff",
      "--color-accent-2": "#d4d4d4",
      "--color-accent-contrast": "#101010",
    },
  },
  {
    id: "slate",
    name: "深海电蓝",
    desc: "深海蓝 · 电光蓝",
    scheme: "dark",
    preview: ["#070e1e", "#101d34", "#173767", "#74b5ff"],
    vars: {
      "--color-bg": "#070e1e",
      "--color-surface": "#101d34",
      "--color-surface-2": "#182944",
      "--color-user-bg": "#173767",
      "--color-hover": "#74b5ff12",
      "--color-fg": "#f4f8ff",
      "--color-fg-2": "#c2d4ee",
      "--color-fg-3": "#9aafd0",
      "--color-line": "#263c60",
      "--color-line-strong": "#42618d",
      "--color-accent": "#74b5ff",
      "--color-accent-2": "#69ddff",
      "--color-accent-contrast": "#051429",
    },
  },
  {
    id: "pine",
    name: "荧光终端",
    desc: "墨绿 · 荧光绿",
    scheme: "dark",
    preview: ["#050e0b", "#0d1b15", "#153b26", "#7bff83"],
    vars: {
      "--color-bg": "#050e0b",
      "--color-surface": "#0d1b15",
      "--color-surface-2": "#142a20",
      "--color-user-bg": "#153b26",
      "--color-hover": "#7bff8312",
      "--color-fg": "#edfff1",
      "--color-fg-2": "#badec5",
      "--color-fg-3": "#93b59f",
      "--color-line": "#254432",
      "--color-line-strong": "#446e54",
      "--color-accent": "#7bff83",
      "--color-accent-2": "#bbf955",
      "--color-accent-contrast": "#08210b",
    },
  },
  {
    id: "dusk",
    name: "午夜霓虹",
    desc: "深靛紫 · 霓虹粉",
    scheme: "dark",
    preview: ["#120c21", "#211431", "#482452", "#ff8bda"],
    vars: {
      "--color-bg": "#120c21",
      "--color-surface": "#211431",
      "--color-surface-2": "#302043",
      "--color-user-bg": "#482452",
      "--color-hover": "#ff8bda12",
      "--color-fg": "#fff5ff",
      "--color-fg-2": "#e1c8ee",
      "--color-fg-3": "#bda2d5",
      "--color-line": "#49345f",
      "--color-line-strong": "#71538d",
      "--color-accent": "#ff8bda",
      "--color-accent-2": "#bfa2ff",
      "--color-accent-contrast": "#240d2b",
    },
  },
  {
    id: "ember",
    name: "熔岩橙",
    desc: "焦炭 · 炽橙",
    scheme: "dark",
    preview: ["#120e0c", "#201916", "#4c291b", "#ff934c"],
    vars: {
      "--color-bg": "#120e0c",
      "--color-surface": "#201916",
      "--color-surface-2": "#30241e",
      "--color-user-bg": "#4c291b",
      "--color-hover": "#ff934c12",
      "--color-fg": "#fff7ee",
      "--color-fg-2": "#e5ccbd",
      "--color-fg-3": "#c1a697",
      "--color-line": "#48332b",
      "--color-line-strong": "#725346",
      "--color-accent": "#ff934c",
      "--color-accent-2": "#ffce71",
      "--color-accent-contrast": "#271205",
    },
  },
  {
    id: "zenburn",
    name: "黑樱桃",
    desc: "酒红 · 珊瑚红",
    scheme: "dark",
    preview: ["#1b080e", "#2e111c", "#5e1b30", "#ff8992"],
    vars: {
      "--color-bg": "#1b080e",
      "--color-surface": "#2e111c",
      "--color-surface-2": "#411b29",
      "--color-user-bg": "#5e1b30",
      "--color-hover": "#ff899212",
      "--color-fg": "#fff2f3",
      "--color-fg-2": "#f3c6cc",
      "--color-fg-3": "#d39fae",
      "--color-line": "#58273a",
      "--color-line-strong": "#85495c",
      "--color-accent": "#ff8992",
      "--color-accent-2": "#ffaa82",
      "--color-accent-contrast": "#300810",
    },
  },
  {
    id: "obsidian",
    name: "极光薄荷",
    desc: "近黑 · 薄荷青",
    scheme: "dark",
    preview: ["#020707", "#0a171a", "#083b40", "#39f5d3"],
    vars: {
      "--color-bg": "#020707",
      "--color-surface": "#0a171a",
      "--color-surface-2": "#10262b",
      "--color-user-bg": "#083b40",
      "--color-hover": "#39f5d312",
      "--color-fg": "#eaffff",
      "--color-fg-2": "#b8dcde",
      "--color-fg-3": "#8eb4ba",
      "--color-line": "#204249",
      "--color-line-strong": "#366b72",
      "--color-accent": "#39f5d3",
      "--color-accent-2": "#59d9ff",
      "--color-accent-contrast": "#00201e",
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
    id: "porcelain",
    name: "云瓷白",
    desc: "雾白 · 经典蓝",
    scheme: "light",
    preview: ["#ffffff", "#f5f5f7", "#e1efff", "#0066cc"],
    vars: {
      "--color-bg": "#ffffff",
      "--color-surface": "#f5f5f7",
      "--color-surface-2": "#ececf0",
      "--color-user-bg": "#e1efff",
      "--color-hover": "#0000000a",
      "--color-fg": "#1d1d1f",
      "--color-fg-2": "#424245",
      "--color-fg-3": "#626268",
      "--color-line": "#e1e1e5",
      "--color-line-strong": "#c6c6cc",
      "--color-accent": "#0066cc",
      "--color-accent-2": "#005bb7",
      "--color-accent-contrast": "#ffffff",
    },
  },
  {
    id: "light",
    name: "白昼墨印",
    desc: "瓷白 · 纯黑",
    scheme: "light",
    preview: ["#ffffff", "#f6f6f5", "#e2e2df", "#111111"],
    vars: {
      "--color-bg": "#ffffff",
      "--color-surface": "#f6f6f5",
      "--color-surface-2": "#ececea",
      "--color-user-bg": "#e2e2df",
      "--color-hover": "#1111110e",
      "--color-fg": "#111111",
      "--color-fg-2": "#383838",
      "--color-fg-3": "#5e5e5e",
      "--color-line": "#d8d8d5",
      "--color-line-strong": "#adada9",
      "--color-accent": "#111111",
      "--color-accent-2": "#393939",
      "--color-accent-contrast": "#ffffff",
    },
  },
  {
    id: "sand",
    name: "复古海报",
    desc: "奶油纸 · 朱砂红",
    scheme: "light",
    preview: ["#fff4d9", "#fffaf0", "#ffdfbf", "#b2290e"],
    vars: {
      "--color-bg": "#fff4d9",
      "--color-surface": "#fffaf0",
      "--color-surface-2": "#f7e8c7",
      "--color-user-bg": "#ffdfbf",
      "--color-hover": "#b2290e0e",
      "--color-fg": "#2d1b10",
      "--color-fg-2": "#5e4028",
      "--color-fg-3": "#755337",
      "--color-line": "#dfcca7",
      "--color-line-strong": "#ba966d",
      "--color-accent": "#b2290e",
      "--color-accent-2": "#972c19",
      "--color-accent-contrast": "#ffffff",
    },
  },
  {
    id: "mist",
    name: "冰川蓝",
    desc: "冰蓝 · 群青",
    scheme: "light",
    preview: ["#e9f3ff", "#f7fbff", "#c9dfff", "#134bd6"],
    vars: {
      "--color-bg": "#e9f3ff",
      "--color-surface": "#f7fbff",
      "--color-surface-2": "#dcecff",
      "--color-user-bg": "#c9dfff",
      "--color-hover": "#134bd60e",
      "--color-fg": "#081b38",
      "--color-fg-2": "#27496f",
      "--color-fg-3": "#405c80",
      "--color-line": "#bcd4ed",
      "--color-line-strong": "#82a8d4",
      "--color-accent": "#134bd6",
      "--color-accent-2": "#0037a9",
      "--color-accent-contrast": "#ffffff",
    },
  },
  {
    id: "rose",
    name: "青柠抹茶",
    desc: "浅青柠 · 森林绿",
    scheme: "light",
    preview: ["#f0f6df", "#fbfff3", "#d0e9ae", "#245a19"],
    vars: {
      "--color-bg": "#f0f6df",
      "--color-surface": "#fbfff3",
      "--color-surface-2": "#e4eecf",
      "--color-user-bg": "#d0e9ae",
      "--color-hover": "#245a190e",
      "--color-fg": "#16260e",
      "--color-fg-2": "#364c29",
      "--color-fg-3": "#49613d",
      "--color-line": "#c9d7b4",
      "--color-line-strong": "#99b37b",
      "--color-accent": "#245a19",
      "--color-accent-2": "#376b12",
      "--color-accent-contrast": "#ffffff",
    },
  },
  {
    id: "lilac",
    name: "紫藤信笺",
    desc: "雾紫 · 葡萄紫",
    scheme: "light",
    preview: ["#f3edff", "#fdfaff", "#e0ccff", "#6723c6"],
    vars: {
      "--color-bg": "#f3edff",
      "--color-surface": "#fdfaff",
      "--color-surface-2": "#ebe1fc",
      "--color-user-bg": "#e0ccff",
      "--color-hover": "#6723c60e",
      "--color-fg": "#231237",
      "--color-fg-2": "#493566",
      "--color-fg-3": "#624c7d",
      "--color-line": "#d7c7ed",
      "--color-line-strong": "#ad92d6",
      "--color-accent": "#6723c6",
      "--color-accent-2": "#4920a7",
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
  { id: "system", label: "系统默认 (Segoe UI / 微软雅黑)", value: '-apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif' },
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
  theme: "system",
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
    const fallbackId = prefersDark ? "space-gray" : "porcelain";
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
