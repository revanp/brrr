import type {Entity} from '../../shared/api'
import {get} from '../api'
import {identifier,replaceView} from '../schema'
import {app,type Connection} from '../workspace/model'

const literal=(value:string)=>"'"+value.replaceAll("'","''")+"'"
/** Opens a view's definition as a statement that saves it again when run. */
export async function openView(p:Connection,db:string,item:Entity){
 const {name,schema}=item,scope={connection:p.id,database:db}
 let text:string|undefined
 if(p.driver==='mongo'){
 const reply=JSON.parse(String((await get('command',{...scope,query:JSON.stringify({listCollections:1,filter:{name}})})).rows[0][0]))
 const view=reply.cursor.firstBatch[0]?.options
 text=view&&JSON.stringify({collMod:name,viewOn:view.viewOn,pipeline:view.pipeline},null,2)
 }else if(p.driver==='mysql'){
 const row=(await get('query',{...scope,query:'SHOW CREATE VIEW '+identifier('mysql',db)+'.'+identifier('mysql',name)})).rows[0]
 text=replaceView(String(row[1]))
 }else if(p.driver==='sqlite'){
 const row=(await get('query',{...scope,query:'SELECT sql FROM sqlite_schema WHERE name='+literal(name)})).rows[0]
 text=row&&String(row[0])
 }else{
 // Replacing a view resets options such as security_invoker unless they are repeated.
 const query=`SELECT CASE c.relkind WHEN 'v' THEN 'CREATE OR REPLACE VIEW ' ELSE 'CREATE MATERIALIZED VIEW ' END||format('%I.%I',n.nspname,c.relname)||coalesce(E'\\nWITH ('||array_to_string(c.reloptions,', ')||')','')||E' AS\\n'||pg_get_viewdef(c.oid,true) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('v','m') AND n.nspname=${literal(schema)} AND c.relname=${literal(name)}`
 const row=(await get('query',{...scope,query})).rows[0]
 text=row&&String(row[0])
 }
 if(!text)throw Error('This view isn’t on the server anymore.')
 const t=app.add(p,db,p.driver==='mongo'?item:undefined,text,name+(p.driver==='mongo'?'.json':'.sql'))
 t.once=true
 if(p.driver==='mongo')t.operation='command'
}
