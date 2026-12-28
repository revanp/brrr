import {newField,SELF,type Design} from '../tables/design'

const text=(value:string)=>"'"+value.replaceAll("'","''")+"'"
const id=(value:string)=>'"'+value.replaceAll('"','""')+'"'
interface Raw {
 sql:string
 columns:{name:string;type:string;required:number;value:string|null;pk:number;hidden:number}[]
 indexes:{name:string;unique:number;origin:string;partial:number;sql:string|null;columns:(string|null)[]}[]
 keys:{id:number;seq:number;table:string;from:string;to:string|null;onUpdate:string;onDelete:string}[]
 triggers:string[]
}
/** What SQLite knows about a table, as one JSON value. */
export const sqliteQuery=(name:string)=>`SELECT json_object('sql',s.sql,
 'columns',json((SELECT json_group_array(json_object('name',c.name,'type',c.type,'required',c."notnull",'value',c.dflt_value,'pk',c.pk,'hidden',c.hidden)) FROM pragma_table_xinfo(s.name) c)),
 'indexes',json((SELECT json_group_array(json_object('name',i.name,'unique',i."unique",'origin',i.origin,'partial',i.partial,'sql',(SELECT sql FROM sqlite_schema WHERE type='index' AND name=i.name),'columns',json((SELECT json_group_array(n.name) FROM pragma_index_info(i.name) n)))) FROM pragma_index_list(s.name) i)),
 'keys',json((SELECT json_group_array(json_object('id',f.id,'seq',f.seq,'table',f."table",'from',f."from",'to',f."to",'onUpdate',f.on_update,'onDelete',f.on_delete)) FROM pragma_foreign_key_list(s.name) f)),
 'triggers',json((SELECT json_group_array(sql) FROM sqlite_schema WHERE type='trigger' AND lower(tbl_name)=lower(s.name))))
 FROM sqlite_schema s WHERE s.type='table' AND s.name=${text(name)}`
/** A table as its own statements, and as a design that other engines can use. */
export interface SqliteTable {design:Design;sql:string;indexes:string[];triggers:string[]}
export function readSqlite(name:string,raw:Raw):SqliteTable{
 const known=(column:string)=>'was:'+column.toLowerCase(),keys=raw.columns.filter(c=>c.pk)
 const design:Design={name,schema:'main',comment:'',options:{},created:false,
 fields:raw.columns.filter(c=>c.hidden!==1).map(c=>newField({id:known(c.name),was:c.name,name:c.name,type:c.type,required:!!c.required||!!c.pk,key:!!c.pk,
 // Such a column is the row’s own number, and SQLite fills it in.
 auto:keys.length===1&&!!c.pk&&/^integer$/i.test(c.type),value:c.value??'',...(c.hidden>1&&{locked:c.type+' GENERATED ALWAYS AS (…)'})})),
 indexes:[],foreign:[],uniques:[],checks:[],excludes:[],rules:[],triggers:raw.triggers.map((_,i)=>({name:String(i),timing:'',events:[],level:'',when:'',action:''}))}
 for(const x of raw.indexes)if(x.origin!=='pk'){
 const columns=x.columns.filter(c=>c!==null).map(known),special=!!x.partial||columns.length!==x.columns.length
 if(x.origin==='u')design.uniques.push({name:'',columns})
 else design.indexes.push({name:x.name,kind:x.unique?'UNIQUE':'',columns,method:'',where:'',...(special&&{raw:x.sql??''})})
 }
 for(const key of new Set(raw.keys.map(k=>k.id))){
 const parts=raw.keys.filter(k=>k.id===key).toSorted((a,b)=>a.seq-b.seq),[first]=parts,self=first.table.toLowerCase()===name.toLowerCase(),action=(value:string)=>value==='NO ACTION'?'':value
 // Without columns it means the other table’s key, which this table doesn’t know.
 design.foreign.push({name:'',columns:parts.map(p=>known(p.from)),table:self?SELF:JSON.stringify(['main',first.table]),target:parts.map(p=>self?known(p.to??keys[p.seq]?.name??''):p.to??''),onDelete:action(first.onDelete),onUpdate:action(first.onUpdate)})
 }
 return {design,sql:raw.sql,indexes:raw.indexes.flatMap(x=>x.sql??[]),triggers:raw.triggers}
}
// SQLite reports a default without the brackets that anything but a plain value needs.
const given=(value:string)=>/^(?:[-+]?[\w.]+(?:e[-+]?\d+)?|x?'(?:[^']|'')*'|"(?:[^"]|"")*")$/i.test(value)?value:'('+value+')'
/** Creates a table with its keys. SQLite can’t add those later. */
export function writeSqlite(d:Design){
 const name=(field:string)=>id(d.fields.find(f=>f.id===field)!.name),list=(fields:string[])=>'('+fields.map(name).join(', ')+')'
 const keys=d.fields.filter(f=>f.key),counts=keys.length===1&&keys[0].auto&&/int/i.test(keys[0].type)
 const body=d.fields.map(f=>id(f.name)+' '+(counts&&f===keys[0]?'integer PRIMARY KEY AUTOINCREMENT':f.type+(f.required||f.key?' NOT NULL':'')+(f.value.trim()?' DEFAULT '+given(f.value.trim()):'')))
 if(keys.length&&!counts)body.push('PRIMARY KEY '+list(keys.map(f=>f.id)))
 for(const u of d.uniques)body.push('UNIQUE '+list(u.columns))
 for(const f of d.foreign){
 const [,table]=f.table===SELF?['',d.name]:JSON.parse(f.table) as [string,string]
 body.push('FOREIGN KEY '+list(f.columns)+' REFERENCES '+id(table)+' ('+f.target.map(x=>f.table===SELF?name(x):id(x)).join(', ')+')'+(f.onDelete?' ON DELETE '+f.onDelete:'')+(f.onUpdate?' ON UPDATE '+f.onUpdate:''))
 }
 return 'CREATE TABLE '+id(d.name)+' (\n  '+body.join(',\n  ')+'\n);'
}
