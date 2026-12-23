import {useCallback,useLayoutEffect,useRef,useState} from 'react'
import {get} from '../api'
import {app} from '../workspace/model'
import {Choice,CreateForm} from './CreateForm'
import {useLoad} from './Fields'
import {plan,type Target} from './operations'

export function CreateSchema({target}:{target:Target}){
 const {p,db}=target
 const {data,error}=useLoad(useCallback(async()=>(await get('query',{connection:p.id,database:db,query:"SELECT rolname, current_user FROM pg_roles WHERE rolname !~ '^pg_' ORDER BY 1"})).rows,[p,db]))
 const [name,setName]=useState(''),[owner,setOwner]=useState<string>()
 const first=useRef<HTMLInputElement>(null)
 useLayoutEffect(()=>first.current!.focus(),[])
 return <CreateForm noun="schema" target={target} name={name} prepare={()=>plan(target,{kind:'createSchema',name:name.trim(),owner})}>
 <p>A new schema in <strong>{app.alias(p,db)}</strong>, to group tables together.</p>
 <div className="pair"><label>Name<input ref={first} name="name" required autoComplete="off" spellCheck={false} placeholder="e.g. billing" value={name} onChange={e=>setName(e.target.value)}/></label>
 <Choice name="owner" label="Owner" values={data?.map(r=>String(r[0]))??[]} initial={data?.[0]&&String(data[0][1])} value={owner} onChange={setOwner} disabled={!data}/></div>
 {error&&<small>We couldn’t load the owners from the server, so you’ll own the schema.</small>}
 </CreateForm>
}
