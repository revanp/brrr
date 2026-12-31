import type {Entity} from '../../shared/api'
import {get,message} from '../api'
import {app,same,type Connection,type Tab} from '../workspace/model'
import {alterations,Problem,statements,type Changes,type Design,type Trigger} from './design'
import {guard} from './operations'
import {fromMysql,fromPostgres,pgQuery} from './read'

const run=(t:Tab,query:string)=>get('query',{connection:t.profile.id,database:t.database,query})
const read=(t:Tab)=>readTable(t.profile,t.database,t.object!)
export async function readTable(p:Connection,database:string,{schema,name}:Entity):Promise<Design>{
 const run=(query:string)=>get('query',{connection:p.id,database,query})
 if(p.driver==='postgres'){
 const found=(await run(pgQuery(schema,name))).rows[0]
 if(!found)throw Error('This table isn’t on the server anymore.')
 return fromPostgres(schema,name,JSON.parse(String(found[0])))
 }
 const id=(value:string)=>'`'+value.replaceAll('`','``')+'`',text=(value:string)=>"'"+value.replaceAll('\\','\\\\').replaceAll("'","''")+"'"
 const [table,triggers]=await Promise.all([run('SHOW CREATE TABLE '+id(database)+'.'+id(name)),
 run('SELECT TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT, DEFINER FROM information_schema.TRIGGERS WHERE EVENT_OBJECT_SCHEMA='+text(database)+' AND EVENT_OBJECT_TABLE='+text(name)+' ORDER BY TRIGGER_NAME')])
 return fromMysql(schema,name,String(table.rows[0][1]),triggers.rows.map(r=>r.map(String)))
}
function show(t:Tab,design:Design){t.untouched=JSON.stringify(design);t.design=design}
export async function loadDesign(t:Tab){
 if(t.loading)return
 t.loading=true;t.error=''
 try{show(t,await read(t))}catch(e){t.error=message(e)}finally{t.loading=false}
}
function report(t:Tab,e:unknown){
 t.error=message(e)
 if(e instanceof Problem)t.section=e.section
}
export async function createTable(t:Tab){
 const d=t.design,{profile:p,database:db}=t
 if(!d||t.loading)return
 t.error=''
 try{
 const list=statements(p.driver as 'postgres'|'mysql',db,d)
 t.loading=true
 // PostgreSQL runs statements sent together as one transaction, so a failure leaves nothing behind.
 if(p.driver==='postgres')await run(t,list.join('\n'))
 else for(const sql of list){
 const table=!d.created
 await run(t,sql)
 if(table)d.created=true
 else d.triggers.shift()
 }
 }catch(e){
 t.loading=false;report(t,e)
 if(d.created)t.section='triggers'
 return
 }
 t.loading=false
 const name=d.name.trim(),schema=p.driver==='postgres'?d.schema.trim():undefined
 app.filter='';app.remove([t])
 try{
 await p.load(db)
 const item=p.objects.get(db)?.find(o=>o.name===name&&(schema===undefined||o.schema===schema))
 if(item)app.open(p,db,item)
 app.toast(name+' was created.')
 }catch(e){app.toast('Created. Refresh explorer: '+message(e))}
}
export const original=(t:Tab):Design=>JSON.parse(t.untouched)
// Every insert moves the MySQL counter, which isn't a change to the design.
const stamp=(d:Design)=>JSON.stringify({...d,was:{...d.was,options:{...d.was!.options,start:''}}})
// A trigger is dropped before its replacement is made, so an account that can't keep its definer must not start.
async function checkDefiners(t:Tab){
 const before=original(t).triggers.map(x=>JSON.stringify(x)),changed=t.design!.triggers.filter(x=>x.definer&&!before.includes(JSON.stringify(x)))
 if(!changed.length)return
 const me=String((await run(t,'SELECT CURRENT_USER()')).rows[0][0]),other=changed.find(x=>x.definer!==me)
 if(!other)return
 const grants=(await run(t,'SHOW GRANTS')).rows.join('\n')
 if(!/\b(?:SUPER|SET_USER_ID|SET_ANY_DEFINER|SET USER)\b|ALL PRIVILEGES ON \*\.\*/.test(grants))throw new Problem('triggers','“'+(other.was??other.name)+'” runs as '+other.definer+', and your account can’t recreate it that way. Change it with that account or an administrator’s.')
}
/** Works out what to run, or explains in the tab why it can't yet. */
export async function prepareChanges(t:Tab):Promise<Changes|undefined>{
 if(!t.design||t.loading)return
 t.error='';t.loading=true
 try{
 guard({p:t.profile,db:t.database,item:t.object,schema:''},'table',t)
 const changes=alterations(t.profile.driver as 'postgres'|'mysql',t.database,original(t),t.design)
 if(stamp(await read(t))!==stamp(original(t)))throw Error('This table changed on the server since you opened it. Reload it, then make your changes again.')
 if(t.profile.driver==='mysql')await checkDefiners(t)
 return changes
 }catch(e){report(t,e)}finally{t.loading=false}
}
/** Throws when nothing was saved. The tab explains a timeout, whose outcome is unknown. When only MySQL triggers failed, the tab keeps them and says so. */
export async function applyChanges(t:Tab,{steps}:Changes){
 const {profile:p,database:db}=t,d=t.design!,item=t.object
 const pending:string[]=[]
 let saved=0,failure=''
 t.loading=true
 try{
 for(const {sql,undo} of steps){
 await run(t,sql)
 if(undo)pending.unshift(undo)
 else{pending.length=0;saved++}
 }
 }catch(e){
 failure=message(e)
 if(failure.startsWith('database request timed out')){
 t.loading=false
 t.error='The server is taking longer than 30 seconds and may still finish this change. Wait a moment, then reload the table to see whether it was saved.'+(pending.length?'\nIf it wasn’t, run this to put back what was replaced: '+pending.join(' '):'')
 return
 }
 for(const sql of pending)try{await run(t,sql)}catch(err){failure+='\nWe also couldn’t put this back ('+message(err)+'): '+sql}
 if(!saved){t.loading=false;throw Error(failure,{cause:e})}
 }
 try{
 const name=d.name.trim()
 await p.load(db)
 const updated=p.objects.get(db)?.find(o=>o.name===name&&(p.driver!=='postgres'||o.schema===d.schema))
 if(!updated)throw Error('Object missing from explorer')
 for(const other of app.tabs)if(other!==t&&other.profile===p&&other.database===db&&same(other.object,item)){
 other.object=updated;other.structure=undefined;other.mode='results'
 if(other.browser){other.label=name;other.described='';void other.preview(other.offset)}
 }
 t.object=updated;t.label=name
 const fresh=await read(t),triggers=d.triggers
 show(t,fresh)
 if(failure){
 const names=fresh.triggers.map(x=>x.name)
 t.design!.triggers=triggers.map((x):Trigger=>({...x,was:x.was&&names.includes(x.was)?x.was:names.includes(x.name.trim())?x.name.trim():undefined}))
 t.section='triggers';t.error='The table was saved, but a trigger wasn’t. '+failure
 }else app.toast(name+' was saved.')
 }catch(e){t.error='Saved, but we couldn’t reload the table: '+message(e)}finally{t.loading=false}
}
