import type {Design,Field} from '../tables/design'

/** The kinds of SQL a table can be written in. CSV files are read through SQLite. */
export type Engine='postgres'|'mysql'|'sqlite'
type Shape='tiny'|'small'|'int'|'big'|'decimal'|'real'|'double'|'bool'|'bit'|'char'|'varchar'|'text'|'blob'|'date'|'time'|'datetime'|'instant'|'json'|'uuid'|'year'
interface Kind {shape:Shape;args:string;unsigned:boolean}

const shapes:Record<Engine,Record<string,Shape>>={
 postgres:{smallint:'small',integer:'int',bigint:'big',numeric:'decimal',real:'real','double precision':'double',boolean:'bool',bit:'bit',character:'char',bpchar:'char','character varying':'varchar',varchar:'varchar',text:'text',bytea:'blob',date:'date','time without time zone':'time','timestamp without time zone':'datetime','timestamp with time zone':'instant',json:'json',jsonb:'json',uuid:'uuid'},
 mysql:{tinyint:'tiny',smallint:'small',mediumint:'int',int:'int',integer:'int',bigint:'big',decimal:'decimal',numeric:'decimal',float:'real',double:'double',bit:'bit',char:'char',varchar:'varchar',tinytext:'text',text:'text',mediumtext:'text',longtext:'text',binary:'blob',varbinary:'blob',tinyblob:'blob',blob:'blob',mediumblob:'blob',longblob:'blob',geometry:'blob',point:'blob',linestring:'blob',polygon:'blob',vector:'blob',date:'date',time:'time',datetime:'datetime',timestamp:'instant',year:'year',json:'json',uuid:'uuid'},
 sqlite:{},
}
function parse(from:Engine,type:string):Kind{
 const value=type.trim().toLowerCase()
 const args=value.endsWith(']')?'':/\(([\d, ]+)\)/.exec(value)?.[1].replaceAll(' ','')??''
 const name=value.replace(/\(.*?\)/,'').replace(/ (?:unsigned|zerofill)/g,'').replace(/\s+/g,' ').trim(),unsigned=/ unsigned/.test(value)
 if(from!=='sqlite')return {shape:shapes[from][name]??'text',args,unsigned}
 // SQLite takes any type name. These are the ones that say what people keep in the column.
 const shape:Shape=/bool/.test(name)?'bool':/int/.test(name)?'big':/^(?:datetime|timestamp)/.test(name)?'datetime':name==='date'?'date':name==='time'?'time':/char|clob|text/.test(name)?'text'
 :/blob/.test(name)?'blob':/^(?:decimal|numeric)$/.test(name)&&args?'decimal':/real|floa|doub|decimal|numeric/.test(name)?'double':'text'
 return {shape,args,unsigned:false}
}
const sized=(name:string,args:string)=>args?name+'('+args+')':name
const digits=(args:string)=>Number(args.split(',')[0]||0)
// MySQL indexes up to 3072 bytes, and a letter can take four of them.
const INDEXED=768
/** The closest type of another engine. A `key` needs one MySQL can index. */
export function convertType(from:Engine,to:Engine,type:string,key=false):string{
 if(from===to)return type
 const {shape,args,unsigned}=parse(from,type),size=digits(args)
 if(to==='postgres')switch(shape){
 case 'tiny':return 'smallint'
 case 'small':return unsigned?'integer':'smallint'
 case 'int':return unsigned&&/^int/i.test(type)?'bigint':'integer'
 // Unsigned ones too, because keys use them and have to match. The server refuses the few that don’t fit.
 case 'big':return 'bigint'
 case 'decimal':return sized('numeric',args)
 case 'real':return 'real'
 case 'double':return 'double precision'
 case 'bool':return 'boolean'
 case 'bit':return size>1?'bit('+size+')':'boolean'
 case 'char':return size?'char('+size+')':'text'
 case 'varchar':return size?'varchar('+size+')':'text'
 case 'blob':return 'bytea'
 case 'date':return 'date'
 case 'time':return sized('time',args)
 case 'datetime':return sized('timestamp',args)
 case 'instant':return sized('timestamptz',args)
 case 'json':return 'jsonb'
 case 'uuid':return 'uuid'
 case 'year':return 'smallint'
 default:return 'text'
 }
 if(to==='mysql')switch(shape){
 case 'tiny':return 'tinyint'
 case 'small':return 'smallint'
 case 'int':return 'int'
 case 'big':return 'bigint'
 // Without a size, PostgreSQL keeps every digit, and MySQL would keep none after the point.
 case 'decimal':return size&&size<=65?sized('decimal',args):key?'varchar(255)':'longtext'
 case 'real':return 'float'
 case 'double':return 'double'
 case 'bool':return 'tinyint(1)'
 case 'bit':return size<=64?'bit('+(size||1)+')':'varchar('+size+')'
 case 'char':return size&&size<256?'char('+size+')':'varchar('+Math.min(size||255,key?INDEXED:16000)+')'
 case 'varchar':return size&&(key||size<=16000)?'varchar('+Math.min(size,key?INDEXED:size)+')':key?'varchar(255)':'longtext'
 case 'blob':return key?'varbinary(255)':'longblob'
 case 'date':return 'date'
 // PostgreSQL keeps six decimals unless told otherwise.
 case 'time':return sized('time',args||(from==='postgres'?'6':''))
 case 'datetime':case 'instant':return sized('datetime',args||(from==='postgres'?'6':''))
 case 'json':return 'json'
 case 'uuid':return 'char(36)'
 case 'year':return 'year'
 default:return key?'varchar(255)':'longtext'
 }
 switch(shape){
 case 'tiny':case 'small':case 'int':case 'big':case 'year':return 'integer'
 // A SQLite number holds about 15 digits.
 case 'decimal':return size&&size<=15?sized('numeric',args):'text'
 case 'real':case 'double':return 'real'
 case 'bool':return 'boolean'
 case 'bit':return from==='mysql'?'integer':'text'
 case 'blob':return 'blob'
 case 'date':return 'date'
 case 'datetime':case 'instant':return 'datetime'
 default:return 'text'
 }
}

