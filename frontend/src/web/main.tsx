import React from "react";
import { createRoot } from "react-dom/client";
import "./theme.css";


async function start() {
  const preferences: { language?: string } = await fetch("/api/preferences").then(response => response.ok ? response.json() : {}).catch(() => ({}));
  document.documentElement.lang = preferences.language === "en" ? "en" : "zh-CN";
  window.piDeskWindows?.language(document.documentElement.lang);
  const {default: App} = await import("./App");
  createRoot(document.getElementById("app")!).render(<React.StrictMode><App /></React.StrictMode>);
}
void start();
