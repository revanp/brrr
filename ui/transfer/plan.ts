import type {TransferStep} from '../../shared/api'
import {identifier} from '../schema'
import {SELF,statements,writer,type Design,type Field,type Row} from '../tables/design'
import {newView,saveView,type Definition} from '../views/design'
import {convertDesign,isGenerated,mentions,requalify,type Engine} from './convert'
import {writeSqlite,type SqliteTable} from './sqlite'

export interface Column {from:string;to:string;type:string;picked:boolean}
export interface Item {
 name:string;kind:'table'|'view'|'materialized view'|'collection'
 picked:boolean
 target:string
 // Rows to copy, as typed after WHERE or as a MongoDB filter.
 filter:string
 // Only there once someone looked at the fields. Until then every field comes along.
 columns?:Column[]
}
export interface Options {
 create:boolean;drop:boolean;indexes:boolean;foreign:boolean;triggers:boolean;counters:boolean;engine:boolean
 records:boolean;lenient:boolean;whole:boolean
 names:''|'lower'|'upper'
}
export const defaults:Options={create:true,drop:false,indexes:true,foreign:true,triggers:true,counters:true,engine:true,records:true,lenient:false,whole:true,names:''}
export const cased=(name:string,{names}:Options)=>names==='lower'?name.toLowerCase():names==='upper'?name.toUpperCase():name

/** A field of a table that is on the target already. */
export interface Existing {name:string;type:string;generated:boolean;counts:boolean}
export interface Loaded {
 item:Item
 table?:Design
 sqlite?:SqliteTable
 view?:Definition
 // What stopped it from being read.
 problem?:string
 // Whether the server keeps its rows in parts.
 partitioned?:boolean
 // MongoDB.
 options?:unknown
 indexes?:unknown[]
 // What the target has under the new name: the fields of a table, or none for anything else.
 existing?:Existing[]
}
export interface Side {engine:Engine|'mongo';database:string;schema:string}
export interface Input {
 from:Side;to:Side
 file:boolean
 options:Options
 loaded:Loaded[]
 // Tables the target already has, which foreign keys may point to.
 there:string[]
 // MySQL and MariaDB each have collations the other doesn't know. This says which one to use instead.
 collations?:Record<string,string>
 // PostgreSQL enums that the tables use.
 enums?:{name:string;labels:string[];exists:boolean}[]
}
/** One step, with what to call it on screen. */
export type Planned=TransferStep&{label:string;object:string;sql:string}
export interface Plan {steps:Planned[];notes:{object:string;text:string}[]}

type Sql='postgres'|'mysql'
const text=(value:string)=>"'"+value.replaceAll("'","''")+"'"
const lines=(sql:string[])=>sql.join('\n')

/** Puts tables after the ones they refer to, so their rows find what they point to. */
export function inOrder<T>(list:T[],name:(x:T)=>string,uses:(x:T)=>string[]):T[]{
 const out:T[]=[],seen=new Set<T>()
 function visit(x:T){
 if(seen.has(x))return
 seen.add(x)
 for(const other of uses(x)){const found=list.find(y=>name(y)===other);if(found)visit(found)}
 out.push(x)
 }
 list.forEach(visit)
 return out
}
const parents=(d:Design)=>d.foreign.flatMap(f=>f.table&&f.table!==SELF?[(JSON.parse(f.table) as [string,string])[1]]:[])

/** What is on the target now and gets replaced. Nothing goes that isn't made again. */
export const replaced=({options:o,from,to,loaded}:Input)=>!o.drop||!o.create?[]:loaded.filter(l=>l.existing&&!l.problem&&(!/view/.test(l.item.kind)||from.engine===to.engine))

