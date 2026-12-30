import { t } from "./i18n.ts";
import { useEffect, useLayoutEffect, useId, useRef, useState, type ReactNode, type MutableRefObject } from "react";
import { createPortal } from "react-dom";
import { createEditor, DecoratorNode, TextNode, $getRoot, $getNodeByKey, $createParagraphNode, $createTextNode, $createLineBreakNode, $getSelection, $isRangeSelection, $isTextNode, KEY_ENTER_COMMAND, KEY_DOWN_COMMAND, PASTE_COMMAND, CLEAR_HISTORY_COMMAND, HISTORY_PUSH_TAG, COMMAND_PRIORITY_HIGH, type LexicalNode, $isElementNode, type LexicalEditor, type RangeSelection, type NodeKey, type SerializedLexicalNode } from "lexical";
import { registerPlainText } from "@lexical/plain-text";
import { registerHistory, createEmptyHistoryState } from "@lexical/history";
import { observeComposition } from "./dsh/keyboard-composition";
import { FileCode2, FolderOpen, LoaderCircle, Paperclip, TerminalSquare, X } from "./icons";
import type { DraftFile, SlashCommandInfo } from "../../../src/types";
import { api } from "./store";
import { resolveLink } from "./lib/links";
import css from "./ui.module.css";

const fileReference=(path:string)=>`[@${path.replaceAll("\\","/").split("/").at(-1)!.replace(/[\\[\]]/g,"\\$&")}](${path.replaceAll("\\","/").split("/").map(part=>encodeURIComponent(part).replace(/[()]/g,c=>"%"+c.charCodeAt(0).toString(16))).join("/")})`;

// The SDK receives Markdown. Drafts also retain the identity of user-inserted files.
class FileReference extends DecoratorNode<ReactNode> {
  __path: string;
  constructor(path="",key?:NodeKey){super(key);this.__path=path;}
  static getType(){return "file-reference";}
  static clone(node:FileReference){return new FileReference(node.__path,node.__key);}
  static importJSON(node:SerializedLexicalNode & Record<string,unknown>){if(typeof node.path!=="string")throw Error(t("无效的文件引用"));return new FileReference(node.path);}
  exportJSON(){return {...super.exportJSON(),path:this.__path};}
  getTextContent(){return fileReference(this.__path); }
  isInline(){return true;}
  createDOM(){const element=document.createElement("span");element.className=css.fileReference;element.contentEditable="false";return element;}
  updateDOM(){return false;}
  decorate(editor:LexicalEditor){return <FileChip editor={editor} nodeKey={this.getKey()} path={this.__path}/>;}
}

