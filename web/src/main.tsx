import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "highlight.js/styles/github-dark.css";
import "./index.css";
import App from "./App";
import { applySettings, useSettings } from "./settings";

// 首屏渲染前同步应用已保存的主题、背景与字体变量，避免闪烁
applySettings(useSettings.getState().settings);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
