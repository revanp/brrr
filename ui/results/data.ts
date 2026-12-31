import type {Condition,Edit,Operator,Result} from '../../shared/api'

export const display=(value:unknown)=>value==null?'NULL':typeof value==='object'?JSON.stringify(value):String(value)
export const plural=(n:number,one:string)=>n+' '+one+(n===1?'':'s')
/** A JOIN can return the same name twice, so later ones get a number: id, id (2). */
export function names(columns:string[]){
 const taken=new Set<string>()
 return columns.map(c=>{
 let name=c
 for(let n=2;taken.has(name);n++)name=c+' ('+n+')'
 taken.add(name)
 return name
 })
}
export function record(columns:string[],row:unknown[]){return Object.fromEntries(names(columns).map((c,j)=>[c,row[j]]))}
/** Positions of the rows on screen. The filter above a query result only hides them. */
export function shown(data:Result,filter:string){
 const needle=filter.toLowerCase()
 return data.rows.flatMap((row,i)=>!needle||row.some(v=>display(v).toLowerCase().includes(needle))?[i]:[])
}
/** The part of a list from `a` to `b`, in either direction. */
export function between(list:number[],a:number,b:number){
 const x=list.indexOf(a),y=list.indexOf(b)
 return x<0?[]:y<0?[a]:list.slice(Math.min(x,y),Math.max(x,y)+1)
}
type Kind='text'|'number'|'time'|'boolean'|'other'
export function kindOf(declared:string):Kind{
 // SQLite reports types the way they were written, such as decimal(9,2).
 const type=declared.replace(/\s*\(.*/,'')
 if(/^(bool|boolean)$/.test(type))return 'boolean'
 if(/^((big|small|medium|tiny)?int\d?|integer|float\d?|real|double|decimal|numeric|money|oid|year|bit)$/i.test(type))return 'number'
 if(/^(date|time|timetz|datetime|timestamp|timestamptz|interval)$/.test(type))return 'time'
 return /(json|xml|bytea|blob|binary|geometry|vector|point|\[\])/.test(type)?'other':'text'
}
const operators:Record<Operator,string>={'=':'is','!=':'is not',contains:'contains',starts:'starts with','<':'less than','<=':'at most','>':'greater than','>=':'at least',between:'between',in:'is one of',null:'is NULL',notnull:'is not NULL'}
const compared:Operator[]=['=','!=','<','<=','>','>=','between','in','null','notnull']
const offered:Record<Kind,Operator[]>={number:compared,time:compared,text:['contains','starts',...compared],boolean:['=','!=','null','notnull'],other:['contains','starts','null','notnull']}
export const operatorsFor=(type:string)=>offered[kindOf(type)].map((value):[Operator,string]=>[value,operators[value]])
/** Keeps what was typed when the operator changes, with as many fields as the new one needs. */
export function withOperator(c:Condition,operator:Operator):Condition{
 const count=operator==='null'||operator==='notnull'?0:operator==='between'?2:1
 return {...c,operator,values:Array.from({length:count},(_,i)=>c.values[i]??'')}
}
/** `removed` holds indexes of rows in `original`; new rows always come after those. */
export function edits(original:Result,draft:Result&{removed?:number[]}){
 const result:(Edit&{i:number})[]=[]
 draft.rows.forEach((row,i)=>{
 const old=original.rows[i]
 if(old&&draft.removed?.includes(i)){result.push({i,values:{},before:record(original.columns,old),remove:true});return}
 const values=Object.fromEntries(row.flatMap((v,j)=>(old?old[j]!==v:v!==undefined)?[[original.columns[j],v]]:[]))
 if(!old||Object.keys(values).length)result.push({i,values,before:old&&record(original.columns,old)})
 })
 return result
}
export function documents(data:Result){
 const docs:Record<string,unknown>[]=data.rows.map(r=>JSON.parse(String(r[0])))
 const columns=[...new Set(docs.flatMap(d=>Object.keys(d)))]
 return {columns,rows:docs.map(d=>columns.map(c=>d[c])),docs}
}
/** MongoDB answers a write that failed or matched nothing as if it had worked. */
export function writeProblem(command:string,reply:string){
 const {n,writeErrors}=JSON.parse(reply) as {n?:number;writeErrors?:{errmsg:string}[]}
 if(writeErrors?.length)return writeErrors.map(e=>e.errmsg).join('\n')+(n?'\n'+n+' other documents were saved.':'')
 // Only the command that Edit document prepares compares the whole document.
 if(n===0&&command.includes('"$$ROOT"'))return 'This document was changed or deleted after you opened it, so nothing was saved. Open it again to edit the latest version.'
}
export function compare(a:Result,b:Result,key:string){
 const byKey=(r:Result)=>new Map(r.rows.map(row=>[JSON.stringify(row[r.columns.indexOf(key)]),record(r.columns,row)]))
 const old=byKey(a),latest=byKey(b)
 if(!key||old.size!==a.rows.length||latest.size!==b.rows.length)return
 const fields=new Set([...names(a.columns),...names(b.columns)]),rows:unknown[][]=[]
 for(const id of new Set([...old.keys(),...latest.keys()])){
 const from=old.get(id),to=latest.get(id)
 if(!from||!to)rows.push([from?'Removed':'Added',JSON.parse(id),'—',from,to])
 else for(const field of fields)if(JSON.stringify(from[field])!==JSON.stringify(to[field]))rows.push(['Edited',JSON.parse(id),field,from[field],to[field]])
 }
 return {rows,columns:['Change',key,'Field','Baseline','Latest']}
}
