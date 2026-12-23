import {useState,type FormEvent,type ReactNode} from 'react'
import {Dialog} from '../Dialog'
import {Fold} from '../connections/Fold'
import {message} from '../api'
import {app} from '../workspace/model'
import {Options} from './Fields'
import {apply,type Plan,type Target} from './operations'

export function Choice({name,label,values,initial,value,onChange,disabled,hint,none='Default'}:{name:string;label:string;values:string[];initial?:string;value?:string;onChange:(value?:string)=>void;disabled:boolean;hint?:string;none?:string}){
 return <label>{label}<select name={name} disabled={disabled} value={value??''} onChange={e=>onChange(e.target.value||undefined)}><option value="">{none+(initial?' ('+initial+')':'')}</option><Options values={values}/></select>{hint&&<small>{hint}</small>}</label>
}
export function Confirm({name,noun,value,onChange}:{name:string;noun:string;value:string;onChange:(value:string)=>void}){
 return <label><span>Type <code>{name}</code> to {noun}</span><input className="confirm" autoComplete="off" spellCheck={false} placeholder="Type the exact name" value={value} onChange={e=>onChange(e.target.value)}/></label>
}
/** The shell every small create, change and drop dialog shares. `failure` finishes “We couldn’t …”. */
export function ActionForm({title,action,busyAction,failure,target,ready=true,blocked,danger,prepare,children}:{title:string;action:string;busyAction:string;failure:string;target:Target;ready?:boolean;blocked?:string;danger?:boolean;prepare:()=>Plan;children:ReactNode}){
 const [error,fail]=useState(''),[busy,lock]=useState(false)
 function preview(){
 try{const {sql,command}=prepare();return sql??command??'Nothing runs on the server.'}catch(e){return message(e)}
 }
 async function submit(e:FormEvent){
 e.preventDefault()
 if(busy||!ready||blocked)return
 lock(true);fail('')
 try{await apply(target,prepare());app.close()}catch(err){fail(message(err));lock(false)}
 }
 const problem=blocked||error
 return <Dialog id="action-dialog" title={title} busy={busy}>
 <form className="dialog-form" id="action-form" onSubmit={submit} onInput={()=>fail('')}>
 <div className="form-body">{children}
 {!blocked&&<div className="more"><Fold title={target.p.driver==='mongo'?'Command preview':'SQL preview'} note="What Brrr will run"><div><code>{preview()}</code></div></Fold></div>}
 </div>
 <div id="form-feedback" data-tone="err" role="status">{problem&&<><strong>We couldn’t {failure}.</strong><code>{problem}</code></>}</div>
 <div className="dialog-actions"><button type="button" className="button aside" id="cancel" disabled={busy} onClick={app.close}>Cancel</button>
 <button className={'button '+(danger?'destructive':'primary')} id="apply" disabled={busy||!ready||!!blocked}>{busy?busyAction:action}</button></div>
 </form></Dialog>
}
