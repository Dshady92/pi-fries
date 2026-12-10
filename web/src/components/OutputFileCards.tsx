import { ExternalLink, FileCode2, FileSpreadsheet, FileText, FolderOpen, Globe, Presentation } from "lucide-react";
import { api } from "../api";
import { useSide } from "../sidestore";
import { useStore } from "../store";
import type { OutputFile, OutputFileKind } from "../lib/outputs";

function kindIcon(kind: OutputFileKind) {
  switch (kind) {
    case "markdown":
    case "pdf":
    case "word":
    case "text":
      return <FileText size={15} />;
    case "sheet":
      return <FileSpreadsheet size={15} />;
    case "slide":
      return <Presentation size={15} />;
    case "html":
      return <Globe size={15} />;
    default:
      return <FileCode2 size={15} />;
  }
}

export function OutputFileCards({ files, cwd }: { files: OutputFile[]; cwd?: string }) {
  const view = useSide((s) => s.view);
  const toast = useStore((s) => s.toast);

  if (!files.length) return null;

  const openSystem = (f: OutputFile, reveal = false) => {
    api("/file/open", { path: f.path, cwd: cwd || "", reveal }).catch((e) => {
      toast((reveal ? "打开文件夹失败：" : "系统打开失败：") + (e as Error).message, "error");
    });
  };

  const handlePrimaryClick = (f: OutputFile) => {
    if (f.kind === "markdown") {
      view({ cwd: cwd || "", path: f.path, mode: "md" });
      return;
    }
    if (f.kind === "pdf" || f.kind === "html") {
      view({ cwd: cwd || "", path: f.path, mode: "preview" });
      return;
    }
    if (f.kind === "word" || f.kind === "slide" || (f.kind === "sheet" && (f.ext === "xlsx" || f.ext === "xls"))) {
      openSystem(f, false);
      return;
    }
    view({ cwd: cwd || "", path: f.path, mode: "file" });
  };

  return (
    <div className="out-cards">
      {files.map((f) => {
        const isNativeExternal =
          f.kind === "word" || f.kind === "slide" || (f.kind === "sheet" && (f.ext === "xlsx" || f.ext === "xls"));
        const primaryHint =
          f.kind === "markdown"
            ? "在右侧渲染预览"
            : f.kind === "pdf" || f.kind === "html"
              ? "在右侧内联预览"
              : isNativeExternal
                ? "用系统默认应用打开"
                : "在右侧查看内容";
        return (
          <div key={f.displayPath} className={"out-card k-" + f.kind}>
            <button
              type="button"
              className="out-card-main"
              title={`${f.displayPath} · ${primaryHint}`}
              onClick={() => handlePrimaryClick(f)}
            >
              <span className={"out-card-ico k-" + f.kind}>{kindIcon(f.kind)}</span>
              <span className="out-card-info">
                <span className="out-card-top">
                  <span className="out-card-name">{f.name}</span>
                  <span className={"out-card-badge k-" + f.kind}>{f.badge}</span>
                </span>
                {f.displayPath !== f.name && <span className="out-card-sub">{f.displayPath}</span>}
              </span>
            </button>
            <div className="out-card-acts">
              <button
                type="button"
                className="out-card-btn"
                title="用系统默认应用打开"
                onClick={() => openSystem(f, false)}
              >
                <ExternalLink size={12} />
              </button>
              <button
                type="button"
                className="out-card-btn"
                title="在文件夹中显示"
                onClick={() => openSystem(f, true)}
              >
                <FolderOpen size={12} />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
