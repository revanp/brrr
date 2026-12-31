import {app,type Draft} from '../workspace/model'
import {get,message} from '../api'
import {binary,clipboard,generated,paste,related} from './range'
import {JsonCell} from './JsonCell'
import {Related} from './Related'
import type {Action} from '../connections/Explorer'
import {useEffect,useState,useRef,useLayoutEffect} from 'react'
import type {Result} from '../../shared/api'
import {display,edits,kindOf} from './data'
import {observer} from 'mobx-react-lite'
import type {Tab} from '../workspace/model'
import {Menu} from '../connections/Explorer'
import {Icon} from '../Icon'
import {clear,remove} from './change'

function CellInput({value,type,onSave}:{value:string;type:string;onSave:(v:string)=>void}){
 const ref=useRef<HTMLInputElement>(null)
 useLayoutEffect(()=>{ref.current?.scrollIntoView({block:'nearest'});if(ref.current?.type==='text')ref.current.select()},[])
 const options=/^enum\(/i.test(type)?[...type.matchAll(/'((?:''|[^'])*)'/g)].map(m=>m[1].replaceAll("''","'")):[]
 if(options.length)return <select autoFocus defaultValue={value} onBlur={e=>onSave(e.target.value)} onChange={e=>e.target.blur()}>{[...new Set([value,...options])].map(x=><option key={x}>{x}</option>)}</select>
 return <input type={/^date$/i.test(type)&&(!value||/^\d{4}-\d{2}-\d{2}$/.test(value))?'date':'text'} ref={ref} defaultValue={value} onBlur={e=>onSave(e.target.value)} onKeyDown={e=>{
 if(e.key==='Escape')e.currentTarget.value=value
 if(e.key==='Escape'||e.key==='Enter')e.currentTarget.blur()
 }}/>
}
export const Grid=observer(function Grid({data,t}:{data:Result;t?:Tab}){
 const [editing,edit]=useState(''),[point,openMenu]=useState<[number,number]>()
 const [anchor,select]=useState<[number,number]>(),[header,setHeader]=useState<number>()
 const [links,setLinks]=useState<ReturnType<typeof related>>([]),[info,metadata]=useState<unknown[][]>([])
 const [order,reorder]=useState<number[]>([]),[hidden,hide]=useState<number[]>([]),[pinned,pin]=useState(-1),[wide,fit]=useState<number[]>([])
 const signature=JSON.stringify(data.columns)
 useEffect(()=>{reorder([]);hide([]);pin(-1);fit([]);select(undefined)},[signature])
 useEffect(()=>{
 if(!t?.browser||!t.object||t.mongo||t.profile.driver==='csv')return
 let active=true
 const scope=t.scope
 void get('relations',scope).then(r=>{if(active&&!r.more)setLinks(related(r.rows,scope.schema??'',scope.object!))}).catch(()=>setLinks([]))
 void get('structure',scope).then(r=>{if(active)metadata(r.rows)}).catch(()=>metadata([]))
 return()=>{active=false}
 },[t,t?.result])
 const indices=data.columns.map((_,i)=>i)
 const visible=(order.length===indices.length?order:indices).filter(j=>!hidden.includes(j)).toSorted((a,b)=>Number(b===pinned)-Number(a===pinned))
 const sortable=!!t?.browser&&t.mode==='results'
 const filter=t?.filter.toLowerCase()
 const rows=data.rows.flatMap((row,i)=>!filter||row.some(v=>display(v).toLowerCase().includes(filter))?[i]:[])
 const focusRow=t?.index??0,focusColumn=t?.cell??-1
 function between(list:number[],a:number,b:number){
 const x=list.indexOf(a),y=list.indexOf(b)
 return x<0?[]:y<0?[a]:list.slice(Math.min(x,y),Math.max(x,y)+1)
 }
 const selected=between(rows,focusRow,anchor?.[0]??focusRow),columns=between(visible,focusColumn,anchor?.[1]??focusColumn)
 function stage(next:Draft){
 if(!t?.editable||!t.result)return
 const changes=edits(t.result,next),computed=info.filter(row=>generated(row[5])).map(row=>String(row[0]))
 if(changes.some(change=>computed.some(c=>Object.hasOwn(change.values,c))))return app.toast('Generated columns cannot be edited.')
 if(changes.some(change=>Object.entries(change.values).some(([c,v])=>binary(t.profile.driver,data.types?.[data.columns.indexOf(c)]??'',v))))return app.toast('Binary values can’t be copied or edited here. Use a query or Transfer data.')
 t.stage(changes.length?next:undefined)
 }
 function copy(format:string){
 if(!t)return
 const text=clipboard(format,columns.map(c=>data.columns[c]),selected.map(r=>columns.map(c=>data.rows[r][c])),t.profile.driver,t.object?.name??'result',t.object?.schema,columns.map(c=>data.types?.[c]??''))
 return navigator.clipboard.writeText(text)
 }
 function actions():Action[]{
 if(!t)return []
 if(header!==undefined)return [
 [pinned===header?'Unpin column':'Pin column',()=>pin(pinned===header?-1:header)],
 ['Move first',()=>reorder([header,...(order.length?order:indices).filter(c=>c!==header)])],
 ['Auto-fit column',()=>fit([...wide,header])],
 ...(visible.length>1?[['Hide column',()=>hide([...hidden,header])]] as Action[]:[]),
 ['Reset columns',()=>{hide([]);pin(-1);fit([]);reorder([])}]]
 const menu:Action[]=['TSV','CSV','JSON','Markdown',...(t.browser&&!t.mongo?['SQL INSERT']:[])].map(format=>['Copy as '+format,()=>copy(format)])
 if(t.editable){
 const removed=t.draft?.removed??[]
 menu.unshift(['Set to NULL',()=>clear(t)],['Set empty string',()=>stage({...data,rows:data.rows.with(focusRow,data.rows[focusRow].with(focusColumn,''))})],[removed.includes(focusRow)?'Keep row':'Delete row',()=>remove(t)],
 ['Duplicate row',()=>{
 if(info.length!==data.columns.length)return app.toast('Column metadata unavailable.')
 const row=data.rows[focusRow].map((v,c)=>{
 const field=info.find(f=>f[0]===data.columns[c])
 return !field||/PK|PRI/.test(String(field[2]))||generated(field[5])||/auto_increment|identity/i.test(String(field[5]))?undefined:v})
 stage({...data,rows:[...data.rows,row]});t.index=data.rows.length;select(undefined)
 }])
 if(focusRow>=t.result!.rows.length)menu.unshift(['Use default',()=>stage({...data,rows:data.rows.with(focusRow,data.rows[focusRow].with(focusColumn,undefined))})])
 if(selected.length>1||columns.length>1)menu.unshift(['Fill selection with focused value',()=>{
 if(data.rows[focusRow][focusColumn]===undefined)return app.toast('Choose a value first.')
 const next=data.rows.slice()
 for(const r of selected)if(!removed.includes(r))next[r]=next[r].map((x,c)=>columns.includes(c)?data.rows[focusRow][focusColumn]:x)
 stage({...data,rows:next})
 }])
 menu.unshift(['Edit JSON',()=>{app.modal=<JsonCell value={String(data.rows[focusRow][focusColumn]??'')} save={v=>save(focusRow,focusColumn,v)}/>}])
 if(selected.length>1)menu.unshift(['Delete selected rows',()=>{
 const marked=new Set([...removed,...selected.filter(r=>r<t.result!.rows.length)])
 stage({...data,removed:[...marked],rows:data.rows.filter((_,r)=>r<t.result!.rows.length||!selected.includes(r))})
 select(undefined)
 }])
 }
 return menu
 }
 function save(i:number,j:number,v:string){
 edit('')
 // An empty field that was NULL stays NULL, and so does a value that wasn’t touched.
 if(!t?.result||!t.editable||String(data.rows[i][j]??'')===v)return
 const next=data.rows.slice()
 if(t.draft?.removed?.includes(i))return
 next[i]=next[i].with(j,v)
 stage({...data,rows:next})
 }
 return <><table className="data-grid" tabIndex={t?0:undefined} onKeyDown={e=>{
 if(!t||editing)return
 if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();t.rewind(!e.shiftKey);return}
 if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key))return
 e.preventDefault()
 if(!e.shiftKey)select(undefined);else if(!anchor)select([focusRow,focusColumn])
 t.index=rows[rows.indexOf(focusRow)+(e.key==='ArrowUp'?-1:e.key==='ArrowDown'?1:0)]??focusRow
 t.cell=visible[visible.indexOf(focusColumn)+(e.key==='ArrowLeft'?-1:e.key==='ArrowRight'?1:0)]??focusColumn
 }} onCopy={e=>{
 if(!t||editing||!columns.length)return
 e.preventDefault()
 e.clipboardData.setData('text/plain',clipboard('TSV',[],selected.map(r=>columns.map(c=>data.rows[r][c])),t.profile.driver,''))
 }} onPaste={e=>{
 if(!t?.editable||editing||!columns.length)return
 e.preventDefault()
 try{stage(paste(e.clipboardData.getData('text/plain'),data,rows.slice(rows.indexOf(focusRow)),visible.slice(visible.indexOf(focusColumn)),t.draft?.removed??[],t.result?.rows.length))}catch(error){app.toast(message(error))}
 }}><thead><tr><th className="row-number">#</th>{visible.map(j=>{
 const title=data.columns[j]
 const props={className:(pinned===j?'fixed-col ':'')+(wide.includes(j)?'wide-col':''),onContextMenu:(e:React.MouseEvent)=>{if(t){e.preventDefault();setHeader(j);openMenu([e.clientX,e.clientY])}}}
 const name=<>{title}{data.types?.[j]&&<small>{data.types[j]}</small>}</>
 if(!sortable)return <th {...props} key={j}>{name}</th>
 const sort=t.order?.column===title?t.order:undefined
 return <th {...props} key={j} aria-sort={sort?sort.descending?'descending':'ascending':undefined}><button className="sort" title={'Sort by '+title} disabled={t.loading||!!t.draft} onClick={()=>void t.sortBy(title)}>{name}{sort&&<Icon name={sort.descending?'down':'up'}/>}</button></th>
 })}</tr></thead>
 <tbody>{data.rows.map((row,i)=>{
 if(filter&&!row.some(v=>display(v).toLowerCase().includes(filter)))return null
 return <tr key={i} className={(t?.index===i?'selected':'')+(t?.draft?.removed?.includes(i)?' removed':'')} onClick={()=>{if(t)t.index=i}}><td className="row-number" onClick={e=>{if(!t)return
 if(!e.shiftKey||!anchor)select([i,visible[0]])
 t.cell=visible.at(-1)??-1
 e.currentTarget.closest('table')?.focus()
 }}>{(t?.mode==='results'?t.offset:0)+i+1}</td>
 {visible.map(j=>{
 const v=row[j]
 const key=i+'-'+j,text=v===undefined&&t?.editable?'DEFAULT':display(v)
 const removed=t?.draft?.removed?.includes(i)
 const current=t?.draft&&t.result?.rows[i]?.[j]!==v
 const numeric=typeof v==='number'||kindOf(data.types?.[j]??'')==='number'
 return <td key={j} title={text} className={[pinned===j?'fixed-col':'',wide.includes(j)?'wide-col':'',selected.includes(i)&&columns.includes(j)?'focused':'',v==null?'null':numeric?'numeric':'',current?'changed':'',t?.index===i&&t.cell===j?'focused':''].join(' ')}
 onMouseDown={e=>{if(t&&e.button===0&&!editing){e.currentTarget.closest('table')?.focus({preventScroll:true});if(e.shiftKey){if(!anchor)select([t.index,t.cell])}else select(undefined)}}}
 onClick={()=>{if(t)t.cell=j}} onDoubleClick={()=>{if(t?.editable&&!removed)edit(key)}} onContextMenu={e=>{if(!t||editing)return;e.preventDefault();setHeader(undefined);if(!selected.includes(i)||!columns.includes(j)){select(undefined);t.index=i;t.cell=j}openMenu([e.clientX,e.clientY])}}>
 {editing===key?<CellInput type={String(info.find(f=>f[0]===data.columns[j])?.[1]??data.types?.[j]??'')} value={String(v??'')} onSave={value=>save(i,j,value)}/>:text}{t?.browser&&t.mode==='results'&&links.map((link,n)=>link.source[0]===data.columns[j]&&link.source.every(c=>row[data.columns.indexOf(c)]!=null)&&<button key={n} className="related" title={'Preview '+link.table} onClick={e=>{e.stopPropagation();app.modal=<Related t={t} link={link} row={row}/>}}><Icon name={link.reverse?'incoming':'outgoing'}/></button>)}</td>
 })}</tr>
 })}</tbody></table>{point&&t&&<Menu point={point} label={'Row '+(t.offset+t.index+1)} close={()=>openMenu(undefined)} actions={actions()}/>}</>
})