/** Applies the choice of fields, and drops what can't exist without the ones left out. */
function choose(d:Design,columns:Column[],note:(text:string)=>void):Design{
 const of=(f:Field)=>columns.find(c=>c.from===f.name),gone=d.fields.filter(f=>!of(f)?.picked),moved=d.fields.filter(f=>of(f)?.picked&&of(f)!.to!==f.name)
 const ids=new Set(gone.map(f=>f.id)),names=new Set([...gone,...moved].map(f=>f.name))
 let lost=0
 const keep=<T extends Row&{columns?:string[]}>(rows:T[])=>rows.filter(row=>{
 const ok=!row.columns?.some(id=>ids.has(id))&&!((row.raw||!row.columns)&&(row.uses??[]).some(n=>names.has(n)))
 if(!ok)lost++
 return ok
 })
 const worked=(f:Field):Field=>{
 if(!isGenerated(f)||!mentions(f.locked!,names))return f
 note(f.name+' is worked out from a field that is left out or renamed, so it becomes an ordinary column with the values it has now.')
 return {...f,type:f.locked!.replace(/(?: (?:CHARACTER SET|COLLATE) \w+)* GENERATED ALWAYS AS.*$/is,''),locked:undefined}
 }
 const out:Design={...d,fields:d.fields.filter(f=>!ids.has(f.id)).map(f=>({...worked(f),name:of(f)!.to.trim()})),
 indexes:keep(d.indexes),uniques:keep(d.uniques),checks:keep(d.checks),excludes:keep(d.excludes),triggers:keep(d.triggers),
 foreign:keep(d.foreign)}
 if(gone.some(f=>f.key))out.fields=out.fields.map(f=>({...f,key:false,auto:false}))
 if(lost)note(lost+(lost===1?' index, key or rule needs':' indexes, keys or rules need')+' a field that is left out or renamed, so it isn’t copied.')
 return out
}

