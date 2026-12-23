import type {Edit,Entity} from '../../shared/api'
import {get,message} from '../api'
import {schemaStatement,type Change} from '../schema'
import {app,same,type Connection} from '../workspace/model'

export interface Target{p:Connection;db:string;item?:Entity;schema:string}
export type Operation=Change|{kind:'alias';name:string}|{kind:'import';name:string;edits:Edit[]}
export interface Plan{change:Operation;sql?:string;command?:string;confirm?:string;alias?:string}
export async function metadata({p,db,item}:Target,key:'indexes'|'foreignKeys'){
 if(!item)return []
 return (await get(key,{connection:p.id,database:db,schema:item.schema,object:item.name})).rows.map(r=>r.map(String))
}
function guard({p,db,item}:Target){
 const tabs=app.tabs.filter(t=>item&&t.profile===p&&t.database===db&&same(t.object,item))
 if(tabs.some(t=>t.loading||t.draft))throw Error('Finish pending edits and queries on this table first.')
 return tabs
}
export function plan(target:Target,change:Operation,alias?:string):Plan{
 guard(target)
 const {p,db,item,schema}=target
 const {kind,name}=change
 if(kind==='alias'||kind==='import')return {change,alias}
 if(kind==='rename'&&name===item?.name||kind==='column'&&name===change.column)throw Error('Choose a different name.')
 if(p.driver==='mongo'){
 if(!name||/[\0$]/.test(name))throw Error('Enter a valid collection name.')
 const command=item?{renameCollection:db+'.'+item.name,to:db+'.'+name,dropTarget:false}:{create:name}
 return {change,command:JSON.stringify(command,null,2)}
 }
 const sql=schemaStatement(p.driver,db,{schema,original:item?.name,...change})
 const confirm=kind==='drop'?item?.name:kind==='dropColumn'?change.column:kind==='dropIndex'||kind==='dropForeign'?name:undefined
 return {change,sql,confirm,alias}
}
export async function apply(target:Target,review:Plan){
 const {p,db,item,schema}=target,{change,alias,sql,command}=review
 const related=guard(target),scope={connection:p.id,database:db,schema,object:item?.name}
 if(sql)await get('query',{...scope,query:sql})
 else if(command){
 const result=await get('command',{...scope,database:item?'admin':db,query:command})
 const reply=JSON.parse(String(result.rows[0][0]))
 if(reply.writeConcernError)throw Error(reply.writeConcernError.errmsg)
 }else if(change.kind==='import')await get('apply',{...scope,edits:change.edits})
 // A failed refresh must never invite retrying an already committed operation.
 try{
 if(alias!==undefined){app.alias(p,db,alias);return}
 if(change.kind==='drop'){
 const affected=related.filter(t=>t.browser)
 related.forEach(t=>{t.object=undefined;t.mode='results';t.structure=undefined})
 if(app.active&&affected.includes(app.active)){
 const next=app.tabs.findLast(t=>!affected.includes(t)&&t.profile===p&&t.database===db)
 if(next)app.select(next);else app.add(p,db)
 }
 app.remove(affected)
 }
 await p.load(db)
 if(change.kind==='drop')return
 const name=['create','duplicate','rename'].includes(change.kind)?change.name:item?.name
 const updated=p.objects.get(db)?.find(o=>o.name===name&&(p.driver!=='postgres'||o.schema===(change.kind==='create'?change.schema:schema)))
 if(!updated)throw Error('Object missing from explorer')
 if(change.kind==='duplicate'||change.kind==='create'){app.filter='';app.open(p,db,updated);return}
 for(const t of related){
 t.object=updated;t.structure=undefined;t.mode='results'
 if(t.browser){t.label=updated.name;void t.preview(t.offset)}
 }
 }catch(e){app.toast('Saved. Refresh explorer: '+message(e))}
}
