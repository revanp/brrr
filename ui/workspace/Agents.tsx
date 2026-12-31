import {useEffect,useState} from 'react'
import {observer} from 'mobx-react-lite'
import type {AgentEvent,AgentState,Grant,Safety} from '../../shared/api'
import {api,message} from '../api'
import {app,type Connection} from './model'
import {Diagram} from './Diagram'

export const Protection=observer(function Protection(){
 async function change(p:Connection,next:Safety){
 if(next.readOnly&&app.tabs.some(t=>t.profile===p&&(t.sessionOpen||t.managedRun)))return app.toast('Switch manual sessions to Auto-commit first.')
 try{if(api?.safety)p.safety=await api.safety(p.id,next)}catch(e){app.toast(message(e))}
 }
 return <div className="settings"><h3>Connection safety</h3>
 <p>Read-only blocks changes and transfers into this profile. MySQL and MongoDB support browsing only in this mode. Running operations continue.</p>
 {[...app.profiles.values()].map(p=><section key={p.id}><strong>{p.name}</strong>
 <div className="bar"><select aria-label={'Environment for '+p.name} className={p.safety.environment} value={p.safety.environment} onChange={e=>void change(p,{...p.safety,environment:e.target.value})}>
 <option value="">No label</option>{['Local','Staging','Production'].map(n=><option key={n}>{n}</option>)}</select>
 <label className="toggle"><input type="checkbox" checked={p.safety.readOnly} onChange={e=>void change(p,{...p.safety,readOnly:e.target.checked})}/>Read-only</label></div></section>)}</div>
})

const Pair=observer(function Pair({approve}:{approve:(grants:Grant[])=>void}){
 const [selected,set]=useState<Record<string,Grant>>({})
 return <><p>Access includes all databases on each selected connection. Your agent may send results to its AI provider. Use an alias without credentials.</p>
 {[...app.profiles.values()].filter(p=>p.connected).map(p=>{
 const g=selected[p.id]
 function update(change:Partial<Grant>){set({...selected,[p.id]:{...g,...change}})}
 return <section key={p.id}><strong>{p.title}</strong>
 <select aria-label={'Access to '+p.name} value={!g?'none':g.data?'read':'schema'} onChange={e=>{
 if(e.target.value==='none'){const next={...selected};delete next[p.id];set(next)}
 else update({profile:p.id,alias:g?.alias??'',workspace:g?.workspace??false,data:e.target.value==='read'})
 }}><option value="none">No access</option><option value="schema">Schema only</option><option value="read">Read only</option></select>
 {g&&<div className="bar"><input placeholder="Public alias" value={g.alias} onChange={e=>update({alias:e.target.value})}/><label className="toggle"><input type="checkbox" checked={g.workspace} onChange={e=>update({workspace:e.target.checked})}/>Workspace</label></div>}</section>
 })}
 <button className="button primary" disabled={!Object.keys(selected).length||Object.values(selected).some(g=>!g.alias.trim())} onClick={()=>approve(Object.values(selected))}>Approve session</button></>
})
const pairing='MCP pairing '
export function Agents(){
 const [state,set]=useState<AgentState>(),[error,fail]=useState(''),[lost,lose]=useState('')
 async function call(action='status',session?:string,grants?:Grant[]){
 try{
 set(await api?.mcp?.(action,session,grants));fail('')
 if(app.notice.startsWith(pairing))app.notice=''
 }catch(e){fail(message(e))}
 }
 useEffect(()=>{const refresh=()=>void api?.mcp?.('status').then(s=>{set(s);lose('')}).catch(e=>lose(message(e)));refresh();const timer=setInterval(refresh,1000);return()=>clearInterval(timer)},[])
 const config=JSON.stringify({mcpServers:{brrr:{command:state?.command,args:['mcp']}}},null,2)
 return <div className="settings agents"><h3>MCP Server</h3>
 {(error||lost||state?.error)&&<small className="danger">{error||lost||state?.error}</small>}
 <label className="toggle"><input type="checkbox" checked={!!state?.enabled} disabled={!state||!!state.error} onChange={e=>void call(e.target.checked?'enable':'disable')}/>Enable local agents until quit</label>
 {state?.enabled&&<><p>Connect a profile first. Configure the agent, match the code and approve within two minutes.</p>
 <button className="button" onClick={()=>void navigator.clipboard.writeText(config).then(()=>app.toast('Configuration copied'))}>Copy MCP configuration</button>
 {Object.entries(state.sessions).map(([id,s])=><section key={id}><div className="bar"><strong>{s.client&&<><bdi>{s.client}</bdi> / </>}Session {s.code}</strong><button className="button" onClick={()=>void call('revoke',id)}>Revoke</button></div>
 {Object.keys(s.grants).length?Object.values(s.grants).map(g=><p key={g.profile}>{g.alias} · {g.data?'Read only':'Schema only'}{g.workspace?' · Workspace':''}</p>):<Pair approve={grants=>void call('approve',id,grants)}/>}</section>)}
 <button className="button" onClick={()=>void call('stop')}>Stop all agent queries</button></>}
 <h3>Activity</h3>{!state?.activity.length&&<small>No agent activity this session.</small>}
 {state?.activity.map(a=><p key={a.run}>{new Date(a.time).toLocaleTimeString()} · {a.session} · {a.alias}<br/>{a.tool} · {a.status} {a.duration!=null&&a.duration+' ms'}</p>)}</div>
}
/** Whether what the agent asked for is on screen now. */
async function openFor(e:AgentEvent){
 const p=app.profiles.get(e.profile)
 if(!p?.connected||!p.databases.includes(e.database)){app.toast('Agent requested an unavailable database.');return false}
 if(!p.objects.has(e.database))await p.load(e.database)
 const label='Agent · '+e.alias
 if(e.tool==='open_table'){
 const candidates=p.objects.get(e.database)?.filter(o=>o.name===e.table&&(!e.schema||e.schema===o.schema))??[]
 if(candidates.length!==1){app.toast('Agent requested an unavailable table.');return false}
 const t=app.add(p,e.database,candidates[0],undefined,label+' · '+candidates[0].name,true)
 await t.preview()
 return !t.error
 }
 if(e.tool==='open_diagram'&&(app.modal||app.prompt)){app.toast('Agent asked for a diagram. Close this dialog, then ask again.');return false}
 const t=app.add(p,e.database,undefined,e.query??'',label)
 if(e.tool==='open_query')t.clean=''
 if(e.tool==='open_diagram')app.modal=<Diagram t={t} schemaOverride={e.schema}/>
 if(e.tool==='show_results'){
 if(!e.result)return false
 t.results=[e.result];t.show(e.result)
 }
 return true
}
export function agentEvents(){
 // The code is needed for as long as the request can be approved.
 void api?.onPair?.(code=>app.toast(pairing+code+' · See MCP Server in Preferences',120_000))
 void api?.onWorkspace?.(async e=>{
 const ok=await openFor(e).catch(error=>{app.toast(message(error));return false})
 await api?.agentOpened?.(e.run,ok)
 })
}
