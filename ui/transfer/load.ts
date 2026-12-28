import type {Entity} from '../../shared/api'
import {api,get,message} from '../api'
import {engines} from '../engines'
import {readTable} from '../tables/changes'
import {readView} from '../views/changes'
import type {Connection} from '../workspace/model'
import type {Engine} from './convert'
import type {Existing,Input,Item,Loaded,Side} from './plan'
import {readSqlite,sqliteQuery} from './sqlite'

export interface End {p?:Connection;database:string;schema:string}
export interface Ready extends End {p:Connection}
const ask=(p:Connection,database:string,query:string)=>get(p.driver==='mongo'?'command':'query',{connection:p.id,database,query})
const reply=async(p:Connection,database:string,command:unknown)=>JSON.parse(String((await ask(p,database,JSON.stringify(command))).rows[0][0]))
export const engineOf=(p:Connection):Side['engine']=>p.driver==='csv'?'sqlite':p.driver
export const kindOf=({kind}:Entity):Item['kind']=>{
 const name=kind.toLowerCase()
 return name==='view'||name==='materialized view'?name:/^(?:collection|timeseries)$/.test(name)?'collection':'table'
}
/** What can be copied: everything in one schema, without what the server keeps for itself. */
export async function listObjects({p,database,schema}:Ready):Promise<Entity[]>{
 const all=await get('objects',{connection:p.id,database})
 return all.filter(o=>(p.driver!=='postgres'||o.schema===schema)&&!(p.driver==='mongo'&&o.name.startsWith('system.'))&&/^(?:base table|view|materialized view|collection|timeseries)$/i.test(o.kind))
}
/** Tables kept in parts, as pairs of a part and the whole it belongs to. */
async function parts({p,database,schema}:Ready):Promise<[string,string][]>{
 if(p.driver!=='postgres')return []
 return JSON.parse(String((await ask(p,database,`SELECT coalesce(json_agg(json_build_array(c.relname,w.relname)),'[]') FROM pg_inherits i JOIN pg_class c ON c.oid=i.inhrelid JOIN pg_class w ON w.oid=i.inhparent JOIN pg_namespace n ON n.oid=w.relnamespace WHERE c.relispartition AND w.relkind='p' AND c.relnamespace=n.oid AND n.nspname='${schema.replaceAll("'","''")}'`)).rows[0][0]))
}
/** What to offer for copying. The rows of a part already come along with the whole, unless only that part is asked for. */
export async function listSources(from:Ready,only:string[]=[]):Promise<Entity[]>{
 const [all,split]=await Promise.all([listObjects(from),parts(from)])
 return all.filter(e=>only.includes(e.name)||!split.some(([part,whole])=>part===e.name&&all.some(o=>o.name===whole)))
}
/** What the target has. `counts` marks numbers PostgreSQL gives out by itself. */
export async function fieldsOf({p,database}:Ready,item:Entity):Promise<Existing[]>{
 if(p.driver==='mongo'||kindOf(item)!=='table')return []
 return (await p.columns(database,item)).rows.map(r=>({name:String(r[0]),type:String(r[1]),generated:/generated \(|(?:VIRTUAL|STORED) GENERATED/i.test(String(r[5])),counts:String(r[5]).startsWith('identity')||String(r[4]).startsWith('nextval(')}))
}
/** Says where a connection leads, without anything secret. */
export async function describe(p:Connection):Promise<[string,string][]>{
 const config=await api?.config(p.id),{host,port,file}=config?.settings??{}
 const out:[string,string][]=[['Database type',engines[p.driver].name]]
 if(file)return [...out,['File',String(file)]]
 let at=[String(host??''),String(port??'')]
 if(config?.uri)try{const url=new URL(config.uri);at=[url.hostname,url.port]}catch{at=['','']}
 if(at[0])out.push(['Host',at[0]])
 if(at[1])out.push(['Port',at[1]])
 try{
 const version=p.driver==='mongo'?(await reply(p,'admin',{buildInfo:1})).version:(await ask(p,p.driver==='postgres'?p.databases[0]:'',p.driver==='postgres'?'SHOW server_version':'SELECT version()')).rows[0][0]
 out.push(['Server version',String(version)])
 }catch{}
 return out
}

async function read(from:Ready,item:Item,entity:Entity):Promise<Partial<Loaded>>{
 const {p,database}=from
 if(p.driver==='mongo'){
 if(item.kind==='view')return {view:await readView(p,database,entity)}
 const info=(await reply(p,database,{listCollections:1,filter:{name:item.name}})).cursor.firstBatch[0]
 // The server always makes the index on _id itself.
 const indexes=(await reply(p,database,{listIndexes:item.name,cursor:{batchSize:1000}})).cursor.firstBatch.filter((i:{name:string})=>i.name!=='_id_').map(({ns:_,...rest}:Record<string,unknown>)=>rest)
 return {options:info?.options??{},indexes}
 }
 if(item.kind!=='table')return p.driver==='csv'?{}:{view:await readView(p,database,entity)}
 if(engineOf(p)!=='sqlite')return {table:await readTable(p,database,entity)}
 const row=(await ask(p,database,sqliteQuery(item.name))).rows[0]
 if(!row)throw Error('This table isn’t in the file anymore.')
 const sqlite=readSqlite(item.name,JSON.parse(String(row[0])))
 if(/^CREATE\s+VIRTUAL/i.test(sqlite.sql))throw Error('Virtual tables aren’t copied.')
 // A CSV file has no table of its own to repeat exactly.
 return {table:sqlite.design,...(p.driver==='sqlite'&&{sqlite})}
}
/** Runs a few at a time, in case the connection allows only a few. */
export async function each<T,R>(list:T[],work:(x:T)=>Promise<R>,limit=4):Promise<R[]>{
 const out:R[]=[]
 let next=0
 async function worker(){while(next<list.length){const i=next++;out[i]=await work(list[i])}}
 await Promise.all(Array.from({length:Math.min(limit,list.length)},worker))
 return out
}
async function readEnums(from:Ready,to:End,file:boolean):Promise<Input['enums']>{
 const query=(schema:string)=>`SELECT coalesce(json_agg(json_build_object('name',t.typname,'labels',(SELECT json_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid=t.oid)) ORDER BY t.typname),'[]') FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE t.typtype='e' AND n.nspname='${schema.replaceAll("'","''")}'`
 const list=async(end:Ready)=>JSON.parse(String((await ask(end.p,end.database,query(end.schema))).rows[0][0])) as {name:string;labels:string[]}[]
 const [mine,there]=await Promise.all([list(from),file?[]:list(to as Ready)])
 return mine.map(e=>({...e,exists:there.some(x=>x.name===e.name)}))
}
/** MySQL and MariaDB share a protocol, but not all their collations. */
async function readCollations(to:Ready,loaded:Loaded[]):Promise<Input['collations']>{
 const used=new Set(loaded.flatMap(l=>[l.table?.was?.options.collation??'',...[...JSON.stringify([l.table?.fields,l.view?.body]).matchAll(/COLLATE[ =]+(\w+)/g)].map(m=>m[1])]).filter(Boolean))
 const out:Record<string,string>={}
 for(const name of used){
 const charset=name.split('_')[0]
 try{await ask(to.p,to.database,`SELECT CONVERT('' USING ${charset}) COLLATE ${name}`)}catch(e){
 if(!/unknown collation/i.test(message(e)))throw e
 out[name]=charset+'_unicode_ci'
 }
 }
 return out
}
/** Reads everything a plan needs. A table that can't be read says why, and the others go on. */
export async function gather(from:Ready,to:End,format:Engine|undefined,items:Item[],entities:Entity[],options:Input['options'],progress:(done:number)=>void):Promise<Input>{
 const file=!!format,there=file?[]:await listObjects(to as Ready),split=new Set((await parts(from)).map(([,whole])=>whole))
 let done=0
 const loaded=await each(items,async(item):Promise<Loaded>=>{
 const entity=entities.find(o=>o.name===item.name)!,found=there.find(o=>o.name===item.target.trim())
 try{
 const [mine,existing]=await Promise.all([read(from,item,entity),found&&fieldsOf(to as Ready,found)])
 return {item,existing,...(split.has(item.name)&&{partitioned:true}),...mine}
 }catch(e){return {item,problem:'It couldn’t be read: '+message(e)}}finally{progress(++done)}
 })
 const engine=engineOf(from.p),target=format??engineOf(to.p!)
 const input:Input={from:{engine,database:from.database,schema:from.schema},
 // A file has no database, even when one was chosen before.
 to:{engine:target,database:file?'':to.database,schema:!file?to.schema:target==='postgres'?'public':''},file,options,loaded,there:there.map(o=>o.name)}
 if(engine==='postgres'&&target==='postgres'){
 const types=loaded.flatMap(l=>l.table?.fields.map(f=>f.type)??[])
 input.enums=(await readEnums(from,to,file))?.filter(e=>types.some(t=>t.replace(/\[\]$/,'').replaceAll('"','').split('.').at(-1)===e.name))
 }
 if(engine==='mysql'&&target==='mysql'&&!file)input.collations=await readCollations(to as Ready,loaded)
 return input
}
