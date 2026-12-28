import {useCallback,useEffect,useLayoutEffect,useRef,useState,type FormEvent} from 'react'
import {observer} from 'mobx-react-lite'
import {Dialog} from '../Dialog'
import {ask,get,mac,message} from '../api'
import {Code,useEditor} from '../editor/Editor'
import {Icon,Tool} from '../Icon'
import {Grid} from '../results/Grid'
import {Choice,Confirm} from '../tables/ActionForm'
import type {Section} from '../tables/design'
import {Options,useLoad} from '../tables/Fields'
import {app,type Tab} from '../workspace/model'
import {applyView,loadView,openSql,planView,prepareView,preview} from './changes'
import type {Saving,View} from './design'

const roles="SELECT coalesce(json_agg(rolname ORDER BY rolname),'[]') FROM pg_roles WHERE rolname !~ '^pg_'"
const checks=[['','None'],['LOCAL','This view only'],['CASCADED','This view and the ones it reads']]

/** Replacing a materialized view means dropping it, so this asks first. */
function Rebuild({t,saving}:{t:Tab;saving:Saving}){
 const {name,was}=t.view!
 const [typed,type]=useState(''),[error,fail]=useState(''),[busy,lock]=useState(false)
 async function submit(e:FormEvent){
 e.preventDefault()
 if(busy||typed!==name)return
 lock(true);fail('')
 try{await applyView(t,saving);app.close()}catch(err){fail(message(err));lock(false)}
 }
 return <Dialog id="action-dialog" kind="wide" title="Rebuild materialized view" busy={busy}><form className="dialog-form" id="action-form" onSubmit={submit}>
 <div className="form-body"><p>PostgreSQL can’t change what a materialized view runs, so Brrr drops <strong>{name}</strong> and makes it again with its indexes, privileges, comment and owner. It either all works or nothing changes. If something else depends on it, the server will refuse.</p>
 {was?.columnGrants&&<p>Privileges on single columns aren’t put back.</p>}
 <Code driver="postgres" text={saving.text}/><Confirm name={name} noun="rebuild it" value={typed} onChange={type}/></div>
 <div id="form-feedback" data-tone="err" role="status">{error&&<><strong>We couldn’t save the view.</strong><code>{error}</code></>}</div>
 <div className="dialog-actions"><button type="button" className="button aside" id="cancel" disabled={busy} onClick={app.close}>Back</button>
 <button className="button destructive" id="apply" disabled={busy||typed!==name}>{busy?'Rebuilding…':'Rebuild'}</button></div></form></Dialog>
}
async function save(t:Tab){
 const saving=await prepareView(t)
 if(!saving)return
 if(saving.rebuilds){app.modal=<Rebuild t={t} saving={saving}/>;return}
 try{await applyView(t,saving)}catch(e){t.error=message(e)}
}
async function reload(t:Tab){
 if(!t.unsaved||await ask('Discard your changes to '+t.object!.name+'?'))await loadView(t)
}
const Source=observer(function Source({t}:{t:Tab}){
 const {host}=useEditor(t,()=>void preview(t))
 return <div className="view-source" ref={host} inert={t.loading}/>
})
const Advanced=observer(function Advanced({t,v}:{t:Tab;v:View}){
 const {id,driver}=t.profile,pg=driver==='postgres',mysql=driver==='mysql',{database}=t
 const {data:owners=[],error}=useLoad(useCallback(async()=>pg?JSON.parse(String((await get('query',{connection:id,database,query:roles})).rows[0][0])) as string[]:[],[id,database,pg]))
 const check=<label>Check option<select name="check" value={v.check} onChange={e=>{v.check=e.target.value}}>{checks.map(([value,name])=><option key={value} value={value}>{name}</option>)}</select><small>Refuses changes made through the view to rows it wouldn’t show.</small></label>
 const columns=<label>Column names<input className="code" name="columns" autoComplete="off" spellCheck={false} placeholder="from the query" value={v.columns} onChange={e=>{v.columns=e.target.value}}/><small>One for every column, separated by commas.</small></label>
 return <div className="design-form">{pg&&<><Choice name="owner" label="Owner" values={[...new Set([...owners,...(v.owner?[v.owner]:[])])]} none="Your account" value={v.owner} disabled={false} hint={error?'We couldn’t load the roles from the server.':undefined} onChange={value=>{v.owner=value??v.was?.owner??''}}/>
 {!v.materialized&&<>{check}
 <label className="toggle"><input type="checkbox" name="barrier" checked={v.barrier} onChange={e=>{v.barrier=e.target.checked}}/>Security barrier</label>
 <label className="toggle"><input type="checkbox" name="invoker" checked={v.invoker} onChange={e=>{v.invoker=e.target.checked}}/>Read as whoever uses it (PostgreSQL 15 and later)</label></>}
 <label className="whole">Comment<textarea name="comment" rows={3} value={v.comment} onChange={e=>{v.comment=e.target.value}}/></label></>}
 {mysql&&<>{columns}{check}
 <Choice name="algorithm" label="Algorithm" values={['UNDEFINED','MERGE','TEMPTABLE']} value={v.algorithm} disabled={false} onChange={value=>{v.algorithm=value??''}}/>
 <Choice name="security" label="SQL security" values={['DEFINER','INVOKER']} value={v.security} disabled={false} hint="Whose privileges reading it uses." onChange={value=>{v.security=value??''}}/>
 <label>Definer<input name="definer" autoComplete="off" spellCheck={false} placeholder="your account" value={v.definer} onChange={e=>{v.definer=e.target.value}}/><small>As user@host. Another account needs extra privileges.</small></label></>}
 {driver==='sqlite'&&columns}</div>
})
export const ViewDesigner=observer(function ViewDesigner({t}:{t:Tab}){
 useEffect(()=>{if(!t.view)void loadView(t)},[t])
 if(t.view)return <Designer t={t} v={t.view}/>
 const sql=!t.mongo&&t.profile.driver!=='postgres'
 return <div className="designer"><p className="tree-note">{t.error||'Reading the view…'}{t.error&&<><button onClick={()=>void loadView(t)}>Try again</button>{sql&&<button onClick={()=>void openSql(t).catch(e=>app.toast(message(e)))}>Open as SQL</button>}</>}</p></div>
})
const Designer=observer(function Designer({t,v}:{t:Tab;v:View}){
 const {profile:p,database:db,mongo}=t,edit=!!t.object,pg=p.driver==='postgres'
 const name=useRef<HTMLInputElement>(null)
 useLayoutEffect(()=>{if(!v.name&&!edit)name.current!.focus()},[v,edit])
 const sections:[Section,string][]=[['definition','Definition'],...(mongo?[]:[['advanced','Advanced']] as [Section,string][]),['sql',mongo?'Command preview':'SQL preview']]
 function plan(){try{return {text:planView(t).text,problem:''}}catch(e){return {text:'',problem:message(e)}}}
 function body(){
 if(t.section==='advanced')return <Advanced t={t} v={v}/>
 if(t.section==='sql'){
 const {text,problem}=plan()
 return problem?<p className="design-about">{problem} Then it shows up here.</p>:!text?<p className="design-about">You haven’t changed anything yet.</p>:<><p className="design-about">This is what {edit?'Save changes':'Create view'} will run.</p><Code driver={p.driver} text={text}/></>
 }
 return <div className="view-definition">
 {mongo&&<label className="view-from">Reads from<select name="source" value={v.source} onChange={e=>{v.source=e.target.value}}><option value="">Choose…</option><Options values={[...new Set([...(v.source?[v.source]:[]),...(p.objects.get(db)??[]).filter(o=>o.name!==v.name).map(o=>o.name)])]}/></select></label>}
 <Source key={t.version} t={t}/>
 {t.result&&!t.error&&<div className="view-result"><p className="design-about">{t.result.rows.length?'The first '+t.result.rows.length+(t.result.rows.length===1?' row':' rows')+' of what it returns now.':'It works, but returns no rows now.'}</p><div className="grid-box"><Grid data={t.result}/></div></div>}</div>
 }
 return <div className="designer view-designer">
 <div className="design-head"><div className="crumbs"><Icon name="database"/><strong id="database-name">{app.alias(p,db)}</strong></div>
 {pg&&<select name="schema" aria-label="Schema" title="Schema" disabled={edit||t.loading} value={v.schema} onChange={e=>{v.schema=e.target.value}}><Options values={[...new Set([v.schema,...p.schemas.get(db)??[]])]}/></select>}
 <input ref={name} name="name" aria-label="View name" placeholder={v.materialized?'Materialized view name':'View name'} autoComplete="off" spellCheck={false} disabled={edit||t.loading} value={v.name} onChange={e=>{v.name=e.target.value;t.label=e.target.value.trim()||'New view'}}/>
 {edit&&<Tool name="refresh" id="reload-view" title="Reload from the server" disabled={t.loading||!p.connected} onClick={()=>void reload(t)}/>}
 <span className="design-actions">{t.running?<button className="button" id="stop" disabled={t.stopping} onClick={()=>void t.stop()}><Icon name="stop"/>{t.stopping?'Stopping…':'Stop'}</button>
 :<button className="button" id="preview-view" title={'Preview ('+(mac?'⌘':'Ctrl')+' + ↵ in the editor)'} disabled={t.loading||!p.connected} onClick={()=>{t.section='definition';void preview(t)}}><Icon name="play"/>Preview</button>}
 <button className="button primary" id="save-view" disabled={t.loading||!p.connected||edit&&!t.unsaved} onClick={()=>void save(t)}>{t.loading?'Working…':edit?'Save changes':'Create view'}</button></span></div>
 <div className="design-sections" role="tablist">{sections.map(([key,label])=><button key={key} role="tab" data-section={key} aria-selected={t.section===key} onClick={()=>{t.section=key}}>{label}</button>)}</div>
 {t.error&&<div id="design-error" role="alert"><strong>That didn’t work.</strong><span>{t.error}</span></div>}
 <fieldset className="design-body" key={t.section} disabled={t.loading}>{body()}</fieldset></div>
})
