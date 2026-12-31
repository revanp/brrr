import Papa from 'papaparse'
import type {Condition,Driver,Result} from '../../shared/api'
import {display,record} from './data'

/** Columns the server fills in by itself. MySQL's DEFAULT_GENERATED only means the default is an expression. */
export const generated=(extra:unknown)=>/generated \(|(?:virtual|stored) generated|identity \(always\)/i.test(String(extra))
/** Whether this text only stands for binary data, so saving it would store something else. */
export function binary(driver:Driver,type:string,value:unknown){
 if(typeof value!=='string')return false
 // The engine shows a SQLite BLOB as X'AABB', in a column of any type, and MySQL bytes that aren't text with replacement characters.
 return driver==='sqlite'?/^X'(?:[\dA-F]{2})*'$/.test(value):driver==='mysql'&&/blob|binary|^(bit|geometry|vector)/i.test(type)&&value.includes('\uFFFD')
}

// Spreadsheets need plain text, which can’t tell NULL or DEFAULT from an empty string, so the last copy is kept here.
let copied:{text:string;rows:unknown[][]}|undefined
// Some systems change line endings on the clipboard.
const plain=(text:string)=>text.replaceAll('\r\n','\n')
function cellsOf(text:string):(string|null|undefined)[][]{
 if(copied?.text===plain(text))return copied.rows.map(row=>row.map(v=>v==null?v:display(v)))
 const parsed=Papa.parse<string[]>(text.replace(/\r?\n$/,''),{delimiter:'\t'})
 return parsed.errors.length?[]:parsed.data
}
/** Rows from `saved` on are new, so only those can take DEFAULT. */
export function paste(text:string,data:Result,rows:number[],columns:number[],removed:number[],saved=data.rows.length){
 const values=cellsOf(text),width=values[0]?.length??0
 if(!width||values.some(row=>row.length!==width)||values.length>rows.length||width>columns.length)throw Error('Paste a rectangular range that fits the visible page.')
 const next=data.rows.slice()
 values.forEach((cells,i)=>{
 const index=rows[i]
 if(removed.includes(index))throw Error('Cannot paste into a deleted row.')
 if(index<saved&&cells.includes(undefined))throw Error('DEFAULT can only be pasted into a new row.')
 next[index]=next[index].slice()
 cells.forEach((v,j)=>next[index][columns[j]]=v)
 })
 return {...data,rows:next}
}

export function clipboard(format:string,columns:string[],rows:unknown[][],driver:Driver,table:string,schema?:string,types:string[]=[]){
 if(format==='JSON')return JSON.stringify(rows.map(row=>record(columns,row)),null,2)
 if(format==='SQL INSERT'){
 const mark=driver==='mysql'?'\x60':'"'
 const quote=(s:string)=>mark+s.replaceAll(mark,mark+mark)+mark
 const target=[schema,table].filter((s):s is string=>!!s).map(quote).join('.')
 const literal=(v:unknown,type:string)=>{
 if(v===null)return 'NULL'
 const value=display(v)
 if(binary(driver,type,v)){
 if(driver==='sqlite'&&/^$|blob/i.test(type))return value
 throw Error('Use Transfer data for binary values.')
 }
 if(value.includes('\0')||driver==='mysql'&&value.includes('\\'))throw Error('Use Transfer data for binary values or MySQL backslashes.')
 return "'"+value.replaceAll("'","''")+"'"
 }
 return rows.map(row=>{
 // SQLite has no DEFAULT keyword for a value, so such a column is left out.
 const given=columns.flatMap((c,i)=>row[i]===undefined?[]:[[quote(c),literal(row[i],types[i]??'')]])
 if(!given.length)return 'INSERT INTO '+target+(driver==='mysql'?' () VALUES ();':' DEFAULT VALUES;')
 return 'INSERT INTO '+target+' ('+given.map(g=>g[0]).join(', ')+') VALUES ('+given.map(g=>g[1]).join(', ')+');'
 }).join('\n')
 }
 if(format==='Markdown')return [columns,columns.map(()=>'---'),...rows].map(row=>'| '+row.map(c=>(c===undefined?'DEFAULT':display(c)).replaceAll('|','\\|').replaceAll('\n','<br>')).join(' | ')+' |').join('\n')
 // Papa would write a nested value as [object Object].
 const cells=rows.map(row=>row.map(v=>v!==null&&typeof v==='object'?display(v):v))
 if(format==='CSV')return Papa.unparse([columns,...cells])
 const text=Papa.unparse(cells,{delimiter:'\t'})
 copied={text:plain(text),rows}
 return text
}

export function related(rows:unknown[][],schema:string,table:string){
 const groups=new Map<string,{schema:string;table:string;source:string[];target:string[];reverse:boolean}>()
 for(const row of rows){
 const [key,a,from,x,b,to,y]=row.map(String)
 for(const reverse of [false,true]){
 if((reverse?b:a)!==schema||(reverse?to:from)!==table)continue
 const id=JSON.stringify([key,a,from,reverse])
 const group=groups.get(id)??{schema:reverse?a:b,table:reverse?from:to,source:[] as string[],target:[] as string[],reverse}
 group.source.push(reverse?y:x);group.target.push(reverse?x:y)
 groups.set(id,group)
 }
 }
 return [...groups.values()]
}
export function conditionsFor(link:ReturnType<typeof related>[number],columns:string[],row:unknown[]):Condition[]{
 return link.source.map((column,i)=>{
 const value=row[columns.indexOf(column)]
 if(value==null)throw Error('This record has no related value.')
 return {column:link.target[i],operator:'=',values:[String(value)]}
 })
}
