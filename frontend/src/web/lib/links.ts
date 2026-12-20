import { t } from "../i18n.ts";
import MarkdownIt from "markdown-it";

export type LinkTarget = { kind: "file"; path: string } | { kind: "web"; url: string };
const webAddress=/^(?:https?:\/\/|\/\/|www\.|(?:localhost|127\.0\.0\.1):\d+)/i;
export function resolveLink(value: string, base: string): LinkTarget | undefined {
  value=value.trim();if(!value||value.startsWith("#")||/[\0-\x1f\x7f]/.test(value))return;
  try {
    if(webAddress.test(value)){
      const url=new URL(value.startsWith("//")?"https:"+value:/^www\./i.test(value)?"https://"+value:/^https?:/i.test(value)?value:"http://"+value);
      if(!url.username&&!url.password)return {kind:"web",url:url.href};
      return;
    }
    if(/^[a-z][\w+.-]*:/i.test(value)&&!/^file:/i.test(value)&&!/^[a-z]:[/\\]/i.test(value))return;
    value=value.replace(/#L\d+(?:-L?\d+)?$/i,"").replace(/:\d+(?::\d+)?$/,"").replace(/\\/g,"/").replace(/%(?![a-f\d]{2})/gi,"%25");
    if(value.startsWith("~/"))return {kind:"file",path:decodeURIComponent(value)};
    const folder=encodeURI(base.replace(/\\/g,"/").replace(/\/?$/,"/")).replaceAll("#","%23").replaceAll("?","%3F");
    const root=folder.startsWith("//")?"file:"+folder:"file://"+(folder.startsWith("/")?"":"/")+folder;
    const target=/^file:/i.test(value)?value:/^[a-z]:\//i.test(value)?"file:///"+value:value;
    const url=new URL(target,root);if(url.protocol!=="file:")return;
    const path=(url.hostname&&url.hostname!=="localhost"?"//"+url.hostname:"")+decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i,"$1");
    if(!/[\0-\x1f\x7f]/.test(path))return {kind:"file",path};
  } catch { return; }
}

