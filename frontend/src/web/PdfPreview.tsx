import { useEffect, useRef, useState, type ReactNode } from "react";
import { getDocument, GlobalWorkerOptions, PDFDataRangeTransport } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { EventBus, LinkTarget, PDFFindController, PDFLinkService, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import "pdfjs-dist/web/pdf_viewer.css";
import { PageControls } from "./ui";
import { Download, Plus } from "./icons";
import { t } from "./i18n";
import css from "./App.module.css";

GlobalWorkerOptions.workerSrc=workerUrl;

export default function PdfPreview({url,size,name,pageRef,children,onViewer}:{url:string;size:number;name:string;pageRef:{current:number};children:ReactNode;onViewer:(viewer?:PDFViewer)=>void}) {
  const container=useRef<HTMLDivElement>(null);
  const [viewer,setViewer]=useState<PDFViewer>(),[page,setPage]=useState(1),[zoom,setZoom]=useState(100);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    if(failed)return;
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
      pageRef.current=Math.min(pageRef.current,pdf.pagesCount);
      pdf.currentPageNumber=pageRef.current;
      resize.observe(options.container);
      setViewer(pdf);
    });
    eventBus.on("pagechanging",()=>{pageRef.current=pdf.currentPageNumber;setPage(pageRef.current);});
    eventBus.on("scalechanging",()=>setZoom(Math.round(pdf.currentScale*100)));
    // The preview already knows the length. Skip PDF.js's initial full GET, including over SSH.
    const range=new PDFDataRangeTransport(size,null);
    const fail=()=>{if(!controller.signal.aborted)setFailed(true);};
    range.requestDataRange=async(begin,end)=>{
      try{
        const response=await fetch(url,{headers:{Range:`bytes=${begin}-${end-1}`},signal:controller.signal});
        if(response.status!==206||response.headers.get("Content-Range")!==`bytes ${begin}-${end-1}/${size}`){
          await response.body?.cancel();
          return fail();
        }
        range.onDataRange(begin,new Uint8Array(await response.arrayBuffer()));
      }catch{fail();}
    };
    const task=getDocument({range,disableStream:true,disableAutoFetch:true,cMapUrl:"./pdfjs/cmaps/",standardFontDataUrl:"./pdfjs/standard_fonts/",wasmUrl:"./pdfjs/wasm/",useWasm:false});
    task.promise.then(doc=>{
      if(controller.signal.aborted)return;
      linkService.setDocument(doc);
      pdf.setDocument(doc);
      return pdf.pagesPromise;
    }).catch(fail);
    return ()=>{
      onViewer();
      controller.abort();
      resize.disconnect();
      pdf.setDocument(null);
      void task.destroy();
    };
  },[url,size,failed,onViewer,pageRef]);
  useEffect(()=>{
    const current=viewer?.getPageView(page-1)?.div;
    current?.setAttribute("aria-current","page");
    return ()=>current?.removeAttribute("aria-current");
  },[viewer,page]);
  if(failed)return children;
  return <div className={css["pdf-reader"]}>
    <div className={css["pdf-toolbar"]} role="toolbar" aria-label={t("PDF 文件预览")}>
      {viewer&&<>
        <PageControls page={page} count={viewer.pagesCount} go={n=>viewer.currentPageNumber=n}/>
        <button aria-label={t("缩小")} title={t("缩小")} onClick={()=>viewer.decreaseScale()}>−</button>
        <button data-zoom title={t("适应宽度")} onClick={()=>viewer.currentScaleValue="page-width"}>{zoom}%</button>
        <button aria-label={t("放大")} title={t("放大")} onClick={()=>viewer.increaseScale()}><Plus size={14}/></button>
      </>}
      <a href={url} download={name} aria-label={t("下载文件")} title={t("下载文件")}><Download/></a>
    </div>
    <div ref={container} className={css["pdf-pages"]} tabIndex={0}><div className="pdfViewer"/></div>
  </div>;
}
