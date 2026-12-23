import {newField,SELF,type Design,type Field,type Row,type TableOptions} from './design'

interface PgField {name:string;type:string;required:boolean;identity:string;generated:string;value:string|null;comment:string|null;collation:string|null;sequences?:string[]|null}
interface PgConstraint {name:string;type:string;def:string;columns:string[];quoted:string;expression:string|null;schema:string|null;table:string|null;self:boolean;targets:string[]|null;onDelete:string;onUpdate:string;method:string|null;where:string|null;uses:string[]|null}
interface PgIndex {name:string;unique:boolean;method:string;columns:(string|null)[];where:string|null;def:string;plain:string;uses:string[]|null}
export interface PgTable {fields:PgField[];constraints:PgConstraint[]|null;indexes:PgIndex[]|null;rules:{name:string;def:string;plain:boolean}[]|null;triggers:{name:string;def:string;plain:boolean;uses:string[]|null}[]|null;comment:string|null;options:TableOptions}

const uses=(catalog:string,oid:string)=>`(SELECT json_agg(DISTINCT u.attname) FROM pg_depend p JOIN pg_attribute u ON u.attrelid=p.refobjid AND u.attnum=p.refobjsubid WHERE p.classid='${catalog}'::regclass AND p.objid=${oid} AND p.refobjid=c.oid AND p.refobjsubid>0)`
const names=(table:string,keys:string,as='json_agg(a.attname ORDER BY k.i)')=>`(SELECT ${as} FROM unnest(${keys}) WITH ORDINALITY k(n,i) LEFT JOIN pg_attribute a ON a.attrelid=${table} AND a.attnum=k.n)`
const quoted=(table:string,keys:string)=>names(table,keys,`string_agg(quote_ident(a.attname),', ' ORDER BY k.i)`)
export function pgQuery(schema:string,name:string){
 const text=(value:string)=>"'"+value.replaceAll("'","''")+"'"
 return `SELECT json_build_object(
 'fields',(SELECT json_agg(json_build_object('name',a.attname,'type',format_type(a.atttypid,a.atttypmod),'required',a.attnotnull,'identity',a.attidentity::text,'generated',a.attgenerated::text,'value',pg_get_expr(d.adbin,d.adrelid),'comment',col_description(c.oid,a.attnum),
  'sequences',(SELECT json_agg(q.oid::regclass::text ORDER BY q.oid) FROM pg_depend p JOIN pg_class q ON q.oid=p.objid AND q.relkind='S' WHERE p.classid='pg_class'::regclass AND p.refclassid='pg_class'::regclass AND p.refobjid=c.oid AND p.refobjsubid=a.attnum AND p.deptype='a'),
  'collation',(SELECT quote_ident(cn.nspname)||'.'||quote_ident(l.collname) FROM pg_collation l JOIN pg_namespace cn ON cn.oid=l.collnamespace WHERE l.oid=a.attcollation AND a.attcollation<>t.typcollation)) ORDER BY a.attnum)
  FROM pg_attribute a JOIN pg_type t ON t.oid=a.atttypid LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),
 'constraints',(SELECT json_agg(json_build_object('name',o.conname,'type',o.contype::text,'def',pg_get_constraintdef(o.oid),'columns',${names('c.oid','o.conkey')},'quoted',${quoted('c.oid','o.conkey')},'expression',pg_get_expr(o.conbin,o.conrelid),
  'schema',fn.nspname,'table',f.relname,'self',o.confrelid=c.oid,'targets',${names('o.confrelid','o.confkey')},'onDelete',o.confdeltype::text,'onUpdate',o.confupdtype::text,
  'method',am.amname,'where',pg_get_expr(i.indpred,i.indrelid),'uses',${uses('pg_constraint','o.oid')}) ORDER BY o.conname)
  FROM pg_constraint o LEFT JOIN pg_class f ON f.oid=o.confrelid AND o.contype='f' LEFT JOIN pg_namespace fn ON fn.oid=f.relnamespace LEFT JOIN pg_index i ON i.indexrelid=o.conindid AND o.contype IN ('p','u','x') LEFT JOIN pg_class ic ON ic.oid=i.indexrelid LEFT JOIN pg_am am ON am.oid=ic.relam
  WHERE o.conrelid=c.oid AND o.contype IN ('p','u','c','x','f')),
 'indexes',(SELECT json_agg(json_build_object('name',x.relname,'unique',i.indisunique,'method',am.amname,'columns',${names('c.oid','i.indkey::int2[]')},'where',pg_get_expr(i.indpred,i.indrelid),'def',pg_get_indexdef(x.oid),
  'plain','CREATE '||CASE WHEN i.indisunique THEN 'UNIQUE ' ELSE '' END||'INDEX '||quote_ident(x.relname)||' ON '||quote_ident(n.nspname)||'.'||quote_ident(c.relname)||' USING '||quote_ident(am.amname)||' ('||coalesce(${quoted('c.oid','i.indkey::int2[]')},'')||')'||coalesce(' WHERE '||pg_get_expr(i.indpred,i.indrelid),''),'uses',${uses('pg_class','x.oid')}) ORDER BY x.relname)
  FROM pg_index i JOIN pg_class x ON x.oid=i.indexrelid JOIN pg_am am ON am.oid=x.relam WHERE i.indrelid=c.oid AND NOT EXISTS (SELECT 1 FROM pg_constraint o WHERE o.conindid=x.oid AND o.conrelid=c.oid AND o.contype IN ('p','u','x'))),
 'rules',(SELECT json_agg(json_build_object('name',r.rulename,'def',pg_get_ruledef(r.oid),'plain',r.ev_enabled='O' AND r.ev_qual::text='<>') ORDER BY r.rulename) FROM pg_rewrite r WHERE r.ev_class=c.oid AND r.rulename<>'_RETURN'),
 'triggers',(SELECT json_agg(json_build_object('name',g.tgname,'def',pg_get_triggerdef(g.oid),'plain',g.tgenabled='O','uses',${uses('pg_trigger','g.oid')}) ORDER BY g.tgname) FROM pg_trigger g WHERE g.tgrelid=c.oid AND NOT g.tgisinternal),
 'comment',obj_description(c.oid,'pg_class'),
 'options',json_build_object('owner',pg_get_userbyid(c.relowner),'tablespace',(SELECT spcname FROM pg_tablespace s WHERE s.oid=c.reltablespace),'storage',CASE c.relpersistence WHEN 'u' THEN 'UNLOGGED' ELSE 'LOGGED' END,'fill',(SELECT split_part(v,'=',2) FROM unnest(c.reloptions) v WHERE v LIKE 'fillfactor=%'))
) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=${text(schema)} AND c.relname=${text(name)}`
}
// Servers wrap expressions in brackets, which only add noise in a form.
export function bare(value:string){
 if(!value.startsWith('(')||!value.endsWith(')'))return value
 let depth=0,quote=''
 for(let i=0;i<value.length;i++){
 const c=value[i]
 if(quote){if(c===quote)quote='';continue}
 if(c==="'"||c==='"'||c==='`')quote=c
 else if(c==='(')depth++
 else if(c===')'&&!--depth&&i<value.length-1)return value
 }
 return value.slice(1,-1)
}
// A field keeps its id across reads, so a later read can be compared with this one.
const known=(name:string)=>'was:'+name
const actions:Record<string,string>={a:'',r:'RESTRICT',c:'CASCADE',n:'SET NULL',d:'SET DEFAULT'}
function design(schema:string,name:string,comment:string,options:TableOptions,fields:Field[]):Design{
 return {name,schema,comment,options:{},fields,indexes:[],foreign:[],uniques:[],checks:[],excludes:[],rules:[],triggers:[],created:false,was:{schema,name,comment,options}}
}
export function fromPostgres(schema:string,name:string,t:PgTable):Design{
 const constraints=t.constraints??[],key=constraints.find(c=>c.type==='p')
 const d=design(schema,name,t.comment??'',t.options,t.fields.map(f=>{
 let value=f.value??''
 // 'new'::text says no more than 'new' when the column is text already.
 const literal=/^('(?:[^']|'')*')::([\w ".[\]]+?)(?:\(.*\))?$/.exec(value)
 if(literal&&literal[2]===f.type.replace(/\(.*?\)/,''))value=literal[1]
 return newField({id:known(f.name),was:f.name,name:f.name,type:f.type,required:f.required,key:!!key?.columns.includes(f.name),auto:!!f.identity,value:f.generated?'':value,comment:f.comment??'',
 ...(f.generated&&{locked:f.type+' GENERATED ALWAYS AS ('+bare(value)+')'+(f.generated==='s'?' STORED':'')}),...(f.collation&&{collation:'COLLATE '+f.collation}),...(f.sequences&&{sequences:f.sequences})})
 }))
 if(key)d.was!.key={name:key.name,columns:key.columns.map(known)}
 for(const c of constraints){
 const row={name:c.name,was:c.name,uses:c.uses??[]},columns=c.columns?.map(known)??[]
 if(c.type==='u')d.uniques.push({...row,columns,...(c.def!=='UNIQUE ('+c.quoted+')'&&{raw:c.def})})
 if(c.type==='c')d.checks.push({...row,expression:bare(c.expression??''),...(c.def!=='CHECK ('+c.expression+')'&&{raw:c.def})})
 if(c.type==='x'){
 const head='EXCLUDE USING '+c.method+' (',tail=c.where?[') WHERE ('+c.where+')',') WHERE '+c.where].find(x=>c.def.endsWith(x)):')'
 const plain=!!tail&&c.def.startsWith(head)&&c.def.endsWith(tail)
 d.excludes.push({...row,method:c.method??'gist',elements:plain?c.def.slice(head.length,-tail.length):'',where:bare(c.where??''),...(!plain&&{raw:c.def})})
 }
 if(c.type==='f'){
 const plain=/\)(?: ON UPDATE (?:CASCADE|RESTRICT|SET NULL|SET DEFAULT))?(?: ON DELETE (?:CASCADE|RESTRICT|SET NULL|SET DEFAULT))?$/.test(c.def)&&!/ SET (?:NULL|DEFAULT) \(/.test(c.def)
 d.foreign.push({...row,columns,table:c.self?SELF:JSON.stringify([c.schema,c.table]),target:c.self?(c.targets??[]).map(known):c.targets??[],onDelete:actions[c.onDelete]??'',onUpdate:actions[c.onUpdate]??'',...(!plain&&{raw:c.def})})
 }
 }
 for(const x of t.indexes??[])d.indexes.push({name:x.name,was:x.name,uses:x.uses??[],kind:x.unique?'UNIQUE':'',columns:x.columns.filter(n=>n!==null).map(known),method:x.method,where:bare(x.where??''),...(x.def!==x.plain&&{raw:x.def})})
 for(const r of t.rules??[]){
 const m=r.plain?/^CREATE RULE .*? AS\s+ON (INSERT|UPDATE|DELETE) TO .*?\s+DO\s+(INSTEAD\s+)?(.*?);?\s*$/s.exec(r.def):null
 d.rules.push({name:r.name,was:r.name,event:m?.[1]??'INSERT',where:'',mode:m?.[2]?'INSTEAD':'ALSO',action:m?.[3]??'',...(!m&&{raw:r.def})})
 }
 for(const g of t.triggers??[]){
 const m=g.plain&&!/ REFERENCING /.test(g.def)?/^CREATE TRIGGER (?:"(?:[^"]|"")+"|\S+) (BEFORE|AFTER) ((?:INSERT|UPDATE|DELETE|TRUNCATE)(?: OR (?:INSERT|UPDATE|DELETE|TRUNCATE))*) ON .*? FOR EACH (ROW|STATEMENT) (?:WHEN \((.*)\) )?EXECUTE (?:FUNCTION|PROCEDURE) (.*)$/s.exec(g.def):null
 d.triggers.push({name:g.name,was:g.name,uses:g.uses??[],timing:m?.[1]??'BEFORE',events:m?.[2].split(' OR ')??[],level:m?.[3]??'ROW',when:bare(m?.[4]??''),action:m?.[5]??'',...(!m&&{raw:g.def})})
 }
 return d
}

