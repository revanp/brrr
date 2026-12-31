import {useState,useRef} from 'react'
import {parseCSV} from '../import'
import {plural} from '../results/data'
import {message} from '../api'
import {Options} from './Fields'
export type Parsed=ReturnType<typeof parseCSV>
export function CSV({names,onData}:{names:string[];onData:(data?:Parsed)=>void}){
 const [data,set]=useState<Parsed>(),[error,fail]=useState('')
 const generation=useRef(0)
 async function read(file?:File){
 const token=++generation.current
 set(undefined);onData();fail('')
 if(!file)return
 try{
 if(file.size>5*1024*1024)throw Error('File exceeds 5 MiB.')
 const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
 if(token!==generation.current)return
 const parsed=parseCSV(text)
 if(parsed.headers.length>256||parsed.headers.length*names.length>100000)throw Error('Choose fewer columns (maximum 256).')
 set(parsed);onData(parsed)
 }catch(e){if(token===generation.current)fail(message(e))}
 }
 return <><label>CSV file<input type="file" accept=".csv,text/csv" onChange={e=>read(e.target.files?.[0])}/><small>The first row must hold the column names. Up to 5,000 rows and 5 MiB, in UTF-8.</small></label>
 {error&&<p className="danger">{error}</p>}
 {data&&<><p><strong>{plural(data.rows.length,'row')} found.</strong> Choose where each column goes.</p>
 {data.headers.map(h=><label key={h} className="across"><span>{h}</span><select name="mapping" defaultValue={names.includes(h)?h:''}><option value="">Skip</option><Options values={names}/></select></label>)}
 <label className="toggle"><input type="checkbox" name="nulls"/>Treat empty cells as NULL</label></>}</>
}
