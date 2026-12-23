import {useState,type FormEvent,type ReactNode} from 'react'
import {Dialog} from '../Dialog'
import {message} from '../api'
import {Combo} from '../tables/Combo'
import {app,type Connection} from '../workspace/model'

function FolderForm({title,action,ready=true,changes,children}:{title:string;action:string;ready?:boolean;changes:()=>Record<string,string|null>;children:ReactNode}){
 const [error,fail]=useState(''),[busy,lock]=useState(false)
 async function submit(e:FormEvent){
 e.preventDefault()
 if(busy||!ready)return
 lock(true);fail('')
 try{await app.arrange(changes());app.close()}catch(err){fail(message(err));lock(false)}
 }
 return <Dialog title={title} busy={busy}><form className="dialog-form" id="folder-form" onSubmit={submit}>
 <div className="form-body">{children}</div>
 <div id="form-feedback" data-tone="err" role="status">{error&&<><strong>We couldn’t save the folder.</strong><code>{error}</code></>}</div>
 <div className="dialog-actions"><button type="button" className="button aside" disabled={busy} onClick={app.close}>Cancel</button><button className="button primary" disabled={busy||!ready}>{action}</button></div>
 </form></Dialog>
}
export function EditFolder({folder}:{folder?:string}){
 const all=[...app.profiles.values()]
 const [name,setName]=useState(folder??''),[chosen,choose]=useState(()=>all.filter(p=>folder&&p.folder===folder).map(p=>p.id))
 function changes(){
 const next:Record<string,string|null>={}
 for(const p of all){
 if(chosen.includes(p.id))next[p.id]=name.trim()
 else if(folder&&p.folder===folder)next[p.id]=null
 }
 return next
 }
 return <FolderForm title={folder?'Edit folder':'New folder'} action={folder?'Save':'Create folder'} ready={!!name.trim()&&!!chosen.length} changes={changes}>
 <label>Name<input name="name" required autoComplete="off" spellCheck={false} placeholder="e.g. Project A" value={name} onChange={e=>setName(e.target.value)}/></label>
 <div className="folder-members"><span>Connections in this folder</span>{all.map(p=><label className="toggle" key={p.id}><input type="checkbox" checked={chosen.includes(p.id)} onChange={e=>choose(e.target.checked?[...chosen,p.id]:chosen.filter(id=>id!==p.id))}/>{p.name}{p.folder&&p.folder!==folder&&<small>in {p.folder}</small>}</label>)}
 {!all.length&&<small>Add a connection first, then group it here.</small>}</div>
 </FolderForm>
}
export function MoveToFolder({p}:{p:Connection}){
 const [name,setName]=useState(p.folder??'')
 return <FolderForm title="Move to folder" action="Move" changes={()=>({[p.id]:name.trim()||null})}>
 <label>Folder for {p.name}<Combo label="Folder" placeholder="No folder" value={name} onChange={setName} options={app.folders}/><small>Pick a folder or type a new name. Leave blank to take it out of its folder.</small></label>
 </FolderForm>
}
