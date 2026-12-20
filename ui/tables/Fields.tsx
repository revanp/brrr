import {useEffect,useState} from 'react'
import {get,message} from '../api'
import {types,charsets,type Column} from '../schema'
import {app} from '../workspace/model'
import {Tool} from '../Icon'
import type {Target} from './operations'

export function useLoad<T>(load:()=>Promise<T>){
 const [data,set]=useState<T>(),[error,fail]=useState('')
 useEffect(()=>{let live=true;load().then(v=>{if(live)set(v)},e=>{if(live)fail(message(e))});return ()=>{live=false}},[load])
 return {data,error}
}
export function Options({values}:{values:string[]}){
 return values.map(v=><option key={v} value={v}>{v}</option>)
}
export function Columns({target,columns,set,multi}:{target:Target;columns:Column[];set:(c:Column[])=>void;multi:boolean}){
 const choices=types[target.p.driver==='mysql'?'mysql':'postgres']
 function update(i:number,patch:Partial<Column>){set(columns.map((c,j)=>i===j?{...c,...patch}:c))}
 return <><div className="columnList">{columns.map((c,i)=><div className="bar" key={i}>
 <input placeholder="Column name" required value={c.name} onChange={e=>update(i,{name:e.target.value})}/>
 <select value={c.type} onChange={e=>update(i,{type:e.target.value})}><Options values={choices}/></select>
 <label><input type="checkbox" checked={!!(c.required||c.key)} disabled={c.key} onChange={e=>update(i,{required:e.target.checked})}/>Required</label>
 {multi&&<><label><input type="checkbox" checked={!!c.key} onChange={e=>update(i,{key:e.target.checked})}/>Key</label><Tool name="x" title="Remove column" onClick={()=>set(columns.filter((_,j)=>i!==j))}/></>}
 </div>)}</div>{multi&&<button type="button" className="button" onClick={()=>set([...columns,{name:'',type:choices[0]}])}>+ Add column</button>}</>
}
export async function databaseSetting({p,db}:Target){
 if(p.demo||p.driver==='mongo')return ''
 const query=p.driver==='postgres'?'SELECT datconnlimit FROM pg_database WHERE datname=current_database()':'SELECT DEFAULT_CHARACTER_SET_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=DATABASE()'
 return String((await get('query',{connection:p.id,database:db,query})).rows[0][0])
}
export function DatabaseFields({target:{p,db},value}:{target:Target;value:string}){
 const alias=app.alias(p,db)
 return <><label className="bar">Display name<input name="alias" placeholder={db} defaultValue={alias===db?'':alias}/></label><small>Local display only. The name on the server stays unchanged.</small>
 {value&&<label className="bar">{p.driver==='postgres'?<>Connection limit (-1 for unlimited)<input name="setting" defaultValue={value}/></>:<>Default character set<select name="setting" defaultValue={value}><Options values={[...new Set([value,...charsets])]}/></select></>}</label>}</>
}
