import { configure,makeAutoObservable,observable } from 'mobx'
import type {ReactNode} from 'react'
import type {EditorState} from '@codemirror/state'
import type {Profile,Result,Scope,Entity} from '../../shared/api'
import {api,get,message,request} from '../api'
import {demoData,demoObjects,revenueResults,sampleQuery} from '../demo'

configure({enforceActions:'never'})
export class Connection {
 connected=false
 opened=false
 databases:string[]=[]
 objects=observable.map<string,Entity[]>([],{deep:false})
 constructor(public profile:Profile){
 makeAutoObservable(this)
 }
 get id(){return this.profile.id}
 get driver(){return this.profile.driver}
 get name(){return this.profile.name}
 get demo(){return this.id==='demo'}
 async load(database:string){
 if(!database)return
 const items=this.demo?[...demoObjects]:await get('objects',{connection:this.id,database})
 if(this.connected)this.objects.set(database,items)
 }
 async columns(database:string,item:Entity){
 if(this.demo){
 const d=demoData[item.name]
 return {columns:['column_name','data_type'],rows:d.columns.map((c,i)=>[c,d.types?.[i]??(c.endsWith('id')?'integer':c==='created_at'?'timestamp':'text')])}
 }
 return get('structure',{connection:this.id,database,schema:item.schema,object:item.name})
 }
}