function sqlPlan(input:Input):Plan{
 const {from,to,file,options:o,there,loaded}=input,source=from.engine as Engine,target=to.engine as Engine
 const same=source===target,mysql=target==='mysql',lite=target==='sqlite'
 const steps:Planned[]=[],notes:Plan['notes']=[]
 const quote=(name:string)=>lite?'"'+name.replaceAll('"','""')+'"':identifier(target as Sql,name)
 const place=lite?'':mysql?to.database:to.schema
 const named=(name:string)=>(place?quote(place)+'.':'')+quote(name)
 // The table designer always names the database, which a file shouldn't.
 const portable=(sql:string)=>mysql&&!to.database?sql.replaceAll('`-`.',''):sql
 const known=(sql:string)=>sql.replace(/(COLLATE[ =]+)(\w+)/g,(all,head:string,name:string)=>input.collations?.[name]?head+input.collations[name]:all)
 const db=to.database||'-'
 function add(object:string,label:string,sql:string,needs:(number|undefined)[]=[],stored=false){
 steps.push({kind:'run',object,label,text:portable(sql),sql:portable(sql),needs:needs.filter(n=>n!==undefined),stored})
 return steps.length-1
 }
 const tables=loaded.filter(l=>l.item.kind==='table'),views=loaded.filter(l=>l.item.kind!=='table')
 for(const [old,next] of Object.entries(input.collations??{}))notes.push({object:'',text:'The target doesn’t know the collation '+old+', so '+next+' is used instead.'})
 for(const l of loaded)if(l.problem)notes.push({object:l.item.name,text:l.problem})

 const ready=tables.filter(l=>l.table).map(l=>{
 const {item}=l,note=(message:string)=>{notes.push({object:item.name,text:message})}
 const name=item.target.trim(),fresh=!l.existing||o.drop
 // A serial field counts by itself, which here takes a sequence of its own.
 let d:Design={...l.table!,fields:l.table!.fields.map(f=>f.sequences&&/^nextval\(/i.test(f.value.trim())?{...f,auto:true,value:'',sequences:undefined}:f)}
 // What SQLite wrote down for itself is exact, as long as nothing but the table's name changes.
 const refers=(d.foreign.map(f=>f.table===SELF?item.name:(JSON.parse(f.table) as [string,string])[1])).map(n=>tables.find(x=>x.item.name.toLowerCase()===n.toLowerCase())?.item)
 const exact=same&&lite&&fresh&&!item.columns?.some(c=>!c.picked||c.to!==c.from||c.type.trim())&&(o.foreign||!d.foreign.length)&&refers.every(i=>i&&i.target.trim()===i.name&&!i.columns?.some(c=>!c.picked||c.to!==c.from))
 ?name===item.name?l.sqlite!.sql:l.sqlite!.sql.replace(/^(CREATE TABLE )(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|'(?:[^']|'')*'|[^\s(]+)/i,(_,head:string)=>head+quote(name)):undefined
 const verbatim=exact&&name===item.name?l.sqlite:undefined
 if(l.partitioned&&fresh&&o.create)note('It’s split into partitions. The copy keeps every row in one table.')
 if(item.columns)d=choose(d,item.columns,note)
 if(!same||lite&&!exact)d=convertDesign(d,source,target,note)
 else if(!lite){
 const {was}=d,engine=was?.options.engine
 // These can't take back a batch that fails, so the engine refuses to fill them.
 const unsafe=mysql&&o.records&&o.engine&&/^(?:aria|myisam|mrg_myisam|memory|archive|csv|blackhole|federated)$/i.test(engine??'')
 if(unsafe&&fresh&&o.create)note('The copy uses InnoDB instead of '+engine+', which can’t undo a failed batch.')
 d={...d,options:mysql?{...(o.engine&&{engine:unsafe?'InnoDB':engine,charset:was?.options.charset,collation:was?.options.collation,format:unsafe?undefined:was?.options.format}),...(o.counters&&{start:was?.options.start})}:{storage:was?.options.storage,fill:was?.options.fill},
 triggers:d.triggers.map(t=>({...t,definer:undefined}))}
 if(!mysql){
 const move=(sql:string)=>requalify(sql,from.schema,to.schema,'"')
 d.fields=d.fields.map(f=>{
 if(/nextval\(/i.test(f.value)){note('The default of '+f.name+' uses a sequence of its own, so it isn’t copied.');return {...f,value:''}}
 return {...f,type:move(f.type),...(f.locked&&{locked:move(f.locked)}),value:move(f.value)}
 })
 const moved=<T extends Row>(row:T):T=>({...row,...(row.raw&&{raw:move(row.raw)})})
 d.checks=d.checks.map(c=>({...moved(c),expression:move(c.expression)}))
 d.excludes=d.excludes.map(x=>({...moved(x),elements:move(x.elements),where:move(x.where)}))
 d.uniques=d.uniques.map(moved)
 d.indexes=d.indexes.map(x=>({...x,where:move(x.where)}))
 d.triggers=d.triggers.map(t=>({...t,when:move(t.when)}))
 if(d.rules.length)note('Rules aren’t copied.')
 }
 // MySQL writes keys on part of a column the way it writes indexes.
 if(mysql){d.indexes=[...d.indexes,...d.uniques.filter(u=>u.raw).map(u=>({...u,kind:'UNIQUE',method:'',where:''}))];d.uniques=d.uniques.filter(u=>!u.raw)}
 }
 // Types picked by hand win over the ones worked out here.
 if(item.columns&&fresh)d={...d,fields:d.fields.map(f=>{
 const type=item.columns!.find(c=>c.picked&&c.to.trim()===f.name)?.type.trim()
 return type&&type!==f.type&&!isGenerated(f)?{...f,type,locked:undefined}:f
 })}
 d={...d,name,schema:to.schema||'public',created:false,was:undefined}
 // Keys can only point to a table that will be there.
 const kept=d.foreign.flatMap(f=>{
 if(f.raw)return same&&!mysql?[f]:[]
 if(!f.table||f.table===SELF)return f.target.every(id=>d.fields.some(x=>x.id===id))?[f]:[]
 const alike=(a:string,b:string)=>a===b||source==='sqlite'&&a.toLowerCase()===b.toLowerCase()
 const [schema,old]=JSON.parse(f.table) as [string,string],other=tables.find(x=>alike(x.item.name,old))
 if(source==='postgres'&&schema!==from.schema||!other&&!there.includes(old))return []
 // SQLite can leave out the columns, which then are the other table’s key.
 const keys=other?.table?.fields.filter(x=>x.key)??[],columns=f.target.map((n,i)=>n||keys[i]?.name).map(n=>{
 const choice=n&&other?.item.columns?.find(c=>alike(c.from,n))
 return !choice?n:choice.picked?choice.to.trim():undefined
 })
 return columns.every(Boolean)?[{...f,table:JSON.stringify([to.schema||'public',other?.item.target.trim()??old]),target:columns as string[]}]:[]
 })
 if(kept.length<d.foreign.length&&o.foreign&&fresh&&o.create)note('A foreign key points to a table or field that isn’t copied, so it’s left out.')
 d.foreign=kept
 return {l,d,name,fresh,exact,verbatim,note}
 })
 const ordered=inOrder(ready,r=>r.name,r=>parents(r.d))
 const readable=views.filter(l=>l.view),body=(l:Loaded)=>l.view!.body
 const inLine=inOrder(readable,l=>l.item.name,l=>readable.filter(x=>x!==l&&body(l).includes(x.item.name)).map(x=>x.item.name))

 // Outside MySQL, indexes and unique keys share one set of names with the tables.
 const taken=new Set([...there,...loaded.map(l=>l.item.target.trim())])
 function free(table:string,name:string){
 let label=same||name.startsWith(table)?name:table+'_'+name
 while(new TextEncoder().encode(label).length>60)label=label.slice(0,-1)
 for(let n=2;taken.has(label);n++)label=label.replace(/_\d+$/,'')+'_'+n
 taken.add(label)
 return label
 }
 if(target==='postgres'&&!same)for(const {d,name,fresh} of ordered)if(fresh)d.uniques=d.uniques.map(u=>u.name?{...u,name:free(name,u.name)}:u)

 // Dropped together, because tables that refer to each other can't go one by one.
 let gone:number|undefined
 if(o.drop){
 const old=(l:Loaded)=>file||!!l.existing,exists=file?'IF EXISTS ':''
 // Views before the ones they read from, and only when they come back.
 const drops=(same?inLine:[]).filter(old).toReversed().map(l=>'DROP '+l.item.kind.toUpperCase()+' '+exists+named(l.item.target.trim())+';')
 const names=ordered.filter(r=>old(r.l)).map(r=>named(r.name)).toReversed()
 if(names.length)drops.push(...lite?names.map(n=>'DROP TABLE '+exists+n+';'):['DROP TABLE '+exists+names.join(', ')+';'])
 if(drops.length)gone=add('','Drop what is there',lite&&!file?lines(['BEGIN;',...drops,'COMMIT;']):lines(drops))
 }
 const kinds=o.create&&same&&target==='postgres'?(input.enums??[]).filter(e=>!e.exists).map(e=>add(e.name,'Create type','CREATE TYPE '+named(e.name)+' AS ENUM ('+e.labels.map(text).join(', ')+');')):[]

 const made=new Map<string,number|undefined>()
 for(const {l,d,name,fresh,exact} of ordered)if(fresh&&o.create){
 const sql=exact?exact+';':lite?writeSqlite({...d,foreign:o.foreign?d.foreign:[],...(!o.indexes&&{uniques:[]})})
 :lines(statements(target as Sql,db,{...d,foreign:[],triggers:[],rules:[],indexes:mysql&&o.indexes?d.indexes:[]}))
 made.set(name,add(l.item.name,'Create table',mysql?known(sql):sql,[gone,...kinds]))
 }
 const filled=new Map<string,number|undefined>()
 for(const {l,d,name,fresh,note} of ordered){
 const needs=[made.get(name),gone].filter(n=>n!==undefined),{item}=l
 if(!o.records)continue
 const picked=l.table!.fields.flatMap(f=>{
 const choice=item.columns?.find(c=>c.from===f.name)
 if(choice&&!choice.picked)return []
 const to=choice?.to.trim()??f.name
 return [{f,to}]
 })
 let columns
 if(fresh)columns=picked.flatMap(({f,to})=>{const made=d.fields.find(x=>x.name===to);return made&&isGenerated(made)?[]:[{from:f.name,to,type:made?.type??''}]})
 else{
 const match=(name:string)=>l.existing!.find(e=>e.name===name)??l.existing!.find(e=>e.name.toLowerCase()===name.toLowerCase())
 const missing=picked.filter(({to})=>!match(to)).map(({f})=>f.name)
 if(missing.length)note('The table there has no '+missing.join(', ')+', so '+(missing.length===1?'that field isn’t':'those fields aren’t')+' copied.')
 columns=picked.flatMap(({f,to})=>{const e=match(to);return e&&!e.generated?[{from:f.name,to:e.name,type:e.type}]:[]})
 }
 if(!columns.length){note('None of its fields are on the target, so no rows are copied.');continue}
 steps.push({kind:'copy',object:item.name,label:'Copy rows',from:item.name,to:name,columns,filter:item.filter,needs,sql:'-- '+(file?'The rows of ':'Copies the rows of ')+item.name+(item.filter.trim()?' where '+item.filter.trim().replaceAll('\n',' '):'')})
 filled.set(name,steps.length-1)
 // PostgreSQL doesn't notice numbers that were filled in.
 const counting=target==='postgres'?fresh?d.fields.filter(f=>f.auto).map(f=>f.name):l.existing!.filter(e=>e.counts).map(e=>e.name):[]
 for(const c of counting)if(columns.some(x=>x.to===c)){
 const sequence='pg_get_serial_sequence('+text(named(name))+', '+text(c)+')'
 add(item.name,'Continue numbering','SELECT setval('+sequence+', GREATEST(max('+quote(c)+'), nextval('+sequence+'))) FROM '+named(name)+' HAVING max('+quote(c)+') IS NOT NULL;',[filled.get(name)])
 }
 }
 // After the rows, because filling a table without indexes is faster.
 if(o.create&&o.indexes&&!mysql)for(const {l,d,name,fresh,verbatim,note} of ordered)if(fresh){
 if(verbatim){for(const sql of verbatim.indexes)add(l.item.name,'Create index',sql+';',[made.get(name)]);continue}
 d.indexes.forEach((x,i)=>{
 if(x.raw&&!same)return
 const table=named(name)
 let sql
 if(x.raw){
 if(l.item.target!==l.item.name&&lite)return note('The index '+x.name+' isn’t copied.')
 sql=lite?x.raw+';':requalify(x.raw,from.schema,to.schema,'"').replace(/ ON (?:ONLY )?(?:"(?:[^"]|"")+"|[\w$]+)\.(?:"(?:[^"]|"")+"|[\w$]+) USING /,' ON '+table+' USING ')+';'
 }else{
 const label=free(name,x.name)
 const w=writer('postgres',db,d,{schema:d.schema,name})
 sql=lite?w.index({...x,name:label,method:'',where:''},i,table).replace(' ON '+table,' ON '+quote(name)):w.index({...x,name:label},i,table)
 }
 add(l.item.name,'Create index',sql,[made.get(name)])
 })
 }
 if(o.create&&o.foreign&&!lite)for(const {l,d,name,fresh} of ordered)if(fresh){
 const w=writer(target as Sql,db,d,{schema:d.schema,name})
 d.foreign.forEach((f,i)=>{
 const other=!f.table||f.table===SELF?undefined:(JSON.parse(f.table) as [string,string])[1]
 // MySQL shares these names across the whole database.
 const label=same?f.name:mysql&&f.name&&!f.name.startsWith(name)?(name+'_'+f.name).slice(0,64):f.name
 const sql=w.foreign({...f,name:label,...(f.raw&&{raw:requalify(f.raw,from.schema,to.schema,'"')})},i)
 add(l.item.name,'Add foreign key','ALTER TABLE '+named(name)+' ADD '+sql+';',[made.get(name),other&&made.get(other)].filter(n=>typeof n==='number'))
 })
 }
 if(o.create&&o.triggers)for(const {l,d,name,fresh,verbatim,note} of ordered)if(fresh){
 if(verbatim){for(const sql of verbatim.triggers)add(l.item.name,'Create trigger',sql+';',[made.get(name)],true);continue}
 if(lite&&same&&d.triggers.length)note(d.triggers.length===1?'One trigger isn’t copied, because the table changes.':d.triggers.length+' triggers aren’t copied, because the table changes.')
 if(!same||lite)continue
 const w=writer(target as Sql,db,d,{schema:d.schema,name}),table=named(name)
 d.triggers.forEach((t,i)=>{
 if(t.raw&&name!==l.item.name)return note('The trigger '+t.name+' isn’t copied, because the table gets another name.')
 const sql=t.raw?requalify(t.raw,from.schema,to.schema,'"')+';':w.trigger({...t,action:mysql?requalify(t.action,from.database,db,'`'):requalify(t.action,from.schema,to.schema,'"')},i,table)
 add(l.item.name,'Create trigger',sql,[made.get(name)],true)
 })
 }

 for(const l of inLine){
 const {item}=l,note=(message:string)=>{notes.push({object:item.name,text:message})}
 if(!same){note('Views are written for one kind of database, so this one isn’t copied.');continue}
 if(!o.create)continue
 if(l.existing&&!o.drop){note('It’s already there, so it stays as it is.');continue}
 const {view}=l.view!,move=(sql:string)=>lite?sql:mysql?requalify(sql,from.database,db,'`'):requalify(sql,from.schema,to.schema,'"')
 const fresh=newView(lite?'main':to.schema,{...view,schema:lite?'main':to.schema,name:item.target.trim(),definer:'',owner:'',was:undefined})
 const {text:sql}=saveView(target,db,{view:fresh,body:move(view.materialized?view.was?.populated===false?body(l)+'\nWITH NO DATA':body(l):body(l))})
 const index=add(item.name,'Create '+item.kind,mysql?known(sql):lite&&file?sql.replace(/^BEGIN;\n|\nCOMMIT;$/g,''):sql,[gone],mysql)
 if(o.indexes&&view.was?.indexes?.length){
 if(item.target!==item.name)note('Its indexes aren’t copied, because it gets another name.')
 else for(const sql of view.was.indexes)add(item.name,'Create index',move(sql),[index])
 }
 if(lite&&view.was?.triggers?.length&&o.triggers)for(const sql of view.was.triggers)add(item.name,'Create trigger',sql+';',[index],true)
 }
 return {steps,notes}
}

function mongoPlan({options:o,loaded}:Input):Plan{
 const steps:Planned[]=[],notes:Plan['notes']=[]
 function add(object:string,label:string,command:unknown,needs:(number|undefined)[]){
 const json=JSON.stringify(command)
 steps.push({kind:'run',object,label,text:json,sql:json,needs:needs.filter(n=>n!==undefined)})
 return steps.length-1
 }
 for(const l of inOrder(loaded,l=>l.item.name,l=>l.view?[l.view.view.source]:[])){
 const {item}=l,name=item.target.trim(),view=item.kind==='view'
 if(l.problem){notes.push({object:item.name,text:l.problem});continue}
 const gone=l.existing&&o.drop?add(item.name,view?'Drop view':'Drop collection',{drop:name},[]):undefined
 const fresh=!l.existing||o.drop
 if(view){
 if(!fresh)notes.push({object:item.name,text:'It’s already there, so it stays as it is.'})
 else if(o.create){
 const {view:v,body}=l.view!,source=loaded.find(x=>x.item.name===v.source)?.item.target.trim()??v.source
 const {text:command}=saveView('mongo','',{view:newView('',{name,source,...(v.collation&&{collation:v.collation})}),body})
 steps.push({kind:'run',object:item.name,label:'Create view',text:command,sql:command,needs:gone===undefined?[]:[gone]})
 }
 continue
 }
 const made=fresh&&o.create?add(item.name,'Create collection',{create:name,...l.options as object},[gone]):undefined
 if(o.records)steps.push({kind:'copy',object:item.name,label:'Copy documents',from:item.name,to:name,columns:[],filter:item.filter,needs:[made,gone].filter(n=>n!==undefined),sql:'Copies the documents of '+item.name+(item.filter.trim()?' that match '+item.filter.trim():'')})
 if(fresh&&o.create&&o.indexes&&l.indexes?.length)add(item.name,'Create indexes',{createIndexes:name,indexes:l.indexes},[made])
 }
 return {steps,notes}
}

/** Works out every step, in the order they have to run. Throws when a choice can't work. */
export function planTransfer(input:Input):Plan{
 const seen=new Set<string>()
 for(const {item} of input.loaded){
 const name=item.target.trim()
 if(!name)throw Error('Give '+item.name+' a name on the target.')
 if(seen.has(name))throw Error('Two objects would be called '+name+'. Give one of them another name.')
 seen.add(name)
 const names=item.columns?.filter(c=>c.picked).map(c=>c.to.trim())
 if(names&&!names.length)throw Error('Choose at least one field of '+item.name+'.')
 if(names?.some(n=>!n))throw Error('Every field of '+item.name+' needs a name.')
 if(names&&new Set(names).size<names.length)throw Error('Two fields of '+item.name+' have the same name.')
 }
 // Names follow the option, unless someone typed their own.
 const options={...input.options,drop:input.options.drop&&input.options.create}
 const loaded=options.names&&input.from.engine!=='mongo'?input.loaded.map(l=>l.item.columns||!l.table?l:{...l,item:{...l.item,columns:l.table.fields.map(f=>({from:f.name,to:cased(f.name,options),type:'',picked:true}))}}):input.loaded
 return input.from.engine==='mongo'?mongoPlan({...input,options,loaded}):sqlPlan({...input,options,loaded})
}
