import {fieldTypes,identifier} from '../schema'

export type Section='definition'|'advanced'|'fields'|'indexes'|'foreign'|'uniques'|'checks'|'excludes'|'rules'|'triggers'|'options'|'comment'|'sql'
type Sql='postgres'|'mysql'
// Lists of columns hold field ids, so renaming a field never breaks an index or key that uses it.
// `sequences` belong to a PostgreSQL serial field. `keep` holds column details the form doesn't show, so changing something else can't lose them. `locked` is a definition the form can't express.
export interface Field {id:string;name:string;type:string;required:boolean;key:boolean;auto:boolean;value:string;comment:string;was?:string;locked?:string;collation?:string;keep?:string;sequences?:string[]}
// `was` is the name on the server. A definition the form can't express stays in `raw`, where it can only be renamed or removed.
export interface Row {name:string;was?:string;raw?:string;uses?:string[]}
export interface Index extends Row {kind:string;columns:string[];method:string;where:string}
export interface Foreign extends Row {columns:string[];table:string;target:string[];onDelete:string;onUpdate:string}
export interface Unique extends Row {columns:string[]}
export interface Check extends Row {expression:string}
export interface Exclude extends Row {method:string;elements:string;where:string}
export interface Rule extends Row {event:string;where:string;mode:string;action:string}
export interface Trigger extends Row {timing:string;events:string[];level:string;when:string;action:string;definer?:string}
export interface TableOptions {owner?:string;tablespace?:string;storage?:string;fill?:string;engine?:string;charset?:string;collation?:string;start?:string;format?:string}
export interface Design {
 name:string;schema:string;comment:string;options:TableOptions
 fields:Field[];indexes:Index[];foreign:Foreign[];uniques:Unique[];checks:Check[];excludes:Exclude[];rules:Rule[];triggers:Trigger[]
 // MySQL commits a table before its triggers, so a failed trigger must not create the table twice.
 created:boolean
 // Set when the design was read from an existing table.
 was?:{schema:string;name:string;comment:string;key?:{name:string;columns:string[]};options:TableOptions}
}
export const SELF='self'
export const sections:Record<Sql,[Section,string][]>={
 postgres:[['fields','Fields'],['indexes','Indexes'],['foreign','Foreign keys'],['uniques','Uniques'],['checks','Checks'],['excludes','Excludes'],['rules','Rules'],['triggers','Triggers'],['options','Options'],['comment','Comment'],['sql','SQL preview']],
 mysql:[['fields','Fields'],['indexes','Indexes'],['foreign','Foreign keys'],['uniques','Uniques'],['checks','Checks'],['triggers','Triggers'],['options','Options'],['comment','Comment'],['sql','SQL preview']],
}
export const newField=(patch:Partial<Field>={}):Field=>({id:crypto.randomUUID(),name:'',type:'',required:false,key:false,auto:false,value:'',comment:'',...patch})
export const newDesign=(schema:string):Design=>({
 name:'',schema,comment:'',options:{},created:false,
 fields:[newField({name:'id',type:fieldTypes.postgres[0],required:true,key:true,auto:true})],
 indexes:[],foreign:[],uniques:[],checks:[],excludes:[],rules:[],triggers:[],
})
export class Problem extends Error{
 constructor(public section:Section,text:string){super(text)}
}
export function removeField(d:Design,field:Field){
 d.fields=d.fields.filter(f=>f!==field)
 // `raw` rows can't be rebuilt without the field, so they stay whole and block saving instead.
 for(const row of [...d.indexes,...d.uniques,...d.foreign])if(!row.raw)row.columns=row.columns.filter(id=>id!==field.id)
 for(const row of d.foreign)if(row.table===SELF&&!row.raw)row.target=row.target.filter(id=>id!==field.id)
 // An existing index or key can't outlive its last field.
 const alive=(row:Row&{columns:string[]})=>!row.was||!!row.raw||row.columns.length>0
 d.indexes=d.indexes.filter(alive);d.uniques=d.uniques.filter(alive);d.foreign=d.foreign.filter(alive)
}
const nth=(name:string,noun:string,i:number)=>name.trim()?'“'+name.trim()+'”':noun+' '+(i+1)
function need(section:Section,value:string,text:string){
 if(!value.trim())throw new Problem(section,text)
 return value.trim()
}
const word=(value:string)=>{if(!/^\w+$/.test(value))throw new Problem('options','Choose a valid option.');return value}
const where=(value:string)=>value.trim()?' WHERE ('+value.trim()+')':''
/** SQL for each part of a design. Foreign keys to the table itself use the name it has while the statement runs. */
export function writer(driver:Sql,db:string,d:Design,self:{schema:string;name:string}){
 const mysql=driver==='mysql'
 function id(section:Section,value:string){
 try{return identifier(driver,value.trim())}catch(e){throw new Problem(section,'“'+value+'”: '+(e as Error).message)}
 }
 const text=(value:string)=>"'"+(mysql?value.replaceAll('\\','\\\\'):value).replaceAll("'","''")+"'"
 const named=(schema:string,name:string)=>id('fields',mysql?db:schema)+'.'+id('fields',name)
 const label=(section:Section,name:string)=>name.trim()?'CONSTRAINT '+id(section,name)+' ':''
 function columns(section:Section,ids:string[],title:string){
 if(!ids.length)throw new Problem(section,'Choose at least one field for '+title+'.')
 return '('+ids.map(x=>id(section,d.fields.find(f=>f.id===x)?.name??x)).join(', ')+')'
 }
 function type(f:Field){
 const value=need('fields',f.type,'Choose a type for “'+f.name.trim()+'”.')
 return value+(f.collation&&/char|text|enum|set|citext/i.test(value)?' '+f.collation:'')
 }
 function definition(f:Field){
 if(f.locked)return f.locked
 const base=type(f)
 if(f.auto&&f.value.trim())throw new Problem('fields','“'+f.name.trim()+'” counts up by itself, so it can’t have a default.')
 return base
 +(f.auto&&!mysql?' GENERATED BY DEFAULT AS IDENTITY':'')
 +(f.required||f.key?' NOT NULL':mysql?' NULL':'')
 +(f.auto&&mysql?' AUTO_INCREMENT':'')
 +(f.value.trim()?' DEFAULT '+f.value.trim():'')
 +(f.keep?' '+f.keep:'')
 +(mysql&&f.comment.trim()?' COMMENT '+text(f.comment.trim()):'')
 }
 return {id,text,named,columns,type,definition,
 field:(f:Field,i:number)=>id('fields',need('fields',f.name,'Name field '+(i+1)+', or remove it.'))+' '+definition(f),
 key:(ids:string[])=>'PRIMARY KEY '+columns('fields',ids,'the key'),
 unique:(u:Unique,i:number)=>label('uniques',u.name)+(u.raw??'UNIQUE '+columns('uniques',u.columns,nth(u.name,'unique',i))),
 inlineIndex:(x:Index,i:number)=>(x.kind?x.kind+' ':'')+'INDEX '+(x.name.trim()?id('indexes',x.name)+' ':'')+(x.raw??columns('indexes',x.columns,nth(x.name,'index',i))+(x.method?' USING '+x.method:'')),
 index:(x:Index,i:number,table:string)=>'CREATE '+(x.kind?x.kind+' ':'')+'INDEX '+(x.name.trim()?id('indexes',x.name)+' ':'')+'ON '+table+(x.method?' USING '+x.method:'')+' '+columns('indexes',x.columns,nth(x.name,'index',i))+where(x.where)+';',
 check:(c:Check,i:number)=>label('checks',c.name)+(c.raw??'CHECK ('+need('checks',c.expression,'Write the condition for '+nth(c.name,'check',i)+'.')+')'),
 exclude:(x:Exclude,i:number)=>label('excludes',x.name)+(x.raw??'EXCLUDE USING '+x.method+' ('+need('excludes',x.elements,'Write what '+nth(x.name,'exclude',i)+' compares.')+')'+where(x.where)),
 foreign(f:Foreign,i:number){
 if(f.raw)return label('foreign',f.name)+f.raw
 const title=nth(f.name,'foreign key',i),local=columns('foreign',f.columns,title)
 const [schema,name]=f.table===SELF?[self.schema,self.name]:JSON.parse(need('foreign',f.table,'Choose the table '+title+' points to.')) as [string,string]
 if(f.target.length!==f.columns.length)throw new Problem('foreign','Match every field of '+title+' with one referenced field.')
 return label('foreign',f.name)+'FOREIGN KEY '+local+' REFERENCES '+id('foreign',mysql?db:schema)+'.'+id('foreign',name)+' '+columns('foreign',f.target,title)
 +(f.onDelete?' ON DELETE '+f.onDelete:'')+(f.onUpdate?' ON UPDATE '+f.onUpdate:'')
 },
 rule(r:Rule,i:number,table:string){
 const title=nth(r.name,'rule',i)
 return 'CREATE RULE '+id('rules',need('rules',r.name,'Name '+title+', or remove it.'))+' AS ON '+r.event+' TO '+table+where(r.where)+'\n  DO '+r.mode+' '+(r.action.trim().replace(/;$/,'')||'NOTHING')+';'
 },
 trigger(t:Trigger,i:number,table:string){
 const title=nth(t.name,'trigger',i),name=need('triggers',t.name,'Name '+title+', or remove it.')
 if(!t.events.length)throw new Problem('triggers','Choose when '+title+' runs.')
 const [,user,host]=/^(.*)@(.*)$/s.exec(t.definer??'')??[],account=(value:string)=>'`'+value.replaceAll('`','``')+'`'
 const head='CREATE '+(user===undefined?'':'DEFINER = '+account(user)+'@'+account(host)+' ')+'TRIGGER '+(mysql?id('triggers',db)+'.':'')+id('triggers',name)+' '+t.timing+' '+t.events.join(' OR ')+' ON '+table
 if(mysql)return head+'\nFOR EACH ROW '+need('triggers',t.action,'Write what '+title+' should do.').replace(/;$/,'')+';'
 const action=need('triggers',t.action,'Choose the function '+title+' runs.').replace(/;$/,'')
 return head+'\n  FOR EACH '+t.level+(t.when.trim()?' WHEN ('+t.when.trim()+')':'')+'\n  EXECUTE FUNCTION '+action+(action.endsWith(')')?'':'()')+';'
 },
 fill(value:string){
 if(!/^\d+$/.test(value.trim())||Number(value)<10||Number(value)>100)throw new Problem('options','Fill factor goes from 10 to 100.')
 return '(fillfactor = '+Number(value)+')'
 },
 mysqlOptions(o:TableOptions){
 const out:string[]=[]
 if(o.engine)out.push('ENGINE = '+word(o.engine))
 if(o.start?.trim()){
 if(!/^[1-9]\d*$/.test(o.start.trim()))throw new Problem('options','Start counting from a whole number above 0.')
 out.push('AUTO_INCREMENT = '+o.start.trim())
 }
 if(o.charset)out.push('DEFAULT CHARACTER SET = '+word(o.charset))
 if(o.collation)out.push('COLLATE = '+word(o.collation))
 if(o.format)out.push('ROW_FORMAT = '+word(o.format))
 return out
 }}
}
/** Statements in the order they must run. The first one creates the table, unless it already exists. */
export function statements(driver:Sql,db:string,d:Design):string[]{
 const mysql=driver==='mysql',w=writer(driver,db,d,d)
 const table=w.named(d.schema,need('fields',d.name,'Give the table a name.'))
 const triggers=d.triggers.map((t,i)=>w.trigger(t,i,table))
 if(d.created)return triggers
 if(!d.fields.length)throw new Problem('fields','Add at least one field.')
 const body=d.fields.map(w.field)
 const keys=d.fields.filter(f=>f.key).map(f=>f.id)
 if(keys.length)body.push(w.key(keys))
 body.push(...d.uniques.map(w.unique))
 if(mysql)body.push(...d.indexes.map(w.inlineIndex))
 body.push(...d.checks.map(w.check))
 if(!mysql)body.push(...d.excludes.map(w.exclude))
 body.push(...d.foreign.map(w.foreign))
 const o=d.options,tail=mysql?w.mysqlOptions(o):[]
 if(mysql&&d.comment.trim())tail.push('COMMENT = '+w.text(d.comment.trim()))
 if(!mysql&&o.fill?.trim())tail.push('WITH '+w.fill(o.fill))
 if(!mysql&&o.tablespace)tail.push('TABLESPACE '+w.id('options',o.tablespace))
 const out=['CREATE '+(!mysql&&o.storage==='UNLOGGED'?'UNLOGGED ':'')+'TABLE '+table+' (\n  '+body.join(',\n  ')+'\n)'+tail.map(x=>'\n'+x).join('')+';']
 if(!mysql){
 out.push(...d.indexes.map((x,i)=>w.index(x,i,table)))
 if(d.comment.trim())out.push('COMMENT ON TABLE '+table+' IS '+w.text(d.comment.trim())+';')
 for(const f of d.fields)if(f.comment.trim())out.push('COMMENT ON COLUMN '+table+'.'+w.id('fields',f.name)+' IS '+w.text(f.comment.trim())+';')
 out.push(...d.rules.map((r,i)=>w.rule(r,i,table)))
 }
 out.push(...triggers)
 // Only the owner may add indexes, rules and triggers, so ownership moves last.
 if(!mysql&&o.owner)out.push('ALTER TABLE '+table+' OWNER TO '+w.id('options',o.owner)+';')
 return out
}

