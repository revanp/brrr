import type {Entity,Result} from '../../shared/api'
import {get,message} from '../api'
import {identifier,replaceView} from '../schema'
import {guard} from '../tables/operations'
import {app,same,type Connection,type Tab} from '../workspace/model'
import {pgViewQuery,previewView,saveView,viewFromMongo,viewFromMysql,viewFromPostgres,viewFromSqlite,type Definition,type Saving,type View,type ViewDriver} from './design'

const PREVIEW=50
const literal=(value:string)=>"'"+value.replaceAll("'","''")+"'"
const GONE='This view isn’t on the server anymore.'
const UNREADABLE='This view uses something the form can’t show, so edit it as SQL instead.'
const run=(t:Tab,query:string)=>get(t.mongo?'command':'query',{connection:t.profile.id,database:t.database,query})
/** The statement that made the view, as MySQL and SQLite keep it. SQLite adds the view's triggers. */
async function source(p:Connection,database:string,{name}:Entity):Promise<string[]>{
 const run=(query:string)=>get('query',{connection:p.id,database,query})
 if(p.driver==='mysql')return [String((await run('SHOW CREATE VIEW '+identifier('mysql',database)+'.'+identifier('mysql',name))).rows[0][1])]
 const rows=(await run(`SELECT sql FROM sqlite_schema WHERE type='view' AND name=${literal(name)} OR type='trigger' AND lower(tbl_name)=lower(${literal(name)}) ORDER BY type='trigger', name`)).rows
 if(!rows.length)throw Error(GONE)
 return rows.map(r=>String(r[0]))
}
const read=(t:Tab)=>readView(t.profile,t.database,t.object!)
export async function readView(p:Connection,database:string,item:Entity):Promise<Definition>{
 const {name,schema}=item,run=(query:string)=>get(p.driver==='mongo'?'command':'query',{connection:p.id,database,query})
 if(p.driver==='postgres'){
 const found=(await run(pgViewQuery(schema,name))).rows[0]
 if(!found)throw Error(GONE)
 return viewFromPostgres(schema,name,JSON.parse(String(found[0])))
 }
 if(p.driver==='mongo'){
 const reply=JSON.parse(String((await run(JSON.stringify({listCollections:1,filter:{name,type:'view'}}))).rows[0][0])),options=reply.cursor.firstBatch[0]?.options
 if(!options)throw Error(GONE)
 return viewFromMongo(name,options)
 }
 const [sql,...triggers]=await source(p,database,item),found=p.driver==='mysql'?viewFromMysql(name,sql):viewFromSqlite(name,sql,triggers)
 if(!found)throw Error(UNREADABLE)
 return found
}
function show(t:Tab,{view,body}:Definition){
 t.untouched=JSON.stringify(view);t.view=view
 t.text=t.content=body;t.state=undefined;t.version++
}
export async function loadView(t:Tab){
 if(t.loading)return
 t.loading=true;t.error=''
 try{show(t,await read(t))}catch(e){t.error=message(e)}finally{t.loading=false}
}
/** For a view the form can't show: opens it as a statement that saves it again when run. */
export async function openSql(t:Tab){
 const [sql]=await source(t.profile,t.database,t.object!),name=t.object!.name
 app.add(t.profile,t.database,undefined,t.profile.driver==='mysql'?replaceView(sql):sql,name+'.sql').once=true
}
const before=(t:Tab):Definition|undefined=>t.object&&{view:JSON.parse(t.untouched) as View,body:t.text}
export const planView=(t:Tab)=>saveView(t.profile.driver as ViewDriver,t.database,{view:t.view!,body:t.content},before(t))
export async function preview(t:Tab){
 if(t.loading||!t.view||!t.profile.connected)return
 let query=''
 try{query=previewView(t.profile.driver as ViewDriver,t.view,t.content,PREVIEW)}catch(e){t.error=message(e);return}
 await t.execute(async(run):Promise<Result>=>{
 const scope={connection:t.profile.id,database:t.database,query,run}
 if(!t.mongo)return (await get('run',scope))[0]
 const reply=JSON.parse(String((await get('command',scope)).rows[0][0]))
 return {columns:['Document'],rows:reply.cursor.firstBatch.map((d:unknown)=>[JSON.stringify(d)])}
 })
}
/** Works out what to run, or explains in the tab why it can't yet. */
export async function prepareView(t:Tab):Promise<Saving|undefined>{
 if(t.loading||!t.view)return
 t.error='';t.loading=true
 try{
 const saving=planView(t),was=before(t)
 if(was){
 guard({p:t.profile,db:t.database,item:t.object,schema:''},'table',t)
 const now=await read(t)
 if(now.body!==was.body||JSON.stringify(now.view)!==t.untouched)throw Error('This view changed on the server since you opened it. Reload it, then make your changes again.')
 }
 return saving
 }catch(e){t.error=message(e)}finally{t.loading=false}
}
/** Throws when nothing was saved. */
export async function applyView(t:Tab,{text}:Saving){
 const {profile:p,database:db}=t,item=t.object,name=t.view!.name.trim(),{schema}=t.view!
 t.loading=true
 try{if(text)await run(t,text)}finally{t.loading=false}
 // A failed refresh must never read as a failed save.
 try{
 if(!item)app.remove([t])
 await p.load(db)
 const saved=p.objects.get(db)?.find(o=>o.name===name&&(p.driver!=='postgres'||o.schema===schema))
 if(!saved)throw Error('Object missing from explorer')
 if(item){
 for(const other of app.tabs)if(other!==t&&other.profile===p&&other.database===db&&same(other.object,item)){
 other.structure=undefined;other.mode='results'
 if(other.browser)void other.preview(other.offset)
 }
 show(t,await read(t))
 }else{app.filter='';app.open(p,db,saved)}
 app.toast(name+(item?' was saved.':' was created.'))
 }catch(e){
 if(item)t.error='Saved, but we couldn’t reload the view: '+message(e)
 else app.toast('Created. Refresh explorer: '+message(e))
 }
}
/** Runs a materialized view's query again. `aside` keeps the old rows readable meanwhile. */
export async function refreshView(p:Connection,db:string,item:Entity,aside:boolean){
 app.toast('Refreshing '+item.name+'…')
 await get('query',{connection:p.id,database:db,query:'REFRESH MATERIALIZED VIEW '+(aside?'CONCURRENTLY ':'')+identifier('postgres',item.schema)+'.'+identifier('postgres',item.name)+';'})
 for(const t of app.tabs)if(t.browser&&t.profile===p&&t.database===db&&same(t.object,item))void t.preview(t.offset)
 app.toast(item.name+' is up to date.')
}
