import {useState,type FormEvent} from 'react'
import {Dialog} from '../Dialog'
import {message} from '../api'
import {Code} from '../editor/Editor'
import {app,type Tab} from '../workspace/model'
import {Confirm} from './ActionForm'
import {applyChanges} from './changes'
import type {Changes} from './design'

export function SaveTable({t,changes}:{t:Tab;changes:Changes}){
 const {removed,steps}=changes,mysql=t.profile.driver==='mysql'
 const [typed,type]=useState<string[]>(removed.map(()=>'')),[error,fail]=useState(''),[busy,lock]=useState(false)
 const ready=removed.every((r,i)=>typed[i]===r.name)
 async function submit(e:FormEvent){
 e.preventDefault()
 if(busy||!ready)return
 lock(true);fail('')
 try{await applyChanges(t,changes);app.close()}catch(err){fail(message(err));lock(false)}
 }
 return <Dialog id="action-dialog" kind="wide" title="Review changes" busy={busy}><form className="dialog-form" id="action-form" onSubmit={submit}>
 <div className="form-body"><p>This is what Brrr will run on <strong>{t.object!.name}</strong>. {mysql?steps.length>1?'MySQL saves each statement on its own, so a later one can fail after the first is saved.':'It’s one statement, so it either all works or nothing changes.':'It either all works or nothing changes.'}</p>
 <Code driver={t.profile.driver} text={steps.map(s=>s.sql).join('\n\n')}/>
 {!!removed.length&&<><p>{removed.some(r=>r.noun==='field')?'Deleting a field also deletes what every row has in it. There’s no undo.':'What you delete can’t be brought back with undo.'}</p>
 {removed.map((r,i)=><Confirm key={r.noun+r.name} name={r.name} noun={'delete the '+r.noun} value={typed[i]} onChange={v=>type(typed.map((x,j)=>i===j?v:x))}/>)}</>}</div>
 <div id="form-feedback" data-tone="err" role="status">{error&&<><strong>We couldn’t save the changes. The table is as it was.</strong><code>{error}</code></>}</div>
 <div className="dialog-actions"><button type="button" className="button aside" id="cancel" disabled={busy} onClick={app.close}>Back</button>
 <button className={'button '+(removed.length?'destructive':'primary')} id="apply" disabled={busy||!ready}>{busy?'Saving…':'Save changes'}</button></div></form></Dialog>
}
