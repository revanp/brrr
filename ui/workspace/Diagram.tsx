import {useCallback,useLayoutEffect,useRef,useState,type CSSProperties} from 'react'
import {Dialog} from '../Dialog'
import {Icon,Tool} from '../Icon'
import {get} from '../api'
import {app,type Tab} from './model'
import type {Diagram as Graph} from '../../shared/api'
import {useLoad} from '../tables/Fields'
export function Diagram({t,schemaOverride}:{t:Tab;schemaOverride?:string}){
 const [zoom,set]=useState(1),canvas=useRef<HTMLDivElement>(null)
 const dbObjects=t.profile.objects.get(t.database)
 const schema=schemaOverride||t.object?.schema||dbObjects?.[0]?.schema
 const {data,error}=useLoad(useCallback(():Promise<Graph>=>get('diagram',{...t.scope,schema}),[t,schema,dbObjects]))
 const [lines,draw]=useState<{title:string;style:CSSProperties}[]>([])
 useLayoutEffect(()=>{
 if(!canvas.current||!data)return
 const el=canvas.current
 const resize=new ResizeObserver(()=>{
 const centers=new Map(Array.from(el.querySelectorAll<HTMLElement>('.card'),c=>[c.dataset.table,[c.offsetLeft+c.offsetWidth/2,c.offsetTop+c.offsetHeight/2]]))
 draw(data.flatMap(([name,fields])=>fields.flatMap(([field,,ref])=>{
 const from=centers.get(name),to=centers.get(ref)
 if(!from||!to)return []
 const [x,y]=from,dx=to[0]-x,dy=to[1]-y
 return [{title:name+'.'+field+' references '+ref,style:{left:x,top:y,width:Math.hypot(dx,dy),transform:'rotate('+Math.atan2(dy,dx)+'rad)'}}]
 })))
 })
 resize.observe(el);return ()=>resize.disconnect()
 },[data])
 return <Dialog title="Schema diagram" kind="full"><div className="dialog-form"><div className="dialog-bar"><span>{[...new Set([t.database,schema])].filter(Boolean).join(' / ')}</span><Tool name="minus" title="Zoom out" onClick={()=>set(Math.max(.4,zoom-.1))}/><Tool name="plus" title="Zoom in" onClick={()=>set(Math.min(2,zoom+.1))}/><button className="button" onClick={()=>set(1)}>Auto layout</button></div>
 <div className="viewport"><div className="canvas" ref={canvas} style={{zoom}}>
 {error||(!data?'Loading…':!data.length?'Select a schema with tables first.':null)}
 {data?.map(([name,fields])=><div key={name} data-table={name} className="card"><button className="labelled" onClick={()=>{const o=(dbObjects??[]).find(x=>x.name===name&&x.schema===schema);if(o){app.close();app.open(t.profile,t.database,o)}}}><Icon name="table"/>{name}</button>
 {fields.map(([field,type,ref],i)=><div key={i} className="bar"><span className="labelled"><Icon name={ref?'outgoing':'columns'}/>{field}</span><small>{type}</small></div>)}</div>)}
 {lines.map(({title,style},i)=><div key={i} className="relation" title={title} style={style}/>)}
 </div></div></div></Dialog>
}
