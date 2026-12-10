import { memo, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { api, mediaUrl } from "../api";
import { extractLocalImagePaths, isImagePath, parseLocalLinkPath, renderMarkdown } from "../lib/markdown";
import { useSide } from "../sidestore";
import { useStore } from "../store";

function onCopy(e: MouseEvent<HTMLDivElement>) {
  const btn = (e.target as HTMLElement).closest(".code-copy") as HTMLButtonElement | null;
  if (!btn) return;
  const code = btn.closest(".code")?.querySelector("code")?.textContent || "";
  navigator.clipboard
    ?.writeText(code)
    .then(() => {
      btn.textContent = "✓ 已复制";
      btn.classList.add("copied");
      setTimeout(() => {
        btn.textContent = "复制";
        btn.classList.remove("copied");
      }, 1400);
    })
    .catch(() => {});
}

// 流式时（借鉴 fake-bits 的 AiStreamingText）：只给新增的文字包一层淡入，末尾跟一个闪烁光标
function decorateStream(el: HTMLElement, from: number): number {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  let pos = 0;
  for (const t of nodes) {
    const len = t.data.length;
    const end = pos + len;
    if (end > from && !t.parentElement?.closest("pre")) {
      const fresh = from > pos ? t.splitText(from - pos) : t;
      if (fresh.data.trim() && fresh.parentNode) {
        const sp = document.createElement("span");
        sp.className = "s-fade";
        fresh.parentNode.insertBefore(sp, fresh);
        sp.appendChild(fresh);
      }
    }
    pos = end;
  }
  let tail: Element | null = el.lastElementChild;
  while (tail && (tail.tagName === "UL" || tail.tagName === "OL" || tail.tagName === "BLOCKQUOTE")) tail = tail.lastElementChild;
  const cur = document.createElement("span");
  cur.className = "s-cursor";
  (tail && /^(P|LI|H[1-6])$/.test(tail.tagName) ? tail : el).appendChild(cur);
  return pos;
}

export const Markdown = memo(function Markdown({
  text,
  cwd,
  streaming,
  onZoomImg,
}: {
  text: string;
  cwd?: string;
  streaming?: boolean;
  onZoomImg?: (src: string) => void;
}) {
  const html = useMemo(() => renderMarkdown(text, cwd), [text, cwd]);
  const autoImgs = useMemo(() => (streaming ? [] : extractLocalImagePaths(text)), [text, streaming]);
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const ref = useRef<HTMLDivElement>(null);
  const seen = useRef(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.querySelectorAll(".s-cursor").forEach((n) => n.remove());
    if (!streaming) {
      seen.current = 0;
      return;
    }
    seen.current = decorateStream(el, seen.current);
  }, [html, streaming]);

  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    const img = (e.target as HTMLElement).closest("img.md-img") as HTMLImageElement | null;
    if (img && img.src && onZoomImg) {
      onZoomImg(img.src);
      return;
    }
    const anchor = (e.target as HTMLElement).closest("a") as HTMLAnchorElement | null;
    if (anchor) {
      const rawHref = (anchor.getAttribute("href") || "").trim();
      if (!rawHref || rawHref === "#") {
        e.preventDefault();
        return;
      }
      if (anchor.href && /\/api\/media\?/.test(anchor.href) && onZoomImg) {
        e.preventDefault();
        onZoomImg(anchor.href);
        return;
      }
      const localPath = parseLocalLinkPath(rawHref, cwd);
      if (localPath) {
        e.preventDefault();
        if (isImagePath(localPath) && onZoomImg) {
          onZoomImg(mediaUrl(localPath, cwd));
          return;
        }
        const base = localPath.split(/[\\/]/).pop() || "";
        const dot = base.lastIndexOf(".");
        const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
        const isDirLike = /[\\/]$/.test(localPath);
        if (isDirLike || /^(docx?|xlsx?|pptx?)$/i.test(ext)) {
          api("/file/open", { path: localPath, cwd: cwd || "", reveal: false }).catch((err) => {
            useStore.getState().toast("打开文件失败：" + (err as Error).message, "error");
          });
          return;
        }
        if (/^(md|markdown|mdx)$/i.test(ext)) {
          useSide.getState().view({ cwd: cwd || "", path: localPath, mode: "md" });
          return;
        }
        if (/^(pdf|html?)$/i.test(ext)) {
          useSide.getState().view({ cwd: cwd || "", path: localPath, mode: "preview" });
          return;
        }
        useSide.getState().view({ cwd: cwd || "", path: localPath, mode: "file" });
        return;
      }
      return;
    }
    onCopy(e);
  };

  const visibleAutoImgs = autoImgs.filter((p) => !failed[p]);

  return (
    <>
      <div
        ref={ref}
        className={"md" + (streaming ? " streaming" : "")}
        onClick={handleClick}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {visibleAutoImgs.length > 0 && (
        <div className="md-auto-imgs">
          {visibleAutoImgs.map((p) => {
            const src = mediaUrl(p);
            const name = p.split("/").pop() || p;
            return (
              <figure key={p} className="md-auto-img-card">
                <img
                  src={src}
                  alt={name}
                  title={p}
                  loading="lazy"
                  onClick={() => onZoomImg?.(src)}
                  onError={() => setFailed((prev) => ({ ...prev, [p]: true }))}
                />
                <figcaption title={p}>{name}</figcaption>
              </figure>
            );
          })}
        </div>
      )}
    </>
  );
});
