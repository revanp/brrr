import type {Edit,Result} from '../../shared/api'

export const display=(value:unknown)=>value==null?'NULL':typeof value==='object'?JSON.stringify(value):String(value)
export function record(columns:string[],row:unknown[]){return Object.fromEntries(columns.map((c,j)=>[c,row[j]]))}
export function edits(original:Result,draft:Result){
 const result:(Edit&{i:number})[]=[]
 draft.rows.forEach((row,i)=>{
 const old=original.rows[i]
 const values=Object.fromEntries(row.flatMap((v,j)=>(old?old[j]!==v:v!==null)?[[original.columns[j],v]]:[]))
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
 const fields=new Set([...a.columns,...b.columns]),rows:unknown[][]=[]
 for(const id of new Set([...old.keys(),...latest.keys()])){
 const from=old.get(id),to=latest.get(id)
 if(!from||!to)rows.push([from?'Removed':'Added',JSON.parse(id),'—',from,to])
 else for(const field of fields)if(JSON.stringify(from[field])!==JSON.stringify(to[field]))rows.push(['Edited',JSON.parse(id),field,from[field],to[field]])
 }
 return {rows,columns:['Change',key,'Field','Baseline','Latest']}
}
