import {useCallback,useEffect,useLayoutEffect,useRef,type ReactNode} from 'react'
import {observer} from 'mobx-react-lite'
import type {Entity} from '../../shared/api'
import {ask,get,message} from '../api'
import {Code} from '../editor/Editor'
import {Icon,Tool} from '../Icon'
import {fieldTypes} from '../schema'
import {app,type Tab} from '../workspace/model'
import {Combo} from './Combo'
import {Choice} from './ActionForm'
import {createTable,loadDesign,original,prepareChanges} from './changes'
import {Options,useLoad} from './Fields'
import {alterations,newField,removeField,sections,SELF,statements,type Design,type Foreign,type Row} from './design'
import {SaveTable} from './SaveTable'

interface Facts {owner:string;owners:string[];tablespaces:string[];functions:string[];types:string[];methods:string[];engines:string[];charsets:string[];collations:[string,string][]}
const none:Facts={owner:'',owners:[],tablespaces:[],functions:[],types:[],methods:[],engines:[],charsets:[],collations:[]}
const postgres=`SELECT json_build_object(
 'owner',current_user,
 'owners',(SELECT coalesce(json_agg(rolname ORDER BY rolname),'[]') FROM pg_roles WHERE rolname !~ '^pg_'),
 'tablespaces',(SELECT coalesce(json_agg(spcname ORDER BY spcname),'[]') FROM pg_tablespace WHERE spcname<>'pg_global'),
 'methods',(SELECT coalesce(json_agg(amname ORDER BY amname),'[]') FROM pg_am WHERE amtype='i'),
 'functions',(SELECT coalesce(json_agg(quote_ident(n.nspname)||'.'||quote_ident(p.proname)||'()' ORDER BY n.nspname,p.proname),'[]') FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prorettype='trigger'::regtype AND n.nspname NOT IN ('pg_catalog','information_schema')),
 'types',(SELECT coalesce(json_agg(format_type(t.oid,NULL) ORDER BY t.typname),'[]') FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE t.typtype IN ('e','d') AND n.nspname NOT IN ('pg_catalog','information_schema')))`
