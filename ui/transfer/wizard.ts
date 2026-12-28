import {makeAutoObservable,observable} from 'mobx'
import type {Driver,Entity,SavedTransfer,TransferProgress} from '../../shared/api'
import {api,get,message} from '../api'
import {app,type Connection} from '../workspace/model'
import {convertType,type Engine} from './convert'
import {describe,engineOf,gather,kindOf,listSources,type End,type Ready} from './load'
import {cased,defaults,planTransfer,replaced,type Input,type Item,type Options,type Plan} from './plan'

export type Page='ends'|'objects'|'review'|'run'
export type Which='from'|'to'
export interface Track {state:'waiting'|'stopped'|TransferProgress['state'];rows:number;refused:number}
interface Stored {
 from:{connection:string;database:string;schema:string};to:{connection:string;database:string;schema:string}
 file:boolean;format:Engine;items:Item[];options:Options
}
const LOG_LIMIT=500
const sources=(p:Connection)=>({database:p.driver==='postgres'?'':p.databases.length===1?p.databases[0]:'',schema:''})

/** One transfer, from choosing where to until it's done. */
export class Wizard{
 page:Page='ends'
 panel:''|'options'|'save'|'load'=''
 from:End={database:'',schema:''}
 to:End={database:'',schema:''}
 file=false
 format:Engine='postgres'
 // What the server says about each side.
 about=observable.map<Which,[string,string][]>([],{deep:false})
 entities:Entity[]=[]
 items:Item[]=[]
 options:Options={...defaults}
 input?:Input
 read=0
 typed=''
 busy=false
 error=''
 // Which side the object list was read from, so going back and forth keeps the choices.
 listed=''
 run=''
 stopping=false
 tracks:Track[]=[]
 log:string[]=[]
 outcome:''|'done'|'stopped'|'failed'=''
 constructor(){makeAutoObservable(this,{entities:observable.ref,input:observable.ref},{autoBind:true})}

 get connections(){return [...app.profiles.values()]}
 get mongo(){return this.from.p?.driver==='mongo'}
 fits(which:Which,p:Connection){
 if(which==='from')return true
 return p.driver!=='csv'&&(!this.from.p||(p.driver==='mongo')===this.mongo)
 }
 private complete(end:End):end is Ready{return !!end.p?.connected&&!!end.database&&(end.p.driver!=='postgres'||!!end.schema)}
 get clash(){
 const {from,to,file}=this
 return !file&&!!from.p&&from.p===to.p&&from.database===to.database&&from.schema===to.schema
 }
 get ready(){return this.complete(this.from)&&(this.file||this.complete(this.to))&&!this.clash}
 get picked(){return this.items.filter(i=>i.picked)}
 get target():Engine|'mongo'{return this.file?this.format:this.to.p?engineOf(this.to.p):'postgres'}
 /** What to call the target, which is also what has to be typed before anything there is dropped. */
 get place(){return this.to.p?.driver==='postgres'?this.to.schema:this.to.database}
 get plan():Plan|{problem:string}|undefined{
 if(!this.input)return
 try{return planTransfer({...this.input,options:this.options})}catch(e){return {problem:message(e)}}
 }
 get dropped(){return this.input?replaced({...this.input,options:this.options}).map(l=>l.item.target.trim()):[]}
 get steps(){return this.plan&&'steps' in this.plan?this.plan.steps:[]}
 get running(){return this.page==='run'&&!this.outcome}

