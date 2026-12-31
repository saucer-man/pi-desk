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
const localize=(message:string)=>message.split(" · ").map(part=>t(part)).join(" · ");

export function useMobile(settings:boolean){
  const [open,show]=useState(false),[state,set]=useState<MobileStatus>(),[error,fail]=useState(""),[busy,wait]=useState(false);
  const [pollError,setPollError]=useState("");
  const revision=useRef(0);
  async function update(data?:{op:string;[key:string]:unknown}){
    const rev=++revision.current;
    if(data){wait(true);fail("");}
    try{
      const next=await api<MobileStatus>(settings?"/mobile?settings":"/mobile",data);
      if(rev===revision.current){set(next);setPollError("");}
      return next;
    }catch(e){
      if(rev===revision.current){
        const message=(e as Error).message;
        if(data)fail(data.op==="save"?t("保存失败")+" · "+message:message);
        else setPollError(message);
      }
    }
    finally{if(data)wait(false);}
  }
  useEffect(()=>{
    if(busy)return;
    void update();
    const timer=setInterval(()=>{if(!document.hidden)void update();},settings&&state?.verifying?500:open||settings?2500:12000);
    return ()=>clearInterval(timer);
  },[open,settings,busy,state?.verifying]);
  return {open,show,state,error:error||pollError,busy,update,fail};
}
type Access=ReturnType<typeof useMobile>;

