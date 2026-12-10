import { useState } from "react";
import { AlertCircle, AlertTriangle, Edit3, FileEdit, HelpCircle, Info, ListChecks } from "lucide-react";
import { stripAnsi } from "../lib/format";
import { useStore } from "../store";
import type { UiReq } from "../types";

// 扩展发来的对话框：停靠在输入框上方，不挡整个页面；多个请求可以同时存在
export function UiDialogs() {
  const current = useStore((s) => s.current);
  const reqs = useStore((s) => s.uiReqs);
  const f = current ? current.file.toLowerCase() : "";
  const mine = reqs.filter((r) => r.file === f);
  if (!mine.length) return null;
  return (
    <div className="uidlg-stack">
      {mine.map((r) => (
        <UiCard key={r.id} r={r} />
      ))}
    </div>
  );
}

function methodIcon(method: string) {
  if (method === "select") return <ListChecks size={13} />;
  if (method === "confirm") return <HelpCircle size={13} />;
  if (method === "editor") return <FileEdit size={13} />;
  return <Edit3 size={13} />;
}

function UiCard({ r }: { r: UiReq }) {
  const answer = useStore((s) => s.answerUi);
  const [val, setVal] = useState(r.prefill || "");
  const [min, setMin] = useState(false);
  const title = stripAnsi(r.title || "") || (r.method === "confirm" ? "确认" : r.method === "select" ? "请选择" : "请输入");
  const message = r.message ? stripAnsi(r.message) : "";
  return (
    <div className={"uidlg-card" + (min ? " collapsed" : "")}>
      <div className="uidlg-head">
        <span className="uidlg-icon">{methodIcon(r.method)}</span>
        <span className="uidlg-title">{title}</span>
        <button className="uidlg-min" onClick={() => setMin(!min)}>
          {min ? "展开" : "收起"}
        </button>
      </div>
      {!min && (
        <>
          {message && <div className="uidlg-msg">{message}</div>}
          {r.method === "select" && (
            <div className="uidlg-opts">
              {(r.options || []).map((o, i) => (
                // option 是 pi 格式化好的字符串，必须原样回传
                <button key={i} className="uidlg-opt" onClick={() => answer(r.id, { value: o })}>
                  <span className="uidlg-opt-idx">{i + 1}</span>
                  <span>{stripAnsi(o)}</span>
                </button>
              ))}
            </div>
          )}
          {r.method === "input" && (
            <input
              autoFocus
              className="uidlg-input"
              value={val}
              placeholder={r.placeholder}
              onChange={(e) => setVal(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  answer(r.id, { value: val });
                }
              }}
            />
          )}
          {r.method === "editor" && (
            <textarea autoFocus className="uidlg-input" rows={6} value={val} onChange={(e) => setVal(e.target.value)} />
          )}
          <div className="uidlg-acts">
            {r.method === "confirm" && (
              <>
                <button className="uidlg-btn primary" onClick={() => answer(r.id, { confirmed: true })}>
                  确认
                </button>
                <button className="uidlg-btn" onClick={() => answer(r.id, { confirmed: false })}>
                  否
                </button>
              </>
            )}
            {(r.method === "input" || r.method === "editor") && (
              <button className="uidlg-btn primary" onClick={() => answer(r.id, { value: val })}>
                提交
              </button>
            )}
            <button className="uidlg-btn" onClick={() => answer(r.id, { cancelled: true })}>
              取消
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function toastIcon(kind: string) {
  if (kind === "error") return <AlertCircle size={15} className="toast-icon" />;
  if (kind === "warning") return <AlertTriangle size={15} className="toast-icon" />;
  return <Info size={15} className="toast-icon" />;
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);
  if (!toasts.length) return null;
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={"toast " + t.kind} onClick={() => dismiss(t.id)}>
          {toastIcon(t.kind)}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}
