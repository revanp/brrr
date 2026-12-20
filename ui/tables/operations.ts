import type {Edit,Entity} from '../../shared/api'
import {get,message} from '../api'
import {demoData,demoObjects} from '../demo'
import {schemaStatement,type Change} from '../schema'
import {app,same,type Connection} from '../workspace/model'

export interface Target{p:Connection;db:string;item?:Entity;schema:string}
export type Operation=Change|{kind:'alias';name:string}|{kind:'import';name:string;edits:Edit[]}
export interface Plan{change:Operation;sql?:string;command?:string;confirm?:string;alias?:string}
const constraints=new Map<string,{indexes:string[][];foreignKeys:string[][]}>()
function definitions(name:string){
 if(!constraints.has(name))constraints.set(name,{indexes:[],foreignKeys:[]})
 return constraints.get(name)!
}
export async function metadata({p,db,item}:Target,key:'indexes'|'foreignKeys'){
 if(!item)return []
 if(p.demo)return definitions(item.name)[key]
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
 if(p.demo&&(change.schema??schema)!=='public')throw Error('The demo uses the public schema.')
 const sql=schemaStatement(p.driver,db,{schema,original:item?.name,...change})
 const confirm=kind==='drop'?item?.name:kind==='dropColumn'?change.column:kind==='dropIndex'||kind==='dropForeign'?name:undefined
 return {change,sql,confirm,alias}
}
function simulate({item}:Target,{change:c,sql}:Plan){
 const name=c.name,old=item?.name??'',data=demoData[old]
 if(['rename','create','duplicate'].includes(c.kind)&&Object.hasOwn(demoData,name))throw Error('Table already exists.')
 function define(value:typeof data){
 Object.defineProperty(demoData,name,{value,enumerable:true,configurable:true,writable:true})
 demoObjects.push({name,schema:'public',kind:'BASE TABLE'})
 }
 switch(c.kind){
 case 'create':{
 const columns=c.columns.map(x=>x.name)
 if(new Set(columns).size!==columns.length)throw Error('Column names must be unique.')
 define({columns,types:c.columns.map(x=>x.type),rows:[]});break
 }
 case 'duplicate':define({...structuredClone(data),rows:c.data?structuredClone(data.rows):[]});break
 case 'rename':case 'drop':{
 const index=demoObjects.findIndex(o=>o.name===old)
 if(index<0)throw Error('Unknown table')
 demoObjects.splice(index,1);delete demoData[old]
 if(c.kind==='rename'){define(data);constraints.set(name,definitions(old))}
 constraints.delete(old);break
 }
 case 'add':{
 const field=c.columns[0]
 if(data.columns.includes(field.name))throw Error('Duplicate column')
 if(data.rows.length&&field.required)throw Error('Existing rows need a value.')
 data.columns.push(field.name);data.types?.push(field.type);data.rows.forEach(r=>r.push(null));break
 }
 case 'column':case 'dropColumn':{
 const i=data.columns.indexOf(c.column)
 if(i<0)throw Error('Unknown column')
 if(c.kind==='column'){if(data.columns.includes(name))throw Error('Duplicate column');data.columns[i]=name}
 else{data.columns.splice(i,1);data.types?.splice(i,1);data.rows.forEach(r=>r.splice(i,1))}
 break
 }
 case 'import':data.rows.push(...c.edits.map(e=>data.columns.map(k=>Object.hasOwn(e.values,k)?e.values[k]:null)));break
 case 'foreign':case 'dropForeign':case 'index':case 'dropIndex':{
 const list=definitions(old)[c.kind==='index'||c.kind==='dropIndex'?'indexes':'foreignKeys']
 const i=list.findIndex(r=>r[0]===name)
 if(c.kind.startsWith('drop')){if(i>=0)list.splice(i,1)}
 else{if(i>=0)throw Error('Name already exists');list.push([name,sql!,c.kind])}
 }
 }
}
export async function apply(target:Target,review:Plan){
 const {p,db,item,schema}=target,{change,alias,sql,command}=review
 const related=guard(target),scope={connection:p.id,database:db,schema,object:item?.name}
 if(p.demo)simulate(target,review)
 else if(sql)await get('query',{...scope,query:sql})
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
