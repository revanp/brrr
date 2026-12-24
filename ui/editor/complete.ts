import type {Completion,CompletionContext,CompletionResult} from '@codemirror/autocomplete'
import {LanguageSupport,syntaxTree} from '@codemirror/language'
import {MySQL,PostgreSQL,SQLite,keywordCompletionSource,schemaCompletionSource,type SQLNamespace} from '@codemirror/lang-sql'
import type {Diagram,Driver,Entity} from '../../shared/api'

// Common names that don’t work, or mean something else, without quotes. In PostgreSQL, `user` is who is signed in.
const reserved=new Set('all and as asc between by case check column constraint create cross current_date current_user default delete desc distinct drop else end except exists false for foreign from full grant group having in index inner insert interval into is join key keys left like limit not null offset on or order outer primary range rank read references release rename repeat replace right row rows select set show some system table then to true union unique update usage use user using values when where window with write'.split(' '))
function name(driver:Driver,label:string,type:string,detail?:string):Completion{
 const plain=(driver==='postgres'?/^[a-z_][a-z_\d]*$/:/^[a-z_][a-z_\d]*$/i).test(label)&&!reserved.has(label.toLowerCase())
 const quote=driver==='mysql'?'`':'"'
 return {label,type,detail,apply:plain?undefined:quote+label.replaceAll(quote,quote+quote)+quote}
}
/** What the editor knows about a database. `fields` holds the columns of each schema that was read so far. */
export interface Known {items:Entity[];fields:Map<string,Diagram>}

export function known(driver:Driver,{items,fields}:Known){
 const schemas=new Map<string,Record<string,SQLNamespace>>(),columns=new Map<string,Completion[]>()
 const read=new Map([...fields].map(([schema,tables])=>[schema,new Map(tables)]))
 for(const item of items){
 // Only PostgreSQL has several schemas in a database.
 const schema=driver==='postgres'?item.schema:'',found=new Map<string,Completion>()
 for(const [column,type] of read.get(schema)?.get(item.name)??[])found.set(column,name(driver,column,'property',type.toLowerCase()))
 const children=[...found.values()],key=item.name.toLowerCase()
 if(!schemas.has(schema))schemas.set(schema,{})
 // An unescaped dot would be read as a schema.
 schemas.get(schema)![item.name.replaceAll('.','\\.')]={self:name(driver,item.name,/view/i.test(item.kind)?'interface':'type'),children}
 columns.set(key,[...columns.get(key)??[],...children])
 }
 const schema:SQLNamespace=driver==='postgres'?Object.fromEntries([...schemas].map(([key,tables])=>[key.replaceAll('.','\\.'),{self:name(driver,key,'namespace'),children:tables}])):schemas.get('')??{}
 return {schema,columns}
}
/** The columns of every table that a statement mentions, whether before or after the cursor. */
export function mentioned(statement:string,columns:Map<string,Completion[]>){
 const found=new Map<string,Completion>()
 for(const [,quoted,plain] of statement.matchAll(/["`]([^"`]+)["`]|([\p{L}_][\p{L}\p{N}_$]*)/gu))for(const column of columns.get((quoted??plain).toLowerCase())??[])found.set(column.label,column)
 return [...found.values()]
}
export function sqlSupport(driver:Driver,about:Known){
 const dialect=driver==='mysql'?MySQL:driver==='postgres'?PostgreSQL:SQLite,{schema,columns}=known(driver,about)
 const words=keywordCompletionSource(dialect,true),afterDot=/\.\s*[\p{L}\p{N}_$]*$/u
 // The SQL package only offers columns after a table and a dot.
 function complete(context:CompletionContext):CompletionResult|null{
 const word=context.matchBefore(/[\p{L}_][\p{L}\p{N}_$]*$/u),from=word?.from??context.pos
 if(!word&&!context.explicit||context.state.sliceDoc(from-1,from)==='.')return null
 let node=syntaxTree(context.state).resolveInner(context.pos,-1)
 if(/String|Comment|Quoted/.test(node.name))return null
 while(node.name!=='Statement'&&node.parent)node=node.parent
 const options=mentioned(context.state.sliceDoc(node.from,node.to),columns)
 return options.length?{from,options:options.map(o=>({...o,boost:1})),validFor:/^[\p{L}\p{N}_$]*$/u}:null
 }
 const sources=[schemaCompletionSource({dialect,schema,defaultSchema:driver==='postgres'?'public':undefined}),complete,(context:CompletionContext)=>context.matchBefore(afterDot)?null:words(context)]
 return new LanguageSupport(dialect.language,sources.map(autocomplete=>dialect.language.data.of({autocomplete})))
}
/** The PostgreSQL schemas whose columns a query needs. Reading all of them would be slow on a large server. */
export function schemasIn(text:string,items:Entity[],current?:string){
 const all=new Set(items.map(item=>item.schema))
 return [...all].filter(schema=>schema==='public'||schema===current||text.includes(schema+'.')||text.includes(schema+'".'))
}
