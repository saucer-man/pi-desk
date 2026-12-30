import {useEffect,useRef,useState} from "react";
import {Terminal} from "@xterm/xterm";
import {FitAddon} from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {base} from "./store";
import {t} from "./i18n";
import {Button} from "./ui";
import css from "./App.module.css";

export default function TerminalPanel({id,close}:{id:string;close:()=>void}){
  const host=useRef<HTMLDivElement>(null),socket=useRef<WebSocket>();
  const [status,setStatus]=useState(t("连接中"));
  useEffect(()=>{
    const term=new Terminal({fontSize:13,cursorBlink:true,theme:{background:"#151820"}});
    const fit=new FitAddon();
    term.loadAddon(fit);term.open(host.current!);
    const observer=new ResizeObserver(()=>fit.fit());
    observer.observe(host.current!);
    let timer:number,attempt=0;
    const send=(message:object)=>{
      if(socket.current?.readyState===WebSocket.OPEN)socket.current.send(JSON.stringify(message));
    };
    const size=()=>send({type:"resize",cols:term.cols,rows:term.rows});
    term.onData(data=>send({type:"input",data}));term.onResize(size);
    function connect(){
      const url=new URL(base+"/api/terminal/"+encodeURIComponent(id),location.href);
      url.protocol=location.protocol==="https:"?"wss:":"ws:";
      const ws=socket.current=new WebSocket(url);
      ws.onopen=()=>{term.reset();fit.fit();size();attempt=0;setStatus("");term.focus();};
      ws.onmessage=event=>{
        const msg=JSON.parse(event.data);
        if(msg.type==="data")term.write(msg.data);
        else if(msg.type==="exit"||msg.type==="error"){
          ws.onclose=null;setStatus(msg.message||t("终端已退出"));
        }
      };
      ws.onclose=()=>{
        setStatus(t("连接已断开，正在重连…"));
        timer=window.setTimeout(connect,Math.min(15000,1000*2**attempt++));
      };
    }
    connect();
    return ()=>{
      clearTimeout(timer);observer.disconnect();term.dispose();
      if(socket.current){socket.current.onclose=null;socket.current.close();}
    };
  },[id]);
  return <><div className={css["document-path"]}><span role="status">{status}</span>
    <Button className={css["document-display"]} variant="ghost" onClick={()=>{if(socket.current?.readyState===WebSocket.OPEN)socket.current.send('{"type":"close"}');close();}}>{t("结束终端")}</Button>
  </div><div ref={host} style={{flex:1,minHeight:0,overflow:"hidden",padding:8,background:"#151820"}}/></>;
}