function FileChip({editor,nodeKey,path}:{editor:LexicalEditor;nodeKey:NodeKey;path:string}) {
  const [editing,setEditing]=useState(false);
  const label=t("编辑文件路径：{0}",path),preview=t("预览文件：{0}",path);
  const name=path.split("/").at(-1)||path;
  const [tip,setTip]=useState<{anchor:HTMLButtonElement;text:ReactNode}>();
  const tooltip=useRef<HTMLDivElement>(null);
  const dismiss=()=>setTip(undefined);
  const hint=(text:ReactNode)=>({
    onPointerEnter:(e:React.PointerEvent<HTMLButtonElement>)=>{if(e.pointerType!=="touch")setTip({anchor:e.currentTarget,text});},
    onFocus:(e:React.FocusEvent<HTMLButtonElement>)=>{if(e.currentTarget.matches(":focus-visible"))setTip({anchor:e.currentTarget,text});},
    onPointerLeave:dismiss,onPointerDown:dismiss,onBlur:dismiss
  });
  useLayoutEffect(()=>{
    const el=tooltip.current;
    if(!tip||!el)return;
    const rect=tip.anchor.getBoundingClientRect(),{offsetWidth:w,offsetHeight:h}=el;
    el.style.left=Math.max(8,Math.min(rect.left+(rect.width-w)/2,innerWidth-w-8))+"px";
    el.style.top=Math.max(8,rect.top>=h+16?rect.top-h-8:Math.min(rect.bottom+8,innerHeight-h-8))+"px";
    const controller=new AbortController();
    for(const event of ["scroll","resize","keydown"])window.addEventListener(event,dismiss,{capture:true,signal:controller.signal});
    return ()=>controller.abort();
  },[tip]);
  const stop=(e:React.SyntheticEvent)=>e.stopPropagation();
  if(editing)return <input autoFocus aria-label={label} defaultValue={path} size={Math.max(16,path.length)} spellCheck={false}
    onFocus={e=>e.currentTarget.setSelectionRange(path.length,path.length)}
    onCopy={stop} onCut={stop} onPaste={stop} onCompositionStart={stop} onCompositionEnd={stop}
    onKeyDown={e=>{
      e.stopPropagation();
      if(e.nativeEvent.isComposing||!["Enter","Escape"].includes(e.key))return;
      e.preventDefault();
      if(e.key==="Escape")e.currentTarget.value=path;
      e.currentTarget.blur();
    }}
    onBlur={e=>{
      setEditing(false);
      const next=e.currentTarget.value.trim().replaceAll("\\","/");
      if(next&&next!==path&&editor.isEditable())editor.update(()=>{
        $getNodeByKey(nodeKey)?.replace(new FileReference(next));
      },{tag:HISTORY_PUSH_TAG,discrete:true});
    }}/>;
  return <>
    <button type="button" className={css.fileReferencePreview} {...hint(preview)} aria-label={preview} onClick={()=>window.dispatchEvent(new CustomEvent("pi-request-files",{detail:{path}}))}><Paperclip size={15}/></button>
    <button type="button" className={css.fileReferenceName} {...hint(<>{path.slice(0,-name.length)}<strong>{name}</strong></>)} aria-label={label} disabled={!editor.isEditable()} onMouseDown={event=>event.preventDefault()} onClick={()=>setEditing(true)}><span>{name}</span></button>
    {tip&&createPortal(<div ref={tooltip} role="tooltip" className={css.filePathTooltip}>{tip.text}</div>,document.body)}
    <button type="button" className={css.fileReferenceRemove} aria-label={t("移除文件引用：{0}",path)} disabled={!editor.isEditable()} onClick={()=>{if(editor.isEditable())editor.update(()=>{$getNodeByKey(nodeKey)?.remove();});}}><X size={12}/></button>
  </>;
}

export type CommandOption = SlashCommandInfo & { label?: string; type: string };

class CommandToken extends DecoratorNode<ReactNode> {
  constructor(private name = "", key?: NodeKey) { super(key); }
  static getType() { return "slash-command"; }
  static clone(node: CommandToken) { return new CommandToken(node.name, node.__key); }
  static importJSON(node: SerializedLexicalNode & Record<string, unknown>) {
    if (typeof node.name !== "string") throw Error(t("无效的指令"));
    return new CommandToken(node.name);
  }
  exportJSON() { return { ...super.exportJSON(), name: this.name }; }
  getTextContent() { return "/" + this.name; }
  isInline() { return true; }
  createDOM() {
    const element = document.createElement("span");
    element.className = `${css.fileReference} ${css.commandToken}`;
    element.contentEditable = "false";
    return element;
  }
  updateDOM() { return false; }
  decorate(editor: LexicalEditor) {
    const command = this.getTextContent();
    return <><TerminalSquare size={14}/><code>{command}</code><button type="button" className={css.fileReferenceRemove} aria-label={t("移除指令 {0}", command)} disabled={!editor.isEditable()} onMouseDown={event=>event.preventDefault()} onClick={()=>{
      if (!editor.isEditable()) return;
      editor.update(()=>{
        const node = $getNodeByKey(this.getKey()), after = node?.getNextSibling();
        if ($isTextNode(after) && after.getTextContent().startsWith(" ")) after.spliceText(0, 1, "");
        node?.remove();
      });
      editor.focus();
    }}><X size={12}/></button></>;
  }
}

function leadingCommand(text: string, commands: readonly CommandOption[]) {
  const name = /^\/([^\s/\\]+)(?= |$)/.exec(text)?.[1];
  return commands.find(command=>command.name===name);
}

