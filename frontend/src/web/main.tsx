import React from "react";
import { createRoot } from "react-dom/client";
import "./theme.css";


async function start() {
  const secret=new URLSearchParams(location.hash.slice(1)).get("secret");
  if(secret)history.replaceState(null,"",location.pathname+location.search);
  const response=secret?null:await fetch("./api/preferences").catch(()=>null);
  if(secret||response?.status===401){
    const {Login}=await import("./App");
    createRoot(document.getElementById("app")!).render(<Login secret={secret}/>);
    return;
  }
  const preferences=response?.ok?await response.json():{};
  document.documentElement.lang = preferences.language === "en" ? "en" : "zh-CN";
  window.piDeskWindows?.language(document.documentElement.lang);
  const {default: App} = await import("./App");
  createRoot(document.getElementById("app")!).render(<React.StrictMode><App /></React.StrictMode>);
}
void start();
