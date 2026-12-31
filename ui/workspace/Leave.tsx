import {useState,type FormEvent} from 'react'
import {app,type Tab} from './model'
import {Dialog} from '../Dialog'
import {ask,message} from '../api'

/** Saves a query under a name. When `leaving`, it can also be thrown away. */
function SaveQuery({t,leaving,done}:{t:Tab;leaving:boolean;done:(goOn:boolean)=>void}){
 const [name,set]=useState(t.saved??(/^(Query \d+|Explain)$/.test(t.label)?'':t.label.replace(/\.(sql|json|txt)$/i,'')))
 const [taken,clash]=useState(''),[error,fail]=useState(''),[busy,lock]=useState(false)
 const wanted=name.trim(),replacing=!!taken&&taken===wanted
 async function submit(e:FormEvent){
 e.preventDefault()
 if(busy)return
 lock(true);fail('')
 try{if(await t.save(wanted,replacing||wanted===t.saved))return done(true);clash(wanted)}catch(e){fail(message(e))}
 lock(false)
 }
 return <Dialog id="save-query" title={leaving?'Save changes to '+t.label+'?':'Save query'} busy={busy} close={()=>done(false)}><form className="dialog-form" onSubmit={submit}><div className="form-body">
 {leaving&&<p>{t.saved?'Your changes will be lost if you don’t save them.':'This query isn’t saved yet. It will be lost if you don’t save it.'}</p>}
 {!t.saved&&<label>Name<input name="name" required autoComplete="off" spellCheck={false} placeholder="e.g. Monthly report" value={name} onChange={e=>set(e.target.value)}/><small>You’ll find it under Queries in {app.alias(t.profile,t.database)}.</small></label>}
 {replacing&&<small className="danger">There’s already a query called {taken}. Replacing it can’t be undone.</small>}{error&&<small className="danger">{error}</small>}</div>
 <div className="dialog-actions">{leaving&&<button type="button" className="button aside" id="dont-save" disabled={busy} onClick={()=>done(true)}>Don’t save</button>}
 <button type="button" className="button" disabled={busy} onClick={()=>done(false)}>Cancel</button><button className="button primary" id="save-named" disabled={busy||!wanted}>{replacing?'Replace':'Save'}</button></div></form></Dialog>
}
const prompt=(t:Tab,leaving:boolean)=>new Promise<boolean>(answer=>{
 app.prompt=<SaveQuery key={t.id} t={t} leaving={leaving} done={goOn=>{app.prompt=null;answer(goOn)}}/>
})
export async function saveQuery(t:Tab){
 if(app.prompt)return
 if(t.saved===undefined){if(!await prompt(t,false))return}
 else try{await t.save(t.saved,true)}catch(e){return app.toast(message(e))}
 app.toast('Saved '+t.saved+'.')
}
/** Asks about everything that closing these tabs would lose. False when the user wants to stay. */
export async function leave(tabs:Tab[]){
 if(app.prompt)return false
 for(const t of tabs){
 if(t.managedRun||t.sessionOpen&&t.loading){app.toast('Stop the query or wait for the transaction to finish.');return false}
 if(t.unsaved||t.dirty||t.transactionSince)app.select(t)
 if(t.transactionSince){
 const choice=await new Promise<'commit'|'rollback'|null>(resolve=>{
 const done=(answer:'commit'|'rollback'|null)=>{app.prompt=null;resolve(answer)}
 app.prompt=<Dialog title="Open transaction" close={()=>done(null)}><div className="dialog-form">
 <div className="form-body"><strong>{t.profile.title} / {t.database}</strong><p>{t.label} · {t.transactionCount}</p>Commit or roll back before closing this tab?</div>
 <div className="dialog-actions"><button className="button aside" onClick={()=>done(null)}>Cancel</button>
 <button className="button" onClick={()=>done('rollback')}>Rollback</button><button className="button" onClick={()=>done('commit')}>Commit</button></div>
 </div></Dialog>
 })
 if(!choice||!await t.finish(choice))return false
 }
 if(t.unsaved&&!await ask(t.designer==='users'?'Discard your changes to this user?':t.designer?t.object?'Discard your changes to '+t.object.name+'?':'Discard this '+t.designer+' design?':'Discard pending changes?'))return false
 if(t.dirty&&!await prompt(t,true))return false
 }
 return app.releaseTabs(tabs)
}
