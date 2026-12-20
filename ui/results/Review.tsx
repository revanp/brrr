import {useState,useEffect} from 'react'
import {get,message} from '../api'
import {demoData} from '../demo'
import {Dialog} from '../Dialog'
import {app,type Tab} from '../workspace/model'
import {Grid} from './Grid'
import {edits,compare} from './data'
import {observer} from 'mobx-react-lite'

export function Review({t}:{t:Tab}){
 const [changes]=useState(()=>edits(t.result!,t.draft!))
 const demo=t.profile.demo
 const missingValues=changes.some(e=>!Object.keys(e.values).length)
 const [checked,check]=useState(false),[busy,setBusy]=useState(false)
 const [error,fail]=useState(missingValues?'Enter at least one value per new row.':'')
 const [sql,setSQL]=useState(demo&&!missingValues?'Sample data only · No database writes.':'')
 useEffect(()=>{
 if(missingValues||demo)return
 get('plan',{...t.scope,edits:changes}).then(setSQL).catch(e=>fail(message(e)))
 },[t,demo,changes,missingValues])
 async function commit(){
 setBusy(true)
 try{
 if(demo)demoData[t.object!.name].rows=t.draft!.rows
 else await get('apply',{...t.scope,edits:changes})
 t.draft=undefined;app.close();void t.preview(t.offset)
 }catch(e){fail(message(e));check(false)}finally{setBusy(false)}
 }
 return <Dialog title="Review changes" kind="review" busy={busy}><div className="reviewBody">
 <div className="current">{[t.profile.name,t.database,t.object?.schema,t.object?.name].filter(Boolean).join(' / ')}</div>
 {changes.map(({i,before,values})=><section key={i}><h3>{before?'Update record '+String(before.id??i+1):'Insert record'}</h3>
 <Grid data={{columns:['Field','Before','After'],rows:Object.entries(values).map(([key,v])=>[key,before?.[key],v])}}/></section>)}
 {sql&&<><h3>{demo?'Preview':'SQL preview'}</h3><pre>{sql}</pre><label className="bar"><input type="checkbox" checked={checked} onChange={e=>check(e.target.checked)}/>I confirm these changes</label></>}
 {error&&<p className="danger">{error}</p>}</div>
 <div className="bar"><button disabled={busy} className="button" onClick={()=>{t.draft=undefined;app.close()}}>Discard</button><button className="button" disabled={busy} onClick={app.close}>Back</button><button className="button primary" disabled={busy||!checked} onClick={commit}>{demo?'Apply to demo':'Commit changes'}</button></div></Dialog>
}
export const Compare=observer(function Compare({t}:{t:Tab}){
 const a=t.checkpoint,b=t.result
 const keys=b?.columns?.filter(c=>a?.columns.includes(c))??[]
 const [choice,choose]=useState('')
 const key=choice||(keys.includes('id')?'id':keys[0])
 const diff=a&&b?.columns?.length?compare(a,b,key):undefined
 return <Dialog title="Freeze & Compare" kind="compare"><div className="bar">
 {a?<><span>Baseline · {t.frozen} → Latest</span>Match by<select value={key} onChange={e=>choose(e.target.value)}>{keys.map(c=><option key={c}>{c}</option>)}</select></>:'Save these results, then run your query again.'}
 <button className="button primary" disabled={!b?.columns?.length} onClick={()=>{t.freeze();app.close()}}>Save checkpoint</button></div>
 {a&&<div className="output">{diff?<><Grid data={diff}/><div className="bar">{diff.rows.length} changes</div></>:'Select a common column with unique values.'}</div>}</Dialog>
})
