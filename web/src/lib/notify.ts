// 桌面/浏览器系统通知 + Web Audio 轻提示音 + 浏览器标签页未读徽标
import { useSettings } from "../settings";

export type NotifyKind = "approval" | "done" | "team" | "pair";

let audioCtx: AudioContext | null = null;
let lastSoundAt = 0;

function getAudioCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    try {
      audioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === "suspended") {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

/** 用 Web Audio 合成极柔和的双音提示音，避免引入音频资源文件 */
export function playNotifyChime(kind: NotifyKind = "done") {
  const now = Date.now();
  if (now - lastSoundAt < 1200) return;
  lastSoundAt = now;

  const ctx = getAudioCtx();
  if (!ctx) return;

  try {
    const t0 = ctx.currentTime;
    // 审批/配对类偏清亮提醒；完成类偏柔和上扬
    const freqs = kind === "approval" || kind === "pair" ? [660, 880] : [523.25, 659.25];
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t0 + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, t0 + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.06, t0 + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + idx * 0.11 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0 + idx * 0.11);
      osc.stop(t0 + idx * 0.11 + 0.24);
    });
  } catch {
    // 浏览器未交互激活音频上下文时静默忽略
  }
}

export function getNotificationPermission(): NotificationPermission | "unsupported" {
  if (typeof window === "undefined" || typeof Notification === "undefined") {
    return "unsupported";
  }
  return Notification.permission;
}

export async function requestNotificationPermission(): Promise<NotificationPermission | "unsupported"> {
  if (typeof window === "undefined" || typeof Notification === "undefined") {
    return "unsupported";
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export interface DispatchNotifyOptions {
  kind: NotifyKind;
  title: string;
  body: string;
  tag?: string;
  /** 强制触发（如用户点击「测试通知」） */
  force?: boolean;
  onClick?: () => void;
}

/** 按用户偏好派发系统通知与提示音 */
export function dispatchAttentionNotify(opts: DispatchNotifyOptions) {
  const s = useSettings.getState().settings;
  const hidden = typeof document !== "undefined" ? document.hidden : false;

  if (!opts.force && s.notifyOnlyHidden && !hidden) {
    return;
  }

  if (opts.force || s.notifySound) {
    playNotifyChime(opts.kind);
  }

  if (!opts.force && !s.desktopNotify) {
    return;
  }

  if (typeof window === "undefined" || typeof Notification === "undefined") {
    return;
  }
  if (Notification.permission !== "granted") {
    return;
  }

  try {
    const n = new Notification(opts.title, {
      body: opts.body,
      tag: opts.tag,
      silent: true, // 已由自定义提示音控制，避免系统双响
    });
    n.onclick = () => {
      try {
        window.focus();
      } catch {
        // ignore
      }
      opts.onClick?.();
      n.close();
    };
  } catch {
    // WebView 策略受限时静默降级为站内队列与 Toast
  }
}

/** 同步浏览器/窗口标题上的未读待处理计数 */
export function syncDocumentBadge(baseTitle: string, attentionCount: number) {
  if (typeof document === "undefined") return;
  const clean = baseTitle || "Fries";
  const prefix = attentionCount > 0 ? `(${attentionCount}) ` : "";
  document.title = `${prefix}${clean}`;
}
