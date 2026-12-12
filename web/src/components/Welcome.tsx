import { BookOpen, GitPullRequest, ListChecks } from "lucide-react";

export function FriesMark() {
  return (
    <svg className="fries-mark" viewBox="0 0 100 108" aria-hidden="true">
      <defs>
        <linearGradient id="potato">
          <stop stopColor="#f6a51a" />
          <stop offset=".22" stopColor="#ffda5e" />
          <stop offset=".72" stopColor="#ffca40" />
          <stop offset="1" stopColor="#ed8613" />
        </linearGradient>
        <linearGradient id="carton" x2="0.2" y2="1">
          <stop stopColor="#ff7350" />
          <stop offset=".52" stopColor="#ff4435" />
          <stop offset="1" stopColor="#d82427" />
        </linearGradient>
      </defs>
      <g className="fries-box">
        <rect x="10" y="35" width="80" height="34" rx="12" fill="#b3251a" />
        <g fill="url(#potato)" stroke="#ed9d15" strokeWidth=".5">
          <rect x="17" y="17" width="13" height="50" rx="4" transform="rotate(-12 24 42)" />
          <rect x="31" y="6" width="13" height="60" rx="4" transform="rotate(-5 37 38)" />
          <rect x="48" y="13" width="13" height="50" rx="4" />
          <rect x="65" y="8" width="13" height="58" rx="4" transform="rotate(10 71 38)" />
          <rect x="27" y="27" width="13" height="42" rx="4" transform="rotate(-12 33 48)" />
          <rect x="43" y="21" width="13" height="46" rx="4" transform="rotate(6 49 44)" />
          <rect x="60" y="29" width="13" height="38" rx="4" transform="rotate(9 66 48)" />
          <rect x="75" y="24" width="12" height="40" rx="4" transform="rotate(15 81 44)" />
        </g>
        <path d="M9 43Q8 35 16 38C36 48 64 48 84 38Q92 35 91 43L83 91Q81 101 71 101H29Q19 101 17 91Z" fill="url(#carton)" />
        <path d="M14 39Q50 55 86 39" fill="none" stroke="#ff9981" strokeWidth="2" />
        <path d="m33 61 12 11-12 11m20 0h14" stroke="white" strokeLinecap="round" strokeLinejoin="round" strokeWidth="6" fill="none" />
      </g>
    </svg>
  );
}

const suggestions = [
  { icon: BookOpen, label: "了解项目", prompt: "梳理项目结构，介绍主要模块、入口文件和本地启动方式。" },
  { icon: GitPullRequest, label: "审查改动", prompt: "审查当前未提交的改动，按严重程度列出潜在问题和对应的文件位置。" },
  { icon: ListChecks, label: "规划测试", prompt: "分析现有测试覆盖情况，列出最值得补充的测试用例和优先级。" },
];

export function DraftSuggestions({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div className="hero-actions">
      {suggestions.map(({ icon: Icon, label, prompt }) => (
        <button key={label} type="button" title={prompt} onClick={() => onPick(prompt)}>
          <Icon size={15} />{label}
        </button>
      ))}
    </div>
  );
}