async function facts(t:Tab):Promise<Facts>{
 const query=async(sql:string)=>(await get('query',{connection:t.profile.id,database:t.database,query:sql})).rows.map(r=>r.map(String))
 if(t.profile.driver==='postgres')return {...none,...JSON.parse((await query(postgres))[0][0])}
 const [engines,collations]=await Promise.all([query("SELECT ENGINE FROM information_schema.ENGINES WHERE SUPPORT IN ('YES','DEFAULT') ORDER BY SUPPORT='DEFAULT' DESC, 1"),query('SELECT COLLATION_NAME, CHARACTER_SET_NAME FROM information_schema.COLLATIONS WHERE CHARACTER_SET_NAME IS NOT NULL ORDER BY 2, 1')])
 return {...none,engines:engines.map(r=>r[0]),collations:collations as [string,string][],charsets:[...new Set(collations.map(r=>r[1]))]}
}
type Cell<T>=[label:string,width:number,render:(row:T)=>ReactNode]
type TextKeys<T>={[K in keyof T]:T[K] extends string?K:never}[keyof T]
function text<T,K extends TextKeys<T>>(row:T,key:K,label:string,placeholder='',code=false,disabled=false){
 return <input disabled={disabled} className={code?'code':undefined} aria-label={label} placeholder={placeholder} autoComplete="off" spellCheck={false} value={row[key] as string} onChange={e=>{row[key]=e.target.value as T[K]}}/>
}
function pick<T,K extends TextKeys<T>>(row:T,key:K,label:string,options:[string,string][]){
 return <select aria-label={label} value={row[key] as string} onChange={e=>{row[key]=e.target.value as T[K]}}>{options.map(([value,name])=><option key={value} value={value}>{name}</option>)}</select>
}
const same=(...values:string[]):[string,string][]=>values.map(v=>[v,v[0]+v.slice(1).toLowerCase()])
const Rows=observer(function Rows<T extends object>({list,cells,noun,about,create,remove,move=false}:{list:T[];cells:Cell<T>[];noun:string;about:string;create:()=>T;remove?:(row:T)=>void;move?:boolean}){
 const body=useRef<HTMLTableSectionElement>(null)
 function add(){
 list.push(create())
 requestAnimationFrame(()=>body.current?.lastElementChild?.querySelector<HTMLElement>('input,select')?.focus())
 }
 return <><p className="design-about">{about}</p>
 {!!list.length&&<table style={{minWidth:cells.reduce((n,c)=>n+c[1],move?96:40)}}><thead><tr>{cells.map(([label,width])=><th key={label} style={{width}}>{label}</th>)}<th style={{width:move?96:40}}><span className="sr-only">Actions</span></th></tr></thead>
 <tbody ref={body}>{list.map((row,i)=>{const raw=(row as Row).raw;return <tr key={i}>{raw?<><td>{cells[0][2](row)}</td><td colSpan={cells.length-1}><code className="raw" title="The form can’t show everything in this one, so you can only rename or remove it.">{raw}</code></td></>:cells.map(([label,,render])=><td key={label}>{render(row)}</td>)}
 <td><div className="row-tools">{move&&<><Tool name="up" title={'Move '+noun+' '+(i+1)+' up'} disabled={!i} onClick={()=>{list.splice(i-1,0,...list.splice(i,1))}}/><Tool name="down" title={'Move '+noun+' '+(i+1)+' down'} disabled={i===list.length-1} onClick={()=>{list.splice(i+1,0,...list.splice(i,1))}}/></>}
 <Tool name="x" title={'Remove '+noun+' '+(i+1)} onClick={()=>{if(remove)remove(row);else list.splice(i,1)}}/></div></td></tr>})}</tbody></table>}
 <button type="button" className="button" id="add-row" onClick={add}><Icon name="plus"/>Add {noun}</button></>
}) as <T extends object>(props:{list:T[];cells:Cell<T>[];noun:string;about:string;create:()=>T;remove?:(row:T)=>void;move?:boolean})=>ReactNode
const Chips=observer(function Chips({value,options,label}:{value:string[];options:[string,string][];label:string}){
 const box=useRef<HTMLDivElement>(null)
 const name=(id:string)=>options.find(o=>o[0]===id)?.[1]||'(unnamed)'
 return <div className="chips" ref={box}>{value.map((id,i)=><button type="button" key={id} title={'Remove '+name(id)} onClick={()=>value.splice(i,1)}>{name(id)}<Icon name="x"/></button>)}
 {/* WebKit ignores picking the same position twice, even after a reset, so every pick gets a new select. */}
 <select key={value.join()} aria-label={'Add '+label} value="" onChange={e=>{
 if(!e.target.value)return
 value.push(e.target.value)
 requestAnimationFrame(()=>box.current?.querySelector('select')?.focus())
 }}><option value="">{value.length?'+':'Choose…'}</option>{options.filter(([id,n])=>n&&!value.includes(id)).map(([id,n])=><option key={id} value={id}>{n}</option>)}</select></div>
})
const Target=observer(function Target({t,row,own}:{t:Tab;row:Foreign;own:[string,string][]}){
 const {profile:p,database:db}=t,{table}=row
 const {data,error}=useLoad(useCallback(async()=>{
 if(!table||table===SELF)return {table,names:[]}
 const [schema,name]=JSON.parse(table) as [string,string]
 const rows=(await p.columns(db,{schema,name} as Entity)).rows
 return {table,names:rows.map(r=>String(r[0]))}
 },[p,db,table]))
 if(error)return <small className="danger">{error}</small>
 return <Chips label="referenced field" value={row.target} options={table===SELF?own:data?.table===table?data.names.map(n=>[n,n]):[]}/>
})
async function save(t:Tab){
 const changes=await prepareChanges(t)
 if(changes)app.modal=<SaveTable t={t} changes={changes}/>
}
async function reload(t:Tab){
 if(!t.unsaved||await ask('Discard your changes to '+t.object!.name+'?'))await loadDesign(t)
}
export const TableDesigner=observer(function TableDesigner({t}:{t:Tab}){
 useEffect(()=>{if(!t.design)void loadDesign(t)},[t])
 if(t.design)return <Designer t={t} d={t.design}/>
 return <div className="designer"><p className="tree-note">{t.error||'Reading the table…'}{t.error&&<button onClick={()=>void loadDesign(t)}>Try again</button>}</p></div>
})
const Designer=observer(function Designer({t,d}:{t:Tab;d:Design}){
 const edit=d.was,{profile:p,database:db}=t,mysql=p.driver==='mysql',driver=mysql?'mysql':'postgres'
 const {data:known=none,error:factsError}=useLoad(useCallback(()=>facts(t),[t]))
 const name=useRef<HTMLInputElement>(null)
 useLayoutEffect(()=>{if(!d.name&&!d.was)name.current!.focus()},[d])
 const own=d.fields.map((f):[string,string]=>[f.id,f.name])
 const chips=(row:{columns:string[]})=><Chips label="field" value={row.columns} options={own}/>
 const tables=(p.objects.get(db)??[]).filter(o=>o.kind.toLowerCase()==='base table')
 const schemas=[...new Set([d.schema,...p.schemas.get(db)??[]])]
 const count=(key:string)=>{const list=d[key as keyof Design];return Array.isArray(list)?list.length:key==='comment'&&d.comment.trim()?1:key==='options'?Object.values(d.options).filter(Boolean).length:0}
 function preview(){try{return {sql:(edit?alterations(driver,db,original(t),d).steps.map(x=>x.sql):statements(driver,db,d)).join('\n\n'),problem:''}}catch(e){return {sql:'',problem:message(e)}}}
 const option=(key:keyof Design['options'],label:string,values:string[],initial?:string,hint?:string)=><Choice key={key==='collation'?key+d.options.charset:key} name={key} label={label} values={values} initial={edit?edit.options[key]??initial:initial} none={edit?'Unchanged':'Default'} hint={hint} disabled={false} value={d.options[key]} onChange={v=>{d.options[key]=v;if(key==='charset')d.options.collation=undefined}}/>
 const number=(key:'fill'|'start',label:string,placeholder:string,hint:string)=><label>{label}<input name={key} inputMode="numeric" placeholder={edit?.options[key]??placeholder} value={d.options[key]??''} onChange={e=>{d.options[key]=e.target.value||undefined}}/><small>{hint}</small></label>
 const actions:[string,string][]=[['','No action'],...same('CASCADE','RESTRICT'),['SET NULL','Set null'],...(mysql?[]:[['SET DEFAULT','Set default']] as [string,string][])]
 function body(){
 switch(t.section){
 case 'fields':return <Rows list={d.fields} noun="field" move={!edit||mysql} about="Type a default the way SQL expects it, so text needs quotes: 'draft'." create={()=>newField({type:mysql?'varchar(255)':'text'})} remove={f=>removeField(d,f)} cells={[
 ['Name',150,f=>text(f,'name','Field name','name')],
 ['Type',150,f=>f.locked?<input className="code" aria-label="Type" disabled title={f.locked} value={f.locked}/>:<Combo label="Type" placeholder="Type" value={f.type} onChange={v=>{f.type=v}} options={[...known.types,...fieldTypes[driver]]}/>],
 ['Key',44,f=><input type="checkbox" aria-label="Primary key" checked={f.key} disabled={!!f.locked} onChange={e=>{f.key=e.target.checked}}/>],
 ['Not null',62,f=><input type="checkbox" aria-label="Not null" checked={f.key||f.required} disabled={f.key||!!f.locked} onChange={e=>{f.required=e.target.checked}}/>],
 ['Auto',46,f=><input type="checkbox" aria-label="Auto increment" title="Counts up by itself" checked={f.auto} disabled={!!f.locked} onChange={e=>{f.auto=e.target.checked}}/>],
 ['Default',130,f=>text(f,'value','Default',f.auto?'automatic':'none',true,!!f.locked)],
 ['Comment',140,f=>text(f,'comment','Comment','',false,mysql&&!!f.locked)]]}/>
 case 'indexes':return <Rows list={d.indexes} noun="index" about="Indexes speed up searching and sorting. Leave the name blank and the server picks one." create={()=>({name:'',kind:'',columns:[],method:'',where:''})} cells={[
 ['Name',150,x=>text(x,'name','Index name','automatic')],['Fields',220,chips],
 ['Kind',110,x=>pick(x,'kind','Kind',[['','Normal'],...same('UNIQUE',...(mysql?['FULLTEXT','SPATIAL']:[]))])],
 ['Method',110,x=>pick(x,'method','Method',[['','Default'],...(mysql?['BTREE','HASH']:known.methods).map((m):[string,string]=>[m,m])])],
 ...(mysql?[]:[['Only rows where',180,x=>text(x,'where','Only rows where','all rows',true)] as Cell<Design['indexes'][number]>])]}/>
 case 'foreign':return <Rows list={d.foreign} noun="foreign key" about="A foreign key makes sure a value exists in another table." create={()=>({name:'',columns:[],table:'',target:[],onDelete:'',onUpdate:''})} cells={[
 ['Name',130,f=>text(f,'name','Foreign key name','automatic')],['Fields',150,chips],
 ['Points to',160,f=><select aria-label="Referenced table" value={f.table} onChange={e=>{f.table=e.target.value;f.target=[]}}><option value="">Choose…</option><option value={SELF}>This table</option>{tables.map(o=><option key={o.schema+'.'+o.name} value={JSON.stringify([o.schema,o.name])}>{mysql?o.name:o.schema+'.'+o.name}</option>)}</select>],
 ['Referenced fields',150,f=><Target t={t} row={f} own={own}/>],
 ['On delete',110,f=>pick(f,'onDelete','On delete',actions)],['On update',110,f=>pick(f,'onUpdate','On update',actions)]]}/>
 case 'uniques':return <Rows list={d.uniques} noun="unique" about="No two rows can share the same values in these fields." create={()=>({name:'',columns:[]})} cells={[['Name',200,u=>text(u,'name','Unique name','automatic')],['Fields',420,chips]]}/>
 case 'checks':return <Rows list={d.checks} noun="check" about="Every row must meet these conditions." create={()=>({name:'',expression:''})} cells={[['Name',200,c=>text(c,'name','Check name','automatic')],['Condition',420,c=>text(c,'expression','Condition','price > 0',true)]]}/>
 case 'excludes':return <Rows list={d.excludes} noun="exclude" about="Stops rows from conflicting with each other, such as two bookings of one room at the same time. Comparing plain values with gist needs the btree_gist extension." create={()=>({name:'',method:'gist',elements:'',where:''})} cells={[
 ['Name',150,x=>text(x,'name','Exclude name','automatic')],['Method',100,x=>pick(x,'method','Method',[...new Set(['gist',...known.methods])].map(m=>[m,m]))],
 ['Compare',270,x=>text(x,'elements','Compare','room WITH =, during WITH &&',true)],['Only rows where',170,x=>text(x,'where','Only rows where','all rows',true)]]}/>
 case 'rules':return <Rows list={d.rules} noun="rule" about="Rules rewrite a statement before it runs. For most needs, a trigger is easier to follow." create={()=>({name:'',event:'INSERT',where:'',mode:'ALSO',action:''})} cells={[
 ['Name',140,r=>text(r,'name','Rule name','name')],['On',100,r=>pick(r,'event','Event',same('INSERT','UPDATE','DELETE'))],
 ['Only where',150,r=>text(r,'where','Only where','always',true)],['Do',100,r=>pick(r,'mode','Mode',same('ALSO','INSTEAD'))],['Statement',230,r=>text(r,'action','Statement','NOTHING',true)]]}/>
 case 'triggers':return <><Rows list={d.triggers} noun="trigger" about={mysql?'Triggers run a statement whenever rows change. Wrap several statements in BEGIN … END.':'Triggers call a function whenever rows change. '+(known.functions.length?'':'There are no trigger functions in this database yet, so create one in a query tab first.')} create={()=>({name:'',timing:'BEFORE',events:['INSERT'],level:'ROW',when:'',action:''})} cells={[
 ['Name',140,x=>text(x,'name','Trigger name','name')],['When',92,x=>pick(x,'timing','Timing',same('BEFORE','AFTER'))],
 ['Event',mysql?100:230,x=>mysql?<select aria-label="Event" value={x.events[0]} onChange={e=>{x.events=[e.target.value]}}>{same('INSERT','UPDATE','DELETE').map(([v,n])=><option key={v} value={v}>{n}</option>)}</select>
 :<div className="events">{same('INSERT','UPDATE','DELETE','TRUNCATE').map(([v,n])=><label key={v}><input type="checkbox" checked={x.events.includes(v)} onChange={e=>{x.events=e.target.checked?[...x.events,v]:x.events.filter(y=>y!==v)}}/>{n}</label>)}</div>],
 ...(mysql?[['Statement',340,x=><textarea aria-label="Statement" rows={3} spellCheck={false} placeholder="SET NEW.created_at = NOW()" value={x.action} onChange={e=>{x.action=e.target.value}}/>]] as Cell<Design['triggers'][number]>[]
 :[['For each',104,x=>pick(x,'level','For each',same('ROW','STATEMENT'))],['Condition',140,x=>text(x,'when','Condition','always',true)],['Function',190,x=><Combo label="Function" placeholder="schema.function()" value={x.action} onChange={v=>{x.action=v}} options={known.functions}/>]] as Cell<Design['triggers'][number]>[])]}/></>
 case 'options':return <div className="design-form">{mysql?<>
 {option('engine','Engine',known.engines,known.engines[0],'Brrr can only edit rows and import files on InnoDB.')}{number('start','Start counting from','1','The first automatic number.')}
 {option('charset','Character set',known.charsets,undefined,edit?'For new fields. Existing ones keep theirs.':'The default comes from the database.')}{option('collation','Collation',known.collations.filter(c=>!d.options.charset||c[1]===d.options.charset).map(c=>c[0]),undefined,'How text is sorted and compared.')}
 {option('format','Row format',['DYNAMIC','COMPACT','COMPRESSED','REDUNDANT'])}</>:<>
 {option('owner','Owner',known.owners,known.owner)}{option('tablespace','Tablespace',known.tablespaces,undefined,'Where the data is stored on disk.')}
 {option('storage','Storage',edit?['LOGGED','UNLOGGED'].filter(x=>x!==edit.options.storage):['UNLOGGED'],'LOGGED','Unlogged tables are faster, but lose their rows after a crash.')}{number('fill','Fill factor','100','Percent. Lower leaves room for updates.')}</>}</div>
 case 'comment':return <div className="design-form wide"><label>Comment<textarea name="comment" rows={5} placeholder="What is this table for?" value={d.comment} onChange={e=>{d.comment=e.target.value}}/><small>Saved in the database, so everyone who uses it can read it.</small></label></div>
 case 'sql':{
 const {sql,problem}=preview()
 return problem?<p className="design-about">{problem} Then the SQL shows up here.</p>:!sql?<p className="design-about">You haven’t changed anything yet.</p>:<><div className="bar"><p className="design-about">This is what {edit?'Save changes':'Create table'} will run.</p><button type="button" className="button" onClick={()=>void navigator.clipboard.writeText(sql).then(()=>app.toast('SQL copied'))}>Copy</button><button type="button" className="button" id="sql-tab" onClick={()=>app.add(p,db,undefined,sql,(d.name.trim()||'New table')+'.sql')}>Open in a query tab</button></div><Code driver={driver} text={sql}/></>
 }
 }
 }
 return <div className="designer" onInput={()=>{if(!d.created)t.error=''}}>
 <div className="design-head"><div className="crumbs"><Icon name="database"/><strong id="database-name">{app.alias(p,db)}</strong></div>
 {!mysql&&<select name="schema" aria-label="Schema" title="Schema" disabled={d.created} value={d.schema} onChange={e=>{d.schema=e.target.value}}><Options values={schemas}/></select>}
 <input ref={name} name="name" aria-label="Table name" placeholder="Table name" autoComplete="off" spellCheck={false} disabled={d.created} value={d.name} onChange={e=>{d.name=e.target.value;if(!edit)t.label=e.target.value.trim()||'New table'}}/>
 {edit&&<Tool name="refresh" id="reload-table" title="Reload from the server" disabled={t.loading||!p.connected} onClick={()=>void reload(t)}/>}
 {edit?<button className="button primary" id="save-table" disabled={t.loading||!p.connected||!t.unsaved} onClick={()=>void save(t)}>{t.loading?'Working…':'Save changes'}</button>
 :<button className="button primary" id="create-table" disabled={t.loading||!p.connected} onClick={()=>void createTable(t)}>{t.loading?'Creating…':d.created?'Finish':'Create table'}</button>}</div>
 <div className="design-sections" role="tablist">{sections[driver].map(([key,label])=><button key={key} role="tab" data-section={key} aria-selected={t.section===key} onClick={()=>{t.section=key}}>{label}{count(key)>0&&<small>{count(key)}</small>}</button>)}</div>
 {t.error&&<div id="design-error" role="alert"><strong>{edit?'We couldn’t save everything yet.':d.created?'The table is ready, but a trigger failed. Fix or remove it, then finish.':'We couldn’t create the table yet.'}</strong><span>{t.error}</span></div>}
 {factsError&&<small className="design-about">We couldn’t load every option from the server. You can still type them.</small>}
 <fieldset className="design-body" key={t.section} disabled={t.loading||d.created&&t.section!=='triggers'&&t.section!=='sql'}>{body()}</fieldset></div>
})
