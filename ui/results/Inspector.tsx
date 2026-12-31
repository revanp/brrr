import {useState} from 'react'
import {observer} from 'mobx-react-lite'
import {Tool} from '../Icon'
import {editDocument} from '../editor/Editor'
import type {Tab} from '../workspace/model'
import {display} from './data'

export function Tree({name,value}:{name:string;value:unknown}){
 if(!value||typeof value!=='object')return <pre>{name}: {display(value)}</pre>
 return <details open={name==='Document'}><summary>{name}</summary>{Object.entries(value).map(([k,v])=><Tree key={k} name={k} value={v}/>)}</details>
}
export const Inspector=observer(function Inspector({t,doc,count}:{t:Tab;doc:Record<string,unknown>;count:number}){
 const [mode,set]=useState(t.mongo?'JSON':'Fields')
 const text=JSON.stringify(doc,null,2)
 function move(step:number){t.anchor=undefined;t.index+=step;document.querySelectorAll('#output tbody tr')[t.index]?.scrollIntoView({block:'nearest'})}
 return <aside id="inspector"><div className="bar"><strong>{t.mongo?'Document':'Record '+String(doc.id??t.index+1)}</strong>
 <Tool name="up" title="Previous record" disabled={!t.index} onClick={()=>move(-1)}/><Tool name="down" title="Next record" disabled={t.index>=count-1} onClick={()=>move(1)}/>
 <Tool title="Close inspector" name="x" onClick={()=>t.inspect=false}/></div>
 <div className="bar">{['Fields','JSON',...(t.mongo?['Tree']:[])].map(m=><button className={mode===m?'current':''} key={m} onClick={()=>set(m)}>{m}</button>)}</div>
 {mode==='JSON'?<pre>{text}</pre>:mode==='Tree'?<Tree name="Document" value={doc}/>:Object.entries(doc).map(([k,v])=><div key={k}><small>{k}</small><pre>{v===undefined&&t.editable?'DEFAULT':display(v)}</pre></div>)}
 <button className="button" onClick={()=>navigator.clipboard.writeText(text)}>Copy JSON</button>
 {t.mongo&&Object.hasOwn(doc,'_id')&&t.operation!=='command'&&<button className="button" onClick={()=>void editDocument(t,String(t.result!.rows[t.index][0]))}>Edit document</button>}
 </aside>
})
