import {useEffect,useRef,useState} from "react";
import {QRCodeSVG} from "qrcode.react";
import {mobileMinutes,type MobileStatus} from "../../../src/types";
import {Copy,RotateCcw,ShieldCheck} from "./icons";
import {Button,Dialog,DialogContent,DialogTitle,DialogDescription,Input,Select} from "./ui";
import {api,useApp} from "./store";
import {t} from "./i18n";
import css from "./App.module.css";

export function PhoneIcon({size=18}:{size?:number}){
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="5" y="2" width="14" height="20" rx="2.5"/><path d="M11 19h2"/></svg>;
}

const duration=(minutes:number)=>t((["10 分钟","1 小时","24 小时","7 天","30 天","长期有效"])[mobileMinutes.indexOf(minutes)]);
const expiry=(end?:number)=>end?new Date(end).toLocaleString():t("长期有效");

export function useMobile(settings:boolean){
  const [open,show]=useState(false),[state,set]=useState<MobileStatus>(),[error,fail]=useState(""),[busy,wait]=useState(false);
  const revision=useRef(0);
  async function update(data?:object){
    const rev=++revision.current;
    if(data){wait(true);fail("");}
    try{
      const next=await api<MobileStatus>("/mobile",data);
      if(rev===revision.current)set(next);
      return next;
    }catch(e){if(rev===revision.current)fail((e as Error).message);}
    finally{if(data)wait(false);}
  }
  useEffect(()=>{
    if(busy)return;
    void update();
    const timer=setInterval(()=>{if(!document.hidden)void update();},open||settings?2500:12000);
    return ()=>clearInterval(timer);
  },[open,settings,busy]);
  return {open,show,state,error,busy,update};
}
type Access=ReturnType<typeof useMobile>;

export function MobileLink({access,settings,copy}:{access:Access;settings:()=>void;copy:(text:string)=>Promise<void>}){
  const {state:s,open,show,busy,error,update}=access;
  const id=useApp(state=>state.activeId);
  const link=id?s?.link?.replace("#","?sessionId="+encodeURIComponent(id)+"#"):s?.link;
  const online=s?.devices.some(d=>d.online);
  const status=online?t("手机已连接"):s?.error?t("连接失败"):s?.enabled&&!s.connected?t("连接中"):t("等待手机连接");
  const [copied,setCopied]=useState(false);
  useEffect(()=>setCopied(false),[s?.link,open]);
  return <><div className={css.mobileEntry}>
    <Button variant="ghost" size="icon" aria-label={t("扫码链接")} aria-describedby="mobile-hint" aria-haspopup="dialog" data-online={online||undefined} onClick={()=>{show(true);if(s?.connected&&!s.link&&!online)void update({op:"generate"});}}><PhoneIcon size={20}/></Button>
    <div role="tooltip" id="mobile-hint"><strong>{t("移动端远程控制")}</strong><span>{status}</span></div>
  </div>
  <Dialog open={open} onOpenChange={show}><DialogContent className={css.mobileDialog}>
    <DialogTitle>{t("扫码链接")}</DialogTitle>
    <DialogDescription>{s?.address?t("公网中继"):t("局域网")} · {status}</DialogDescription>
    {s&&<div className={css.pair}>
      {link?<><QRCodeSVG value={link} size={210} marginSize={4} title={t("扫码链接")}/>
        <strong>{t("用手机相机扫描二维码")}</strong><small>{t("仅分享给可信设备，扫码后可读写文件、执行命令和修改设置。")}</small><small>{t("限配对一次")} · {expiry(s.expires)}</small>
        <div><Button variant="outline" onClick={()=>void copy(link).then(()=>setCopied(true)).catch(()=>setCopied(false))}><Copy size={15}/>{copied?t("已复制"):t("复制链接")}</Button>
        <Button variant="outline" disabled={busy} onClick={()=>void update({op:"generate"})}><RotateCcw size={15}/>{t("重新生成")}</Button>
        <Button variant="ghost" disabled={busy} onClick={()=>void update({op:"revoke"})}>{t("撤销")}</Button></div>
      </>:<>
        <PhoneIcon size={40}/>
        <strong>{s.enabled?status:t("远程访问已关闭")}</strong>
        <p>{s.address?t("通过已配置的服务器连接。"):t("请让手机与电脑连接同一局域网。")}</p>
        {s.connected&&<Button disabled={busy} onClick={()=>void update({op:"generate"})}>{t("生成二维码")} · {duration(s.minutes)}</Button>}
      </>}
      {s.fingerprint&&<details><summary>{t("核对局域网证书指纹")}</summary><small>SHA-256 · {s.fingerprint}</small></details>}
    </div>}
    {(error||s?.error)&&<p className={css["inline-error"]} role="alert">{t(error||s!.error!)}</p>}
    <Button variant={s?.enabled?"ghost":"default"} onClick={()=>{show(false);settings();}}>{t("远程访问设置")}</Button>
  </DialogContent></Dialog></>;
}

