import { useEffect, useRef, useState } from "react";
import { Check, KeyRound, Loader2, ShieldCheck, Smartphone, Wifi, X } from "lucide-react";
import { api } from "../api";
import { useStore } from "../store";

function detectDeviceName(): string {
  const ua = navigator.userAgent || "";
  const os = /iPhone/i.test(ua)
    ? "iPhone"
    : /iPad/i.test(ua)
      ? "iPad"
      : /Android/i.test(ua)
        ? "Android"
        : /Macintosh/i.test(ua)
          ? "Mac"
          : /Windows/i.test(ua)
            ? "Windows"
            : "移动设备";
  const br = /Edg/i.test(ua)
    ? "Edge"
    : /Chrome|CriOS/i.test(ua)
      ? "Chrome"
      : /Safari/i.test(ua)
        ? "Safari"
        : /Firefox/i.test(ua)
          ? "Firefox"
          : "浏览器";
  return `${os} · ${br}`;
}

/** 未配对的局域网/手机设备访问时展示：配对一次永久记住，不再需要带 ?token= */
export function PairScreen() {
  const completePairing = useStore((s) => s.completePairing);
  const [name, setName] = useState(detectDeviceName);
  const [code, setCode] = useState("");
  const [submittingCode, setSubmittingCode] = useState(false);
  const [reqId, setReqId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  useEffect(() => {
    if (!reqId) return;
    let alive = true;
    const tick = async () => {
      try {
        const r = await api<{ status: string; token?: string }>("/pair/poll?id=" + encodeURIComponent(reqId));
        if (!alive) return;
        if (r.status === "approved" && r.token) {
          clearInterval(pollRef.current);
          setReqId(null);
          completePairing(r.token);
        } else if (r.status === "denied") {
          clearInterval(pollRef.current);
          setReqId(null);
          setInfo(null);
          setErr("电脑端拒绝了此次配对请求");
        } else if (r.status === "expired") {
          clearInterval(pollRef.current);
          setReqId(null);
          setInfo(null);
          setErr("配对请求已超时，请重新发起");
        }
      } catch {
        // 网络抖动时继续等待下次轮询
      }
    };
    pollRef.current = setInterval(tick, 1500);
    tick();
    return () => {
      alive = false;
      clearInterval(pollRef.current);
    };
  }, [reqId, completePairing]);

  const startOneClick = async () => {
    setErr(null);
    setInfo("已向电脑端发送配对请求，请在电脑上点击「允许配对」…");
    try {
      const r = await api<{ id: string }>("/pair/request", { name });
      setReqId(r.id);
    } catch (e) {
      setInfo(null);
      setErr((e as Error).message);
    }
  };

  const submitCode = async (raw?: string) => {
    const digits = (raw ?? code).replace(/\D/g, "").slice(0, 6);
    if (digits.length !== 6 || submittingCode) return;
    setSubmittingCode(true);
    setErr(null);
    try {
      const r = await api<{ ok?: boolean; token?: string }>("/pair/code", { code: digits, name });
      if (r.ok && r.token) {
        completePairing(r.token);
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSubmittingCode(false);
    }
  };

  return (
    <div className="pair-page">
      <div className="empty-aura" aria-hidden />
      <div className="pair-card">
        <div className="pair-badge">
          <ShieldCheck size={24} />
        </div>
        <h1 className="pair-title">配对这台设备</h1>
        <p className="pair-sub">
          配对一次后将永久记住（保存在本机与电脑中），以后直接打开网址即可使用，重启服务也无需再输 token。
        </p>

        <div className="pair-field">
          <label>设备名称</label>
          <input
            className="modal-input"
            value={name}
            placeholder="例如：我的 iPhone"
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <button
          type="button"
          className="pair-primary-btn"
          disabled={!!reqId}
          onClick={startOneClick}
        >
          {reqId ? (
            <>
              <Loader2 size={15} className="spin" />
              <span>等待电脑端点击「允许」…</span>
            </>
          ) : (
            <>
              <Wifi size={15} />
              <span>向电脑发起一键配对</span>
            </>
          )}
        </button>

        {reqId && (
          <button
            type="button"
            className="pair-cancel-link"
            onClick={() => {
              clearInterval(pollRef.current);
              setReqId(null);
              setInfo(null);
            }}
          >
            取消等待
          </button>
        )}

        <div className="pair-divider">
          <span>或者输入电脑上的 6 位配对码</span>
        </div>

        <div className="pair-code-row">
          <input
            className="pair-code-input"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="000000"
            value={code}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, "").slice(0, 6);
              setCode(v);
              setErr(null);
              if (v.length === 6) submitCode(v);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") submitCode();
            }}
          />
          <button
            type="button"
            className="uidlg-btn primary h-[42px] px-4"
            disabled={code.length !== 6 || submittingCode}
            onClick={() => submitCode()}
          >
            {submittingCode ? <Loader2 size={14} className="spin" /> : <KeyRound size={14} />}
            <span>验证</span>
          </button>
        </div>

        {info && <div className="pair-info">{info}</div>}
        {err && <div className="modal-err mt-2">{err}</div>}

        <div className="pair-tip">
          电脑端可在 <strong>设置 → 设备配对</strong> 中生成 6 位配对码或管理已配对设备。
        </div>
      </div>
    </div>
  );
}

/** 电脑端右上角弹出：手机发起一键配对时的实时审批卡片 */
export function PairApprovalPopups() {
  const reqs = useStore((s) => s.pairReqs);
  const approve = useStore((s) => s.approvePair);
  if (!reqs.length) return null;
  return (
    <div className="pair-popups">
      {reqs.map((r) => (
        <div key={r.id} className="pair-popup-card">
          <div className="pair-popup-head">
            <span className="modal-icon w-8 h-8">
              <Smartphone size={14} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold text-fg">新设备请求配对</div>
              <div className="text-[11.5px] text-fg-3 truncate">
                {r.name} · <span className="font-mono">{r.ip}</span>
              </div>
            </div>
          </div>
          <div className="pair-popup-acts">
            <button
              type="button"
              className="uidlg-btn inline-flex items-center gap-1"
              onClick={() => approve(r.id, false)}
            >
              <X size={12} />
              <span>拒绝</span>
            </button>
            <button
              type="button"
              className="uidlg-btn primary inline-flex items-center gap-1"
              onClick={() => approve(r.id, true)}
            >
              <Check size={12} />
              <span>允许永久配对</span>
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
