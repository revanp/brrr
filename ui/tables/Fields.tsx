import {useEffect,useState} from 'react'
import {get,message} from '../api'
import type {Target} from './operations'

export function useLoad<T>(load:()=>Promise<T>){
 const [data,set]=useState<T>(),[error,fail]=useState('')
 useEffect(()=>{let live=true;load().then(v=>{if(live)set(v)},e=>{if(live)fail(message(e))});return ()=>{live=false}},[load])
 return {data,error}
}
export function Options({values}:{values:string[]}){
 return values.map(v=><option key={v} value={v}>{v}</option>)
}
export async function databaseSetting({p,db}:Target){
 if(p.driver==='mongo')return ''
 const query=p.driver==='postgres'?'SELECT datconnlimit FROM pg_database WHERE datname=current_database()':'SELECT DEFAULT_CHARACTER_SET_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=DATABASE()'
 return String((await get('query',{connection:p.id,database:db,query})).rows[0][0])
}
