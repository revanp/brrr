import {useEffect,useState,type FormEvent,type ReactNode} from 'react'
import {observer} from 'mobx-react-lite'
import type {Entity,SavedTransfer} from '../../shared/api'
import {Dialog} from '../Dialog'
import {Icon,Tool} from '../Icon'
import {api,ask,message} from '../api'
import {Fold} from '../connections/Fold'
import {Confirm} from '../tables/ActionForm'
import {app,type Connection} from '../workspace/model'
import {engines} from '../engines'
import type {Engine} from './convert'
import type {Column,Item,Options} from './plan'
import {current,Wizard,type Which} from './wizard'

export function openTransfer(p?:Connection,database?:string,schema?:string,item?:Entity){
 const w=current.wizard=new Wizard()
 app.modal=<Transfer w={w}/>
 void w.begin(p,database,schema,item)
}
const count=(n:number,one:string,many=one+'s')=>n.toLocaleString()+' '+(n===1?one:many)

const Side=observer(function Side({w,which}:{w:Wizard;which:Which}){
 const {p,database,schema}=w[which],target=which==='to',filing=target&&w.file,about=w.about.get(which)
 const list=w.connections.filter(c=>w.fits(which,c))
 return <section className="transfer-side"><h3>{target?'Target':'Source'}</h3>
 {target&&<div className="transfer-kind"><label><input type="radio" name="kind" checked={!w.file} disabled={w.busy} onChange={()=>w.file=false}/>Connection</label><label><input type="radio" name="kind" checked={w.file} disabled={w.busy||w.mongo} onChange={()=>w.file=true}/>File</label></div>}
 {filing?<label>SQL for<select name="format" value={w.format} onChange={e=>w.format=e.target.value as Engine}>{(['postgres','mysql','sqlite'] as const).map(e=><option key={e} value={e}>{engines[e].name}</option>)}</select><small>You choose where to save the file when it starts.</small></label>:<>
 <label>Connection<select name={which+'-connection'} value={p?.id??''} disabled={w.busy} onChange={e=>{const c=app.profiles.get(e.target.value);if(c)void w.choose(which,c)}}><option value="" disabled>Choose a connection</option>{list.map(c=><option key={c.id} value={c.id}>{c.title} ({engines[c.driver].name})</option>)}</select></label>
 <label>Database<select name={which+'-database'} value={database} disabled={w.busy||!p?.connected} onChange={e=>void w.pickDatabase(which,e.target.value)}><option value="" disabled>Choose a database</option>{p?.databases.map(d=><option key={d}>{d}</option>)}</select></label>
 {p?.driver==='postgres'&&<label>Schema<select name={which+'-schema'} value={schema} disabled={w.busy||!database} onChange={e=>w.pickSchema(which,e.target.value)}><option value="" disabled>Choose a schema</option>{(p.schemas.get(database)??[]).map(s=><option key={s}>{s}</option>)}</select></label>}
 {!!about?.length&&<dl>{about.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}</>}
 </section>
})
const Ends=observer(function Ends({w}:{w:Wizard}){
 return <div className="transfer-ends"><Side w={w} which="from"/><Tool name="transfer" title="Swap source and target" disabled={w.busy||w.file||w.from.p?.driver==='csv'} onClick={w.swap}/><Side w={w} which="to"/></div>
})

/** Which fields and rows of one object come along. */
const Detail=observer(function Detail({w,item}:{w:Wizard;item:Item}){
 const [known,know]=useState<(Column&{suggested:string})[]>(),[error,fail]=useState('')
 useEffect(()=>{let here=true;w.columnsOf(item).then(c=>{if(here)know(c)},e=>{if(here)fail(message(e))});return ()=>{here=false}},[w,item])
 const columns=item.columns??known
 function change(i:number,patch:Partial<Column>){
 if(!columns)return
 item.columns=columns.map((c,n)=>n===i?{...c,...patch}:{...c})
 }
 const shown=item.columns?item.columns.map(c=>({...c,suggested:known?.find(k=>k.from===c.from)?.suggested??''})):known
 return <div className="transfer-detail"><h3>{item.name}</h3>
 {item.kind==='view'||item.kind==='materialized view'?<p>The view’s query is copied as it is. The tables it reads from need the same names on the target.</p>:<>
 <label>{w.mongo?'Only documents that match':'Only rows where'}<textarea name="filter" className="code" rows={2} spellCheck={false} placeholder={w.mongo?'{"active": true}':"e.g. created_at >= '2024-01-01'"} value={item.filter} onChange={e=>item.filter=e.target.value}/><small>Leave it empty to copy everything.</small></label>
 {!w.mongo&&(error?<small className="danger">{error}</small>:!shown?<small>Loading fields…</small>:<table><thead><tr><th/><th>Field</th><th>Name on target</th><th>Type on target</th></tr></thead><tbody>
 {shown.map((c,i)=><tr key={c.from}><td><input type="checkbox" aria-label={'Copy '+c.from} checked={c.picked} onChange={e=>change(i,{picked:e.target.checked})}/></td><td title={c.from}>{c.from}</td>
 <td><input aria-label={'Name of '+c.from+' on the target'} spellCheck={false} disabled={!c.picked} value={c.to} onChange={e=>change(i,{to:e.target.value})}/></td>
 <td><input aria-label={'Type of '+c.from+' on the target'} spellCheck={false} disabled={!c.picked} placeholder={c.suggested} value={c.type} onChange={e=>change(i,{type:e.target.value})}/></td></tr>)}</tbody></table>)}</>}
 </div>
})
const Objects=observer(function Objects({w}:{w:Wizard}){
 const [search,set]=useState(''),[open,show]=useState('')
 const shown=w.items.filter(i=>i.name.toLowerCase().includes(search.toLowerCase())),chosen=w.items.find(i=>i.name===open)??shown[0]
 const all=shown.length>0&&shown.every(i=>i.picked)
 return <div className="transfer-objects"><div className="transfer-list">
 <div className="transfer-tools"><label><input type="checkbox" checked={all} disabled={!shown.length} ref={el=>{if(el)el.indeterminate=!all&&shown.some(i=>i.picked)}} onChange={()=>shown.forEach(i=>i.picked=!all)}/>{w.picked.length} of {count(w.items.length,'object')}</label><input aria-label="Filter objects" placeholder="Filter…" value={search} onChange={e=>set(e.target.value)}/></div>
 <div className="transfer-rows">{shown.map(i=><div key={i.name} className={'transfer-row'+(i===chosen?' current':'')} onClick={()=>show(i.name)}>
 <input type="checkbox" aria-label={'Copy '+i.name} checked={i.picked} onChange={e=>i.picked=e.target.checked}/><Icon name={/view/.test(i.kind)?'columns':'table'}/><button type="button" title={i.name} onClick={()=>show(i.name)}>{i.name}</button><Icon name="chevron"/>
 <input aria-label={'Name of '+i.name+' on the target'} spellCheck={false} value={i.target} disabled={!i.picked} onFocus={()=>show(i.name)} onChange={e=>i.target=e.target.value}/></div>)}
 {!shown.length&&<p className="no-match">{w.items.length?'Nothing found.':'There’s nothing to copy here.'}</p>}</div></div>
 {chosen&&<Detail key={chosen.name} w={w} item={chosen}/>}</div>
})

const Panel=observer(function Panel({w}:{w:Wizard}){
 const o=w.options
 const check=(key:Exclude<keyof Options,'names'>,label:string,hint?:string,disabled=false)=><label className="transfer-option"><input type="checkbox" name={key} checked={o[key]&&!disabled} disabled={disabled} onChange={e=>w.set({[key]:e.target.checked})}/><span>{label}{hint&&<small>{hint}</small>}</span></label>
 const same=!!w.from.p&&w.target===(w.from.p.driver==='csv'?'sqlite':w.from.p.driver)
 return <div className="transfer-options"><section><h3>Objects</h3>
 {check('create',w.mongo?'Create collections and views':'Create tables and views','What is already on the target stays as it is.')}
 {check('drop','Drop what is there first','Deletes objects with the same name on the target, with all their rows.',!o.create)}
 {check('indexes','Include indexes',undefined,!o.create)}
 {!w.mongo&&<>{check('foreign','Include foreign keys',undefined,!o.create)}
 {check('triggers','Include triggers',same?undefined:'Only between databases of one kind.',!o.create||!same)}
 {same&&w.target==='mysql'&&<>{check('engine','Keep the engine and character set',undefined,!o.create)}{check('counters','Keep the next automatic number',undefined,!o.create)}</>}
 <label>Names on the target<select name="names" value={o.names} disabled={w.busy} onChange={e=>w.set({names:e.target.value as Options['names']})}><option value="">As they are</option><option value="lower">All lower case</option><option value="upper">All upper case</option></select></label></>}
 </section><section><h3>Records</h3>
 {check('records',w.mongo?'Copy documents':'Copy rows')}
 {!w.mongo&&check('whole','Copy each table completely or not at all','A table that fails gets none of the new rows.',!o.records)}
 {check('lenient','Continue after an error','Leaves out what fails and says so in the log.')}
 </section></div>
})
const Save=observer(function Save({w}:{w:Wizard}){
 const [name,set]=useState([w.from.p?.name,w.file?'file':w.to.p?.name].filter(Boolean).join(' to ')),[taken,clash]=useState(''),[error,fail]=useState('')
 const wanted=name.trim(),replacing=!!taken&&taken===wanted
 async function submit(e:FormEvent){
 e.preventDefault()
 try{
 if(!await api?.saveTransfer(wanted,w.stored,replacing))return clash(wanted)
 w.panel='';app.toast('Saved '+wanted+'.')
 }catch(err){fail(message(err))}
 }
 return <form className="transfer-save" onSubmit={submit}><h3>Save as a profile</h3><p>Keeps the connections, objects, conditions and options, so you can run this again. Passwords aren’t part of it.</p>
 <label>Name<input name="profile" autoFocus required autoComplete="off" spellCheck={false} value={name} onChange={e=>set(e.target.value)}/></label>
 {replacing&&<small className="danger">There’s already a profile called {taken}. Replacing it can’t be undone.</small>}{error&&<small className="danger">{error}</small>}
 <div><button className="button primary" disabled={!wanted}>{replacing?'Replace':'Save'}</button></div></form>
})
const Load=observer(function Load({w}:{w:Wizard}){
 const [list,set]=useState<SavedTransfer[]>(),[error,fail]=useState('')
 useEffect(()=>{api?.transfers().then(set,e=>fail(message(e)))},[])
 async function remove(name:string){
 if(!await ask('Delete the profile '+name+'? This can’t be undone.'))return
 try{await api?.removeTransfer(name);set(await api?.transfers())}catch(e){fail(message(e))}
 }
 return <div className="transfer-load"><h3>Saved profiles</h3>{error&&<small className="danger">{error}</small>}{list&&!list.length&&<p>Nothing saved yet. Set up a transfer, then choose Save profile.</p>}
 {list?.map(t=><div key={t.name} className="transfer-row"><button type="button" disabled={w.busy} onClick={()=>void w.restore(t)}>{t.name}</button><Tool name="x" title={'Delete '+t.name} onClick={()=>void remove(t.name)}/></div>)}</div>
})

const Review=observer(function Review({w}:{w:Wizard}){
 const {plan,input}=w
 if(!plan||!input)return null
 if('problem' in plan)return <p>{plan.problem}</p>
 const general=plan.notes.filter(n=>!n.object)
 const what=(name:string)=>{
 const l=input.loaded.find(x=>x.item.name===name)!,steps=plan.steps.filter(s=>s.object===name)
 if(!steps.length)return 'Skipped'
 const rows=steps.some(s=>s.kind==='copy'),made=steps.some(s=>/^Create (?:table|view|materialized view|collection)/.test(s.label))
 if(w.dropped.includes(l.item.target.trim()))return 'Replaces what is there'
 if(made)return rows?'New, with its '+(w.mongo?'documents':'rows'):'New'+(l.item.kind==='table'?', without rows':'')
 return rows?'Adds '+(w.mongo?'documents':'rows')+' to what is there':'Skipped'
 }
 return <div className="transfer-review"><p>From <strong>{w.from.p!.title} / {w.from.schema&&w.from.p!.driver==='postgres'?w.from.database+' / '+w.from.schema:w.from.database}</strong> to <strong>{w.file?'a '+engines[w.format].name+' file':w.to.p!.title+' / '+(w.to.p!.driver==='postgres'?w.to.database+' / '+w.to.schema:w.to.database)}</strong>.</p>
 {general.map(n=><small key={n.text}>{n.text}</small>)}
 <div className="transfer-table">{input.loaded.map(({item})=><div key={item.name}><strong>{item.name}{item.target.trim()!==item.name&&<> as {item.target}</>}</strong><span>{what(item.name)}</span>
 {plan.notes.filter(n=>n.object===item.name).map(n=><small key={n.text}>{n.text}</small>)}</div>)}</div>
 <div className="more"><Fold title={w.mongo?'Command preview':'SQL preview'} note={count(plan.steps.length,'step')}><div><pre className="code-view">{plan.steps.map(s=>s.sql).join('\n\n')}</pre></div></Fold></div>
 {!!w.dropped.length&&<><small className="danger">This permanently deletes {w.dropped.length===1?w.dropped[0]:count(w.dropped.length,'object')} on {w.to.p!.title}, with everything in {w.dropped.length===1?'it':'them'}, before copying. If the transfer fails after that, what was there is gone.</small><Confirm name={w.place} noun="drop what is there" value={w.typed} onChange={v=>w.typed=v}/></>}
 </div>
})
const marks={waiting:'',running:'Working…',stopped:'Stopped',note:'',done:'Done',failed:'Failed',skipped:'Skipped'}
const Run=observer(function Run({w}:{w:Wizard}){
 const {steps,tracks,outcome}=w,done=tracks.filter(t=>!['waiting','running','stopped'].includes(t.state)).length
 const rows=tracks.reduce((n,t)=>n+t.rows,0),refused=tracks.reduce((n,t)=>n+t.refused,0),failed=tracks.filter(t=>t.state==='failed'||t.state==='skipped').length
 const noun=w.mongo?'document':'row'
 const title=!outcome?w.stopping?'Stopping…':'Copying…':outcome==='stopped'?'Stopped':outcome==='failed'?'The transfer didn’t finish':failed||refused?'Finished with problems':'Everything is copied'
 const now=tracks.findIndex(t=>t.state==='running')
 useEffect(()=>{document.querySelector('.transfer-steps [data-state=running]')?.scrollIntoView({block:'nearest'})},[now])
 return <div className="transfer-run"><strong>{title}</strong><progress max={steps.length||1} value={done}/><span role="status">{done} of {count(steps.length,'step')} · {count(rows,noun)}{refused>0&&' · '+count(refused,noun)+' left out'}{failed>0&&' · '+failed+' failed or skipped'}</span>
 {outcome==='stopped'&&<small>What had finished before that stays on the target{w.file?'. No file was written':''}.</small>}
 <div className="transfer-steps">{steps.map((s,i)=>{const t=tracks[i];return <div key={i} data-state={t.state}><span>{s.label}{s.object&&<> <strong>{s.object}</strong></>}</span><span>{s.kind==='copy'&&t.state!=='waiting'&&t.state!=='skipped'?count(t.rows,noun)+(t.refused?', '+t.refused.toLocaleString()+' left out':''):''}</span><span>{marks[t.state]}</span></div>})}</div>
 {!!w.log.length&&<div className="transfer-log" role="log">{w.log.map((line,i)=><div key={i}>{line}</div>)}</div>}</div>
})

const Transfer=observer(function Transfer({w}:{w:Wizard}){
 const {page,panel,plan,busy}=w
 const close=()=>{current.wizard=undefined;app.close()}
 const button=(name:'save'|'load'|'options',label:string,disabled=false)=><button type="button" className="button" id={'transfer-'+name} aria-pressed={panel===name} disabled={busy||disabled} onClick={()=>w.panel=panel===name?'':name}>{label}</button>
 let body:ReactNode
 if(panel==='options')body=<Panel w={w}/>
 else if(panel==='save')body=<Save w={w}/>
 else if(panel==='load')body=<Load w={w}/>
 else body=page==='ends'?<Ends w={w}/>:page==='objects'?<Objects w={w}/>:page==='review'?<Review w={w}/>:<Run w={w}/>
 const blocked=!plan||'problem' in plan||!plan.steps.length||!!w.dropped.length&&w.typed!==w.place
 const side=(which:Which)=>{const {p,database,schema}=w[which];return p?[p.name,p.driver==='postgres'&&schema?schema:database].filter(Boolean).join(' / '):which==='from'?'Source':'Target'}
 return <Dialog id="transfer-dialog" title="Data transfer" kind="transfer" busy={w.running||busy} close={close}><div className="dialog-form">
 <div className="transfer-head"><span>{side('from')}</span><Icon name="database"/><Icon name="chevron"/><Icon name={w.file?'file':'database'}/><span>{w.file?engines[w.format].name+' file':side('to')}</span></div>
 <div className="form-body">{body}</div>
 <div id="form-feedback" data-tone={w.error||w.clash?'err':'busy'} role="status">{(page==='run'&&w.log.some(l=>l.endsWith(w.error))?'':w.error)||(w.clash?'The source and the target are the same. Choose another target.':busy&&page!=='ends'?'Reading '+w.read+' of '+count(w.picked.length,'object')+'…':'')}</div>
 <div className="dialog-actions">{page!=='run'&&<>{button('save','Save profile',!w.ready||page==='ends')}{button('load','Load profile')}{button('options','Options')}</>}<span className="aside"/>
 {page==='run'?w.outcome?<><button type="button" className="button" id="transfer-back" onClick={w.back}>Back</button><button type="button" className="button primary" id="transfer-close" onClick={close}>Close</button></>:<button type="button" className="button" id="transfer-stop" disabled={w.stopping} onClick={()=>void w.stop()}>{w.stopping?'Stopping…':'Stop'}</button>
 :<>{(page!=='ends'||panel)&&<button type="button" className="button" id="transfer-back" disabled={busy} onClick={w.back}>Back</button>}
 {!panel&&(page==='review'?<button type="button" className={'button '+(w.dropped.length?'destructive':'primary')} id="transfer-start" disabled={blocked} onClick={()=>void w.start()}>Start transfer</button>
 :<button type="button" className="button primary" id="transfer-next" disabled={busy||!w.ready||page==='objects'&&!w.picked.length} onClick={()=>void w.next()}>Next</button>)}</>}</div>
 </div></Dialog>
})
