import type {Edit,Entity} from '../../shared/api'
import {api,get,message} from '../api'
import {schemaStatement,type Change} from '../schema'
import {app,isView,same,type Connection,type Tab} from '../workspace/model'

export interface Target{p:Connection;db:string;item?:Entity;schema:string}
export type Operation=Change|{kind:'alias';name:string}|{kind:'import';name:string;edits:Edit[]}
export interface Plan{change:Operation;sql?:string;command?:string;alias?:string}
// Servers refuse sessions on a missing database, so dropping or renaming the one a profile signs in to would break that profile.
export async function checkSignIn({p,db}:Target,verb:'dropped'|'renamed'){
 let home=p.driver==='postgres'?p.databases[0]:''
 if(p.driver==='mysql'){
 const config=await api?.config(p.id)
 home=config?.uri?decodeURIComponent(new URL(config.uri).pathname.slice(1)):String(config?.settings?.db??'')
 }
 if(home===db)throw Error(p.name+' signs in through '+db+', so it can’t be '+verb+' from here. Edit the connection to use another database first.')
}
type Reach='table'|'schema'|'database'
const reach=(kind:Operation['kind']):Reach=>kind==='dropDatabase'||kind==='renameDatabase'?'database':kind==='renameSchema'?'schema':'table'
export function guard({p,db,item,schema}:Target,over:Reach='table',except?:Tab){
 const tabs=app.tabs.filter(t=>t!==except&&t.profile===p&&t.database===db&&(over==='database'||(over==='schema'?(t.design??t.object)?.schema===schema:item&&same(t.object,item))))
 // Designers of a renamed schema close, so their changes count as pending too.
 if(tabs.some(t=>t.sessionOpen||t.loading||t.draft||(over==='schema'||t.designer==='view')&&t.unsaved))throw Error('Finish pending edits and queries on this '+(over==='table'&&isView(item)?'view':over)+' first.')
 return tabs
}
export function plan(target:Target,change:Operation,alias?:string):Plan{
 const {p,db,item,schema}=target
 const {kind,name}=change
 guard(target,reach(kind))
 if((kind==='createDatabase'||kind==='renameDatabase'&&name!==db)&&p.databases.includes(name))throw Error('A database with that name already exists.')
 if((kind==='createSchema'||kind==='renameSchema'&&name!==schema)&&p.schemas.get(db)?.includes(name))throw Error('A schema with that name already exists.')
 if(kind==='alias'||kind==='import')return {change,alias}
 if(!name)throw Error('Enter a name first.')
 if(name===(kind==='rename'?item?.name:kind==='renameSchema'?schema:kind==='renameDatabase'?db:undefined))throw Error('Choose a different name.')
 if(p.driver==='mongo'){
 if(kind==='dropDatabase')return {change,command:JSON.stringify({dropDatabase:1},null,2)}
 if(kind==='drop')return {change,command:JSON.stringify({drop:name},null,2)}
 if(kind==='createDatabase'&&(!name||/[\0/\\. "$*<>:|?]/.test(name)||new TextEncoder().encode(name).length>63))throw Error('Enter a valid database name, without spaces, dots or symbols like / and $.')
 const collection=kind==='createDatabase'?change.collection:name
 if(!collection||/[\0$]/.test(collection))throw Error('Enter a valid collection name.')
 const command=item?{renameCollection:db+'.'+item.name,to:db+'.'+name,dropTarget:false}:{create:collection}
 return {change,command:JSON.stringify(command,null,2)}
 }
 const {driver}=p
 if(driver==='csv'||driver==='sqlite'&&!(kind==='drop'&&change.view))throw Error('Brrr can’t change tables here yet. Use a query instead.')
 const sql=schemaStatement(driver,db,{schema,original:item?.name,...change})
 return {change,sql,alias}
}
export async function apply(target:Target,review:Plan){
 const {p,db,item,schema}=target,{change,alias,sql,command}=review
 const {kind}=change,server=['createDatabase','dropDatabase','renameDatabase'].includes(kind)
 const related=guard(target,reach(kind)),scope={connection:p.id,database:db,schema,object:item?.name}
 if(sql)await get('query',{...scope,database:server?'':db,query:sql})
 else if(command){
 const result=await get('command',{...scope,database:kind==='rename'?'admin':kind==='createDatabase'?change.name:db,query:command})
 const reply=JSON.parse(String(result.rows[0][0]))
 if(reply.writeConcernError)throw Error(reply.writeConcernError.errmsg)
 }else if(change.kind==='import')await get('apply',{...scope,edits:change.edits})
 // A failed refresh must never invite retrying an already committed operation.
 try{
 if(server){
 if(kind==='dropDatabase'){app.remove(related);p.databases=p.databases.filter(x=>x!==db);p.objects.delete(db);app.alias(p,db,'')}
 if(kind==='renameDatabase'){
 const label=app.alias(p,db),{name}=change
 if(label!==db){app.alias(p,name,label);app.alias(p,db,'')}
 p.schemas.set(name,p.schemas.get(db)??[])
 if(p.objects.has(db))p.objects.set(name,p.objects.get(db)!)
 p.databases=p.databases.map(x=>x===db?name:x)
 for(const t of [...related,...app.closed])if(t.profile===p&&t.database===db)t.database=name
 if(app.last?.profile===p&&app.last.database===db)app.last.database=name
 p.objects.delete(db)
 }
 if(kind==='renameDatabase'){await api?.moveQueries(p.id,db,change.name!);await p.loadQueries()}
 p.databases=await get('databases',{connection:p.id})
 app.toast(kind==='renameDatabase'?db+' is now '+change.name+'.':change.name+(kind==='dropDatabase'?' was dropped.':' is ready. Open it in the explorer.'))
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
 if(kind==='renameSchema'){
 if(app.last?.profile===p&&app.last.database===db&&app.last.schema===schema)app.last.schema=change.name
 app.remove(related.filter(t=>t.designer))
 for(const t of related)if(t.object)t.object={...t.object,schema:change.name}
 app.toast(schema+' is now '+change.name+'.');return
 }
 if(kind==='dropSchema'){if(app.last?.profile===p&&app.last.database===db&&app.last.schema===change.name)app.last.schema=undefined;app.toast(change.name+' was dropped.');return}
 if(change.kind==='drop')return
 const name=['create','duplicate','rename'].includes(change.kind)?change.name:item?.name
 const updated=p.objects.get(db)?.find(o=>o.name===name&&(p.driver!=='postgres'||o.schema===schema))
 if(!updated)throw Error('Object missing from explorer')
 if(change.kind==='duplicate'||change.kind==='create'){app.filter='';app.open(p,db,updated);return}
 if(kind==='truncate')app.toast(item!.name+' is empty now.')
 // A view's designer would keep saving under the old name.
 if(kind==='rename')app.remove(related.filter(t=>t.designer))
 for(const t of related){
 if(t.designer)continue
 t.object=updated;t.structure=undefined;t.mode='results'
 if(t.browser){t.label=updated.name;t.described='';void t.preview(t.offset)}
 }
 }catch(e){app.toast('Saved. Refresh explorer: '+message(e))}
}