export function MobileSettings({access}:{access:Access}){
  const {state:s,update,busy,error}=access;
  const [draft,edit]=useState<Partial<MobileStatus>>({}),[key,setKey]=useState(""),[remove,setRemove]=useState("");
  if(!s)return <p>{error||t("加载")}</p>;
  const {address,lan,minutes}={...s,...draft};
  const dirty=!!key||Object.keys(draft).length>0;
  const changed=address!==s.address||lan!==s.lan||!!key;
  const save=async(enabled:boolean)=>{
    if(await update({op:"save",enabled,address,key,lan,minutes})){edit({});setKey("");}
  };
  return <div className={css.mobileSettings}>
    <div className={css["setting-row"]}><div><strong>{t("允许其他设备访问")}</strong><p>{s.address?t("公网中继"):t("局域网")} · {s.connected?t("已连接"):s.error?t("连接失败"):s.enabled?t("连接中"):t("已关闭")}</p></div>
      <input className={css["appearance-switch"]} role="switch" type="checkbox" aria-label={t("允许其他设备访问")} disabled={busy} checked={s.enabled} onChange={e=>e.target.checked?void save(true):void update({op:"disable"})}/>
    </div>
    <label>{t("服务器地址")}<Input autoComplete="off" value={address} placeholder={t("留空使用局域网")} onChange={e=>{edit({...draft,address:e.target.value.trim()});setKey("");}}/></label>
    {address?<><label>{t("服务器 Key")}<Input type="password" autoComplete="new-password" value={key} placeholder={s.savedKey&&s.address===address?t("已保存，留空保留"):t("请填写服务器 Key")} onChange={e=>setKey(e.target.value)}/></label><p>{t("公网连接使用服务器地址对应的 HTTP 或 HTTPS，仅连接你信任的服务器。")}</p></>:
    <label>{t("局域网地址")}<Select aria-label={t("局域网地址")} value={lan} onValueChange={lan=>edit({...draft,lan})}>{!s.interfaces.includes(lan)&&<option value={lan}>{lan||t("未连接")}</option>}{s.interfaces.map(ip=><option key={ip} value={ip}>{ip}</option>)}</Select></label>}
    <label>{t("默认有效期")}<Select aria-label={t("默认有效期")} value={minutes} onValueChange={n=>edit({...draft,minutes:Number(n)})}>{mobileMinutes.map(n=><option key={n} value={n}>{duration(n)}</option>)}</Select></label>
    <p>{minutes?t("从生成链接起计时，配对后沿用剩余有效期。"):t("长期授权持续有效，直至手动撤销。")}</p>
    {changed&&s.devices.length>0&&<p className={css["inline-error"]}>{t("更换地址或服务器 Key 将撤销现有设备授权。")}</p>}
    {(error||s.error)&&<p role="alert" className={css["inline-error"]}>{t(error||s.error!)}</p>}
    <div className={css.mobileActions}>{s.enabled&&!s.connected&&<Button variant="outline" disabled={busy||dirty} onClick={()=>void update({op:"reconnect"})}>{t("重连")}</Button>}<Button variant="outline" disabled={busy||!dirty&&!s.error} onClick={()=>void save(s.enabled)}>{address&&s.enabled?t("保存并验证"):t("保存")}</Button>
    <Button disabled={busy||dirty||!s.connected} onClick={async()=>{if(s.link||(await update({op:"generate"}))?.link)access.show(true);}}>{s.link?t("扫码链接"):t("生成二维码")}</Button></div>
    <h3><ShieldCheck size={16}/> {t("已授权设备")} · {s.devices.length}</h3>
    {s.devices.map(d=><div key={d.id} className={css["setting-row"]}><div><strong>{d.name}</strong><p>{d.online?t("在线"):t("离线")} · {expiry(d.expires)}</p></div>
      <Button variant="outline" disabled={busy} onClick={()=>remove===d.id?void update({op:"remove",id:d.id}):setRemove(d.id)}>{remove===d.id?t("确认撤销"):t("撤销授权")}</Button></div>)}
  </div>;
}