const quoted=(value:string)=>"'"+value.replaceAll("'","''")+"'"
/** A default another engine understands too, or nothing when it says more than a plain value. */
export function convertDefault(from:Engine,to:Engine,value:string,type:string):string|undefined{
 if(from===to)return value
 const plain=value.trim().replace(/^\((.*)\)$/s,'$1').replace(/::[\w ".]+(?:\(\d+(?:,\d+)?\))?$/,''),bool=/^(?:bool|tinyint\(1\))/i.test(type)
 if(/^null$/i.test(plain))return ''
 // MySQL gives long columns no default.
 if(to==='mysql'&&/text|blob|json/i.test(type))return
 if(/^(?:current_timestamp(?:\(\d*\))?|now\(\)|datetime\('now'\))$/i.test(plain)){
 const precision=to==='mysql'?/\((\d)\)/.exec(type)?.[1]:undefined
 return /date|time/i.test(type)&&!/^(?:date|time)(?:\(|$)/i.test(type)?precision?'CURRENT_TIMESTAMP('+precision+')':'CURRENT_TIMESTAMP':undefined
 }
 const bit=/^b'([01]+)'$/i.exec(plain),text=/^'((?:[^']|'')*)'$/s.exec(plain)
 const literal=bit?String(parseInt(bit[1],2)):text?text[1].replaceAll("''","'"):plain
 if(bool||/^(?:true|false)$/i.test(plain)){
 const on=/^(?:true|t|1)$/i.test(literal),off=/^(?:false|f|0)$/i.test(literal)
 if(on||off)return to==='postgres'&&bool?String(on):on?'1':'0'
 return
 }
 if(/^-?\d+(?:\.\d+)?$/.test(literal)&&!/char|text/i.test(type))return literal
 if(!text||literal.startsWith('0000-00-00'))return
 const value_=from==='mysql'?literal.replace(/\\(.)/gs,(_,c:string)=>({n:'\n',r:'\r',t:'\t','0':''})[c]??c):literal
 return quoted(to==='mysql'?value_.replaceAll('\\','\\\\'):value_)
}

