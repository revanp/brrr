import type {Edit,Entity} from '../../shared/api'
import {api,get,message} from '../api'
import {schemaStatement,type Change} from '../schema'
import {app,same,type Connection,type Tab} from '../workspace/model'

export interface Target{p:Connection;db:string;item?:Entity;schema:string}
export type Operation=Change|{kind:'alias';name:string}|{kind:'import';name:string;edits:Edit[]}
export interface Plan{change:Operation;sql?:string;command?:string;alias?:string}
// Servers refuse sessions on a missing database, so dropping the one a profile signs in to would break that profile.
export async function checkDroppable({p,db}:Target){
 let home=p.driver==='postgres'?p.databases[0]:''
 if(p.driver==='mysql'){
 const config=await api?.config(p.id)
 home=config?.uri?decodeURIComponent(new URL(config.uri).pathname.slice(1)):String(config?.settings?.db??'')
 }
 if(home===db)throw Error(p.name+' signs in through '+db+', so it can’t be dropped from here. Edit the connection to use another database first.')
}
export function guard({p,db,item}:Target,whole=false,except?:Tab){
 const tabs=app.tabs.filter(t=>t!==except&&t.profile===p&&t.database===db&&(whole||item&&same(t.object,item)))
 if(tabs.some(t=>t.loading||t.draft))throw Error('Finish pending edits and queries on this '+(whole?'database':'table')+' first.')
 return tabs
}
export function plan(target:Target,change:Operation,alias?:string):Plan{
 const {p,db,item,schema}=target
 const {kind,name}=change
 guard(target,kind==='dropDatabase')
 if(kind==='createDatabase'&&p.databases.includes(name))throw Error('A database with that name already exists.')
 if(kind==='createSchema'&&p.schemas.get(db)?.includes(name))throw Error('A schema with that name already exists.')
 if(kind==='alias'||kind==='import')return {change,alias}
 if(!name)throw Error('Enter a name first.')
 if(kind==='rename'&&name===item?.name)throw Error('Choose a different name.')
 if(p.driver==='mongo'){
 if(kind==='dropDatabase')return {change,command:JSON.stringify({dropDatabase:1},null,2)}
 if(kind==='createDatabase'&&(!name||/[\0/\\. "$*<>:|?]/.test(name)||new TextEncoder().encode(name).length>63))throw Error('Enter a valid database name, without spaces, dots or symbols like / and $.')
 const collection=kind==='createDatabase'?change.collection:name
 if(!collection||/[\0$]/.test(collection))throw Error('Enter a valid collection name.')
 const command=item?{renameCollection:db+'.'+item.name,to:db+'.'+name,dropTarget:false}:{create:collection}
 return {change,command:JSON.stringify(command,null,2)}
 }
 const sql=schemaStatement(p.driver,db,{schema,original:item?.name,...change})
 return {change,sql,alias}
}
export async function apply(target:Target,review:Plan){
 const {p,db,item,schema}=target,{change,alias,sql,command}=review
 const {kind}=change,server=kind==='createDatabase'||kind==='dropDatabase'
 const related=guard(target,kind==='dropDatabase'),scope={connection:p.id,database:db,schema,object:item?.name}
 if(sql)await get('query',{...scope,database:server?'':db,query:sql})
 else if(command){
 const result=await get('command',{...scope,database:item?'admin':kind==='createDatabase'?change.name:db,query:command})
 const reply=JSON.parse(String(result.rows[0][0]))
 if(reply.writeConcernError)throw Error(reply.writeConcernError.errmsg)
 }else if(change.kind==='import')await get('apply',{...scope,edits:change.edits})
 // A failed refresh must never invite retrying an already committed operation.
 try{
 if(server){
 if(kind==='dropDatabase'){app.remove(related);p.databases=p.databases.filter(x=>x!==db);p.objects.delete(db);app.alias(p,db,'')}
 p.databases=await get('databases',{connection:p.id})
 app.toast(change.name+(kind==='dropDatabase'?' was dropped.':' is ready. Open it in the explorer.'))
 return
 }
 if(alias!==undefined){app.alias(p,db,alias);return}
 if(change.kind==='drop'){
 const affected=related.filter(t=>t.browser||t.designer)
 related.forEach(t=>{t.object=undefined;t.mode='results';t.structure=undefined})
 if(app.active&&affected.includes(app.active)){
 const next=app.tabs.findLast(t=>!affected.includes(t)&&t.profile===p&&t.database===db)
 if(next)app.select(next)
 }
 app.remove(affected)
 }
 await p.load(db)
 if(kind==='createSchema'){app.filter='';app.toast(change.name+' is ready in '+app.alias(p,db)+'.');return}
 if(kind==='dropSchema'){app.toast(change.name+' was dropped.');return}
 if(change.kind==='drop')return
 const name=['create','duplicate','rename'].includes(change.kind)?change.name:item?.name
 const updated=p.objects.get(db)?.find(o=>o.name===name&&(p.driver!=='postgres'||o.schema===schema))
 if(!updated)throw Error('Object missing from explorer')
 if(change.kind==='duplicate'||change.kind==='create'){app.filter='';app.open(p,db,updated);return}
 for(const t of related){
 t.object=updated;t.structure=undefined;t.mode='results'
 if(t.browser){t.label=updated.name;void t.preview(t.offset)}
 }
 }catch(e){app.toast('Saved. Refresh explorer: '+message(e))}
}