function $draftFiles() {
  const files: DraftFile[] = [];
  let offset = 0;
  const visit = (node: LexicalNode) => {
    if ($isElementNode(node)) {
      for (const child of node.getChildren()) {
        visit(child);
        if ($isElementNode(child) && !child.isInline() && child.getNextSibling()) offset += 2;
      }
    } else {
      if (node instanceof FileReference) files.push({offset, path:node.__path});
      offset += node.getTextContentSize();
    }
  };
  visit($getRoot());
  return files;
}

function $draftParagraph(text:string, commands: readonly CommandOption[], files?: DraftFile[]){
  const paragraph=$createParagraphNode();
  const command = leadingCommand(text, commands);
  if (command) {
    paragraph.append(new CommandToken(command.name));
    text = text.slice(command.name.length + 1);
  }
  if (files) {
    const start = command ? command.name.length + 1 : 0;
    const appendText = (value: string) => value.split("\n").forEach((line,index)=>{
      if(index)paragraph.append($createLineBreakNode());
      if(line)paragraph.append($createTextNode(line));
    });
    let offset = 0;
    for(const file of files){
      const at=file.offset-start, token=fileReference(file.path);
      if(at < offset || !text.startsWith(token,at)) continue;
      appendText(text.slice(offset,at)); paragraph.append(new FileReference(file.path)); offset=at+token.length;
    }
    appendText(text.slice(offset));
    return paragraph;
  }
  // Legacy drafts saved only Markdown.
  text.split("\n").forEach((line,index)=>{
    if(index)paragraph.append($createLineBreakNode());
    let offset=0;
    for(const match of line.matchAll(/\[@(?:\\.|[^\]\\\n])+\]\(([^()\s]+)\)/g)){
      let path:string;try{path=decodeURIComponent(match[1]);}catch{continue;}
      if(/^[a-z][\w+.-]*:/i.test(path)&&!/^[a-z]:[/\\]/i.test(path))continue;
      if(match.index!>offset)paragraph.append($createTextNode(line.slice(offset,match.index)));
      paragraph.append(new FileReference(path));offset=match.index!+match[0].length;
    }
    if(offset<line.length)paragraph.append($createTextNode(line.slice(offset)));
  });
  return paragraph;
}