/** Points names in SQL to another schema or database, and leaves text and comments as they are. */
export function requalify(sql:string,from:string,to:string,mark:'"'|'`'){
 const quote=(name:string)=>mark+name.replaceAll(mark,mark+mark)+mark
 const names=[quote(from),...(/^[a-z_][\w$]*$/.test(from)?[from]:[])]
 // A backslash only escapes something in MySQL, and in the texts PostgreSQL starts with an E.
 const pieces=mark==='`'?/'(?:[^'\\]|''|\\.)*'|"(?:[^"\\]|""|\\.)*"|`(?:[^`]|``)*`|--[^\n]*|\/\*.*?\*\/|[\w$]+/gs:/e'(?:[^'\\]|''|\\.)*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*.*?\*\/|[\w$]+/gis
 return sql.replace(pieces,(token,at:number)=>names.includes(token)&&sql[at+token.length]==='.'&&sql[at-1]!=='.'?quote(to):token)
}

/** Whether the server works this field out itself, so nothing can be copied into it. */
export const isGenerated=(f:Field)=>!!f.locked&&/GENERATED ALWAYS AS/i.test(f.locked)

/** Whether an expression uses one of these fields. */
export const mentions=(sql:string,names:Set<string>)=>[...sql.matchAll(/'(?:[^'\\]|''|\\.)*'|"((?:[^"]|"")*)"|`((?:[^`]|``)*)`|[\p{L}\p{N}_$]+/gu)].some(([all,double,tick])=>names.has(double?.replaceAll('""','"')??tick?.replaceAll('``','`')??all))

/** Rewrites a table for another engine. `note` hears about everything that doesn't come along. */
export function convertDesign(d:Design,from:Engine,to:Engine,note:(text:string)=>void):Design{
 const keyed=new Set([...d.fields.filter(f=>f.key).map(f=>f.id),...[...d.uniques,...d.foreign].flatMap(x=>x.columns),...d.indexes.filter(x=>x.kind==='UNIQUE').flatMap(x=>x.columns)])
 const lost:string[]=[]
 const fields=d.fields.map((f):Field=>{
 const type=convertType(from,to,f.type,keyed.has(f.id))
 let value=''
 if(f.value.trim()&&!f.auto){
 const kept=convertDefault(from,to,f.value,type)
 if(kept===undefined)lost.push(f.name)
 value=kept??''
 }
 if(to==='mysql'&&type==='varchar('+INDEXED+')'&&keyed.has(f.id)&&digits(parse(from,f.type).args)>INDEXED)note(f.name+' becomes '+type+', because MySQL can’t index longer text. Longer values are refused.')
 if(isGenerated(f))note(f.name+' becomes an ordinary column with the values it has now.')
 if(f.keep&&/ON UPDATE/i.test(f.keep))note(f.name+' no longer updates itself.')
 return {id:f.id,name:f.name,type,required:f.required,key:f.key,auto:f.auto,value,comment:f.comment}
 })
 if(lost.length)note('The default of '+lost.join(', ')+' isn’t copied.')
 const count=(rows:unknown[],one:string,many:string)=>{if(rows.length)note(rows.length===1?'One '+one+' isn’t copied.':rows.length+' '+many+' aren’t copied.')}
 const at=(id:string)=>fields.find(f=>f.id===id)!
 const bytes=(id:string)=>{const m=/^(?:var)?(char|binary)\((\d+)\)/i.exec(at(id).type);return m?Number(m[2])*(m[1]==='char'?4:1):8}
 const wide=(x:{columns:string[]})=>to==='mysql'&&x.columns.reduce((n,id)=>n+bytes(id),0)>INDEXED*4
 let plain=d.indexes.filter(x=>!x.raw&&!x.where.trim()&&!/FULLTEXT|SPATIAL/.test(x.kind)&&x.columns.length&&/^(?:|btree|hash)$/i.test(x.method))
 let uniques=d.uniques.filter(x=>!x.raw)
 const foreign=d.foreign.filter(x=>!x.raw)
 count([...d.indexes.filter(x=>!plain.includes(x)),...d.uniques.filter(x=>x.raw)],'special index','special indexes')
 count(d.foreign.filter(x=>x.raw),'foreign key','foreign keys')
 count(d.checks,'check','checks');count(d.excludes,'exclusion','exclusions');count(d.rules,'rule','rules');count(d.triggers,'trigger','triggers')
 // Only the start of these fits in an index, which says nothing about whether the rest is unique.
 for(const x of [...uniques,...plain.filter(x=>x.kind==='UNIQUE')])if(wide(x))note('The unique key '+(x.name||x.columns.map(id=>at(id).name).join(', '))+' isn’t copied, because it’s longer than MySQL can index.')
 uniques=uniques.filter(x=>!wide(x));plain=plain.filter(x=>x.kind!=='UNIQUE'||!wide(x))
 const long=(id:string)=>/text|blob/i.test(at(id).type)
 return {...d,fields,comment:to==='sqlite'?'':d.comment,checks:[],excludes:[],rules:[],triggers:[],options:to==='mysql'?{engine:'InnoDB',charset:'utf8mb4'}:{},
 uniques,foreign:foreign.map(x=>({...x,...(to==='mysql'&&x.onDelete==='SET DEFAULT'&&{onDelete:''}),...(to==='mysql'&&x.onUpdate==='SET DEFAULT'&&{onUpdate:''})})),
 // MySQL only indexes the start of long text.
 indexes:plain.map(x=>({...x,method:'',...(to==='mysql'&&(x.columns.some(long)||wide(x))&&{raw:'('+x.columns.map(id=>'`'+at(id).name.replaceAll('`','``')+'`'+(long(id)||wide(x)&&bytes(id)>191*4?'(191)':'')).join(', ')+')'})}))}
}
