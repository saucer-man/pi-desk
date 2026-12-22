import { useMemo, useState } from "react";
import { DocViewer } from "@p10node/office-engine";
import { zhCn } from "@p10node/office-engine/locales/zh-cn";
import workerUrl from "@p10node/office-engine/worker?url";
import { t } from "./i18n";
import { previewBytes } from "./store";
import css from "./App.module.css";

const worker = () => new Worker(workerUrl, {type:"module"});

export default function OfficePreview({name,base64}:{name:string;base64:string}) {
  const [failed,setFailed]=useState(false);
  const file=useMemo(()=>new File([previewBytes(base64)],name.replace(/\.docs$/i,".docx")),[name,base64]);
  if(failed)return <p className={css["file-error"]} role="alert">{t("无法读取此 Office 文件，请检查文件是否损坏或已加密。")}</p>;
  return <DocViewer src={file} worker={worker} style={{height:"100%"}} strings={document.documentElement.lang==="en"?undefined:zhCn}
    theme={document.documentElement.classList.contains("dark")?"dark":"light"}
    allowEdit={false} allowSave={false} allowDownload={false} fileMenu={false} allowOpen={false} thumbnails={false} comments={false} captureSelectAll={false}
    onError={()=>setFailed(true)}/>;
}
