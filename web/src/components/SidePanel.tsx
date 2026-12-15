import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, CornerDownRight, ImagePlus, Loader2, MessagesSquare, Plus, Square, Trash2, X } from "lucide-react";
import { insertTextAtSelection, inspectClipboardPaste } from "../lib/clipboard";
import { collectImageFiles, MAX_ATTACH_IMAGES, type ImageAttachment } from "../lib/images";
import { useStore } from "../store";
import { useSide } from "../sidestore";
import { MessageList } from "./Messages";
import { RightResizer } from "./Resizers";

const lc = (s: string) => String(s || "").toLowerCase();

function ago(ms?: number): string {
  if (!ms) return "";
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return "刚刚";
  if (s < 3600) return Math.floor(s / 60) + "分";
  if (s < 86400) return Math.floor(s / 3600) + "小时";
  return Math.floor(s / 86400) + "天";
}

// 侧聊：独立的新会话，只带主对话最近的背景，问的东西不会进入主对话
export function SidePanel() {
  const cur = useStore((s) => s.current);
  const open = useSide((s) => s.open);
  const setOpen = useSide((s) => s.setOpen);
  const attach = useSide((s) => s.attach);
  const chats = useSide((s) => s.chats);
  const file = useSide((s) => s.file);
  const messages = useSide((s) => s.messages);
  const running = useSide((s) => s.running);
  const pending = useSide((s) => s.pending);
  const liveTools = useSide((s) => s.liveTools);
  const loading = useSide((s) => s.loading);
  const openChat = useSide((s) => s.openChat);
  const removeChat = useSide((s) => s.removeChat);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open && cur) attach(cur);
  }, [open, cur, attach]);

  useLayoutEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, pending, liveTools, file]);

  if (!open || !cur) return null;
  return (
    <aside className="side-panel">
      <RightResizer varName="--sc-w" storageKey="pd-sc-w" initial={420} min={300} max={900} />
      <div className="side-top">
        <MessagesSquare size={14} className="text-blue-400" />
        <span>并行侧聊</span>
        {running && (
          <span className="eq-bars text-emerald-400 ml-1" aria-hidden>
            <i />
            <i />
            <i />
          </span>
        )}
        <div className="flex-1" />
        <button className="icon-btn" title="新侧聊" onClick={() => openChat(null)}>
          <Plus size={14} />
        </button>
        <button className="icon-btn" title="关闭" onClick={() => setOpen(false)}>
          <X size={14} />
        </button>
      </div>
      <div className="side-ctx" title={cur.title || "(无标题)"}>
        <CornerDownRight size={11} className="shrink-0 text-blue-400/80" />
        <span className="truncate">上下文来自 · {cur.title || "(无标题)"}</span>
      </div>
      {chats.length > 0 && (
        <div className="side-chats">
          {chats.map((c) => (
            <div
              key={c.file}
              className={"side-chat" + (lc(c.file) === lc(file || "") ? " on" : "")}
              onClick={() => openChat(c.file)}
            >
              <span className="t">{c.title || "Side chat"}</span>
              <span className="ago">{ago(c.lastAt)}</span>
              <button
                className="del"
                title="删除这个侧聊"
                onClick={(e) => {
                  e.stopPropagation();
                  if (window.confirm("删除这个侧聊记录？会话文件会保留在磁盘上。")) removeChat(c.file);
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div ref={box} className="side-msgs">
        {loading ? (
          <div className="side-empty">
            <Loader2 size={18} className="spin text-blue-400" />
            <span>正在加载侧聊…</span>
          </div>
        ) : !messages.length && !pending ? (
          <div className="side-empty">
            <div className="side-empty-icon">
              <MessagesSquare size={18} />
            </div>
            <div>
              {file
                ? "这个侧聊还没有消息。"
                : "在这里问的问题不会进入主对话。第一条消息会自动带上主对话最近 12 条作为背景。"}
            </div>
          </div>
        ) : (
          <MessageList messages={messages} live={running} liveTools={liveTools} pending={pending} />
        )}
      </div>
      <SideComposer />
    </aside>
  );
}

function SideComposer() {
  const running = useSide((s) => s.running);
  const send = useSide((s) => s.send);
  const abort = useSide((s) => s.abort);
  const toast = useStore((s) => s.toast);
  const [text, setText] = useState("");
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const addImages = async (files: FileList | File[]) => {
    if (!files.length) return;
    const { items, skipped, errors } = await collectImageFiles(files, images.length);
    if (items.length) setImages((prev) => [...prev, ...items].slice(0, MAX_ATTACH_IMAGES));
    if (skipped > 0) toast(`最多同时附带 ${MAX_ATTACH_IMAGES} 张图片`, "warning");
    if (errors.length) toast(errors[0], "error");
  };

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    if (!text) {
      el.style.height = "";
      return;
    }
    el.style.height = "auto";
    el.style.height = Math.min(160, el.scrollHeight) + "px";
  }, [text]);

  const submit = () => {
    const t = text.trim();
    if (!t && images.length === 0) return;
    const imgs = images;
    setText("");
    setImages([]);
    send(t, imgs);
  };

  const ready = !!text.trim() || images.length > 0;
  return (
    <div className="side-composer">
      <div
        className={"composer" + (running ? " running" : "") + (dragOver ? " drag-over" : "")}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types || []).includes("Files")) {
            e.preventDefault();
            if (!dragOver) setDragOver(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
        }}
        onDrop={(e) => {
          setDragOver(false);
          const files = e.dataTransfer?.files;
          if (files && files.length) {
            e.preventDefault();
            void addImages(files);
          }
        }}
      >
        {images.length > 0 && (
          <div className="composer-imgs">
            {images.map((img) => (
              <div key={img.id} className="composer-img-chip">
                <img src={img.previewUrl} alt={img.name} title={img.name} />
                <button
                  type="button"
                  className="composer-img-rm"
                  title="移除图片"
                  onClick={() => setImages((prev) => prev.filter((x) => x.id !== img.id))}
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="composer-row">
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.length) void addImages(e.target.files);
              e.target.value = "";
            }}
          />
          <textarea
            ref={ta}
            rows={1}
            value={text}
            placeholder={running ? "引导侧聊…" : "在侧聊里提问，或粘贴文件地址/图片…"}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              const plan = inspectClipboardPaste(e.clipboardData);
              if (plan.preventDefault) e.preventDefault();
              if (plan.images.length) void addImages(plan.images);
              if (plan.resolveFilePaths) {
                const el = e.currentTarget;
                const start = el.selectionStart ?? text.length;
                const end = el.selectionEnd ?? start;
                void plan.resolveFilePaths().then((paths) => {
                  if (!paths.length) return;
                  const inserted = paths.join("\n");
                  let nextCaret = start + inserted.length;
                  setText((prev) => {
                    const res = insertTextAtSelection(prev, start, end, inserted);
                    nextCaret = res.caret;
                    return res.next;
                  });
                  requestAnimationFrame(() => {
                    const node = ta.current;
                    if (!node) return;
                    node.focus();
                    node.setSelectionRange(nextCaret, nextCaret);
                  });
                });
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="composer-acts">
            <button
              type="button"
              className="btn-attach"
              title="添加图片"
              disabled={images.length >= MAX_ATTACH_IMAGES}
              onClick={() => fileInput.current?.click()}
            >
              <ImagePlus size={14} />
            </button>
            {running && (
              <button className="btn-stop" title="停止" onClick={() => abort()}>
                <Square size={12} fill="currentColor" />
              </button>
            )}
            <button
              className={"btn-send" + (ready ? " ready" : "") + (running ? " steer" : "")}
              title={running ? "引导侧聊" : "发送"}
              disabled={!ready}
              onClick={submit}
            >
              {running ? <CornerDownRight size={14} /> : <ArrowUp size={15} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
