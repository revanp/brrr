import {useState,useRef,useLayoutEffect} from 'react'
import type {Result} from '../../shared/api'
import {display,edits} from './data'
import {observer} from 'mobx-react-lite'
import type {Tab} from '../workspace/model'

function CellInput({value,onSave}:{value:string;onSave:(v:string)=>void}){
 const ref=useRef<HTMLInputElement>(null)
 useLayoutEffect(()=>{ref.current?.scrollIntoView({block:'nearest'});ref.current?.select()},[])
 return <input ref={ref} defaultValue={value} onBlur={e=>onSave(e.target.value)} onKeyDown={e=>{
 if(e.key==='Escape')e.currentTarget.value=value
 if(e.key==='Escape'||e.key==='Enter')e.currentTarget.blur()
 }}/>
}
export const Grid=observer(function Grid({data,t}:{data:Result;t?:Tab}){
 const [focus,select]=useState(''),[editing,edit]=useState('')
 const filter=t?.filter.toLowerCase()
 function save(i:number,j:number,v:string){
 edit('')
 if(!t?.result||!t.editable||String(data.rows[i][j]??'')===v)return
 const rows=data.rows.slice();rows[i]=rows[i].slice();rows[i][j]=v
 const draft={...data,rows}
 t.draft=edits(t.result,draft).length?draft:undefined
 }
 return <table className="data-grid"><thead><tr><th className="row-number">#</th>{data.columns.map((title,j)=><th key={j}>{title}{data.types?.[j]&&<small>{data.types[j]}</small>}</th>)}</tr></thead>
 <tbody>{data.rows.map((row,i)=>{
 if(filter&&!row.some(v=>display(v).toLowerCase().includes(filter)))return null
 return <tr key={i} className={t?.index===i?'selected':''} onClick={()=>{if(t)t.index=i}}><td className="row-number">{(t?.mode==='results'?t.offset:0)+i+1}</td>
 {row.map((v,j)=>{
 const key=i+'-'+j,text=display(v)
 const current=t?.draft&&t.result?.rows[i]?.[j]!==v
 const numeric=typeof v==='number'||/^((big|small|medium|tiny)?int\d?|float\d?|double|decimal|numeric|money|oid)$/.test(data.types?.[j]??'')
 return <td key={j} title={text} className={[v==null?'null':numeric?'numeric':'',current?'changed':'',focus===key?'focused':''].join(' ')}
 onClick={()=>select(key)} onDoubleClick={()=>{if(t?.editable)edit(key)}}>
 {editing===key?<CellInput value={String(v??'')} onSave={value=>save(i,j,value)}/>:text}</td>
 })}</tr>
 })}</tbody></table>
})
