import {bookmarks,previousSession} from './session'
import { configure,makeAutoObservable,observable } from 'mobx'
import type {ReactNode} from 'react'
import type {EditorState} from '@codemirror/state'
import type {Condition,Diagram,Entity,Order,Profile,Result,SavedQuery,Scope} from '../../shared/api'
import {newDesign,type Design,type Section} from '../tables/design'
import {newView,type View} from '../views/design'
import type {Access} from '../users/changes'
import {api,ask,get,message,mod,request} from '../api'
import {isLocal} from '../engines'
import {packFind,unpackFind} from '../editor/saved'
import {related} from '../results/range'

configure({enforceActions:'never'})
export class Connection {
 safety={environment:'',readOnly:false}
 connected=false
 opened=false
 databases:string[]=[]
 schemas=observable.map<string,string[]>([],{deep:false})
 objects=observable.map<string,Entity[]>([],{deep:false})
 failed=observable.map<string,string>()
 // Columns by database, then schema, for completion in the editor. Each schema is read when a query needs it.
 fields=observable.map<string,Map<string,Diagram>>()
 queries:SavedQuery[]=[]
 constructor(public profile:Profile){
 makeAutoObservable(this)
 }
 get id(){return this.profile.id}
 get driver(){return this.profile.driver}
 get name(){return this.profile.name}
 get folder(){return this.profile.folder}
 // Projects often reuse names like “staging”, so say which folder it’s in.
 get title(){return [this.safety.environment,this.folder,this.name].filter(Boolean).join(' / ')}
 async load(database:string){
 if(!database)return
 this.failed.delete(database)
 try{
 const [items,schemas]=await Promise.all([get('objects',{connection:this.id,database}),this.driver==='postgres'?this.listSchemas(database):[]])
 if(this.connected){this.schemas.set(database,schemas);this.objects.set(database,items);this.fields.delete(database)}
 }catch(e){this.failed.set(database,message(e));throw e}
 }
 async loadFields(database:string,schema:string){
 if(!this.fields.has(database))this.fields.set(database,observable.map<string,Diagram>([],{deep:false}))
 const known=this.fields.get(database)!
 if(known.has(schema))return
 known.set(schema,[])
 // Without them the editor still completes table names.
 try{known.set(schema,await get('diagram',{connection:this.id,database,schema}))}catch{}
 }
 async loadQueries(){this.queries=await api?.queries(this.id)??[]}
 // Objects only reveal schemas that hold a table, so empty ones are listed separately.
 async listSchemas(database:string):Promise<string[]>{
 const query="SELECT coalesce(json_agg(nspname ORDER BY nspname),'[]') FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname<>'information_schema' AND has_schema_privilege(oid,'USAGE')"
 try{return JSON.parse(String((await get('query',{connection:this.id,database,query})).rows[0][0]))}catch{return []}
 }
 async columns(database:string,item:Entity):Promise<Result>{
 return get('structure',{connection:this.id,database,schema:item.schema,object:item.name})
 }
 async indexes(database:string,item:Entity):Promise<Result>{
 return get('indexes',{connection:this.id,database,schema:item.schema,object:item.name})
 }
 async foreignKeys(database:string,item:Entity):Promise<Result>{
 return get('foreignKeys',{connection:this.id,database,schema:item.schema,object:item.name})
 }
}

