import { useEffect, useRef, useState, type ReactNode } from "react";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { EventBus, LinkTarget, PDFFindController, PDFLinkService, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import "pdfjs-dist/web/pdf_viewer.css";
import { ChevronDown, Download, Plus } from "./icons";
import { t } from "./i18n";
import { previewBytes } from "./store";
import css from "./App.module.css";

GlobalWorkerOptions.workerSrc=workerUrl;

export default function PdfPreview({base64,name,children,onViewer}:{base64:string;name:string;children:ReactNode;onViewer:(viewer?:PDFViewer)=>void}) {
  const container=useRef<HTMLDivElement>(null);
  const [viewer,setViewer]=useState<PDFViewer>(),[page,setPage]=useState(1),[zoom,setZoom]=useState(100);
  const [url,setUrl]=useState(""),[failed,setFailed]=useState(false);
  useEffect(()=>{
    if(failed)return;
    const data=previewBytes(base64);
    const url=URL.createObjectURL(new Blob([data],{type:"application/pdf"}));
    setUrl(url);
    const controller=new AbortController(),eventBus=new EventBus();
    const linkService=new PDFLinkService({eventBus,externalLinkTarget:LinkTarget.BLANK});
    const findController=new PDFFindController({eventBus,linkService});
    const options={container:container.current!,eventBus,linkService,findController,abortSignal:controller.signal};
    const pdf=new PDFViewer(options);
    linkService.setViewer(pdf);
    onViewer(pdf);
    const resize=new ResizeObserver(()=>{if(pdf.currentScaleValue==="page-width")pdf.currentScaleValue="page-width";});
    eventBus.on("pagesinit",()=>{
      pdf.currentScaleValue="page-width";
      resize.observe(options.container);
      setViewer(pdf);
    });
    eventBus.on("pagechanging",()=>setPage(pdf.currentPageNumber));
    eventBus.on("scalechanging",()=>setZoom(Math.round(pdf.currentScale*100)));
    const task=getDocument({data,cMapUrl:"/pdfjs/cmaps/",standardFontDataUrl:"/pdfjs/standard_fonts/",wasmUrl:"/pdfjs/wasm/",useWasm:false});
    task.promise.then(doc=>{
      if(controller.signal.aborted)return;
      linkService.setDocument(doc);
      pdf.setDocument(doc);
      return pdf.pagesPromise;
    }).catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>{
      onViewer();
      controller.abort();
      resize.disconnect();
      pdf.setDocument(null);
      void task.destroy();
      URL.revokeObjectURL(url);
    };
  },[base64,failed,onViewer]);
  useEffect(()=>{
    const current=viewer?.getPageView(page-1)?.div;
    current?.setAttribute("aria-current","page");
    return ()=>current?.removeAttribute("aria-current");
  },[viewer,page]);
  if(failed)return children;
  return <div className={css["pdf-reader"]}>
    <div className={css["pdf-toolbar"]} role="toolbar" aria-label={t("PDF 文件预览")}>
      {viewer&&<>
        <button aria-label={t("上一页")} title={t("上一页")} disabled={page===1} onClick={()=>viewer.previousPage()}><ChevronDown size={19} style={{transform:"rotate(180deg)"}}/></button>
        <input key={page} aria-label={t("页码")} inputMode="numeric" defaultValue={page} onFocus={e=>e.target.select()}
          onKeyDown={e=>{if(e.key==="Escape")e.currentTarget.value=String(page);if(e.key==="Enter"||e.key==="Escape")e.currentTarget.blur();}}
          onBlur={e=>{const n=Number(e.target.value);if(Number.isInteger(n)&&n>=1&&n<=viewer.pagesCount)viewer.currentPageNumber=n;e.target.value=String(viewer.currentPageNumber);}}/>
        <span>/ {viewer.pagesCount}</span>
        <button aria-label={t("下一页")} title={t("下一页")} disabled={page===viewer.pagesCount} onClick={()=>viewer.nextPage()}><ChevronDown size={19}/></button>
        <button aria-label={t("缩小")} title={t("缩小")} onClick={()=>viewer.decreaseScale()}>−</button>
        <button data-zoom title={t("适应宽度")} onClick={()=>viewer.currentScaleValue="page-width"}>{zoom}%</button>
        <button aria-label={t("放大")} title={t("放大")} onClick={()=>viewer.increaseScale()}><Plus size={14}/></button>
      </>}
      <a href={url} download={name} aria-label={t("下载文件")} title={t("下载文件")}><Download/></a>
    </div>
    <div ref={container} className={css["pdf-pages"]} tabIndex={0}><div className="pdfViewer"/></div>
  </div>;
}