 private async busily(work:()=>Promise<void>){
 if(this.busy)return
 this.busy=true;this.error=''
 try{await work()}catch(e){this.error=message(e)}finally{this.busy=false}
 }
 private async open(which:Which,p:Connection){
 if(!p.connected)await app.connect(p,()=>{this.error='Brrr couldn’t read the details of '+p.title+' from your keyring. Connect to it from the explorer first.'})
 if(!p.connected)throw Error(this.error||'Brrr couldn’t connect to '+p.title+'.')
 void describe(p).then(info=>{if(this[which].p===p)this.about.set(which,info)},()=>{})
 }
 choose(which:Which,p:Connection){
 return this.busily(async()=>{
 this[which]={p,database:'',schema:''};this.about.delete(which)
 if(which==='from'){
 this.items=[];this.listed=''
 if(p.driver==='mongo')this.file=false
 if(this.to.p&&!this.fits('to',this.to.p)){this.to={database:'',schema:''};this.about.delete('to')}
 const engine=engineOf(p)
 if(engine!=='mongo')this.format=engine
 }
 await this.open(which,p)
 this[which]={p,...sources(p)}
 })
 }
 pickDatabase(which:Which,database:string,schema=''){
 return this.busily(async()=>{
 const {p}=this[which]
 this[which]={p,database,schema}
 if(!database||p?.driver!=='postgres')return
 if(!p.schemas.has(database))await p.load(database)
 const all=p.schemas.get(database)??[]
 if(!schema)this[which]={p,database,schema:all.includes('public')?'public':all[0]??''}
 })
 }
 pickSchema(which:Which,schema:string){this[which]={...this[which],schema}}
 swap(){
 if(this.file||this.from.p?.driver==='csv')return
 const about=[this.about.get('from'),this.about.get('to')];
 [this.from,this.to]=[this.to,this.from];this.listed='';this.items=[]
 this.about.clear()
 if(about[1])this.about.set('from',about[1])
 if(about[0])this.about.set('to',about[0])
 const engine=this.from.p&&engineOf(this.from.p)
 if(engine&&engine!=='mongo')this.format=engine
 }
 private rename(name:string){return this.mongo?name:cased(name,this.options)}
 private async list(only?:string[]){
 const {p,database,schema}=this.from,key=JSON.stringify([p!.id,database,schema])
 const found=await listSources(this.from as Ready,only),before=this.listed===key?this.items:[]
 this.entities=found
 // Views only come along when they can work there.
 const views=this.target===engineOf(p!)
 this.items=found.map((e):Item=>before.find(i=>i.name===e.name)??{name:e.name,kind:kindOf(e),picked:only?only.includes(e.name):views||!/view/.test(kindOf(e)),target:this.rename(e.name),filter:''})
 this.listed=key
 }
 set(options:Partial<Options>){
 const {rename}=this,before=this.items.map(i=>({name:i.target===rename(i.name),fields:i.columns?.map(c=>c.to===rename(c.from))}))
 this.options={...this.options,...options}
 // Names someone typed stay as they are.
 this.items.forEach((i,n)=>{
 if(before[n].name)i.target=rename(i.name)
 i.columns?.forEach((c,x)=>{if(before[n].fields?.[x])c.to=rename(c.from)})
 })
 // Other names meet other tables on the target.
 if(options.names!==undefined&&this.page==='review')void this.busily(()=>this.gather())
 }
 async columnsOf(item:Item){
 if(item.columns||this.mongo||item.kind!=='table')return
 const entity=this.entities.find(e=>e.name===item.name)!
 const {rows}=await this.from.p!.columns(this.from.database,entity)
 const types=rows.map(r=>String(r[1]))
 return rows.map((r,i)=>({from:String(r[0]),to:this.rename(String(r[0])),type:'',picked:true,suggested:this.suggest(types[i])}))
 }
 suggest(type:string){
 const from=engineOf(this.from.p!)
 return from==='mongo'||this.target==='mongo'?'':convertType(from,this.target,type)
 }
 next(){
 return this.busily(async()=>{
 this.panel=''
 if(this.page==='ends'){await this.list();this.page='objects';return}
 if(this.page!=='objects')return
 await this.gather()
 this.page='review'
 })
 }
 private async gather(){
 this.read=0;this.typed='';this.input=undefined
 this.input=await gather(this.from as Ready,this.to,this.file?this.format:undefined,this.picked.map(i=>({...i,columns:i.columns?.map(c=>({...c}))})),this.entities,{...this.options},n=>{this.read=n})
 }
 back(){
 this.error=''
 if(this.panel)this.panel=''
 else if(this.page==='objects')this.page='ends'
 else{this.page='objects';this.outcome=''}
 }
 async start(){
 const plan=this.plan
 if(!api||!plan||'problem' in plan||this.busy||this.running)return
 let path:string|undefined
 this.error=''
 if(this.file){
 try{path=await api.pickTarget((this.from.schema&&this.from.schema!=='main'?this.from.schema:this.from.database)+'.sql')}catch(e){this.error=message(e)}
 if(!path)return
 }
 const {steps}=plan,run=this.run=crypto.randomUUID()
 this.tracks=steps.map(()=>({state:'waiting',rows:0,refused:0}));this.log=[];this.outcome='';this.stopping=false;this.page='run'
 const say=(text:string)=>{if(this.log.length<LOG_LIMIT)this.log.push(text)}
 const stop=await api.onTransferProgress(p=>{
 if(p.run!==run)return
 const step=steps[p.step],track=this.tracks[p.step]
 const title=step?[step.label,step.object].filter(Boolean).join(' '):''
 if(track&&p.state!=='note'&&!this.outcome)Object.assign(track,{state:p.state,rows:p.rows,refused:p.refused})
 if(p.message)say((title?title+': ':'')+p.message)
 else if(p.state==='skipped')say(title+' was skipped, because something before it failed.')
 })
 const end=(end:End)=>({connection:end.p?.id??'',database:end.database,schema:end.p&&end.p.driver!=='postgres'&&end.p.driver!=='sqlite'?'':end.schema||'main'})
 try{
 const finished=await api.transfer({run,source:end(this.from),target:this.file?{connection:'',database:'',schema:this.input!.to.schema}:end(this.to),file:path?{path,driver:this.format as Driver}:undefined,
 // The engine only needs what runs, not what it's called here.
 steps:steps.map(({label:_l,object:_o,sql:_s,...step})=>step),lenient:this.options.lenient,whole:this.options.whole})
 this.outcome=finished?'done':'stopped'
 }catch(e){this.outcome='failed';this.error=message(e)}
 // Progress travels apart from the answer, so the last of it can still be on its way.
 setTimeout(stop,500)
 // What was cut off is undone, unless each batch was kept as it went.
 for(const t of this.tracks)if(t.state==='running'){t.state='stopped';if(this.options.whole)t.rows=0}
 await this.refresh()
 }
 async stop(){
 if(!this.running||this.stopping)return
 this.stopping=true
 try{if(!await get('cancel',{run:this.run}))this.stopping=false}catch(e){this.stopping=false;this.error=message(e)}
 }
 // Shows what is new on the target, wherever it is on screen.
 private async refresh(){
 const {p,database}=this.to
 if(this.file||!p?.objects.has(database))return
 try{
 await p.load(database)
 for(const t of app.tabs)if(t.profile===p&&t.database===database&&t.browser&&p.objects.get(database)?.some(o=>o.name===t.object?.name&&o.schema===t.object.schema)){t.structure=undefined;void t.preview(t.offset)}
 }catch(e){app.toast('Refresh the explorer: '+message(e))}
 }

