import {MySQL,PostgreSQL,SQLDialect,SQLite} from '@codemirror/lang-sql'
import type {Driver,Result} from '../../shared/api'

// CodeMirror's MySQL dialect reads \' as the end of a string, which splits statements in the wrong place.
const mysql=SQLDialect.define({...MySQL.spec,backslashEscapes:true})
export const dialectOf=(driver:Driver)=>driver==='mysql'?mysql:driver==='postgres'?PostgreSQL:SQLite

/** Whether an UPDATE or DELETE has no WHERE of its own. One in a string, comment or subquery doesn't count. */
export function unfiltered(driver:Driver,sql:string):boolean{
 let found=false
 dialectOf(driver).language.parser.parse(sql).iterate({enter({name,node,from,to}){
 if(found)return false
 const text=sql.slice(from,to)
 // The body of a DO block or function.
 if(name==='String'&&text.startsWith('$')){
 const tag=text.indexOf('$',1)+1
 found=unfiltered(driver,text.slice(tag,-tag))
 }
 if(name!=='Keyword'||!/^(update|delete)$/i.test(text))return
 const before=node.prevSibling
 // FOR UPDATE, ON DELETE, DO UPDATE, ON DUPLICATE KEY UPDATE and MERGE's THEN UPDATE.
 if(before&&/^(for|on|do|key|then)$/i.test(sql.slice(before.from,before.to)))return
 let next=node.nextSibling
 while(next&&!(next.name==='Keyword'&&/^where$/i.test(sql.slice(next.from,next.to))))next=next.nextSibling
 found=!next
 }})
 return found
}

/** Whether to ask before running this on Production: anything that isn't clearly a read. */
export function mayWrite(driver:Driver,sql:string){
 if(/\b(drop|delete|truncate|alter|update|insert|create|grant|revoke|into)\b/i.test(sql))return true
 return dialectOf(driver).language.parser.parse(sql).topNode.getChildren('Statement').some(({from,to})=>{
 const [word]=/[a-z]+/i.exec(sql.slice(from,to).replace(/^(?:\s|--.*|#.*|\/\*[^]*?\*\/)+/,''))??[]
 return !!word&&!/^(select|show|explain|describe|desc|values|table|with|use|begin|start|commit|rollback)$/i.test(word)
 })
}

type Node=ReturnType<typeof mysql.language.parser.parse>['topNode']
const words=(sql:string,node:Node)=>{
 const out:string[]=[]
 for(let child=node.firstChild;child;child=child.nextSibling)if(!child.name.endsWith('Comment'))out.push(sql.slice(child.from,child.to).toLowerCase())
 return out
}
/** Server drivers return a result set for both reads and DML with RETURNING. */
export function countReturning(driver:Driver,sql:string,results:Result[]){
 if(driver==='sqlite'||!results.some(r=>r.columns.length)||!/\breturning\b/i.test(sql))return true
 const statements=dialectOf(driver).language.parser.parse(sql).topNode.getChildren('Statement')
 .map(node=>words(sql,node)).filter(list=>list.some(word=>word!==';'))
 if(statements.length!==results.length)return false
 for(const [i,list] of statements.entries()){
 const result=results[i]
 if(!result.columns.length||!list.includes('returning'))continue
 const verb=list[0]==='with'?list.find(word=>/^(select|insert|update|delete|merge|replace|values|table)$/.test(word)):list[0]
 if(verb&&/^(insert|update|delete|merge|replace)$/.test(verb)){
 if(result.more&&result.returned===undefined)return false
 result.affected=result.returned??result.rows.length
 }
 }
 return true
}
/** How many blocks these words open and don't close, as in BEGIN … IF … THEN … END IF; … END. */
function depth(list:string[]){
 let open=0
 list.forEach((word,i)=>{
 const next=list[i+1]??''
 if(word==='end')open--
 else if(list[i-1]==='end')return
 else if(word==='begin'||word==='case'||word==='loop'||word==='while')open++
 else if(word==='repeat'&&!next.startsWith('('))open++
 else if(word==='if'&&next!=='exists'&&next!=='not'&&list.includes('then',i))open++
 })
 return open
}
const routine=(list:string[])=>list[0]==='create'&&/^(trigger|procedure|function|event)$/.test(list.find(w=>/^(table|view|index|schema|database|type|user|role|trigger|procedure|function|event)$/.test(w))??'')||list[0]==='begin'&&list[1]==='not'
/** The statement at a position. The body of a trigger or procedure belongs to it, although its parts end in semicolons too. */
export function statementAt(driver:Driver,sql:string,at:number,end=at){
 if(end!==at)return sql.slice(at,end)
 const all=dialectOf(driver).language.parser.parse(sql).topNode.getChildren('Statement')
 for(let i=0;i<all.length;i++){
 const {from}=all[i],first=words(sql,all[i])
 let {to}=all[i]
 if(routine(first)){
 let open=depth(first)
 while(open>0&&i+1<all.length){i++;open+=depth(words(sql,all[i]));to=all[i].to}
 // Without its END there's no telling where the body stops.
 if(open>0&&at>=from)return
 }
 if(from<=at&&to>=at)return sql.slice(from,to)
 }
}