export function MobileLink({access,settings,copy}:{access:Access;settings:()=>void;copy:(text:string)=>Promise<void>}){
  const {state:s,open,show,busy,error,update}=access;
  const id=useApp(state=>state.activeId);
  const link=id?s?.link?.replace("#","?sessionId="+encodeURIComponent(id)+"#"):s?.link;
  const online=s?.devices.some(d=>d.online);
  const status=online?t("手机已连接"):s?.error?t("连接失败"):s?.enabled&&!s.connected?t("连接中"):t("等待手机连接");
  const [copied,setCopied]=useState(false);
  useEffect(()=>setCopied(false),[link,open]);
  return <><div className={css.mobileEntry}>
    <Button variant="ghost" size="icon" aria-label={t("扫码链接")} aria-describedby="mobile-hint" aria-haspopup="dialog" data-online={online||undefined} onClick={()=>{show(true);if(s?.connected&&!s.link&&!online)void update({op:"generate"});}}><PhoneIcon size={20}/></Button>
    <div role="tooltip" id="mobile-hint"><strong>{t("移动端远程控制")}</strong><span>{status}</span></div>
  </div>
  <Dialog open={open} onOpenChange={show}><DialogContent className={css.mobileDialog}>
    <DialogTitle>{t("扫码链接")}</DialogTitle>
    <DialogDescription>{s?.address?t("公网中继"):t("局域网")} · {status}</DialogDescription>
    {s&&<div className={css.pair}>
      {link?<><QRCodeSVG value={link} size={210} marginSize={4} title={t("扫码链接")}/>
        <strong>{t("扫码或复制下方链接")}</strong><small>{t("仅分享给可信设备，配对后可读写文件、执行命令和修改设置。")}</small><small>{t("限配对一次")} · {expiry(s.expires)}</small>
        <code className={css.mobileLink}>{link}</code>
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
    {(error||s?.error)&&<p className={css["inline-error"]} role="alert">{localize(error||s!.error!)}</p>}
    <Button variant={s?.enabled?"ghost":"default"} onClick={()=>{show(false);settings();}}>{t("远程访问设置")}</Button>
  </DialogContent></Dialog></>;
}

export function MobileSettings({access}:{access:Access}){
  const {state:s,update,busy,error}=access;
  const [draft,setDraft]=useState<Partial<MobileStatus>>({}),[saving,setSaving]=useState(false),[remove,setRemove]=useState("");
  const edit=(next:Partial<MobileStatus>)=>{access.fail("");setDraft(next);};
  if(!s)return <p>{error||t("加载")}</p>;
  const {address,lan,minutes}={...s,...draft};
  const saved=address===s.address?s.key||"":"",key=draft.key??saved;
  const changed=address!==s.address||lan!==s.lan||key.trim()!==saved;
  const dirty=changed||minutes!==s.minutes;
  const verifying=!dirty&&s.verifying,verify=!!address&&s.enabled;
  const status=saving?"正在保存…":changed?"未保存":s.verifying?"验证中…":s.error?"连接失败":s.connected?"已连接":s.enabled?"连接中":"已关闭";
  const save=async(enabled:boolean)=>{
    setSaving(true);
    if(await update({op:"save",enabled,address,key:draft.key,lan,minutes}))edit({});
    setSaving(false);
  };
  return <div className={css.mobileSettings}>
    <div className={css["setting-row"]}><div><strong>{t("允许其他设备访问")}</strong><p role="status"><span className={css.mobileStatusDot} data-state={saving?"pending":changed?"off":s.verifying?"pending":s.error?"error":s.connected?"success":"off"}/>{address?t("公网中继"):t("局域网")} · {t(status)}</p></div>
      <input className={css["appearance-switch"]} role="switch" type="checkbox" aria-label={t("允许其他设备访问")} disabled={busy} checked={s.enabled} onChange={e=>e.target.checked?void save(true):void update({op:"disable"})}/>
    </div>
    <label>{t("服务器地址")}<Input disabled={busy} autoComplete="off" value={address} placeholder={t("留空使用局域网")} onChange={e=>edit({...draft,address:e.target.value.trim(),key:undefined})}/></label>
    {address?<><label>{t("服务器 Key")}<Input type="text" disabled={busy} autoComplete="off" spellCheck={false} autoCapitalize="none" value={key} placeholder={s.key===undefined&&s.savedKey&&s.address===address?t("已保存，留空保留"):t("请填写服务器 Key")} onChange={e=>edit({...draft,key:e.target.value})}/></label><p>{t("公网连接使用服务器地址对应的 HTTP 或 HTTPS，仅连接你信任的服务器。")}</p></>:
    <label>{t("局域网地址")}<Select disabled={busy} aria-label={t("局域网地址")} value={lan} onValueChange={lan=>edit({...draft,lan})}>{!s.interfaces.includes(lan)&&<option value={lan}>{lan||t("未连接")}</option>}{s.interfaces.map(ip=><option key={ip} value={ip}>{ip}</option>)}</Select></label>}
    <label>{t("默认有效期")}<Select disabled={busy} aria-label={t("默认有效期")} value={minutes} onValueChange={n=>edit({...draft,minutes:Number(n)})}>{mobileMinutes.map(n=><option key={n} value={n}>{duration(n)}</option>)}</Select></label>
    <p>{minutes?t("从生成链接起计时，配对后沿用剩余有效期。"):t("长期授权持续有效，直至手动撤销。")}</p>
    {changed&&s.devices.length>0&&<p className={css["inline-error"]}>{t("更换地址或服务器 Key 将撤销现有设备授权。")}</p>}
    {(saving||error||!dirty&&s.log.length>0)&&<section className={css.mobileVerification} role="log" aria-label={t("验证日志")}>
      <strong>{t("验证日志")}</strong>
      {saving?t("正在保存…"):error?<span role="alert">{localize(error)}</span>:
        s.log.map(({time,message,error},i)=><div key={time+"-"+i} data-error={error}><time>{new Date(time).toTimeString().slice(0,8)}</time>{localize(message)}</div>)}
    </section>}
    <div className={css.mobileActions}>
    {s.enabled&&!s.connected&&!s.verifying&&<Button variant="outline" disabled={busy||dirty} onClick={()=>void update({op:"reconnect"})}>{t("重连")}</Button>}
    <Button variant="outline" disabled={busy||verifying||!dirty&&!s.error&&!verify} onClick={()=>void save(s.enabled)}>{t(saving?"正在保存…":verifying?"验证中…":verify?"保存并验证":"保存")}</Button>
    <Button disabled={busy||dirty||s.verifying||!s.connected} onClick={async()=>{if(s.link||(await update({op:"generate"}))?.link)access.show(true);}}>{s.link?t("扫码链接"):t("生成二维码")}</Button></div>
    <h3><ShieldCheck size={16}/> {t("已授权设备")} · {s.devices.length}</h3>
    {s.devices.map(d=><div key={d.id} className={css["setting-row"]}><div className={css.mobileDevice}>
      <strong>{d.name} <small><span className={css.mobileStatusDot} data-state={d.online?"success":"off"}/>{d.online?t("在线"):t("离线")}</small></strong>
      <p><span>{t("上次在线时间")}</span> {d.lastSeen?expiry(d.lastSeen):t("暂无记录")}</p>
      <p><span>{t("到期时间")}</span> {expiry(d.expires)}</p>
    </div>
      <Button variant="outline" disabled={busy} onClick={()=>remove===d.id?void update({op:"remove",id:d.id}):setRemove(d.id)}>{remove===d.id?t("确认撤销"):t("撤销授权")}</Button></div>)}
  </div>;
}