/** `undo` puts back what a step removed, in case the step that replaces it fails. */
export interface Step {sql:string;undo?:string}
export interface Changes {steps:Step[];removed:{noun:string;name:string}[]}
interface Diff<T> {gone:T[];made:{row:T;i:number}[];changed:{row:T;old:T;i:number}[];renamed:{row:T;old:T}[]}
const same=(a:Row,b:Row)=>JSON.stringify({...a,name:''})===JSON.stringify({...b,name:''})
function diff<T extends Row>(section:Section,noun:string,old:T[],now:T[]):Diff<T>{
 const out:Diff<T>={gone:old.filter(o=>!now.some(n=>n.was===o.was)),made:[],changed:[],renamed:[]}
 now.forEach((row,i)=>{
 const before=row.was===undefined?undefined:old.find(o=>o.was===row.was)
 if(!before){out.made.push({row,i});return}
 need(section,row.name,'“'+row.was+'” needs a name. To delete the '+noun+', remove its row.')
 if(!same(row,before))out.changed.push({row,old:before,i})
 else if(row.name.trim()!==before.name)out.renamed.push({row,old:before})
 })
 return out
}
// Fields that can stay where they are: the longest run already in order. Every other field has to move.
function settled(order:number[]){
 const best=order.map(x=>[x])
 order.forEach((x,i)=>{for(let j=0;j<i;j++)if(order[j]<x&&best[j].length+1>best[i].length)best[i]=[...best[j],x]})
 return new Set(best.reduce((a,b)=>b.length>a.length?b:a,[] as number[]))
}
const textual=(type:string)=>/^(text|character|varchar|char|citext|name)\b/i.test(type.trim())&&!type.trim().endsWith(']')
/** What it takes to turn the table `a`, as read from the server, into the design `b`. */
export function alterations(driver:Sql,db:string,a:Design,b:Design):Changes{
 const mysql=driver==='mysql',w=writer(driver,db,b,a),old=writer(driver,db,a,a),table=w.named(a.schema,a.name)
 need('fields',b.name,'Give the table a name.')
 if(!b.fields.length)throw new Problem('fields','Keep at least one field.')
 b.fields.forEach((f,i)=>need('fields',f.name,'Name field '+(i+1)+', or remove it.'))
 const indexes=diff('indexes','index',a.indexes,b.indexes),uniques=diff('uniques','unique',a.uniques,b.uniques),checks=diff('checks','check',a.checks,b.checks)
 const excludes=diff('excludes','exclude',a.excludes,b.excludes),foreign=diff('foreign','foreign key',a.foreign,b.foreign),rules=diff('rules','rule',a.rules,b.rules),triggers=diff('triggers','trigger',a.triggers,b.triggers)
 const lost=a.fields.filter(f=>!b.fields.some(x=>x.id===f.id))
 // Servers silently drop some of these along with the field, so ask for an explicit choice.
 for(const [section,now,before] of [['indexes',b.indexes,a.indexes],['uniques',b.uniques,a.uniques],['checks',b.checks,a.checks],['excludes',b.excludes,a.excludes],['foreign',b.foreign,a.foreign],['triggers',b.triggers,a.triggers]] as [Section,Row[],Row[]][])
 for(const row of now){
 const field=lost.find(f=>row.uses?.includes(f.was!))
 if(field&&before.some(o=>o.was===row.was&&same(o,row)))throw new Problem(section,'“'+row.name+'” uses the field “'+field.was+'”, which you’re removing. Change or remove it too.')
 }
 const key=a.was!.key,keys=b.fields.filter(f=>f.key).map(f=>f.id)
 const rekeyed=keys.length!==(key?.columns.length??0)||keys.some(x=>!key?.columns.includes(x))
 const newKey=[...(key?.columns??[]).filter(x=>keys.includes(x)),...keys.filter(x=>!key?.columns.includes(x))]
 const removed=[...lost.map(f=>({noun:'field',name:f.was!})),...(rekeyed&&key&&!keys.length?[{noun:'primary key',name:key.name}]:[])]
 for(const [noun,d] of [['index',indexes],['foreign key',foreign],['unique',uniques],['check',checks],['exclude',excludes],['rule',rules],['trigger',triggers]] as [string,Diff<Row>][])removed.push(...d.gone.map(row=>({noun,name:row.was!})))
 const stale=<T,>(d:Diff<T>)=>[...d.gone,...d.changed.map(c=>c.old)]
 const fresh=<T,>(d:Diff<T>)=>[...d.changed,...d.made].sort((x,y)=>x.i-y.i)
 const before=(f:Field)=>a.fields.find(x=>x.id===f.id)
 const name=b.name.trim(),comment=b.comment.trim()

 if(mysql){
 const steps:Step[]=[],parts:string[]=[]
 // Renaming a foreign key or check means replacing it.
 const keysGone=[...stale(foreign),...foreign.renamed.map(r=>r.old)],keysMade=[...fresh(foreign),...foreign.renamed.map(r=>({row:r.row,i:0}))]
 for(const f of keysGone){
 const drop='DROP FOREIGN KEY '+w.id('foreign',f.was!)
 // MySQL refuses to reuse a foreign key's name within one statement.
 if(keysMade.some(m=>m.row.name.trim().toLowerCase()===f.was!.toLowerCase()))steps.push({sql:'ALTER TABLE '+table+' '+drop+';',undo:'ALTER TABLE '+table+' ADD '+old.foreign(a.foreign.find(x=>x.was===f.was)!,0)+';'})
 else parts.push(drop)
 }
 for(const c of [...stale(checks),...checks.renamed.map(r=>r.old)])parts.push('DROP CONSTRAINT '+w.id('checks',c.was!))
 for(const x of [...stale(indexes),...stale(uniques)])parts.push('DROP INDEX '+w.id('indexes',x.was!))
 if(rekeyed&&key)parts.push('DROP PRIMARY KEY')
 for(const f of lost)parts.push('DROP COLUMN '+w.id('fields',f.was!))
 // MODIFY COLUMN gives a field without a character set the table's new default, so name the old one.
 const {charset,collation}=a.was!.options,pin=(b.options.charset||b.options.collation)&&charset?' CHARACTER SET '+charset+(collation?' COLLATE '+collation:''):''
 function pinned(f:Field,was:Field):Field{
 const type=/^(?:\w*char|\w*text|enum|set)\b(?:\((?:'(?:[^']|'')*'|[^')])*\))?/i
 if(!pin||f.collation||!type.test(was.type)||/ (?:character set|charset|collate) /i.test((f.locked??f.type)+' '))return f
 return f.locked?{...f,locked:f.locked.replace(type,x=>x+pin)}:{...f,collation:pin.trim()}
 }
 const order=b.fields.map(f=>a.fields.findIndex(x=>x.id===f.id)),fixed=settled(order.filter(x=>x>=0))
 b.fields.forEach((f,i)=>{
 const was=before(f),place=i?' AFTER '+w.id('fields',b.fields[i-1].name):' FIRST',moved=!!was&&!fixed.has(order[i])
 if(!was)parts.push('ADD COLUMN '+w.field(f,i)+(i===b.fields.length-1&&!lost.length&&fixed.size===a.fields.length?'':place))
 else if(moved||w.definition(f)!==old.definition(was))parts.push((f.name.trim()===was.name?'MODIFY COLUMN ':'CHANGE COLUMN '+w.id('fields',was.name)+' ')+w.field(pinned(f,was),i)+(moved?place:''))
 else if(f.name.trim()!==was.name)parts.push('RENAME COLUMN '+w.id('fields',was.name)+' TO '+w.id('fields',f.name))
 })
 for(const x of [...indexes.renamed,...uniques.renamed])parts.push('RENAME INDEX '+w.id('indexes',x.old.name)+' TO '+w.id('indexes',x.row.name))
 if(rekeyed&&newKey.length)parts.push('ADD '+w.key(newKey))
 for(const {row,i} of fresh(uniques))parts.push('ADD '+w.unique(row,i))
 for(const {row,i} of fresh(indexes))parts.push('ADD '+w.inlineIndex(row,i))
 for(const {row,i} of [...fresh(checks),...checks.renamed.map(r=>({row:r.row,i:0}))])parts.push('ADD '+w.check(row,i))
 for(const {row,i} of keysMade)parts.push('ADD '+w.foreign(row,i))
 parts.push(...w.mysqlOptions(b.options))
 if(comment!==a.was!.comment.trim())parts.push('COMMENT = '+w.text(comment))
 if(name!==a.name)parts.push('RENAME TO '+w.named(b.schema,name))
 if(parts.length)steps.push({sql:'ALTER TABLE '+table+'\n  '+parts.join(',\n  ')+';'})
 const now=w.named(b.schema,name),drop=(t:Trigger)=>'DROP TRIGGER '+w.id('triggers',db)+'.'+w.id('triggers',t.was!)+';'
 for(const t of triggers.gone)steps.push({sql:drop(t)})
 for(const {row,old:was,i} of [...triggers.changed,...triggers.renamed.map(r=>({...r,i:0}))])steps.push({sql:drop(was),undo:old.trigger(was,0,now)},{sql:w.trigger(row,i,now)})
 for(const {row,i} of triggers.made)steps.push({sql:w.trigger(row,i,now)})
 return {steps,removed}
 }

 const out:string[]=[],alter=(change:string)=>out.push('ALTER TABLE '+table+' '+change+';')
 const schema=w.id('fields',a.schema)
 for(const t of stale(triggers))out.push('DROP TRIGGER '+w.id('triggers',t.was!)+' ON '+table+';')
 for(const r of stale(rules))out.push('DROP RULE '+w.id('rules',r.was!)+' ON '+table+';')
 for(const c of [...stale(foreign),...stale(uniques),...stale(checks),...stale(excludes)])alter('DROP CONSTRAINT '+w.id('foreign',c.was!))
 if(rekeyed&&key)alter('DROP CONSTRAINT '+w.id('fields',key.name))
 for(const x of stale(indexes))out.push('DROP INDEX '+schema+'.'+w.id('indexes',x.was!)+';')
 for(const f of lost)alter('DROP COLUMN '+w.id('fields',f.was!))
 for(const f of b.fields){
 const was=before(f)
 if(was&&was.name!==f.name.trim())alter('RENAME COLUMN '+w.id('fields',was.name)+' TO '+w.id('fields',f.name))
 }
 for(const {row,old:was} of [...foreign.renamed,...uniques.renamed,...checks.renamed,...excludes.renamed])alter('RENAME CONSTRAINT '+w.id('foreign',was.name)+' TO '+w.id('foreign',row.name))
 for(const {row,old:was} of indexes.renamed)out.push('ALTER INDEX '+schema+'.'+w.id('indexes',was.name)+' RENAME TO '+w.id('indexes',row.name)+';')
 for(const {row,old:was} of rules.renamed)out.push('ALTER RULE '+w.id('rules',was.name)+' ON '+table+' RENAME TO '+w.id('rules',row.name)+';')
 for(const {row,old:was} of triggers.renamed)out.push('ALTER TRIGGER '+w.id('triggers',was.name)+' ON '+table+' RENAME TO '+w.id('triggers',row.name)+';')
 b.fields.forEach((f,i)=>{
 const was=before(f),column='ALTER COLUMN '+w.id('fields',f.name)+' '
 if(!was){alter('ADD COLUMN '+w.field(f,i));return}
 if(f.locked)return
 w.definition(f)
 const retyped=w.type(f)!==old.type(was),value=f.value.trim(),revalued=retyped||value!==was.value.trim()
 if(was.auto&&!f.auto)alter(column+'DROP IDENTITY')
 // A default may not convert along with its column, so it's set again afterwards.
 if(revalued&&was.value.trim())alter(column+'DROP DEFAULT')
 // Only text needs an explicit conversion. Elsewhere it would cut values that don't fit instead of failing.
 if(retyped)alter(column+'TYPE '+w.type(f)+(textual(was.type)&&!textual(f.type)?' USING '+w.id('fields',f.name)+'::'+f.type.trim():''))
 if((f.required||f.key)!==(was.required||was.key))alter(column+(f.required||f.key?'SET':'DROP')+' NOT NULL')
 if(f.auto&&!was.auto){
 if(!f.required&&!f.key)throw new Problem('fields','“'+f.name.trim()+'” counts up by itself, so tick Not null as well.')
 // Otherwise pg_get_serial_sequence finds the serial's old sequence instead of the new one.
 for(const sequence of was.sequences??[])out.push('ALTER SEQUENCE '+sequence+' OWNED BY NONE;')
 alter(column+'ADD GENERATED BY DEFAULT AS IDENTITY')
 // The counter starts at 1, which rows already in the table may be using.
 out.push('SELECT setval(pg_get_serial_sequence('+w.text(table)+', '+w.text(f.name.trim())+'), greatest(coalesce(max('+w.id('fields',f.name)+'), 0) + 1, 1), false) FROM '+table+';')
 }
 if(revalued&&value)alter(column+'SET DEFAULT '+value)
 })
 if(rekeyed&&newKey.length)alter('ADD '+w.key(newKey))
 for(const {row,i} of fresh(uniques))alter('ADD '+w.unique(row,i))
 for(const {row,i} of fresh(checks))alter('ADD '+w.check(row,i))
 for(const {row,i} of fresh(excludes))alter('ADD '+w.exclude(row,i))
 for(const {row,i} of fresh(foreign))alter('ADD '+w.foreign(row,i))
 for(const {row,i} of fresh(indexes))out.push(w.index(row,i,table))
 for(const {row,i} of fresh(rules))out.push(w.rule(row,i,table))
 for(const {row,i} of fresh(triggers))out.push(w.trigger(row,i,table))
 const say=(on:string,value:string)=>out.push('COMMENT ON '+on+' IS '+(value?w.text(value):'NULL')+';')
 if(comment!==a.was!.comment.trim())say('TABLE '+table,comment)
 for(const f of b.fields)if(f.comment.trim()!==(before(f)?.comment.trim()??''))say('COLUMN '+table+'.'+w.id('fields',f.name),f.comment.trim())
 const o=b.options
 if(o.fill?.trim())alter('SET '+w.fill(o.fill))
 if(o.storage)alter('SET '+word(o.storage))
 if(o.tablespace)alter('SET TABLESPACE '+w.id('options',o.tablespace))
 if(name!==a.name)alter('RENAME TO '+w.id('fields',name))
 if(b.schema!==a.schema)out.push('ALTER TABLE '+w.named(a.schema,name)+' SET SCHEMA '+w.id('fields',b.schema)+';')
 if(o.owner)out.push('ALTER TABLE '+w.named(b.schema,name)+' OWNER TO '+w.id('options',o.owner)+';')
 // Sent together, PostgreSQL runs these as one transaction.
 return {steps:out.length?[{sql:out.join('\n')}]:[],removed}
}
