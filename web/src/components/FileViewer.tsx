import { useEffect, useMemo, useState } from "react";
import { Check, Copy, ExternalLink, FileCode2, FolderOpen, X } from "lucide-react";
import hljs from "highlight.js/lib/common";
import { api, docPreviewUrl } from "../api";
import { useSide } from "../sidestore";
import { useStore } from "../store";
import { RightResizer } from "./Resizers";
import { Markdown } from "./Markdown";

interface Data {
  text?: string;
  diff?: string;
  binary?: boolean;
  truncated?: boolean;
  empty?: boolean;
  size?: number;
  error?: string;
}

type Mode = "file" | "diff" | "md" | "preview";

function extOf(p: string) {
  const name = baseName(p);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : "";
}

const NL = String.fromCharCode(10);
const GUTTER_MAX = 20000;

// 扩展名 → highlight.js 语言 id（common 包里没有的会走纯文本）
const EXT: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  json: "json", jsonc: "json", json5: "json",
  html: "xml", htm: "xml", vue: "xml", svelte: "xml", svg: "xml", xhtml: "xml",
  xml: "xml", plist: "xml", csproj: "xml", props: "xml", targets: "xml",
  css: "css", scss: "scss", sass: "scss", less: "less",
  md: "markdown", markdown: "markdown", mdx: "markdown",
  yml: "yaml", yaml: "yaml",
  sh: "bash", bash: "bash", zsh: "bash", bashrc: "bash", profile: "bash",
  py: "python", pyw: "python",
  java: "java", kt: "kotlin", kts: "kotlin", scala: "scala", groovy: "groovy",
  go: "go", rs: "rust", c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp",
  cs: "csharp", fs: "fsharp", php: "php", rb: "ruby", swift: "swift", m: "objectivec",
  sql: "sql", lua: "lua", r: "r", pl: "perl", pm: "perl", dart: "dart",
  ini: "ini", cfg: "ini", conf: "ini", properties: "ini", editorconfig: "ini", gitconfig: "ini",
  toml: "ini", env: "ini", reg: "ini",
  diff: "diff", patch: "diff",
  makefile: "makefile", mk: "makefile", cmake: "cmake",
};

const PLAIN_NAMES = new Set([
  "dockerfile", "makefile", "jenkinsfile", "vagrantfile", "gemfile", "rakefile",
  ".gitignore", ".gitattributes", ".npmrc", ".editorconfig", ".env",
]);

function baseName(p: string) {
  const parts = p.split(/[\\/]/);
  return (parts[parts.length - 1] || "").toLowerCase();
}

function langFor(p: string): string | null {
  const name = baseName(p);
  if (PLAIN_NAMES.has(name)) return null;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1) : name;
  const lang = EXT[ext];
  return lang && hljs.getLanguage(lang) ? lang : null;
}

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function lineClass(l: string): string {
  if (l.startsWith("+++") || l.startsWith("---")) return "dl meta";
  if (l.startsWith("+")) return "dl add";
  if (l.startsWith("-")) return "dl del";
  if (l.startsWith("@@")) return "dl hunk";
  return "dl";
}

function CodeBody({ text, path }: { text: string; path: string }) {
  const lang = useMemo(() => langFor(path), [path]);
  const html = useMemo(() => {
    if (lang) {
      try {
        return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
      } catch {
        /* 退到纯文本 */
      }
    }
    return escapeHtml(text);
  }, [text, lang]);
  const lines = useMemo(() => {
    let n = 1;
    for (let i = 0; i < text.length && n < GUTTER_MAX; i++) if (text[i] === NL) n++;
    return n;
  }, [text]);

  return (
    <div className="code-wrap">
      <div className="code-gutter" aria-hidden>
        {Array.from({ length: lines }, (_, i) => (
          <span key={i}>{i + 1}</span>
        ))}
      </div>
      <pre className="code-pre">
        <code className={"hljs" + (lang ? " language-" + lang : "")} dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  );
}

