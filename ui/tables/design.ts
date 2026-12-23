import {fieldTypes,identifier} from '../schema'

export type Section='fields'|'indexes'|'foreign'|'uniques'|'checks'|'excludes'|'rules'|'triggers'|'options'|'comment'|'sql'
type Sql='postgres'|'mysql'
// Lists of columns hold field ids, so renaming a field never breaks an index or key that uses it.
export interface Field {id:string;name:string;type:string;required:boolean;key:boolean;auto:boolean;value:string;comment:string}
export interface Index {name:string;kind:string;columns:string[];method:string;where:string}
export interface Foreign {name:string;columns:string[];table:string;target:string[];onDelete:string;onUpdate:string}
export interface Unique {name:string;columns:string[]}
export interface Check {name:string;expression:string}
export interface Exclude {name:string;method:string;elements:string;where:string}
export interface Rule {name:string;event:string;where:string;mode:string;action:string}
export interface Trigger {name:string;timing:string;events:string[];level:string;when:string;action:string}
export interface TableOptions {owner?:string;tablespace?:string;storage?:string;fill?:string;engine?:string;charset?:string;collation?:string;start?:string;format?:string}
export interface Design {
 name:string;schema:string;comment:string;options:TableOptions
 fields:Field[];indexes:Index[];foreign:Foreign[];uniques:Unique[];checks:Check[];excludes:Exclude[];rules:Rule[];triggers:Trigger[]
 // MySQL commits a table before its triggers, so a failed trigger must not create the table twice.
 created:boolean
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
 for(const row of [...d.indexes,...d.uniques,...d.foreign])row.columns=row.columns.filter(id=>id!==field.id)
 for(const row of d.foreign)if(row.table===SELF)row.target=row.target.filter(id=>id!==field.id)
}
/** Statements in the order they must run. The first one creates the table, unless it already exists. */
export function statements(driver:Sql,db:string,d:Design):string[]{
 const mysql=driver==='mysql'
 function need(section:Section,value:string,text:string){
 if(!value.trim())throw new Problem(section,text)
 return value.trim()
 }
 function id(section:Section,value:string){
 try{return identifier(driver,value.trim())}catch(e){throw new Problem(section,'“'+value+'”: '+(e as Error).message)}
 }
 const text=(value:string)=>"'"+(mysql?value.replaceAll('\\','\\\\'):value).replaceAll("'","''")+"'"
 const word=(value:string)=>{if(!/^\w+$/.test(value))throw new Problem('options','Choose a valid option.');return value}
 const table=id('fields',mysql?db:d.schema)+'.'+id('fields',need('fields',d.name,'Give the table a name.'))
 const label=(section:Section,name:string)=>name.trim()?'CONSTRAINT '+id(section,name)+' ':''
 const where=(value:string)=>value.trim()?' WHERE ('+value.trim()+')':''
 function columns(section:Section,ids:string[],title:string){
 if(!ids.length)throw new Problem(section,'Choose at least one field for '+title+'.')
 return '('+ids.map(x=>id(section,d.fields.find(f=>f.id===x)?.name??x)).join(', ')+')'
 }
 const nth=(name:string,noun:string,i:number)=>name.trim()?'“'+name.trim()+'”':noun+' '+(i+1)

 const triggers=d.triggers.map((t,i)=>{
 const title=nth(t.name,'trigger',i),name=need('triggers',t.name,'Name '+title+', or remove it.')
 if(!t.events.length)throw new Problem('triggers','Choose when '+title+' runs.')
 const head='CREATE TRIGGER '+(mysql?id('triggers',db)+'.':'')+id('triggers',name)+' '+t.timing+' '+t.events.join(' OR ')+' ON '+table
 if(mysql)return head+'\nFOR EACH ROW '+need('triggers',t.action,'Write what '+title+' should do.').replace(/;$/,'')+';'
 const action=need('triggers',t.action,'Choose the function '+title+' runs.').replace(/;$/,'')
 return head+'\n  FOR EACH '+t.level+(t.when.trim()?' WHEN ('+t.when.trim()+')':'')+'\n  EXECUTE FUNCTION '+action+(action.endsWith(')')?'':'()')+';'
 })
 if(d.created)return triggers

 if(!d.fields.length)throw new Problem('fields','Add at least one field.')
 const body=d.fields.map((f,i)=>{
 const name=need('fields',f.name,'Name field '+(i+1)+', or remove it.')
 const type=need('fields',f.type,'Choose a type for “'+name+'”.')
 if(f.auto&&f.value.trim())throw new Problem('fields','“'+name+'” counts up by itself, so it can’t have a default.')
 return id('fields',name)+' '+type
 +(f.auto&&!mysql?' GENERATED BY DEFAULT AS IDENTITY':'')
 +(f.required||f.key?' NOT NULL':mysql?' NULL':'')
 +(f.auto&&mysql?' AUTO_INCREMENT':'')
 +(f.value.trim()?' DEFAULT '+f.value.trim():'')
 +(mysql&&f.comment.trim()?' COMMENT '+text(f.comment.trim()):'')
 })
 const keys=d.fields.filter(f=>f.key).map(f=>f.id)
 if(keys.length)body.push('PRIMARY KEY '+columns('fields',keys,'the key'))
 d.uniques.forEach((u,i)=>body.push(label('uniques',u.name)+'UNIQUE '+columns('uniques',u.columns,nth(u.name,'unique',i))))
 if(mysql)d.indexes.forEach((x,i)=>body.push((x.kind?x.kind+' ':'')+'INDEX '+(x.name.trim()?id('indexes',x.name)+' ':'')+columns('indexes',x.columns,nth(x.name,'index',i))+(x.method?' USING '+x.method:'')))
 d.checks.forEach((c,i)=>body.push(label('checks',c.name)+'CHECK ('+need('checks',c.expression,'Write the condition for '+nth(c.name,'check',i)+'.')+')'))
 if(!mysql)d.excludes.forEach((x,i)=>body.push(label('excludes',x.name)+'EXCLUDE USING '+x.method+' ('+need('excludes',x.elements,'Write what '+nth(x.name,'exclude',i)+' compares.')+')'+where(x.where)))
 d.foreign.forEach((f,i)=>{
 const title=nth(f.name,'foreign key',i),local=columns('foreign',f.columns,title)
 const [schema,name]=f.table===SELF?[d.schema,d.name]:JSON.parse(need('foreign',f.table,'Choose the table '+title+' points to.')) as [string,string]
 if(f.target.length!==f.columns.length)throw new Problem('foreign','Match every field of '+title+' with one referenced field.')
 body.push(label('foreign',f.name)+'FOREIGN KEY '+local+' REFERENCES '+id('foreign',mysql?db:schema)+'.'+id('foreign',name)+' '+columns('foreign',f.target,title)
 +(f.onDelete?' ON DELETE '+f.onDelete:'')+(f.onUpdate?' ON UPDATE '+f.onUpdate:''))
 })
 const o=d.options,tail:string[]=[]
 if(mysql){
 if(o.engine)tail.push('ENGINE = '+word(o.engine))
 if(o.start?.trim()){
 if(!/^[1-9]\d*$/.test(o.start.trim()))throw new Problem('options','Start counting from a whole number above 0.')
 tail.push('AUTO_INCREMENT = '+o.start.trim())
 }
 if(o.charset)tail.push('DEFAULT CHARACTER SET = '+word(o.charset))
 if(o.collation)tail.push('COLLATE = '+word(o.collation))
 if(o.format)tail.push('ROW_FORMAT = '+word(o.format))
 if(d.comment.trim())tail.push('COMMENT = '+text(d.comment.trim()))
 }else{
 if(o.fill?.trim()){
 if(!/^\d+$/.test(o.fill.trim())||Number(o.fill)<10||Number(o.fill)>100)throw new Problem('options','Fill factor goes from 10 to 100.')
 tail.push('WITH (fillfactor = '+Number(o.fill)+')')
 }
 if(o.tablespace)tail.push('TABLESPACE '+id('options',o.tablespace))
 }
 const out=['CREATE '+(!mysql&&o.storage==='UNLOGGED'?'UNLOGGED ':'')+'TABLE '+table+' (\n  '+body.join(',\n  ')+'\n)'+tail.map(x=>'\n'+x).join('')+';']
 if(!mysql){
 d.indexes.forEach((x,i)=>out.push('CREATE '+(x.kind?x.kind+' ':'')+'INDEX '+(x.name.trim()?id('indexes',x.name)+' ':'')+'ON '+table+(x.method?' USING '+x.method:'')+' '+columns('indexes',x.columns,nth(x.name,'index',i))+where(x.where)+';'))
 if(d.comment.trim())out.push('COMMENT ON TABLE '+table+' IS '+text(d.comment.trim())+';')
 for(const f of d.fields)if(f.comment.trim())out.push('COMMENT ON COLUMN '+table+'.'+id('fields',f.name)+' IS '+text(f.comment.trim())+';')
 d.rules.forEach((r,i)=>{
 const title=nth(r.name,'rule',i)
 out.push('CREATE RULE '+id('rules',need('rules',r.name,'Name '+title+', or remove it.'))+' AS ON '+r.event+' TO '+table+where(r.where)+'\n  DO '+r.mode+' '+(r.action.trim().replace(/;$/,'')||'NOTHING')+';')
 })
 }
 out.push(...triggers)
 // Only the owner may add indexes, rules and triggers, so ownership moves last.
 if(!mysql&&o.owner)out.push('ALTER TABLE '+table+' OWNER TO '+id('options',o.owner)+';')
 return out
}
