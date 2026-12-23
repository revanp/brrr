import {useCallback,useLayoutEffect,useRef,useState} from 'react'
import type {Driver} from '../../shared/api'
import {get} from '../api'
import type {DatabaseOptions} from '../schema'
import type {Connection} from '../workspace/model'
import {Choice,CreateForm} from './CreateForm'
import {useLoad} from './Fields'
import {plan} from './operations'

interface Locale {name:string;encoding:string}
interface Choices {owner?:string;owners?:string[];encoding:string;encodings:string[];collation:string;ctype?:string;locales:Locale[];defaults?:Record<string,string>}
// One JSON value, because query results stop at 500 rows and servers can list more locales than that.
const postgres=`SELECT json_build_object(
 'owner',current_user,
 'owners',(SELECT json_agg(rolname ORDER BY rolname) FROM pg_roles WHERE rolname !~ '^pg_'),
 'encoding',pg_encoding_to_char(encoding),
 'encodings',(SELECT json_agg(pg_encoding_to_char(i) ORDER BY pg_encoding_to_char(i)) FROM generate_series(0,34) i),
 'collation',datcollate,
 'ctype',datctype,
 'locales',(SELECT json_agg(l) FROM (
  SELECT collcollate AS name,CASE WHEN collencoding<0 THEN '' ELSE pg_encoding_to_char(collencoding) END AS encoding FROM pg_collation WHERE collprovider='c'
  UNION SELECT datcollate,pg_encoding_to_char(encoding) FROM pg_database
  UNION SELECT datctype,pg_encoding_to_char(encoding) FROM pg_database
  ORDER BY 1) l)
) FROM pg_database WHERE datname='template1'`
async function choices(connection:string,driver:Driver):Promise<Choices|undefined>{
 if(driver==='mongo')return
 const query=async(sql:string)=>(await get('query',{connection,database:'',query:sql})).rows
 if(driver==='postgres')return JSON.parse(String((await query(postgres))[0][0]))
 const [[server],rows]=await Promise.all([query('SELECT @@character_set_server, @@collation_server'),query('SELECT COLLATION_NAME, CHARACTER_SET_NAME, IS_DEFAULT FROM information_schema.COLLATIONS WHERE CHARACTER_SET_NAME IS NOT NULL ORDER BY 2, 1')])
 const locales=rows.map(r=>({name:String(r[0]),encoding:String(r[1])}))
 return {encoding:String(server[0]),collation:String(server[1]),locales,encodings:[...new Set(locales.map(l=>l.encoding))],defaults:Object.fromEntries(rows.filter(r=>r[2]==='Yes').map(r=>[r[1],r[0]]))}
}
export function CreateDatabase({p}:{p:Connection}){
 const mongo=p.driver==='mongo',pg=p.driver==='postgres',target={p,db:'',schema:''}
 const {data,error:loadError}=useLoad(useCallback(()=>choices(p.id,p.driver),[p]))
 const [name,setName]=useState(''),[collection,setCollection]=useState(''),[options,setOptions]=useState<DatabaseOptions>({})
 const first=useRef<HTMLInputElement>(null)
 useLayoutEffect(()=>first.current!.focus(),[])
 const encoding=options.encoding||data?.encoding
 const locales=[...new Set(data?.locales.filter(l=>!l.encoding||l.encoding===encoding||pg&&encoding==='SQL_ASCII').map(l=>l.name))]
 function choose(key:keyof DatabaseOptions,label:string,values:string[],initial:string|undefined,hint?:string){
 // A new encoding resets the locales, and WebKit would ignore picking the same one again without a new select.
 return <Choice key={key==='collation'||key==='ctype'?key+options.encoding:key} name={key} label={label} values={values} initial={initial} hint={hint} disabled={!data} value={options[key]} onChange={value=>{
 const next={...options,[key]:value}
 // Locales belong to one encoding, so an earlier choice may no longer fit.
 if(key==='encoding')next.collation=next.ctype=undefined
 setOptions(next)
 }}/>
 }
 const title=<label>Name<input ref={first} name="name" required autoComplete="off" spellCheck={false} placeholder="e.g. shop" value={name} onChange={e=>setName(e.target.value)}/></label>
 const inherited=options.encoding&&data?.defaults?data.defaults[options.encoding]:data?.collation
 return <CreateForm noun="database" target={target} name={name} prepare={()=>plan(target,{kind:'createDatabase',name:name.trim(),collection:collection.trim(),options})}>
 <p>A new database on <strong>{p.name}</strong>.{!mongo&&' Only the name is required.'}</p>
 {pg?<div className="pair">{title}{choose('owner','Owner',data?.owners??[],data?.owner)}</div>:title}
 {mongo?<label>First collection<input name="collection" required autoComplete="off" spellCheck={false} placeholder="e.g. users" value={collection} onChange={e=>setCollection(e.target.value)}/><small>MongoDB only keeps a database once it has a collection.</small></label>:<>
 {choose('encoding',pg?'Encoding':'Character set',data?.encodings??[],data?.encoding,'Which characters text can contain.')}
 {pg?<div className="pair">{choose('collation','Collation order',locales,data?.collation,'How text is sorted.')}{choose('ctype','Character classification',locales,data?.ctype,'What counts as a letter, and its upper and lower case.')}</div>:choose('collation','Collation',locales,inherited,'How text is sorted and compared.')}
 {pg&&<small>Encoding, collation and character classification can’t be changed later.</small>}
 {loadError&&<small>We couldn’t load the options from the server, so its defaults will be used.</small>}</>}
 </CreateForm>
}