// 右侧文件查看器：有 git 变更时默认看差异，否则看内容；markdown 另有渲染视图
export function FileViewer() {
  const v = useSide((s) => s.viewing);
  const view = useSide((s) => s.view);
  const close = useSide((s) => s.closeView);
  const toast = useStore((s) => s.toast);
  const [data, setData] = useState<Data | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!v || v.mode === "preview") {
      setData(null);
      return;
    }
    let alive = true;
    setData(null);
    const q = `?cwd=${encodeURIComponent(v.cwd)}&path=${encodeURIComponent(v.path)}`;
    api<Data>((v.mode === "diff" ? "/diff" : "/file") + q)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setData({ error: (e as Error).message }));
    return () => {
      alive = false;
    };
  }, [v?.cwd, v?.path, v?.mode]);

  if (!v) return null;
  const mode = v.mode as Mode;
  const ext = extOf(v.path);
  const isMd = langFor(v.path) === "markdown";
  const canIframePreview = ext === "pdf" || ext === "html" || ext === "htm" || ext === "svg";
  const copyPayload = mode === "diff" ? data?.diff || "" : data?.text || "";

  const openSystem = (reveal = false) => {
    api("/file/open", { path: v.path, cwd: v.cwd, reveal }).catch((e) => {
      toast((reveal ? "打开所在文件夹失败：" : "系统打开失败：") + (e as Error).message, "error");
    });
  };

  let body;
  if (mode === "preview" && canIframePreview) {
    body = <iframe className="fv-iframe" src={docPreviewUrl(v.path, v.cwd)} title={v.path} />;
  } else if (!data) {
    body = (
      <div className="p-4 flex flex-col gap-2.5">
        <div className="skel h-4 w-3/4" />
        <div className="skel h-4 w-full" />
        <div className="skel h-4 w-5/6" />
        <div className="skel h-4 w-2/3" />
      </div>
    );
  } else if (data.error) body = <div className="fv-note err">{data.error}</div>;
  else if (mode === "diff") {
    body = data.empty ? (
      <div className="fv-note">没有差异</div>
    ) : (
      (data.diff || "").split(NL).map((l, i) => (
        <div key={i} className={lineClass(l)}>
          {l || " "}
        </div>
      ))
    );
  } else if (data.binary) {
    body = (
      <div className="fv-binary-box">
        <div className="fv-note">此文件为二进制文档（.{ext || "bin"}），暂不支持文本预览</div>
        <div className="fv-binary-acts">
          <button type="button" className="fv-act-btn primary" onClick={() => openSystem(false)}>
            <ExternalLink size={13} />
            <span>用系统默认应用打开</span>
          </button>
          <button type="button" className="fv-act-btn" onClick={() => openSystem(true)}>
            <FolderOpen size={13} />
            <span>在文件夹中显示</span>
          </button>
        </div>
      </div>
    );
  } else
    body = (
      <>
        {data.truncated && <div className="fv-note">文件较大，只显示前 512 KB</div>}
        {mode === "md" ? (
          <div className="fv-md-pad">
            <Markdown text={data.text || ""} cwd={v.cwd} />
          </div>
        ) : (
          <CodeBody text={data.text || ""} path={v.path} />
        )}
      </>
    );

  return (
    <aside className="file-viewer">
      <RightResizer varName="--fv-w" storageKey="pd-fv-w" initial={480} min={280} max={1000} />
      <div className="fv-head">
        <FileCode2 size={14} className="shrink-0 text-blue-400/85" />
        <span className="fv-path" title={v.path}>
          {v.path}
        </span>
        <div className="fv-tabs">
          {canIframePreview && (
            <button className={"fv-tab" + (mode === "preview" ? " on" : "")} onClick={() => view({ ...v, mode: "preview" })}>
              预览
            </button>
          )}
          {isMd && (
            <button className={"fv-tab" + (mode === "md" ? " on" : "")} onClick={() => view({ ...v, mode: "md" })}>
              渲染
            </button>
          )}
          <button className={"fv-tab" + (mode === "file" ? " on" : "")} onClick={() => view({ ...v, mode: "file" })}>
            内容
          </button>
          <button className={"fv-tab" + (mode === "diff" ? " on" : "")} onClick={() => view({ ...v, mode: "diff" })}>
            差异
          </button>
        </div>
        <button className="icon-btn" title="用系统默认应用打开" onClick={() => openSystem(false)}>
          <ExternalLink size={13} />
        </button>
        <button className="icon-btn" title="在文件夹中显示" onClick={() => openSystem(true)}>
          <FolderOpen size={13} />
        </button>
        {copyPayload && (
          <button
            className={"icon-btn" + (copied ? " text-emerald-400" : "")}
            title={copied ? "已复制" : "复制内容"}
            onClick={() => {
              navigator.clipboard
                ?.writeText(copyPayload)
                .then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1400);
                })
                .catch(() => {});
            }}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>
        )}
        <button className="icon-btn" title="关闭" onClick={close}>
          <X size={14} />
        </button>
      </div>
      <div className={"fv-body" + (mode === "preview" ? " preview" : "")}>{body}</div>
    </aside>
  );
}