/** A result with changes that aren’t saved yet. `removed` holds the indexes of rows to delete. */
export interface Draft extends Result{removed?:number[]}
export class Tab{
 manual=false
 sessionOpen=false
 transactionSince=0
 transactionRows:number|null=0
 managedRun=false
 get transactionCount(){return this.transactionRows===null?'Affected row count unavailable':this.transactionRows+(this.transactionRows===1?' row affected':' rows affected')}
 async finish(action:'commit'|'rollback'|'releaseSession'){
 if(this.loading)return false
 if(!this.sessionOpen)return true
 this.loading=true
 try{
 await get(action,{...this.scope,session:this.id})
 if(action!=='releaseSession')app.toast(action==='commit'?'Transaction committed.':'Transaction rolled back.')
 this.error=''
 this.stopped=false
 if(action==='rollback'||action==='releaseSession'&&this.transactionSince){
 this.result=undefined
 this.results=[]
 this.affected=0
 }
 this.sessionOpen=action!=='releaseSession'
 this.transactionSince=this.transactionRows=0
 return true
 }catch(e){
 if(action!=='releaseSession'){
 this.sessionOpen=false
 this.transactionSince=this.transactionRows=0
 }
 this.error=message(e)+(action==='commit'?' Verify the outcome before retrying.':'')
 app.toast(this.error)
 return false
 }finally{this.loading=false}
 }
 pinned=false
 cursor=-1
 started=0
 designer:''|'table'|'view'|'users'=''
 design?:Design
 view?:View
 access?:Access
 // Goes up when a view is read again, so its editor starts over with the new text.
 version=0
 section:Section='fields'
 // The design as it was read, to tell whether it changed.
 untouched=''
 readonly id=crypto.randomUUID()
 state?:EditorState
 result?:Result
 // Every result of the last run that has columns. `result` is the one on screen.
 results:Result[]=[]
 // Rows changed by that run, over all its statements.
 affected=0
 structure?:Result
 indexes?:Result
 foreignKeys?:Result
 draft?:Draft
 undo:(Draft|undefined)[]=[]
 redo:(Draft|undefined)[]=[]
 stage(next?:Draft){
 this.undo.push(this.draft)
 if(this.undo.length>30)this.undo.shift()
 this.redo=[]
 this.draft=next
 }
 rewind(back:boolean){
 const [from,to]=back?[this.undo,this.redo]:[this.redo,this.undo]
 if(!from.length||!this.editable)return
 to.push(this.draft);this.draft=from.pop()
 }
 // The name of the file it’s saved in, and what that file holds.
 saved?:string
 stored=''
 // What the editor holds, and what it held when there was nothing to save.
 content:string
 clean:string
 // Its text only prepares one change, so there’s nothing left to save once that ran.
 once=false
 checkpoint?:Result
 frozen=''
 // Which result of the run the checkpoint came from, so it’s compared with the same one later.
 frozenAt=0
 loading=false
 running=''
 stopping=false
 stopped=false
 error=''
 elapsed=0
 offset=0
 // How a table tab reads its table. The filter applies once it’s asked for, so it’s kept apart from what is being typed.
 size=50
 order?:Order
 conditions:Condition[]=[]
 any=false
 applied:{conditions:Condition[];any:boolean}={conditions:[],any:false}
 // Kept while a page fails to load, so its filter can still be corrected.
 fields:{name:string;type:string}[]=[]
 mode:'structure'|'results'='results'
 operation:'query'|'command'='query'
 sort=''
 limit=50
 filter=''
 inspect?:boolean
 index=0
 cell=-1
 // Where a selection of several cells started, as row and column. It ends at `index` and `cell`.
 anchor?:[number,number]
 // Columns and foreign keys of the table, for the grid. `described` is the shape they were read for.
 info:unknown[][]=[]
 links:ReturnType<typeof related>=[]
 described=''
 position='Ln 1, Col 1'
 constructor(public profile:Connection,public database:string,public label:string,public text:string,public object?:Entity,public browser=false){
 this.content=this.clean=text
 makeAutoObservable(this,{state:false,undo:observable.shallow,redo:observable.shallow,result:observable.ref,results:observable.ref,structure:observable.ref,indexes:observable.ref,foreignKeys:observable.ref,draft:observable.ref,checkpoint:observable.ref,object:observable.ref,applied:observable.ref,fields:observable.ref,order:observable.ref,info:observable.ref,links:observable.ref})
 }
 get unsaved(){return !!this.draft||!!this.access?.changed||!!this.design&&JSON.stringify(this.design)!==this.untouched||!!this.view&&(this.content!==this.text||JSON.stringify(this.view)!==this.untouched)}
 // The text that goes to disk.
 get body(){
 const {content,object,sort,limit}=this
 return this.mongo&&this.operation==='query'&&object?packFind({collection:object.name,filter:content,sort,limit}):content
 }
 get dirty(){
 if(this.designer||this.browser&&!this.mongo)return false
 return this.saved===undefined?!!this.content.trim()&&this.content!==this.clean:this.body!==this.stored
 }
 get mongo(){return this.profile.driver==='mongo'}
 get scope():Scope{return {database:this.database,connection:this.profile.id,schema:this.object?.schema,object:this.object?.name}}
 get latest(){return this.checkpoint?this.results[this.frozenAt]:this.result}
 get current(){return this.mode==='structure'?this.structure:this.draft??this.result}
 get editable(){return !this.profile.safety.readOnly&&this.browser&&!this.mongo&&this.profile.driver!=='csv'&&this.object?.kind.toLowerCase()==='base table'&&this.mode==='results'&&!this.loading&&!!this.result?.columns.length}
 async execute(operation:(run:string)=>Promise<Result|Result[]>,mode:'structure'|'results'='results'){
 if(this.loading||this.draft)return
 this.undo=[];this.redo=[];this.mode=mode; this.loading=true; this.error=''; this.stopping=this.stopped=false
 const run=mode==='results'?this.running=crypto.randomUUID():''
 const start=this.started=performance.now()
 try{
 const reply=await operation(run),all=Array.isArray(reply)?reply:[reply]
 if(mode==='structure')this.structure=all[0]
 else{
 this.results=all.filter(r=>r.columns.length)
 this.affected=all.reduce((sum,r)=>sum+(r.affected??0),0)
 this.result=this.results[0]??{columns:[],rows:[],affected:this.affected}
 }
 }catch(e){
 this.error=message(e)
 if(mode==='structure')this.structure=undefined
 else{this.result=undefined;this.results=[];this.stopped=this.error.startsWith('Query stopped')}
 }finally{this.running='';this.elapsed=Math.round(performance.now()-start);this.loading=false}
 }
 async stop(){
 if(!this.running||this.stopping)return
 this.stopping=true
 try{if(!await get('cancel',{run:this.running}))this.stopping=false}catch(e){this.stopping=false;app.toast(message(e))}
 }
 /** False when another query already has this name. */
 async save(name:string,replace=false){
 const {body,content,database,profile:p}=this
 if(!api||!await api.saveQuery(p.id,{database,name},body,replace))return false
 for(const t of app.linked(p,{database,name}))if(t!==this)t.unlink()
 this.saved=this.label=name;this.stored=body;this.clean=content
 await p.loadQueries()
 return true
 }
 // Its file is gone or holds another query now, so this tab has the only copy.
 unlink(){this.saved=undefined;this.clean=''}
 show(result:Result){this.result=result;this.index=0;this.anchor=undefined;this.mode='results';this.error=''}
 preview(offset=0){
 if(!this.object||this.loading||this.draft)return
 this.offset=offset;this.index=0;this.cell=-1;this.anchor=undefined
 const {size:limit,order,applied}=this
 return this.execute(async run=>{
 const page=await get('preview',{...this.scope,offset,limit,order,...applied,run})
 if(page.columns.length&&!this.mongo)this.fields=page.columns.map((name,i)=>({name,type:page.types?.[i]??''}))
 return page
 })
 }
 /** Reads them once, and again after Refresh or when the columns changed, not for every page. */
 async describe(){
 const {scope,result}=this
 if(!this.browser||!this.object||!result||this.mongo||this.profile.driver==='csv')return
 const shape=JSON.stringify([scope,result.columns,result.types])
 if(this.described===shape)return
 this.described=shape;this.info=[];this.links=[]
 const [links,info]=await Promise.allSettled([get('relations',scope),get('structure',scope)])
 if(this.described!==shape)return
 if(links.status==='fulfilled'&&!links.value.more)this.links=related(links.value.rows,scope.schema??'',scope.object!)
 if(info.status==='fulfilled')this.info=info.value.rows
 // The next page tries again.
 if(links.status==='rejected'||info.status==='rejected')this.described=''
 }
 sortBy(column:string){
 const {order}=this
 this.order=order?.column!==column?{column,descending:false}:order.descending?undefined:{column,descending:true}
 return this.preview()
 }
 resize(size:number){this.size=size;return this.preview()}
 applyFilter(){
 this.applied={any:this.any,conditions:this.conditions.map(c=>({...c,values:conditionValues(c)}))}
 return this.preview()
 }
 clearFilter(){this.conditions=[];this.any=false;return this.applyFilter()}
 showStructure(){
 const item=this.object
 if(!item)return
 return this.execute(async()=>{
 const [cols,idx,fks]=await Promise.all([
 this.profile.columns(this.database,item),
 this.profile.indexes(this.database,item).catch(()=>({columns:['index_name','definition','kind'],rows:[]})),
 this.profile.foreignKeys(this.database,item).catch(()=>({columns:['constraint_name','definition','kind'],rows:[]})),
 ])
 this.indexes=idx
 this.foreignKeys=fks
 return cols
 },'structure')
 }
 freeze(){
 if(!this.result?.columns?.length)return app.toast('Run a query first.')
 this.checkpoint=structuredClone(this.result);this.frozenAt=Math.max(this.results.indexOf(this.result),0);this.frozen=new Date().toLocaleTimeString()
 app.toast('Checkpoint saved')
 }
}
/** “One of” is typed as a single text, separated by commas. */
export function conditionValues({operator,values}:Condition){
 return operator==='in'?(values[0]??'').split(',').map(v=>v.trim()).filter(Boolean):[...values]
}
export interface Run {profile:Connection;database:string;item?:Entity;operation:Tab['operation'];sort:string;limit:number;query:string;time:string;status:string}
export interface Place {profile:Connection;database:string;schema?:string}
export interface Guide {connect:boolean;table:boolean;query:boolean;closed:boolean}
let timer:number
class Workspace{
 profiles=new Map<string,Connection>()
 tabs:Tab[]=[]
 closed:Tab[]=[]
 pending=previousSession()
 keepSession(on:boolean){
 localStorage.setItem('restore',on?'1':'0')
 if(on)return
 localStorage.removeItem('session')
 // Tabs read at startup would still open at the next connect.
 this.pending=[]
 }
 remember(){
 if(localStorage.getItem('restore')==='1')localStorage.setItem('session',JSON.stringify([...bookmarks(this.tabs,this.active),...this.pending]))
 }
 async restore(p:Connection){
 const items=this.pending.filter(x=>x.profile===p.id)
 this.pending=this.pending.filter(x=>x.profile!==p.id)
 let active:Tab|undefined,last=this.active,chosen:{tab?:Tab}|undefined
 // Loading takes a while, so the user may have gone to another tab in the meantime.
 const notice=()=>{if(this.active!==last){chosen={tab:this.active};last=this.active}}
 for(const item of items){
 const db=item.database
 if(!p.databases.includes(db))continue
 try{
 if(!p.objects.has(db))await p.load(db)
 let tab:Tab
 if(item.saved){
 if(this.tabsOf(p,{name:item.saved,database:db}).length)continue
 const text=await api!.readQuery(p.id,{name:item.saved,database:db})
 notice()
 tab=this.showQuery(p,{name:item.saved,database:db},text,item.cursor)
 last=this.active
 }else{
 const entity=p.objects.get(db)?.find(o=>same(o,item.item))
 if(!entity)continue
 notice()
 tab=this.add(p,db,entity,undefined,entity.name,true)
 last=tab;tab.size=item.size
 await tab.preview(item.offset)
 }
 tab.pinned=item.pinned;tab.cursor=item.cursor
 if(item.active)active=tab
 }catch{this.toast('Could not restore a tab on '+p.title)}
 }
 notice()
 if(!chosen){if(active)this.select(active)}
 else if(chosen.tab)this.select(chosen.tab)
 else this.active=undefined
 }
 // Without an active tab, the Objects tab is showing.
 active?:Tab
 filter=''
 connecting=''
 notice=''
 history:Run[]=[]
 modal:ReactNode=null
 // Shown on top of any dialog, to ask about unsaved work.
 prompt:ReactNode=null
 firstRun=false
 last?:Place
 loaded?:boolean
 guide=JSON.parse(localStorage.getItem('guide')??'null') as Guide|null
 // Profiles only name the folder they’re in, so this list is what keeps empty folders.
 kept=JSON.parse(localStorage.getItem('folders')??'[]') as string[]
 aliases=observable.map<string,string>()
 serial=0
 constructor(){
 makeAutoObservable(this,{modal:observable.ref,prompt:observable.ref},{autoBind:true})
 }
 get folders(){return [...new Set([...this.kept,...[...this.profiles.values()].flatMap(p=>p.folder??[])])].toSorted((a,b)=>a.localeCompare(b,undefined,{numeric:true}))}
 // The connection to talk about when no database is chosen yet.
 get host(){
 const last=this.last?.profile
 return last?.connected&&this.profiles.get(last.id)===last?last:[...this.profiles.values()].find(p=>p.connected)
 }
 // Where new queries go: the database last chosen in the explorer or by switching tabs.
 get place():Place|undefined{
 const {last,host,active}=this
 if(last&&host===last.profile&&host.databases.includes(last.database))return last
 if(active)return this.placeOf(active)
 const database=host&&[...host.objects.keys()][0]
 return host&&database!==undefined?{profile:host,database}:undefined
 }
 placeOf(tab:Tab):Place{
 const {profile,database,object}=tab,last=this.last
 return {profile,database,schema:object?.schema||(last?.profile===profile&&last.database===database?last.schema:undefined)}
 }
 get online(){return this.place?.profile??this.host}
 get welcome(){return this.loaded===undefined||this.firstRun}
 skip(){this.startGuide();this.firstRun=false;localStorage.setItem('skipped','1')}
 startGuide(){if(!this.guide)this.saveGuide({connect:false,table:false,query:false,closed:false})}
 saveGuide(guide:Guide){this.guide=guide;localStorage.setItem('guide',JSON.stringify(guide))}
 guideStep(step:'connect'|'table'|'query'){
 if(!this.guide||this.guide.closed||this.guide[step])return
 const next={...this.guide,[step]:true}
 next.closed=next.connect&&next.table&&next.query
 this.saveGuide(next)
 if(next.closed)this.toast('You’re all set. Press '+mod+' K to find anything.')
 }
 async init(){
 try{for(const profile of await api?.profiles()??[]){
 const p=new Connection(profile)
 if(api?.safety)p.safety=await api.safety(p.id)
 this.profiles.set(p.id,p)
 }this.firstRun=!this.profiles.size&&!localStorage.getItem('skipped');this.loaded=true}catch(e){this.loaded=false;this.toast(message(e))}
 }
 toast(text:string,time=4300){this.notice=text;clearTimeout(timer);timer=window.setTimeout(()=>this.notice='',time)}
 close(){this.modal=null}
 alias(p:Connection,db:string,value?:string){
 const key=JSON.stringify(['databaseLabel',p.id,db])
 if(value!==undefined){localStorage.setItem(key,value);this.aliases.set(key,value)}
 return (this.aliases.get(key)??localStorage.getItem(key))||db
 }
 select(tab:Tab){this.active=tab;this.last=this.placeOf(tab);tab.profile.opened=true}
 add(p:Connection,db:string,item?:Entity,text=p.driver==='mongo'?'{}':'',label='Query '+ ++this.serial,browser=false){
 const t=new Tab(p,db,label,text,item,browser);this.tabs.push(t);this.select(t)
 // A database’s menu works before it was ever opened.
 if(!p.objects.has(db))p.load(db).catch(e=>this.toast(message(e)))
 return t
 }
 design(p:Connection,db:string,schema:string){
 const t=this.add(p,db,undefined,'','New table')
 t.designer='table';t.design=newDesign(schema);t.untouched=JSON.stringify(t.design)
 }
 designView(p:Connection,db:string,schema:string,materialized=false){
 const t=this.add(p,db,undefined,p.driver==='mongo'?'[]':'','New view')
 t.designer='view';t.section='definition';t.view=newView(schema,{materialized});t.untouched=JSON.stringify(t.view)
 }
 /** One tab per connection shows who can sign in to it. */
 users(p:Connection){
 const open=this.tabs.find(t=>t.designer==='users'&&t.profile===p),place=this.place
 if(open)return this.select(open)
 this.add(p,p.driver==='mongo'?'admin':place?.profile===p?place.database:p.databases[0]??'',undefined,'','Users of '+p.name).designer='users'
 }
 edit(p:Connection,db:string,item:Entity){
 const open=this.tabs.find(t=>t.designer&&t.profile===p&&t.database===db&&same(t.object,item))
 if(open){this.select(open);return}
 const t=this.add(p,db,item,'',item.name)
 t.designer=isView(item)?'view':'table'
 if(t.designer==='view')t.section='definition'
 }
 query(text?:string,label?:string){
 const at=this.place,t=this.active
 if(at)return this.add(at.profile,at.database,t?.profile===at.profile&&t.database===at.database?t.object:undefined,text,label)
 }
 tabsOf(p:Connection,{database,name}:SavedQuery){return this.tabs.filter(t=>t.profile===p&&t.database===database&&t.saved===name)}
 // Closed tabs can come back, so they have to follow what happens to their query.
 linked(p:Connection,{database,name}:SavedQuery){return [...this.tabs,...this.closed].filter(t=>t.profile===p&&t.database===database&&t.saved===name)}
 reopen(){
 const tab=this.closed.shift()
 if(!tab?.profile.connected||this.profiles.get(tab.profile.id)!==tab.profile)return
 const open=tab.saved!==undefined&&!tab.dirty&&this.tabsOf(tab.profile,{database:tab.database,name:tab.saved})[0]
 if(open)return this.select(open)
 this.tabs.push(tab);this.select(tab)
 }
 async openQuery(p:Connection,query:SavedQuery){
 const [open]=this.tabsOf(p,query)
 if(open)this.select(open)
 else this.showQuery(p,query,await api!.readQuery(p.id,query))
 }
 private showQuery(p:Connection,query:SavedQuery,text:string,cursor=-1){
 const {database,name}=query,find=p.driver==='mongo'?unpackFind(text):undefined
 const item=find&&(p.objects.get(database)?.find(o=>o.name===find.collection)??{name:find.collection,schema:'',kind:'collection'})
 const t=this.add(p,database,item,find?find.filter:text,name)
 if(find){t.sort=find.sort;t.limit=find.limit}else if(t.mongo)t.operation='command'
 t.cursor=cursor;t.saved=name;t.stored=t.body
 return t
 }
 async renameQuery(p:Connection,query:SavedQuery,to:string){
 await api!.renameQuery(p.id,query,to)
 for(const t of this.linked(p,query))t.saved=t.label=to
 await p.loadQueries()
 }
 async removeQuery(p:Connection,query:SavedQuery){
 const tabs=this.tabsOf(p,query)
 if(!await ask('Delete the saved query '+query.name+'? This can’t be undone.'+(tabs.length?' Its open tab stays, unsaved.':'')))return
 await api!.removeQuery(p.id,query)
 this.linked(p,query).forEach(t=>t.unlink())
 await p.loadQueries()
 }
 remove(list:Tab[]){
 this.tabs=this.tabs.filter(t=>!list.includes(t))
 if(this.active&&list.includes(this.active)){
 const next=this.tabs.at(-1)
 this.active=next
 if(next)this.last=this.placeOf(next)
 }
 }
 // Shows what’s in a database or schema on the Objects tab.
 browse(p:Connection,database:string,schema?:string){this.last={profile:p,database,schema};this.active=undefined}
 async database(p:Connection,db:string){
 // PostgreSQL keeps tables in schemas, so opening one of those shows the list instead.
 if(p.driver!=='postgres')this.browse(p,db)
 else this.last={profile:p,database:db}
 try{if(!p.objects.has(db))await p.load(db)}catch(e){this.toast(message(e))}
 }
 open(p:Connection,db:string,item:Entity){
 const t=this.tabs.find(t=>t.profile===p&&t.database===db&&t.browser&&same(t.object,item))
 this.guideStep('table')
 if(t)this.select(t)
 else void this.add(p,db,item,p.driver==='mongo'?'{}':'',item.name,true).preview()
 }
 async connect(p:Connection,missing:()=>void){
 if(this.connecting)return
 this.connecting=p.id
 try{
 if(!p.connected){
 const reply=await request('connect',{connection:p.id})
 if(reply.needsURI){missing();return}
 p.objects.clear()
 }
 p.connected=true;p.opened=true
 this.last={profile:p,database:''}
 p.databases=await get('databases',{connection:p.id})
 p.loadQueries().catch(e=>this.toast(message(e)))
 this.guideStep('connect')
 // A file only has one database, so there’s nothing to choose.
 if(isLocal(p.driver))await this.database(p,p.databases[0])
 await this.restore(p)
 }catch(e){this.toast(message(e))}
 finally{this.connecting=''}
 }
 async releaseTabs(tabs:Tab[]){
 for(const t of tabs){
 if(t.managedRun||t.sessionOpen&&t.loading){this.toast('Wait for the transaction to finish or stop it.');return false}
 if(t.transactionSince&&!await ask('Roll back the open transaction in '+t.label+' on '+t.profile.title+' / '+t.database+'? Cancel to review or commit it first.'))return false
 }
 for(const t of tabs)if(t.sessionOpen&&!await t.finish('releaseSession'))return false
 return true
 }
 async disconnect(p:Connection,db?:string){
 const tabs=this.tabs.filter(t=>t.profile===p&&(db===undefined||t.database===db))
 if(this.connecting||tabs.some(t=>t.loading))return this.toast('Wait for active operations.')
 if(tabs.length&&!await ask((db===undefined?'Disconnect from '+p.title:'Close '+db)+' and close '+tabs.length+(tabs.length===1?' tab':' tabs')+'? Unsaved queries and edits will be lost.'))return
 try{
 if(!await this.releaseTabs(tabs))return
 if(db===undefined){
 await get('disconnect',{connection:p.id})
 p.connected=p.opened=false;p.databases=[];p.objects.clear()
 }else{
 p.objects.delete(db)
 if(this.last?.profile===p&&this.last.database===db)this.last={profile:p,database:''}
 }
 this.closed=this.closed.filter(t=>t.profile!==p)
 this.remove(tabs)
 }catch(e){this.toast(message(e))}
 }
 keepFolders(names=this.folders){this.kept=names;localStorage.setItem('folders',JSON.stringify(names))}
 async arrange(folders:Record<string,string|null>){
 this.keepFolders()
 await api?.arrange(folders)
 for(const [id,folder] of Object.entries(folders)){
 const p=this.profiles.get(id)
 if(p)p.profile={...p.profile,folder:folder??undefined}
 }
 }
 // Moves everything in a folder to another name, or out of it, and drops the old name.
 async renameFolder(old:string,name:string|null){
 const members=[...this.profiles.values()].filter(p=>p.folder===old)
 if(members.length)await this.arrange(Object.fromEntries(members.map(p=>[p.id,name])))
 this.keepFolders([...this.folders.filter(f=>f!==old&&f!==name),...(name?[name]:[])])
 }
 async forget(p:Connection){
 const tabs=this.tabs.filter(t=>t.profile===p)
 if(this.connecting===p.id||tabs.some(t=>t.loading))throw Error('Wait for active operations.')
 const saved=(await api?.queries(p.id)??[]).length
 if(!api||!await ask('Remove '+p.title+' from Brrr'+(tabs.length?' and close '+tabs.length+(tabs.length===1?' tab':' tabs'):'')+'? '+(saved?(saved===1?'Its saved query is':'Its '+saved+' saved queries are')+' deleted too. ':'')+(isLocal(p.driver)?'Your files aren’t touched.':'The databases on the server aren’t touched.')))return false
 if(!await this.releaseTabs(tabs))return false
 await api.remove(p.id)
 this.keepFolders()
 this.remove(tabs);this.profiles.delete(p.id)
 this.pending=this.pending.filter(x=>x.profile!==p.id)
 return true
 }
 async refresh(){
 const t=this.active,p=this.online,at=this.place;if(!p)return
 try{
 p.databases=await get('databases',{connection:p.id})
 await p.loadQueries()
 if(at)await p.load(at.database)
 if(t?.browser){t.described='';await t.preview(t.offset)}
 }catch(e){this.toast(message(e))}
 }
}
export const app=new Workspace()
export const isView=(item?:Entity)=>/view$/i.test(item?.kind??'')
export const same=(a?:Entity,b?:Entity)=>a?.name===b?.name&&a?.schema===b?.schema
