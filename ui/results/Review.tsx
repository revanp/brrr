import {useState,useEffect} from 'react'
import {get,message} from '../api'
import {Dialog} from '../Dialog'
import {app,type Tab} from '../workspace/model'
import {Grid} from './Grid'
import {edits,compare,plural} from './data'
import {observer} from 'mobx-react-lite'

export function Review({t}:{t:Tab}){
 const [changes]=useState(()=>edits(t.result!,t.draft!))
 const missingValues=changes.some(e=>!e.remove&&!Object.keys(e.values).length)
 const [checked,check]=useState(false),[busy,setBusy]=useState(false)
 const [error,fail]=useState(missingValues?'Enter at least one value per new row.':'')
 const [sql,setSQL]=useState('')
 useEffect(()=>{
 if(missingValues)return
 get('plan',{...t.scope,edits:changes}).then(setSQL).catch(e=>fail(message(e)))
 },[t,changes,missingValues])
 async function commit(){
 setBusy(true)
 try{
 await get('apply',{...t.scope,edits:changes})
 t.undo=[];t.redo=[];t.draft=undefined;app.close();void t.preview(t.offset)
 }catch(e){fail(message(e));check(false)}finally{setBusy(false)}
 }
 return <Dialog title="Review changes" kind="wide" busy={busy}><div className="dialog-form"><div className="form-body">
 <p>Changes to <strong>{t.object?.name}</strong> in {[t.profile.title,t.database,t.object?.schema].filter(Boolean).join(' / ')}.</p>
 {changes.map(({i,before,values,remove})=><section key={i} className="grid-box"><h3 className={remove?'danger':undefined}>{before?(remove?'Delete':'Update')+' record '+String(before.id??i+1):'Insert record'}</h3>
 <Grid data={remove?{columns:['Field','Value'],rows:Object.entries(before!)}:{columns:['Field','Before','After'],rows:Object.entries(values).map(([key,v])=>[key,before?.[key],v])}}/></section>)}
 {sql&&<><h3>SQL preview</h3><pre>{sql}</pre><label className="toggle"><input type="checkbox" checked={checked} onChange={e=>check(e.target.checked)}/>I confirm these changes</label></>}
 </div>
 <div id="form-feedback" data-tone="err" role="status">{error&&<><strong>We couldn’t save these changes.</strong><code>{error}</code></>}</div>
 <div className="dialog-actions"><button disabled={busy} className="button aside" onClick={()=>{t.undo=[];t.redo=[];t.draft=undefined;app.close()}}>Discard</button><button className="button" disabled={busy} onClick={app.close}>Back</button><button className="button primary" disabled={busy||!checked} onClick={commit}>Commit changes</button></div></div></Dialog>
}
export const Compare=observer(function Compare({t}:{t:Tab}){
 const a=t.checkpoint,b=t.latest,name=t.frozenAt||t.results.length>1?'Result '+(t.frozenAt+1):''
 const keys=[...new Set(b?.columns)].filter(c=>a?.columns.includes(c))
 const [choice,choose]=useState('')
 const key=choice||(keys.includes('id')?'id':keys[0])
 const diff=a&&b?.columns?.length?compare(a,b,key):undefined
 return <Dialog title="Freeze & Compare" kind="full"><div className="dialog-form"><div className="dialog-bar">
 {a?<><span>{name&&name+' · '}Baseline · {t.frozen} · Compared with latest</span><label htmlFor="match">Match by</label><select id="match" value={key} onChange={e=>choose(e.target.value)}>{keys.map(c=><option key={c}>{c}</option>)}</select></>:'Save these results, run your query again, then come back here to see what changed.'}</div>
 {a&&<div className="output">{diff?<><Grid data={diff}/><div className="bar">{plural(diff.rows.length,'change')}</div></>:!b?'The last run has no '+(name||'result')+' to compare with.':'Select a common column with unique values.'}</div>}
 <div className="dialog-actions"><button className="button aside" onClick={app.close}>Close</button><button className="button primary" disabled={!t.result?.columns?.length} onClick={()=>{t.freeze();app.close()}}>Save checkpoint</button></div></div></Dialog>
})
