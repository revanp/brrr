import {useCallback,useState,type FormEvent} from 'react'
import {Dialog} from '../Dialog'
import {app} from '../workspace/model'
import {message} from '../api'
import {csvEdits} from '../import'
import {Grid} from '../results/Grid'
import type {Column} from '../schema'
import {CSV,type Parsed} from './CSV'
import {Columns,DatabaseFields,Options,databaseSetting,useLoad} from './Fields'
import {apply,checkDroppable,metadata,plan,type Operation,type Plan,type Target} from './operations'

export const titles={dropDatabase:'Drop database',database:'Edit database',create:'Create table',rename:'Edit table',duplicate:'Duplicate table',import:'Import CSV',index:'Indexes',foreign:'Foreign keys',dropColumn:'Drop column',drop:'Drop table'}
export type Task=keyof typeof titles
export function titleFor(task:Task,t:Target){return t.p.driver==='mongo'?titles[task].replace('table','collection'):titles[task]}
function ReviewPlan({value}:{value:Plan}){
 const {change,alias,sql,command,confirm}=value
 if(change.kind==='import'){
 const columns=Object.keys(change.edits[0].values)
 return <><h3>{change.edits.length} rows to append</h3><small>First ten rows · Unmapped columns use database defaults.</small><Grid data={{columns,rows:change.edits.slice(0,10).map(e=>columns.map(k=>e.values[k]))}}/></>
 }
 return <>{alias!==undefined&&<p>Display name: {alias||'Use database name'}</p>}
 {(sql||command)&&<pre>{sql||command}</pre>}
 {confirm&&<p className="danger">{change.kind==='dropDatabase'?'This permanently deletes the database and everything in it, for everyone who uses it. Its open tabs will close.':'This permanently removes the selected object and its contents. Check dependent rules and indexes before continuing.'}</p>}</>
}
export function TableDialog({target,task}:{target:Target;task:Task}){
 const {p,db,item,schema}=target,mongo=p.driver==='mongo',creating=task==='create',dropping=task==='drop'||task==='dropDatabase'
 const initial=useCallback(async()=>{
 if(task==='dropDatabase')await checkDroppable(target)
 const names=item&&!mongo&&['rename','dropColumn','index','foreign','import'].includes(task)?(await p.columns(db,item)).rows.map(r=>String(r[0])):[]
 const rows=task==='index'||task==='foreign'?await metadata(target,task==='index'?'indexes':'foreignKeys'):[]
 const setting=task==='database'?await databaseSetting(target):''
 return {names,rows,setting}
 },[target,task,p,db,item,mongo])
 const {data,error:loadError}=useLoad(initial)
 const [kind,setKind]=useState<Task|'add'|'column'>(task)
 const [columns,setColumns]=useState<Column[]>([{type:p.driver==='mysql'?'int':'integer',name:creating?'id':'',key:creating}])
 const [ordered,order]=useState<string[]>([]),[parsed,setData]=useState<Parsed>()
 const [error,fail]=useState(''),[busy,lock]=useState(false)
 const [review,show]=useState<Plan|undefined>(()=>dropping?plan(target,{kind:task,name:item?.name??db}):undefined)
 const [typed,type]=useState('')
 const options=p.objects.get(db)?.filter(o=>o.schema===schema&&o.kind.toLowerCase()==='base table')??[]
 const [reference,select]=useState(options[0]?.name??'')
 const referenced=useLoad(useCallback(async()=>{
 const table=p.objects.get(db)?.find(o=>o.name===reference&&o.schema===schema)
 return task==='foreign'&&table?{reference,fields:(await p.columns(db,table)).rows.map(r=>String(r[0]))}:undefined
 },[p,db,schema,reference,task]))
 const names=data?.names??[]
 function prepare(change:Operation,alias?:string){
 try{fail('');type('');show(plan(target,change,alias))}catch(e){fail(message(e))}
 }
 function submit(e:FormEvent<HTMLFormElement>){
 e.preventDefault()
 if(!data||review)return
 const form=new FormData(e.currentTarget),field=(k:string)=>String(form.get(k)??'')
 const name=field('name').trim(),column=field('column')
 try{
 switch(kind){
 case 'database':{
 const value=field('setting').trim(),alias=field('alias').trim()
 if(value===data.setting&&(alias||db)===app.alias(p,db))throw Error('No changes to save.')
 return prepare({kind:value===data.setting?'alias':'database',name:value},alias)
 }
 case 'create':case 'add':return prepare({kind,name,schema:field('schema').trim()||schema,columns:columns.map(c=>({...c,name:c.name.trim()}))})
 case 'column':case 'dropColumn':return prepare({kind,name,column})
 case 'rename':return prepare({kind,name})
 case 'duplicate':return prepare({kind,name,data:field('copy')==='data'})
 case 'foreign':return prepare({kind,name,column,reference,target:field('target')})
 case 'index':return prepare({kind,name,columns:ordered,unique:form.has('unique')})
 case 'import':if(parsed)prepare({kind,name,edits:csvEdits(parsed.rows,form.getAll('mapping').map(String),form.has('nulls'))})
 }
 }catch(e){fail(message(e))}
 }
 async function commit(){
 if(!review||busy||review.confirm&&typed!==review.confirm)return
 lock(true);fail('')
 try{await apply(target,review);app.close()}catch(e){fail(message(e));lock(false)}
 }
 const ready=data&&!(kind==='import'&&!parsed||kind==='foreign'&&reference!==referenced.data?.reference||kind==='dropColumn'&&names.length<2)
 return <Dialog title={review?'Review changes':titleFor(task,target)} busy={busy} kind="manage table-tools">
 <div className="scope">{[p.name,db,db&&task!=='dropDatabase'&&p.driver==='postgres'&&schema,item?.name].filter(Boolean).join(' / ')}</div>
 <div className="manageBody">
 <form id="table-form" onSubmit={submit} hidden={!!review}>
 {kind==='database'&&data&&<DatabaseFields target={target} value={data.setting}/>}
 {task==='rename'&&!mongo&&<label className="bar">Operation<select value={kind} onChange={e=>setKind(e.target.value as 'rename'|'add'|'column')}><option value="rename">Rename table</option><option value="add">Add column</option><option value="column">Rename column</option></select></label>}
 {creating&&p.driver==='postgres'&&<label className="bar">Schema<input name="schema" defaultValue={schema} required/></label>}
 {(kind==='dropColumn'||kind==='column')&&<label className="bar">Column<select name="column"><Options values={names}/></select></label>}
 {kind==='dropColumn'&&names.length===1&&<p>Keep at least one column.</p>}
 {['create','column','rename','duplicate'].includes(kind)&&<label className="bar">Name<input key={kind} required name="name" defaultValue={kind==='duplicate'?item!.name+'_copy':kind==='rename'?item?.name:''} placeholder={mongo?'Collection name':creating?'Table name':kind==='column'?'New column name':'New table name'}/></label>}
 {!mongo&&(creating||kind==='add')&&<Columns target={target} columns={columns} set={setColumns} multi={creating}/>}
 {kind==='duplicate'&&<><label className="bar">Copy<select name="copy"><option value="schema">Structure only</option><option value="data">Columns and rows</option></select></label><small>Structure copies omit foreign keys and triggers. Serial defaults can share a sequence. Data copies omit keys, indexes and constraints.</small></>}
 {kind==='import'&&data&&<CSV names={names} onData={setData}/>}
 {(kind==='index'||kind==='foreign')&&<>
 {data?.rows.map(([label,definition,type])=><section key={label}><div className="bar"><strong>{label}</strong>{type==='constraint'?<small>Managed by constraint</small>:<button type="button" className="button" onClick={()=>prepare({kind:kind==='index'?'dropIndex':'dropForeign',name:label})}>Drop</button>}</div><pre>{definition}</pre></section>)}
 {data&&!data.rows.length&&<small>No entries found.</small>}
 <h3>{kind==='index'?'Create index':'Add foreign key'}</h3><label className="bar">Name<input name="name" required placeholder={kind==='index'?'Index name':'Constraint name'}/></label>
 {kind==='index'?<><label><input type="checkbox" name="unique"/> Unique</label><small>{ordered.join(' → ')||'Select columns in index order.'}</small><div className="checks">{names.map(n=><label key={n} className="bar"><input type="checkbox" checked={ordered.includes(n)} onChange={e=>order(e.target.checked?[...ordered,n]:ordered.filter(x=>x!==n))}/>{n}</label>)}</div></>:<>
 <label className="bar">Local column<select name="column"><Options values={names}/></select></label>
 <label className="bar">Referenced table<select value={reference} onChange={e=>select(e.target.value)}><Options values={options.map(o=>o.name)}/></select></label>
 <label className="bar">Referenced column<select key={reference} name="target"><Options values={referenced.data?.fields??[]}/></select></label></>}
 </>}
 </form>
 {review&&!loadError&&<><ReviewPlan value={review}/>{review.confirm&&<label className="bar">Type {review.confirm} to confirm<input autoFocus placeholder="Type the exact name" value={typed} onChange={e=>type(e.target.value)}/></label>}</>}
 </div>
 <div className="danger">{error||loadError||referenced.error}</div>
 <div className="bar"><button type="button" className="button" disabled={busy} onClick={()=>{if(!review||dropping)app.close();else{fail('');show(undefined)}}}>{review?'Back':'Cancel'}</button>
 {review?<button className={'button '+(review.confirm?'destructive':'primary')} disabled={busy||!data||!!review.confirm&&review.confirm!==typed} onClick={commit}>{review.confirm?'Confirm drop':kind==='import'?'Import rows':review.change.kind==='alias'?'Save display name':'Apply changes'}</button>:<button className="button primary" form="table-form" disabled={!ready}>Review</button>}</div>
 </Dialog>
}
