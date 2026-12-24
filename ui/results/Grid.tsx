import {useState,useRef,useLayoutEffect} from 'react'
import type {Result} from '../../shared/api'
import {display,edits,kindOf} from './data'
import {observer} from 'mobx-react-lite'
import type {Tab} from '../workspace/model'
import {Menu} from '../connections/Explorer'
import {Icon} from '../Icon'
import {clear,remove} from './change'

function CellInput({value,onSave}:{value:string;onSave:(v:string)=>void}){
 const ref=useRef<HTMLInputElement>(null)
 useLayoutEffect(()=>{ref.current?.scrollIntoView({block:'nearest'});ref.current?.select()},[])
 return <input ref={ref} defaultValue={value} onBlur={e=>onSave(e.target.value)} onKeyDown={e=>{
 if(e.key==='Escape')e.currentTarget.value=value
 if(e.key==='Escape'||e.key==='Enter')e.currentTarget.blur()
 }}/>
}
export const Grid=observer(function Grid({data,t}:{data:Result;t?:Tab}){
 const [editing,edit]=useState(''),[menu,openMenu]=useState<[number,number]>()
 const sortable=!!t?.browser&&t.mode==='results'
 const filter=t?.filter.toLowerCase()
 function save(i:number,j:number,v:string){
 edit('')
 // An empty field that was NULL stays NULL, and so does a value that wasn’t touched.
 if(!t?.result||!t.editable||String(data.rows[i][j]??'')===v)return
 const rows=data.rows.slice();rows[i]=rows[i].slice();rows[i][j]=v
 const draft={...data,rows}
 t.draft=edits(t.result,draft).length?draft:undefined
 }
 return <><table className="data-grid"><thead><tr><th className="row-number">#</th>{data.columns.map((title,j)=>{
 const name=<>{title}{data.types?.[j]&&<small>{data.types[j]}</small>}</>
 if(!sortable)return <th key={j}>{name}</th>
 const order=t.order?.column===title?t.order:undefined
 return <th key={j} aria-sort={order?order.descending?'descending':'ascending':undefined}><button className="sort" title={'Sort by '+title} disabled={t.loading||!!t.draft} onClick={()=>void t.sortBy(title)}>{name}{order&&<Icon name={order.descending?'down':'up'}/>}</button></th>
 })}</tr></thead>
 <tbody>{data.rows.map((row,i)=>{
 if(filter&&!row.some(v=>display(v).toLowerCase().includes(filter)))return null
 return <tr key={i} className={(t?.index===i?'selected':'')+(t?.draft?.removed?.includes(i)?' removed':'')} onClick={()=>{if(t)t.index=i}}><td className="row-number">{(t?.mode==='results'?t.offset:0)+i+1}</td>
 {row.map((v,j)=>{
 const key=i+'-'+j,text=display(v)
 const removed=t?.draft?.removed?.includes(i)
 const current=t?.draft&&t.result?.rows[i]?.[j]!==v
 const numeric=typeof v==='number'||kindOf(data.types?.[j]??'')==='number'
 return <td key={j} title={text} className={[v==null?'null':numeric?'numeric':'',current?'changed':'',t?.index===i&&t.cell===j?'focused':''].join(' ')}
 onClick={()=>{if(t)t.cell=j}} onDoubleClick={()=>{if(t?.editable&&!removed)edit(key)}} onContextMenu={e=>{if(!t?.editable||editing)return;e.preventDefault();t.index=i;t.cell=j;openMenu([e.clientX,e.clientY])}}>
 {editing===key?<CellInput value={String(v??'')} onSave={value=>save(i,j,value)}/>:text}</td>
 })}</tr>
 })}</tbody></table>{menu&&t&&<Menu point={menu} label={'Row '+(t.offset+t.index+1)} close={()=>openMenu(undefined)} actions={[['Set to NULL',()=>clear(t)],[t.draft?.removed?.includes(t.index)?'Keep row':'Delete row',()=>remove(t)]]}/>}</>
})
