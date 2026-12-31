import { useLayoutEffect, useRef, useState } from "react";
import { DocViewer, type Block } from "@p10node/office-engine";
import { zhCn } from "@p10node/office-engine/locales/zh-cn";
import workerUrl from "@p10node/office-engine/worker?url";
import { t } from "./i18n";
import { PageControls } from "./ui";
import css from "./App.module.css";

const worker = () => new Worker(workerUrl, {type:"module"});

export type WordViewer={container:HTMLDivElement;getAllText:()=>Promise<string|null>};
function wordText(blocks:Block[]):string {
  return blocks.map(b=>{
    if(b.t==="tbl")return b.rows.map(row=>row.cells.map(cell=>wordText(cell.blocks)).join("\t")).join("\n");
    if(b.t!=="p")return "";
    return (b.marker?b.marker.text+(b.marker.tab?"\t":" "):"")+b.runs.map(r=>{
      if(r.tc?.k==="del")return "";
      if(r.t==="text"||r.t==="ref")return r.s.vanish?"":r.text;
      return r.t==="box"?wordText(r.blocks):"";
    }).join("");
  }).join("\n");
}

export default function OfficePreview({name,url,pageRef,onViewer,onPage}:{name:string;url:string;pageRef:{current:number};onViewer:(viewer?:WordViewer)=>void;onPage?:(page:number)=>void}) {
  const [failed,setFailed]=useState(false);
  const [deck,setDeck]=useState<{count:number;w:number;h:number}>(),[page,setPage]=useState(pageRef.current);
  const [loaded,setLoaded]=useState(false);
  const root=useRef<HTMLDivElement>(null),go=useRef<(n:number)=>void>(()=>{});
  useLayoutEffect(()=>()=>onViewer(),[onViewer]);
  useLayoutEffect(()=>{
    const scroll=root.current?.querySelector<HTMLElement>(".de-scroll"),slides=scroll?.firstElementChild as HTMLElement|null;
    if(!loaded||!scroll)return;
    const setCurrent=(value:number)=>{
      const next=Math.max(1,Math.round(value));
      if(pageRef.current===next)return;
      pageRef.current=next;setPage(next);onPage?.(next);
    };
    if(!deck?.count){
      let restored=false,pitch=0,count=1;
      const update=()=>{
        const host=scroll.querySelector<HTMLElement>(".de-pages"),first=host?.querySelector<HTMLElement>(".de-page");
        if(!host||!first)return;
        const second=host.querySelector<HTMLElement>('.de-page[data-page="2"]'),firstBox=first.getBoundingClientRect();
        const secondBox=second?.getBoundingClientRect();
        pitch=secondBox&&secondBox.top>firstBox.top?secondBox.top-firstBox.top:firstBox.height;
        if(!pitch)return;
        const total=Math.max(host.scrollHeight,host.getBoundingClientRect().height),known=[...host.querySelectorAll<HTMLElement>(".de-page")].map(node=>Number(node.dataset.page)).filter(Number.isFinite);
        count=Math.max(...known,Math.round(total/pitch),1);
        if(!restored){
          // DOCX lays out pages in batches. Don't overwrite the saved page with a partial scroll range.
          if(count<pageRef.current&&!scroll.scrollTop)return;
          restored=true;
          scroll.scrollTop=Math.min(Math.max(0,(pageRef.current-1)*pitch),Math.max(0,scroll.scrollHeight-scroll.clientHeight));
        }
        setCurrent(1+Math.min(count-1,Math.max(0,Math.round(scroll.scrollTop/pitch))));
      };
      const resize=new ResizeObserver(update);resize.observe(scroll);
      const host=scroll.querySelector<HTMLElement>(".de-pages");if(host)resize.observe(host);
      scroll.addEventListener("scroll",update,{passive:true});update();
      return()=>{resize.disconnect();scroll.removeEventListener("scroll",update);};
    }
    if(!slides)return;
    // Align to the top even when several slides fit. Subscribing to the engine's outline scans every slide.
    const {count,w,h}=deck;
    scroll.style.setProperty("--inset",18-9*w/h+"px");
    let pitch=0,layoutHeight="";
    const update=()=>{
      // Zoom can clamp scrollTop before the new slide positions are measured.
      if(!pitch||slides.style.height!==layoutHeight)return;
      setCurrent(Math.min(count,Math.max(1,1+Math.round(scroll.scrollTop/pitch))));
    };
    go.current=n=>{setCurrent(n);scroll.scrollTop=(n-1)*pitch;};
    const resize=new ResizeObserver(()=>{
      // The engine uses a 24px inset and gap. Expand each fitted slide by 9px above and below
      // without changing its centre or the positions used by the virtual scroller.
      layoutHeight=slides.style.height;
      pitch=(parseFloat(layoutHeight)-24)/count;
      const height=pitch-24,fit=Math.abs(height*w/h+48-scroll.clientWidth)<1;
      const inset=fit?9:18;
      slides.style.setProperty("--slide-scale",String(fit?1+18/height:1));
      slides.style.marginTop=-inset+"px";
      slides.style.marginBottom=Math.max(-inset,scroll.clientHeight-pitch-24+inset)+"px";
      go.current(Math.min(pageRef.current,count));
    });
    resize.observe(scroll);
    resize.observe(slides);
    scroll.addEventListener("scroll",update);
    return ()=>{resize.disconnect();scroll.removeEventListener("scroll",update);};
  },[deck,failed,pageRef,loaded]);
  if(failed)return <p className={css["file-error"]} role="alert">{t("无法读取此 Office 文件，请检查文件是否损坏或已加密。")}</p>;
  return <div ref={root} className={deck?css["ppt-reader"]:undefined} style={{height:"100%"}}>
    {deck&&<div className={css["pdf-toolbar"]} role="toolbar" aria-label={name}><PageControls page={page} count={deck.count} go={n=>go.current(n)}/></div>}
    <DocViewer src={url} name={name.replace(/\.docs$/i,".docx")} worker={worker} toolbar={false} style={{height:"100%"}} strings={document.documentElement.lang==="en"?undefined:zhCn}
    theme={document.documentElement.classList.contains("dark")?"dark":"light"}
    allowEdit={false} allowSave={false} allowDownload={false} fileMenu={false} allowOpen={false} thumbnails={false} comments={false} captureSelectAll={false}
    onLoad={client=>{
      setDeck(client.info.pptx);
      setLoaded(true);
      if(client.kind!=="docx")return;
      // Keep references to the viewer's parsed blocks, including pages outside the DOM.
      const blocks:Block[]=[];
      client.on("docx:blocks",chunk=>{for(const block of chunk)blocks.push(block);});
      const done=new Promise<string|undefined>(resolve=>client.on("docx:done",({error})=>resolve(error)));
      onViewer({container:root.current!.querySelector<HTMLDivElement>(".de-scroll")!,getAllText:async()=>{
        const error=await done;
        if(error)throw new Error(error);
        return wordText(blocks);
      }});
    }} onError={()=>setFailed(true)}/>
  </div>;
}