const quote='`((?:[^`]|``)+)`',literal="'(?:[^'\\\\]|''|\\\\.)*'"
const plainName=(value:string)=>value.replaceAll('``','`')
const list=(value:string)=>[...value.matchAll(new RegExp(quote,'g'))].map(m=>plainName(m[1]))
const unescape=(value:string)=>value.replaceAll("''","'").replace(/\\(.)/gs,(_,c:string)=>({n:'\n',r:'\r','0':'\0',t:'\t'})[c]??c)
/** Reads the text after a column's name, or nothing when a part of it isn't understood. */
function column(definition:string):Partial<Field>|undefined{
 let rest=definition
 function take(pattern:string){
 const m=new RegExp('^(?:'+pattern+')(?= |$)','i').exec(rest)
 if(m)rest=rest.slice(m[0].length).trimStart()
 return m
 }
 const type=take("[a-z]+(?:\\((?:"+literal+"|[^')])*\\))?(?: unsigned)?(?: zerofill)?")
 if(!type)return
 const out:Partial<Field>={type:type[0]},keep:string[]=[],collation:string[]=[]
 while(rest){
 let m
 if((m=take('CHARACTER SET \\w+|COLLATE \\w+')))collation.push(m[0])
 else if(take('NOT NULL'))out.required=true
 else if(take('NULL|DEFAULT NULL'))continue
 else if((m=take('ON UPDATE CURRENT_TIMESTAMP(?:\\(\\d*\\))?|/\\*!80023 INVISIBLE \\*/|/\\*!80003 SRID \\d+ \\*/')))keep.push(m[0])
 else if((m=take("DEFAULT ((?:b|x|_\\w+)?"+literal+"|-?[\\d.]+(?:e[+-]?\\d+)?|CURRENT_TIMESTAMP(?:\\(\\d*\\))?)")))out.value=m[1]
 else if(take('AUTO_INCREMENT'))out.auto=true
 else if((m=take('COMMENT ('+literal+')')))out.comment=unescape(m[1].slice(1,-1))
 else if(/^DEFAULT \(/i.test(rest)){
 // An expression default runs to its closing bracket.
 let depth=0,quoted='',end=0
 for(let i=8;i<rest.length&&!end;i++){
 const c=rest[i]
 if(quoted){if(c==='\\')i++;else if(c===quoted)quoted=''}
 else if(c==="'"||c==='`')quoted=c
 else if(c==='(')depth++
 else if(c===')'&&!--depth)end=i+1
 }
 if(!end)return
 out.value=rest.slice(8,end);rest=rest.slice(end).trimStart()
 }else return
 }
 return {...out,...(keep.length&&{keep:keep.join(' ')}),...(collation.length&&{collation:collation.join(' ')})}
}
/** Reads SHOW CREATE TABLE, plus the name, timing, event, statement and definer of each trigger. */
export function fromMysql(schema:string,name:string,sql:string,triggers:string[][]):Design{
 const lines=sql.split('\n'),end=lines.findIndex((l,i)=>i>0&&l.startsWith(')')),tail=lines[end]??''
 if(end<0||!lines[1]?.trimStart().startsWith('`'))throw Error('Brrr can’t read how this table is built.')
 const option=(pattern:string)=>new RegExp(' '+pattern+'=(\\w+)').exec(tail)?.[1]
 const comment=new RegExp(" COMMENT=("+literal+")").exec(tail)
 const d=design(schema,name,comment?unescape(comment[1].slice(1,-1)):'',{engine:option('ENGINE'),charset:option('CHARSET'),collation:option('COLLATE'),format:option('ROW_FORMAT'),start:option('AUTO_INCREMENT')},[])
 for(const line of lines.slice(1,end)){
 const text=line.trim().replace(/,$/,'')
 const match=(pattern:string)=>new RegExp('^'+pattern+'$','s').exec(text)
 let m
 if((m=match(quote+' (.*)'))){
 const field=plainName(m[1]),parsed=column(m[2])
 d.fields.push(newField({id:known(field),was:field,name:field,...(parsed??{type:m[2].split(' ')[0],required:/ NOT NULL/.test(m[2]),locked:m[2]})}))
 }else if((m=match('PRIMARY KEY \\((.*)\\).*'))){
 const columns=list(m[1])
 d.was!.key={name:'PRIMARY',columns:columns.map(known)}
 for(const f of d.fields)f.key=columns.includes(f.name)
 }else if((m=match('(UNIQUE |FULLTEXT |SPATIAL )?KEY '+quote+' (.*)'))){
 const row:Row={name:plainName(m[2]),was:plainName(m[2]),uses:list(m[3])}
 const simple=new RegExp('^\\(('+quote+'(?:,'+quote+')*)\\)(?: USING (BTREE|HASH))?$').exec(m[3])
 const shape={...row,columns:simple?list(simple[1]).map(known):[],...(!simple&&{raw:m[3]})}
 if(m[1]==='UNIQUE ')d.uniques.push(simple?.[4]?{...shape,raw:m[3]}:shape)
 else d.indexes.push({...shape,kind:m[1]?.trim()??'',method:simple?.[4]??'',where:''})
 }else if((m=match('CONSTRAINT '+quote+' (.*)'))){
 const row:Row={name:plainName(m[1]),was:plainName(m[1])},body=m[2]
 const key=new RegExp('^FOREIGN KEY \\((.*?)\\) REFERENCES '+quote+' \\((.*?)\\)((?: ON (?:DELETE|UPDATE) (?:CASCADE|SET NULL|RESTRICT|NO ACTION|SET DEFAULT))*)$').exec(body)
 const action=(on:string)=>new RegExp('ON '+on+' (CASCADE|SET NULL|RESTRICT|SET DEFAULT)').exec(key?.[4]??'')?.[1]??''
 if(body.startsWith('FOREIGN KEY')){
 const self=!!key&&plainName(key[2])===name
 d.foreign.push({...row,uses:list(/^FOREIGN KEY \((.*?)\)/.exec(body)?.[1]??''),columns:list(key?.[1]??'').map(known),table:self?SELF:key?JSON.stringify([schema,plainName(key[2])]):'',target:self?list(key[3]).map(known):list(key?.[3]??''),onDelete:action('DELETE'),onUpdate:action('UPDATE'),...(!key&&{raw:body})})
 }else{
 const plain=/^CHECK \((.*)\)$/s.exec(body)
 d.checks.push({...row,uses:list(body),expression:bare(plain?.[1]??''),...(!plain&&{raw:body})})
 }
 }else throw Error('Brrr can’t read how this table is built.')
 }
 for(const [trigger,timing,event,action,definer] of triggers)d.triggers.push({name:trigger,was:trigger,timing,events:[event],level:'ROW',when:'',action,definer})
 return d
}