export class Tab{
 readonly id=crypto.randomUUID()
 state?:EditorState
 result?:Result
 structure?:Result
 draft?:Result
 checkpoint?:Result
 frozen=''
 loading=false
 error=''
 elapsed=0
 offset=0
 mode:'structure'|'results'='results'
 operation:'query'|'command'='query'
 sort=''
 limit=50
 filter=''
 inspect?:boolean
 index=0
 position='Ln 1, Col 1'
 constructor(public profile:Connection,public database:string,public label:string,public text:string,public object?:Entity,public browser=false){
 makeAutoObservable(this,{state:false,result:observable.ref,structure:observable.ref,draft:observable.ref,checkpoint:observable.ref,object:observable.ref})
 }
 get mongo(){return this.profile.driver==='mongo'}
 get scope():Scope{return {database:this.database,connection:this.profile.id,schema:this.object?.schema,object:this.object?.name}}
 get current(){return this.mode==='structure'?this.structure:this.draft??this.result}
 get editable(){return this.browser&&!this.mongo&&this.object?.kind.toLowerCase()==='base table'&&this.mode==='results'&&!this.loading&&!!this.result?.columns.length}
 async execute(operation:()=>Promise<Result>,mode:'structure'|'results'='results'){
 if(this.loading||this.draft)return
 this.mode=mode; this.loading=true; this.error=''
 const start=performance.now()
 try{
 const result=await operation()
 if(mode==='structure')this.structure=result
 else this.result=result
 }catch(e){
 this.error=message(e)
 if(mode==='structure')this.structure=undefined
 else this.result=undefined
 }finally{this.elapsed=Math.round(performance.now()-start);this.loading=false}
 }
 preview(offset=0){
 if(!this.object||this.loading||this.draft)return
 this.offset=offset;this.index=0
 const item=this.object
 return this.execute(async()=>this.profile.demo?structuredClone(demoData[item.name]):get('preview',{...this.scope,offset}))
 }
 showStructure(){
 const item=this.object
 if(item)return this.execute(()=>this.profile.columns(this.database,item),'structure')
 }
 freeze(){
 if(!this.result?.columns?.length)return app.toast('Run a query first.')
 this.checkpoint=structuredClone(this.result);this.frozen=new Date().toLocaleTimeString()
 app.toast('Checkpoint saved')
 }
}
export interface Run {profile:Connection;database:string;item?:Entity;operation:Tab['operation'];sort:string;limit:number;query:string;time:string;status:string}
let timer:number
class Workspace{
 profiles=new Map<string,Connection>()
 tabs:Tab[]=[]
 active?:Tab
 filter=''
 connecting=''
 notice=''
 history:Run[]=[]
 modal:ReactNode=null
 welcome=localStorage.getItem('launch')==='manager'
 aliases=observable.map<string,string>()
 serial=1
 constructor(){
 makeAutoObservable(this,{modal:observable.ref},{autoBind:true})
 const p=new Connection({id:'demo',name:'Studio Demo',driver:'postgres'})
 p.opened=p.connected=true;p.databases=['studio'];p.objects.set('studio',[...demoObjects])
 this.profiles.set(p.id,p)
 const first=new Tab(p,'studio','Customer revenue',sampleQuery,demoObjects[0])
 first.result=revenueResults;this.tabs.push(first);this.active=first
 for(const key of ['orders','subscriptions']){
 const tab=new Tab(p,'studio',key==='orders'?'Recent orders':'Subscriptions','SELECT * FROM '+key+';',demoObjects.find(o=>o.name===key))
 tab.result=structuredClone(demoData[key]);this.tabs.push(tab)
 }
 }
 async init(){
 try{for(const profile of await api?.profiles()??[])this.profiles.set(profile.id,new Connection(profile))}catch(e){this.toast(message(e))}
 }
 toast(text:string){this.notice=text;clearTimeout(timer);timer=window.setTimeout(()=>this.notice='',4300)}
 close(){this.modal=null}
 alias(p:Connection,db:string,value?:string){
 const key=JSON.stringify(['databaseLabel',p.id,db])
 if(value!==undefined){localStorage.setItem(key,value);this.aliases.set(key,value)}
 return (this.aliases.get(key)??localStorage.getItem(key))||db
 }
 select(tab:Tab){this.active=tab;this.welcome=false;tab.profile.opened=true}
 add(p:Connection,db:string,item?:Entity,text=p.driver==='mongo'?'{}':'',label='Query '+ ++this.serial,browser=false){
 const t=new Tab(p,db,label,text,item,browser);this.tabs.push(t);this.select(t);return t
 }
 query(text?:string,label?:string){const t=this.active;if(t)return this.add(t.profile,t.database,t.object,text,label)}
 remove(list:Tab[]){
 this.tabs=this.tabs.filter(t=>!list.includes(t))
 if(this.active&&list.includes(this.active))this.active=this.tabs.at(-1)
 if(!this.active)this.welcome=true
 }
 async database(p:Connection,db:string){
 const t=this.tabs.find(t=>t.profile===p&&t.database===db&&!t.browser)
 if(t)this.select(t);else this.add(p,db)
 try{if(!p.objects.has(db))await p.load(db)}catch(e){this.toast(message(e))}
 }
 open(p:Connection,db:string,item:Entity){
 const t=this.tabs.find(t=>t.profile===p&&t.database===db&&t.browser&&same(t.object,item))
 if(t)this.select(t)
 else void this.add(p,db,item,p.driver==='mongo'?'{}':'',item.name,true).preview()
 }
 async connect(p:Connection,missing:()=>void){
 if(this.connecting)return
 this.connecting=p.id
 try{
 let db
 if(!p.connected&&!p.demo){
 const reply=await request('connect',{connection:p.id})
 if(reply.needsURI){missing();return}
 db=reply.defaultDB;p.objects.clear()
 }
 p.connected=true;p.opened=true
 if(!p.demo)p.databases=await get('databases',{connection:p.id})
 await this.database(p,db&&p.databases.includes(db)?db:p.databases[0]??'')
 }catch(e){this.toast(message(e))}
 finally{this.connecting=''}
 }
 async disconnect(p:Connection,db?:string){
 const tabs=this.tabs.filter(t=>t.profile===p&&(db===undefined||t.database===db))
 if(this.connecting||tabs.some(t=>t.loading))return this.toast('Wait for active operations.')
 if(tabs.length&&!confirm('Close '+(db??p.name)+' and '+tabs.length+' tab(s)? Unsaved queries and edits will be lost.'))return
 try{
 if(db===undefined){
 if(!p.demo)await get('disconnect',{connection:p.id})
 p.connected=p.opened=false;p.objects.clear()
 }else p.objects.delete(db)
 this.remove(tabs)
 }catch(e){this.toast(message(e))}
 }
 async refresh(){
 const t=this.active;if(!t)return
 try{
 if(!t.profile.demo)t.profile.databases=await get('databases',{connection:t.profile.id})
 await t.profile.load(t.database)
 if(t.browser)await t.preview(t.offset)
 }catch(e){this.toast(message(e))}
 }
}
export const app=new Workspace()
export const same=(a?:Entity,b?:Entity)=>a?.name===b?.name&&a?.schema===b?.schema
