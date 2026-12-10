import { useEffect } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

// 图片放大预览：挂到 body 上，避免被消息区/输入框祖先的 transform、backdrop-filter、
// z-index 层叠上下文困住（否则遮罩盖不住顶栏，定位也会偏）。
export function ImageLightbox({ src, onClose }: { src: string | null; onClose: () => void }) {
  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = prevOverflow;
    };
  }, [src, onClose]);

  if (!src) return null;
  return createPortal(
    <div className="img-lightbox" onClick={onClose}>
      <button type="button" className="img-lightbox-close" title="关闭 (Esc)" onClick={onClose}>
        <X size={18} />
      </button>
      <img src={src} alt="" onClick={(e) => e.stopPropagation()} />
    </div>,
    document.body,
  );
}
