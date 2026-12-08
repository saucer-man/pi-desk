import { read, set_cptable, utils, type CellObject } from "xlsx";
import * as codepages from "xlsx/dist/cpexcel";

set_cptable(codepages);
const maxRows=200, maxColumns=50;
type PreviewCell={text:string;rowSpan?:number;colSpan?:number};
export type SheetPreview={
  sheets:{name:string;index:number}[];index:number;columns:string[];
  rows:(PreviewCell|null)[][];truncated:boolean;
};

function display(cell?:CellObject) {
  if(!cell)return "";
  if(cell.f&&(cell.t==="z"||cell.v==null))return "="+cell.f;
  return cell.w??utils.format_cell(cell);
}

function preview(base64:string, selected:number):SheetPreview {
  // SheetJS also accepts plain text as CSV. Only accept Excel containers and legacy BIFF here.
  const header=atob(base64.slice(0,12));
  if(!/^(?:PK\x03\x04|\xd0\xcf\x11\xe0|\x09[\x00\x02\x04\x08])/.test(header))throw Error("invalid workbook");
  const options={type:"base64" as const,sheetRows:maxRows+1,sheetStubs:true,cellHTML:false};
  const workbook=read(base64,{...options,sheets:selected});
  const sheets=workbook.SheetNames.map((name,index)=>({name,index})).filter(({index})=>!workbook.Workbook?.Sheets?.[index]?.Hidden);
  if(!sheets.length)throw Error("没有可预览的工作表。");
  const {name,index}=sheets.find(sheet=>sheet.index===selected)??sheets[0];
  const sheet=workbook.Sheets[name]??read(base64,{...options,sheets:index}).Sheets[name];
  if(!sheet)throw Error("invalid worksheet");

  const ref=sheet["!fullref"]??sheet["!ref"];
  const end=ref?utils.decode_range(ref).e:{r:-1,c:-1};
  const merges=sheet["!merges"]??[];
  for(const merge of merges){end.r=Math.max(end.r,merge.e.r);end.c=Math.max(end.c,merge.e.c);}
  const columns=Array.from({length:Math.min(maxColumns,end.c+1)},(_,c)=>utils.encode_col(c));
  const rows:(PreviewCell|null)[][]=Array.from({length:Math.min(maxRows,end.r+1)},(_,r)=>
    columns.map(col=>({text:display(sheet[col+(r+1)])})));
  for(const {s,e} of merges){
    const anchor=rows[s.r]?.[s.c];
    if(!anchor||anchor.rowSpan)continue;
    const bottom=Math.min(e.r,rows.length-1),right=Math.min(e.c,columns.length-1);
    anchor.rowSpan=bottom-s.r+1;anchor.colSpan=right-s.c+1;
    for(let r=s.r;r<=bottom;r++)for(let c=s.c;c<=right;c++)if(r!==s.r||c!==s.c)rows[r][c]=null;
  }
  return {sheets,index,columns,rows,truncated:end.r>=maxRows||end.c>=maxColumns};
}

self.onmessage=({data}:MessageEvent<{base64:string;index:number}>)=>{
  try{self.postMessage(preview(data.base64,data.index));}
  catch(error){
    const message=error instanceof Error?error.message:"";
    self.postMessage({error:/password|encrypt/i.test(message)?"此工作簿已加密，无法预览。":
      message==="没有可预览的工作表。"?message:"无法读取此 Excel 文件。"});
  }
};