type Mention={key:string;start:number;end:number;query:string;trigger:"@"|"/"};
const mentionKey=(mention?: Mention)=>mention?`${mention.trigger}:${mention.key}:${mention.start}:${mention.end}:${mention.query}`:"";
export function Editor({value,files,onChange,onSend,onFiles,onError,insertFiles,commands,workspaceId,fileRequest=0,disabled=false,placeholder}:{value:string;files?:DraftFile[];onChange:(text:string,files:DraftFile[])=>void;onSend:()=>void;onFiles:(files:File[])=>Promise<string[]>;insertFiles:MutableRefObject<((files:File[])=>void)|null>;onError:(error:unknown)=>void;commands:readonly CommandOption[];workspaceId?:string;fileRequest?:number;disabled?:boolean;placeholder:string}) {
  const root=useRef<HTMLDivElement>(null),list=useRef<HTMLDivElement>(null);const change=useRef(onChange);change.current=onChange;const send=useRef(onSend);send.current=onSend;
  const handlers=useRef({onFiles,onError,workspaceId,disabled,commands});handlers.current={onFiles,onError,workspaceId,disabled,commands};
  const [decorators,setDecorators]=useState<Record<string,ReactNode>>({}),[mention,setMention]=useState<Mention>(),[paths,setPaths]=useState<string[]>([]),[selected,setSelected]=useState(0),[fileLoading,setFileLoading]=useState(false),[fileError,setFileError]=useState("");
  const id=useId(),dismissed=useRef(""),requested=useRef(fileRequest);
  const editor=useRef<ReturnType<typeof createEditor>>();if(!editor.current)editor.current=createEditor({namespace:"pi-desk-dsh",nodes:[FileReference,CommandToken],onError:error=>{throw error;}});
  const lastSelection=useRef<RangeSelection|null>(null);
  const targetSelection=(saved:RangeSelection|null)=>saved&&$getNodeByKey(saved.anchor.key)?.isAttached()&&$getNodeByKey(saved.focus.key)?.isAttached()?saved:$getRoot().selectEnd();
  const slash = mention?.trigger === "/";
  const open = Boolean(mention && (slash || workspaceId) && !disabled);
  const query = mention?.query.toLowerCase() ?? "";
  const matches = slash
    ? commands.filter(command=>command.name.toLowerCase().includes(query) || command.label?.includes(query))
      .map(command=>({ value: command.name, label: command.label, detail: [command.type, command.description].filter(Boolean).join(" · ") }))
    : paths.map(path=>({ value: path, label: path.split("/").at(-1), detail: path.includes("/")?path.slice(0,path.lastIndexOf("/")):t("项目根目录") }));
  const loading = !slash && fileLoading, error = slash ? "" : fileError;
  const close=()=>{dismissed.current=mentionKey(mention);setMention(undefined);};
  const choose=(value:string)=>{
    if(!mention||disabled)return;
    editor.current!.update(()=>{
      const node=$getNodeByKey(mention.key);
      if(!$isTextNode(node)||node.getTextContent().slice(mention.start,mention.end)!==mention.trigger+mention.query)return;
      const suffix = node.getTextContent().slice(mention.end);
      const end = slash && suffix.startsWith(" ") ? mention.end + 1 : mention.end;
      node.select(mention.start,end).insertNodes([slash ? new CommandToken(value) : new FileReference(value),$createTextNode(" ")]);
    });
    setMention(undefined);
  };
  const picker=useRef({open,slash,choose,close,matches,selected,loading,error});picker.current={open,slash,choose,close,matches,selected,loading,error};
  useLayoutEffect(()=>{
    const e=editor.current!;e.setRootElement(root.current);const composition=observeComposition(document),plain=registerPlainText(e),history=registerHistory(e,createEmptyHistoryState(),300),decorated=e.registerDecoratorListener(setDecorators);
    const format=e.registerNodeTransform(TextNode,node=>{
      if (node.isComposing() || node !== $getRoot().getFirstDescendant()) return;
      const text = node.getTextContent(), command = leadingCommand(text, handlers.current.commands);
      if (command && text[command.name.length + 1] === " ") node.splitText(command.name.length + 1)[0].replace(new CommandToken(command.name));
    });
    const update=e.registerUpdateListener(({editorState,tags,dirtyElements,dirtyLeaves})=>{
      editorState.read(()=>{
        if(!tags.has("external") && (dirtyElements.size || dirtyLeaves.size))change.current($getRoot().getTextContent(),$draftFiles());
        const selection=$getSelection(),node=$isRangeSelection(selection)&&selection.isCollapsed()?selection.anchor.getNode():undefined;
        if($isRangeSelection(selection))lastSelection.current=selection.clone();
        let next: Mention | undefined;
        if ($isTextNode(node) && !node.isToken() && $isRangeSelection(selection) && document.activeElement===root.current) {
          const text = node.getTextContent(), end = selection.anchor.offset, prefix = text.slice(0,end);
          const command = node === $getRoot().getFirstDescendant() && (end === text.length || text[end] === " ")
            ? /^\/([^\s/\\@]{0,200})$/.exec(prefix) : null;
          const match = command || /(?:^|\s)@([^@\n]{0,200})$/.exec(prefix);
          if (match) next = { key:node.getKey(), start:end-match[1].length-1, end, query:match[1], trigger:command?"/":"@" };
        }
        const key = mentionKey(next);
        if (key && key===dismissed.current) return;
        dismissed.current="";
        setMention(current=>mentionKey(current)===key?current:next);
      });
    });
    const insert=(paths:string[],selection:RangeSelection|null)=>{
      if(!paths.length||!e.getRootElement()||!e.isEditable())return;
      e.update(()=>targetSelection(selection).insertNodes(paths.flatMap(path=>[new FileReference(path.replaceAll("\\","/")),$createTextNode(" ")])));
    };
    insertFiles.current=files=>{
      if(!e.isEditable())return;
      const selection=lastSelection.current?.clone()??null;
      void handlers.current.onFiles(files).then(paths=>insert(paths,selection)).catch(handlers.current.onError);
    };
    const paste=e.registerCommand(PASTE_COMMAND,event=>{
      if(!(event instanceof ClipboardEvent)||!event.clipboardData||handlers.current.disabled)return false;
      const data=event.clipboardData,files=Array.from(data.files);
      const paths=data.getData("text/uri-list").split(/\r?\n/).flatMap(line=>{
        const target=/^file:\/\//i.test(line)?resolveLink(line,"/"):undefined;
        return target?.kind==="file"?[target.path]:[];
      });
      if(!paths.length&&!files.length&&data.types.some(type=>type.startsWith("text/")))return false;
      event.preventDefault();const selection=lastSelection.current?.clone()??null;
      void (async()=>{
        if(paths.length){insert(paths,selection);return;}
        const h=handlers.current;
        if(h.workspaceId){const result=await api<{paths:string[]}>(`/files/${h.workspaceId}/attach`,{clipboard:true,names:files.map(file=>file.name)}).catch(error=>{if(files.length)return {paths:[]};throw error;});if(result.paths.length){insert(result.paths,selection);return;}}
        if(files.length)insert(await h.onFiles(files),selection);
      })().catch(error=>handlers.current.onError(error));return true;
    },COMMAND_PRIORITY_HIGH);
    const enter=e.registerCommand(KEY_ENTER_COMMAND,event=>{
      if(!event)return false;
      const guarded=composition.guards(event);
      if(event.isComposing||e.isComposing())return false;
      if(guarded){event.preventDefault();return true;}
      event.preventDefault();const p=picker.current;
      if(p.open&&!event.shiftKey){
        const match=p.matches[p.selected];
        if(!p.loading&&!p.error&&match){p.choose(match.value);return true;}
        if(!p.slash&&p.loading)return true;
        p.close();
      }
      if(event.shiftKey||(localStorage.getItem("pi-desk.enter")==="ctrl-enter"&&!event.ctrlKey&&!event.metaKey)){e.update(()=>{const selection=$getSelection();if($isRangeSelection(selection))selection.insertLineBreak();});}else send.current();return true;
    },COMMAND_PRIORITY_HIGH);
    const keys=e.registerCommand(KEY_DOWN_COMMAND,event=>{
      const p=picker.current;if(!p.open||event.isComposing||e.isComposing())return false;
      if(event.key==="Escape"){event.preventDefault();p.close();return true;}
      if(event.key==="Tab"){const match=p.matches[p.selected];if(!event.shiftKey&&!p.loading&&!p.error&&match){event.preventDefault();p.choose(match.value);return true;}p.close();return false;}
      if(!["ArrowDown","ArrowUp"].includes(event.key))return false;
      event.preventDefault();setSelected(index=>p.matches.length?(index+(event.key==="ArrowDown"?1:-1)+p.matches.length)%p.matches.length:0);return true;
    },COMMAND_PRIORITY_HIGH);
    return()=>{insertFiles.current=null;plain();history();decorated();format();update();paste();enter();keys();composition.dispose();e.setRootElement(null);};
  },[]);
  useLayoutEffect(()=>{
    const e=editor.current!;
    e.setEditable(!disabled);
    // Refresh buttons created while the saved draft was still read-only.
    e.update(()=>{for(const key of Object.keys(e.getDecorators()))$getNodeByKey(key)?.markDirty();},{tag:"external"});
  },[disabled]);
  useLayoutEffect(()=>{
    const e=editor.current!;
    const same=e.getEditorState().read(()=>$getRoot().getTextContent()===value && (!files || JSON.stringify(files)===JSON.stringify($draftFiles())));
    if(same){
      // Session resources can arrive after the saved draft.
      if(document.activeElement!==root.current && e.getEditorState().read(()=>$isTextNode($getRoot().getFirstDescendant()) && Boolean(leadingCommand(value,commands)))) {
        e.update(()=>{$getRoot().clear().append($draftParagraph(value,commands,files));},{tag:"external"});
      }
      return;
    }
    e.update(()=>{$getRoot().clear().append($draftParagraph(value,commands,files));},{tag:"external",discrete:true,onUpdate:()=>e.dispatchCommand(CLEAR_HISTORY_COMMAND,undefined)});
    setMention(undefined);
  },[value,commands,files]);
  useEffect(()=>{
    if(requested.current===fileRequest)return;requested.current=fileRequest;
    if(!fileRequest||!workspaceId||disabled)return;
    const saved=lastSelection.current?.clone()??null;
    const frame=requestAnimationFrame(()=>editor.current!.focus(()=>editor.current!.update(()=>{
      const target=targetSelection(saved),node=target.anchor.getNode(),prefix=$isTextNode(node)?node.getTextContent().slice(0,target.anchor.offset):"";
      target.insertText((prefix&&!/\s$/.test(prefix)?" ":"")+"@");
    })));return()=>cancelAnimationFrame(frame);
  },[fileRequest]);
  const searchFiles = open && !slash;
  useEffect(()=>{setSelected(0);},[mention?.trigger,mention?.query]);
  useEffect(()=>{
    setPaths([]);setFileError("");if(!searchFiles){setFileLoading(false);return;}
    setFileLoading(true);const controller=new AbortController();const timer=setTimeout(()=>{
      void api<{matches:string[]}>(`/files/${workspaceId}?search=${encodeURIComponent(mention!.query)}`,undefined,"GET",controller.signal).then(result=>{
        const query=mention!.query.toLowerCase(),rank=(path:string)=>{const name=path.split("/").at(-1)!.toLowerCase();return name===query?0:name.startsWith(query)?1:name.includes(query)?2:path.toLowerCase().includes(query)?3:4;};
        if(!controller.signal.aborted)setPaths(result.matches.map(path=>path.replaceAll("\\","/")).sort((a,b)=>rank(a)-rank(b)||a.localeCompare(b)).slice(0,30));
      }).catch(error=>{if(!controller.signal.aborted)setFileError(error.message);}).finally(()=>{if(!controller.signal.aborted)setFileLoading(false);});
    },150);return()=>{clearTimeout(timer);controller.abort();};
  },[searchFiles,workspaceId,mention?.query]);
  useEffect(()=>{list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:"nearest"});},[selected]);
  return <div className={css.editorWrap} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node))close();}}>
    {open&&<section className={css.filePicker} aria-label={slash?t("调用指令"):t("引用项目文件")}>
      <header>{slash?<TerminalSquare size={14}/>:<FolderOpen size={14}/>}<span>{slash?t("可用指令"):t("项目文件")}</span><small>{slash?t("输入指令名称"):t("输入名称或路径")}</small></header>
      <div className={css.filePickerList} ref={list} role="listbox" id={id} aria-label={slash?t("指令搜索结果"):t("项目文件搜索结果")} aria-busy={loading}>
        {!loading&&!error&&matches.map((match,index)=><button type="button" role="option" id={`${id}-${index}`} aria-selected={selected===index} key={match.value} title={slash?"/"+match.value:match.value} onMouseDown={event=>event.preventDefault()} onPointerMove={()=>setSelected(index)} onClick={()=>choose(match.value)}>
          {slash?<TerminalSquare size={18}/>:<FileCode2 size={18}/>}<span>
            <strong>{match.label}{slash&&<code className={css.commandName}>{(match.label?" ":"")+"/"+match.value}</code>}</strong><small>{match.detail}</small>
          </span>{selected===index&&<kbd>↵</kbd>}
        </button>)}
        {(loading||error||!matches.length)&&<p role={error?"alert":"status"}>{loading?<><LoaderCircle size={14}/>{t("正在搜索文件…")}</>:error?t("无法搜索：{0}", error):slash?t("没有匹配的指令"):t("未找到匹配文件，试试文件名或路径。")}</p>}
      </div>
      <footer><span>{t("↑ ↓ 选择 · Enter 插入")}</span><span>{t("Esc 关闭")}</span></footer>
    </section>}
    <div ref={root} className={css.editor} role="textbox" aria-label={t("任务输入")} aria-multiline="true" aria-disabled={disabled} aria-autocomplete="list" aria-controls={open?id:undefined} aria-expanded={open} aria-activedescendant={open&&!loading&&matches[selected]?`${id}-${selected}`:undefined} contentEditable={!disabled} suppressContentEditableWarning/>
    {!value&&<div className={css.placeholder} aria-hidden="true">{placeholder}</div>}
    {Object.entries(decorators).map(([key,node])=>{const element=editor.current!.getElementByKey(key);return element?createPortal(node,element,key):null;})}
  </div>;
}