 get stored():Stored{
 const end=({p,database,schema}:End)=>({connection:p?.id??'',database,schema})
 const {file,format,options}=this
 return {from:end(this.from),to:end(this.to),file,format,items:this.picked.map(i=>({...i})),options:{...options}}
 }
 restore({name,plan}:SavedTransfer){
 return this.busily(async()=>{
 const saved=plan as Stored,p=app.profiles.get(saved.from.connection),q=app.profiles.get(saved.to.connection)
 if(!p||!saved.file&&!q)throw Error('A connection '+name+' uses isn’t in Brrr anymore.')
 this.page='ends';this.about.clear()
 await this.open('from',p)
 if(q&&!saved.file)await this.open('to',q)
 this.from={p,database:saved.from.database,schema:saved.from.schema}
 this.to={p:saved.file?undefined:q,database:saved.to.database,schema:saved.to.schema}
 this.file=saved.file;this.format=saved.format;this.options={...defaults,...saved.options}
 for(const {p,database} of [this.from,this.to])if(p?.driver==='postgres'&&database&&!p.schemas.has(database))await p.load(database)
 // From a file or another server version, only what is still there can be picked.
 this.listed='';await this.list([])
 const gone:string[]=[]
 for(const i of saved.items){
 const at=this.items.findIndex(x=>x.name===i.name)
 if(at<0)gone.push(i.name)
 else this.items[at]={...i}
 }
 this.panel='';this.page='objects'
 if(gone.length)this.error='Not there anymore: '+gone.join(', ')+'.'
 })
 }
 /** Starts at a database, and with only one object when there is one. */
 async begin(p?:Connection,database='',schema='',item?:Entity){
 if(!p)return
 await this.choose('from',p)
 if(!database||this.error)return
 await this.pickDatabase('from',database,p.driver==='postgres'?item?.schema||schema:'')
 if(item)await this.busily(()=>this.list([item.name]))
 }
}
/** The transfer on screen, so closing the window can ask about it. */
export const current=observable<{wizard?:Wizard}>({},{wizard:observable.ref})
