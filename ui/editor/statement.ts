import {MySQL,PostgreSQL,SQLDialect,SQLite} from '@codemirror/lang-sql'
import type {Driver} from '../../shared/api'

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