const markdown=new MarkdownIt({html:false,linkify:true,breaks:true});
const escape=markdown.utils.escapeHtml;
const linkStart=(target:LinkTarget)=>{
  if(target.kind==="web"){
    const url=escape(target.url);
    return '<a href="'+url+'" title="'+url+'" rel="noopener noreferrer">';
  }
  const path=escape(target.path);
  const folder=path.endsWith("/")||!/[.][^/]+$|\/(?:README|LICENSE|Dockerfile|Makefile)$/i.test(path);
  return '<a href="#" role="button" data-file-path="'+path+'" title="'+path+'"'+(folder?' data-folder':'')+'>';
};
const isFile=(value:string)=>/^(?:file:|[a-z]:[/\\]|[/\\]|~[/\\]|\.{1,2}[/\\]|[^\s/\\]+[/\\])|[^/\\\s]\.(?:txt|md|markdown|mdown|html?|css|scss|less|[cm]?jsx?|tsx?|jsonc?|ya?ml|toml|ini|conf|xml|csv|tsv|py|go|rs|java|[ch]|[ch]pp|cs|rb|php|sh|bash|zsh|ps1|bat|cmd|sql|vue|svelte|png|jpe?g|webp|gif|svg|ico|pdf|doc[xs]?|xlsx?|pptx?|zip)(?:#L\d+|:\d+(?::\d+)?)?$/i.test(value)||/^(?:README|LICENSE|Dockerfile|Makefile)$/i.test(value);
// Match only at a path boundary, so ./src/a.ts stays relative and URL paths stay inside their URL.
const nativePaths=/(?<![^\s（(【“"'：，、；])(?:file:\/\/|[a-z]:[/\\]|\.{1,2}[/\\]|~[/\\]|\/(?!\/)|[\p{L}\d_.-]+[/\\])[\p{L}\p{N}_./\\~%#+@=-]*(?::\d+(?::\d+)?)?(?=$|[\s，。：；、！？"'\x60),;）】”])/giu;
markdown.inline.ruler.before("text","native_path",(state,silent)=>{
  if(state.linkLevel)return false;
  nativePaths.lastIndex=state.pos;
  let match;
  do{match=nativePaths.exec(state.src);if(!match)return false;}
  while(!/^(?:[a-z]:|file:|[.~\/\\])|[\/\\]$|\.[\w]+(?::\d|#L|\.?$)/i.test(match[0]));
  const prefix=state.src.slice(state.pos,match.index);if(/[*_[\]<>!&\x60\n\\]/.test(prefix))return false;
  let path=match[0];
  // Keep the next word of a Windows name only when it continues a path component.
  if(/^[a-z]:[/\\]/i.test(path)&&!/\.\w+$/.test(path)){
    path+=/^(?: [\p{L}\p{N}_-]+(?:[/\\][\p{L}\p{N}_./\\~%#+@=-]*|\.\w+))+/u.exec(state.src.slice(nativePaths.lastIndex))?.[0]||"";
  }
  path=path.replace(/\.$/,"");
  if(path==="/")return false;
  if(!silent){if(prefix)state.push("text","",0).content=prefix;const open=state.push("link_open","a",1);open.attrs=[["href",path]];state.push("text","",0).content=path;state.push("link_close","a",-1);}
  state.pos=match.index+path.length;return true;
});
const fence=markdown.renderer.rules.fence!;
markdown.renderer.rules.fence=(tokens,i,options,env,self)=>{
  const language=escape(tokens[i].info.trim().split(/\s+/)[0]||t("代码"));
  return `<figure data-code-block><figcaption><span>${language}</span><button type="button" data-wrap-code aria-pressed="${env?.wrap??true}" aria-label="${t("长行自动换行")}" title="${t("长行自动换行")}"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h12M2 7h9.5a2.5 2.5 0 0 1 0 5H8m2-2-2 2 2 2M2 12h3"/></svg></button><button type="button" data-copy-code aria-label="${t("复制代码")}" aria-live="polite">${t("复制")}</button></figcaption>`+fence(tokens,i,options,env,self)+'</figure>';
};
markdown.renderer.rules.table_open=(tokens,i)=>{
  const columns=[];
  // Keep explicit Markdown alignments. Infer right alignment only for numeric columns.
  let column=0;
  for(let j=i+1;tokens[j].type!=="table_close";j++){
    const token=tokens[j];
    if(token.type==="tr_open")column=0;
    if(token.type==="th_open")columns.push({numeric:!token.attrGet("style"),values:0,cells:[token]});
    if(token.type==="td_open"){
      const col=columns[column++],value=tokens[j+1].content.trim();
      if(!col.numeric||!value||value==="—")continue;
      if(!/^(?:\p{Script=Han}{1,4}\s+)?[+−-]?[\d,.]+(?:\s*(?:%|ms|px|s|KB|MB|GB|\p{Script=Han}{1,4}))?$/iu.test(value)){col.numeric=false;continue;}
      col.values++;col.cells.push(token);
    }
  }
  for(const col of columns)if(col.numeric&&col.values)for(const cell of col.cells)cell.attrSet("style","text-align:right");
  const action=(attr:string,label:string)=>`<button type="button" ${attr} aria-label="${label}" title="${label}"></button>`;
  const copy=(format:string)=>action(`data-copy-table="${format}"`,t("复制表格为 {0}",format));
  return `<div data-table><div data-table-actions>${copy("CSV")}${copy("Markdown")}${action("data-expand-table",t("展开表格"))}</div><div data-md-table><table style="--columns:${columns.length}">\n`;
};
markdown.renderer.rules.table_close=()=>"</table></div></div>\n";
const code=markdown.renderer.rules.code_inline!;
markdown.renderer.rules.code_inline=(tokens,i,options,env,self)=>{
  const value=tokens[i].content,html=code(tokens,i,options,env,self);
  if(!env?.inLink&&/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)){
    return html+`<span data-color-swatch aria-hidden="true" style="background-color:${value}"></span>`;
  }
  const target=!env?.inLink&&(isFile(value)||webAddress.test(value))?resolveLink(value,String(env?.base||"/")):undefined;
  return target?linkStart(target)+html+"</a>":html;
};
markdown.renderer.rules.link_open=(tokens,i,_options,env)=>{
  const target=resolveLink(String(tokens[i].attrGet("href")||""),String(env?.base||"/"));
  if(env)env.inLink=true;
  return target?linkStart(target):"<a>";
};
// Local Markdown links often contain unescaped Windows separators or spaces.
// Keep the library parser for ordinary Markdown and web links.
markdown.inline.ruler.before("link","local_file_link",(state,silent)=>{
  const match=/^\[([^\]\n]+)\]\(((?:[^()\n]|\([^()\n]*\))+)\)/.exec(state.src.slice(state.pos));
  if(!match||match[2].startsWith("<")||!/[\\\s]|^file:/i.test(match[2])||/\s+["'].*["']$/.test(match[2]))return false;
  const target=resolveLink(match[2],String(state.env.base||"/"));if(target?.kind!=="file")return false;
  if(!silent){const open=state.push("link_open","a",1);open.attrs=[["href",match[2]]];state.push("text","",0).content=match[1];state.push("link_close","a",-1);}state.pos+=match[0].length;return true;
});
markdown.renderer.rules.link_close=(_tokens,_i,_options,env)=>{if(env)env.inLink=false;return "</a>";};
markdown.renderer.rules.image=(tokens,i,_options,env)=>{
  const label=escape(tokens[i].content||t("图片")),target=resolveLink(String(tokens[i].attrGet("src")||""),String(env?.base||"/"));
  if(env?.inLink||target?.kind!=="file")return label;
  return linkStart(target)+(/\.(?:png|jpe?g|gif|webp)$/i.test(target.path)?`<span data-md-image>${label}</span>`:label)+"</a>";
};
export function renderMarkdown(text:string,base:string,wrap=true){return markdown.render(text,{base,inLink:false,wrap});}
export function tableMarkdown(text:string,index:number){
  const lines=markdown.parse(text,{}).filter(token=>token.type==="table_open")[index]?.map;
  return lines?text.split(/\r\n?|\n/).slice(...lines).join("\n"):"";
}
// A blank line before a new top-level block ends the preceding block. Reference
// definitions can resolve links in earlier blocks, so those documents render whole.
export function stableMarkdownPrefix(text:string,base:string){
  const tokens=markdown.parse(text,{base}),lines=text.split("\n");
  for(let i=tokens.length-1;i>=0;i--){
    const token=tokens[i],line=token.map?.[0];
    if(token.level===0&&line&&lines[line-1]?.trim()===""&&lines[line]?.trim()){
      return lines.slice(0,line).join("\n").length+1;
    }
  }
  return 0;
}
export function markdownText(text:string){
  return markdown.parse(text,{}).map(block=>block.type==="inline"?(block.children||[]).map(token=>["text","code_inline","image"].includes(token.type)?token.content:["softbreak","hardbreak"].includes(token.type)?" ":"").join(""):block.type==="fence"||block.type==="code_block"?block.content:"").join(" ").replace(/\s+/g," ").trim();
}
