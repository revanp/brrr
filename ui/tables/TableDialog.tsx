import {useCallback,useLayoutEffect,useRef,useState,type FormEvent} from 'react'
import {Dialog} from '../Dialog'
import {app} from '../workspace/model'
import {message} from '../api'
import {csvEdits} from '../import'
import {charsets} from '../schema'
import {Grid} from '../results/Grid'
import {ActionForm,Confirm} from './ActionForm'
import {CSV,type Parsed} from './CSV'
import {Options,databaseSetting,useLoad} from './Fields'
import {apply,checkDroppable,plan,type Plan,type Target} from './operations'

export const titles={database:'Edit database',create:'Create collection',rename:'Rename collection',duplicate:'Duplicate table',import:'Import CSV',drop:'Drop table',dropSchema:'Drop schema',dropDatabase:'Drop database'}
export type Task=keyof typeof titles
const where=({p,db,item,schema}:Target)=>[p.name,app.alias(p,db),p.driver==='postgres'&&item&&schema].filter(Boolean).join(' / ')

function Drop({target,task}:{target:Target;task:'drop'|'dropSchema'|'dropDatabase'}){
 const {p,db,item,schema}=target
 const [typed,type]=useState('')
 const {data,error}=useLoad(useCallback(async()=>{if(task==='dropDatabase')await checkDroppable(target);return true},[task,target]))
 const [noun,name,warning]=task==='drop'?['table',item!.name,'Its rows, indexes and triggers go with it. If something else still depends on it, the server will refuse.']
 :task==='dropSchema'?['schema',schema,'Only an empty schema can be dropped.']
 :['database',db,'Everything in it goes too, for everyone who uses it. Its open tabs will close.']
 const left=task==='dropSchema'?(p.objects.get(db)??[]).filter(o=>o.schema===schema).length:0
 return <ActionForm title={titles[task]} action={'Drop '+noun} busyAction="Dropping…" failure={'drop the '+noun} danger target={target} ready={!!data&&typed===name}
 blocked={error||(left?schema+' still has '+left+(left===1?' table or view':' tables and views')+' in it. Drop or move '+(left===1?'it':'them')+' first.':'')}
 prepare={()=>plan(target,{kind:task,name})}>
 <p>This permanently deletes <strong>{name}</strong> from {task==='dropDatabase'?p.name:where(target)}. {warning}</p>
 {!error&&!left&&<Confirm name={name} noun="confirm" value={typed} onChange={type}/>}
 </ActionForm>
}
function Database({target}:{target:Target}){
 const {p,db}=target,current=app.alias(p,db),pg=p.driver==='postgres'
 const {data,error}=useLoad(useCallback(()=>databaseSetting(target),[target]))
 const [alias,setAlias]=useState(current===db?'':current),[value,change]=useState<string>()
 const setting=(value??data??'').trim()
 return <ActionForm title={titles.database} action="Save changes" busyAction="Saving…" failure="save the changes" target={target} ready={data!==undefined} blocked={error} prepare={()=>{
 if(setting===data&&(alias.trim()||db)===current)throw Error('No changes to save.')
 return plan(target,{kind:setting===data?'alias':'database',name:setting},alias.trim())
 }}>
 <p>Settings for <strong>{db}</strong> on {p.name}.</p>
 <label>Display name<input name="alias" autoComplete="off" placeholder={db} value={alias} onChange={e=>setAlias(e.target.value)}/><small>Only changes how it appears in Brrr. The name on the server stays the same.</small></label>
 {data&&(pg?<label>Connection limit<input name="setting" inputMode="numeric" value={value??data} onChange={e=>change(e.target.value)}/><small>How many people and apps can connect at once. Use -1 for no limit.</small></label>
 :<label>Default character set<select name="setting" value={value??data} onChange={e=>change(e.target.value)}><Options values={[...new Set([data,...charsets])]}/></select><small>For new tables. Existing ones keep theirs.</small></label>)}
 </ActionForm>
}
function Name({target,task}:{target:Target;task:'create'|'rename'|'duplicate'}){
 const {item}=target
 const [name,setName]=useState(task==='create'?'':item!.name+(task==='duplicate'?'_copy':'')),[data,copy]=useState(false)
 const first=useRef<HTMLInputElement>(null)
 useLayoutEffect(()=>first.current!.select(),[])
 const [action,busy,failure]=task==='create'?['Create collection','Creating…','create the collection']:task==='rename'?['Rename','Renaming…','rename the collection']:['Duplicate','Copying…','duplicate the table']
 return <ActionForm title={titles[task]} action={action} busyAction={busy} failure={failure} target={target} prepare={()=>plan(target,task==='duplicate'?{kind:task,name:name.trim(),data}:{kind:task,name:name.trim()})}>
 <p>{task==='create'?'A new collection in ':task==='rename'?<>A new name for <strong>{item!.name}</strong> in </>:<>A copy of <strong>{item!.name}</strong> in </>}{where(target)}.</p>
 <label>Name<input ref={first} name="name" required autoComplete="off" spellCheck={false} placeholder="e.g. users" value={name} onChange={e=>setName(e.target.value)}/></label>
 {task==='duplicate'&&<label>What to copy<select name="copy" value={data?'data':'schema'} onChange={e=>copy(e.target.value==='data')}><option value="schema">Structure only</option><option value="data">Fields and rows</option></select>
 <small>{data?'Leaves out keys, indexes and constraints.':'Leaves out foreign keys and triggers. A serial field can keep counting from the original’s sequence.'}</small></label>}
 </ActionForm>
}
function Import({target}:{target:Target}){
 const {p,db,item}=target
 const {data:names,error:loadError}=useLoad(useCallback(async()=>(await p.columns(db,item!)).rows.map(r=>String(r[0])),[p,db,item]))
 const [parsed,setData]=useState<Parsed>(),[review,show]=useState<Plan>(),[error,fail]=useState(''),[busy,lock]=useState(false)
 const edits=review?.change.kind==='import'?review.change.edits:[],columns=Object.keys(edits[0]?.values??{})
 async function submit(e:FormEvent<HTMLFormElement>){
 e.preventDefault()
 if(busy||!parsed)return
 fail('')
 const form=new FormData(e.currentTarget)
 try{
 if(!review){show(plan(target,{kind:'import',name:'',edits:csvEdits(parsed.rows,form.getAll('mapping').map(String),form.has('nulls'))}));return}
 lock(true);await apply(target,review);app.close()
 }catch(err){fail(message(err));lock(false)}
 }
 const problem=error||loadError
 return <Dialog id="action-dialog" title={titles.import} busy={busy}><form className="dialog-form" id="action-form" onSubmit={submit}>
 <div className="form-body" hidden={!!review}><p>Add rows from a file to <strong>{item!.name}</strong> in {where(target)}. Existing rows stay as they are.</p>{names&&<CSV names={names} onData={setData}/>}</div>
 {review&&<div className="form-body"><p><strong>{edits.length} rows</strong> will be added. Here are the first {Math.min(10,edits.length)}. Fields you skipped get their default.</p><div className="grid-box"><Grid data={{columns,rows:edits.slice(0,10).map(r=>columns.map(k=>r.values[k]))}}/></div></div>}
 <div id="form-feedback" data-tone="err" role="status">{problem&&<><strong>We couldn’t import this file.</strong><code>{problem}</code></>}</div>
 <div className="dialog-actions"><button type="button" className="button aside" id="cancel" disabled={busy} onClick={()=>{if(!review)app.close();else{fail('');show(undefined)}}}>{review?'Back':'Cancel'}</button>
 <button className="button primary" id="apply" disabled={busy||!parsed}>{busy?'Importing…':review?'Import '+edits.length+' rows':'Continue'}</button></div></form></Dialog>
}
export function TableDialog({target,task}:{target:Target;task:Task}){
 switch(task){
 case 'drop':case 'dropSchema':case 'dropDatabase':return <Drop target={target} task={task}/>
 case 'database':return <Database target={target}/>
 case 'import':return <Import target={target}/>
 default:return <Name target={target} task={task}/>
 }
}
