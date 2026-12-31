import {useState,useEffect,useLayoutEffect,useRef,type PointerEvent as Press,type ReactNode} from 'react'
import {observable} from 'mobx'
import {observer} from 'mobx-react-lite'
import type {Entity,SavedQuery} from '../../shared/api'
import {app,isView,type Connection} from '../workspace/model'
import {message,mod} from '../api'
import {Icon,Tool,type Glyph} from '../Icon'
import {connect,editConnection} from './ConnectionForm'
import {isLocal} from '../engines'
import {systemDatabases} from '../schema'
import {CreateDatabase} from '../tables/CreateDatabase'
import {CreateSchema} from '../tables/CreateSchema'
import type {Target} from '../tables/operations'
import {TableDialog,noun,titles,type Task} from '../tables/TableDialog'
import {openTransfer} from '../transfer/Transfer'
import {refreshView} from '../views/changes'
import {Preferences} from '../workspace/Preferences'
import {GettingStarted} from '../workspace/GettingStarted'

export type Action=[string,()=>unknown,Glyph?]
export function createDatabase(p:Connection){app.modal=<CreateDatabase p={p}/>}
export function profileActions(p:Connection):Action[]{
 const actions:Action[]=[['Edit connection',()=>editConnection(p),'database'],p.connected?['Disconnect',()=>app.disconnect(p),'unplug']:['Connect',()=>connect(p),'plug']]
 if(p.connected&&!isLocal(p.driver))actions.unshift(['Create database',()=>createDatabase(p),'plus'])
 if(p.connected&&!isLocal(p.driver))actions.push(['Users',()=>app.users(p),'user'])
 actions.push(['Transfer data',()=>openTransfer(p),'transfer'])
 for(const name of app.folders)if(name!==p.folder)actions.push(['Move to '+name,()=>app.arrange({[p.id]:name}),'folder'])
 if(p.folder)actions.push(['Move out of '+p.folder,()=>app.arrange({[p.id]:null}),'folder'])
 actions.push(['Remove connection',()=>app.forget(p),'x'])
 return actions
}
export function tableActions(p:Connection,db:string,item?:Entity):Action[]{
 const transfer:Action=['Transfer data',()=>openTransfer(p,db,app.place?.profile===p&&app.place.database===db?app.place.schema:undefined,item),'transfer']
 if(p.driver==='csv')return [transfer]
 const target={p,db,item,schema:item?.schema||(p.driver==='sqlite'?'main':app.place?.profile===p&&app.place.database===db&&app.place.schema)||'public'},mongo=p.driver==='mongo'
 const open=(task:Task,glyph:Glyph='table',scope:Target=target):Action=>[mongo?titles[task].replace('table','collection'):titles[task],()=>{app.modal=<TableDialog task={task} target={scope}/>},glyph]
 const create:Action=mongo?open('create','plus',{...target,item:undefined}):['Create table',()=>app.design(p,db,target.schema),'plus']
 const createView:Action=['Create view',()=>app.designView(p,db,target.schema),'plus']
 if(p.driver==='sqlite'&&!isView(item))return item?[transfer]:[createView,transfer]
 if(item){
 const kind=item.kind.toLowerCase()
 const system=systemDatabases[p.driver].includes(db)||mongo&&item.name.startsWith('system.')
 const drop:Action[]=system?[]:[['Drop '+noun(target),open('drop')[1],'x']]
 // What the server shows about itself isn't a view anyone can change.
 if(kind==='system view')return []
 if(isView(item)){
 const refresh:Action[]=kind==='materialized view'?[['Refresh data',()=>refreshView(p,db,item,false),'refresh'],['Refresh data without locking',()=>refreshView(p,db,item,true),'refresh']]:[]
 // MongoDB and SQLite have no command to rename a view.
 const rename:Action[]=system||mongo||p.driver==='sqlite'?[]:[['Rename '+noun(target),open('rename')[1],'columns']]
 return [['Edit view',()=>app.edit(p,db,item),'columns'],...refresh,...rename,createView,transfer,...drop]
 }
 if(mongo)return [open('rename'),create,transfer,...drop]
 return kind==='base table'?[['Edit table',()=>app.edit(p,db,item),'columns'],create,open('duplicate'),open('import'),transfer,...(system?[]:[open('truncate')]),...drop]:[create]
 }
 const actions=[create,createView]
 if(p.driver==='postgres')actions.push(['Create materialized view',()=>app.designView(p,db,target.schema,true),'plus'],['Create schema',()=>{app.modal=<CreateSchema target={target}/>},'folder'])
 actions.push(transfer,open('database','database'))
 if(p.driver==='postgres')actions.push(open('renameDatabase','database'))
 actions.push(['Close database',()=>app.disconnect(p,db),'x'])
 if(!systemDatabases[p.driver].includes(db))actions.push(open('dropDatabase','x'))
 return actions
}
export async function invoke(fn:Action[1]){
 try{await fn()}catch(e){app.toast(message(e))}
}
export function Menu({point,label,actions,close}:{point:[number,number];label:string;actions:Action[];close:()=>void}){
 const menu=useRef<HTMLDivElement>(null),dismiss=useRef(close)
 useLayoutEffect(()=>{dismiss.current=close})
 useLayoutEffect(()=>{
 const el=menu.current!
 el.showPopover()
 el.style.left=Math.max(6,Math.min(point[0]+2,innerWidth-el.offsetWidth-6))+'px'
 el.style.top=Math.max(6,Math.min(point[1]+2,innerHeight-el.offsetHeight-6))+'px'
 el.querySelector('button')?.focus()
 const close=()=>dismiss.current()
 const onDown=(e:PointerEvent)=>{if(!el.contains(e.target as Node))close()}
 const onKey=(e:KeyboardEvent)=>{if(e.key==='Escape')close()}
 addEventListener('pointerdown',onDown,true)
 addEventListener('keydown',onKey,true)
 addEventListener('blur',close)
 return ()=>{
 removeEventListener('pointerdown',onDown,true)
 removeEventListener('keydown',onKey,true)
 removeEventListener('blur',close)
 if(el.matches(':popover-open'))el.hidePopover()
 }
 },[point])
 return <div className="object-menu" ref={menu} popover="manual" onKeyDown={e=>{
 if(!['ArrowUp','ArrowDown'].includes(e.key))return
 e.preventDefault()
 const buttons=Array.from(e.currentTarget.querySelectorAll('button'))
 buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement)+buttons.length+(e.key==='ArrowUp'?-1:1))%buttons.length].focus()
 }}><small>{label}</small>{actions.map(([name,fn])=><button key={name} data-danger={/^(Drop|Remove|Empty|Delete) /.test(name)?'true':undefined} onClick={()=>{menu.current?.hidePopover();close();void invoke(fn)}}>{name}</button>)}</div>
}
export function MenuRow({children,label,actions,style='tree-profile',group,onPointerDown}:{children:ReactNode;label:string;actions:Action[];style?:string;group?:string;onPointerDown?:(e:Press)=>void}){
 const ref=useRef<HTMLDivElement>(null)
 const [point,set]=useState<[number,number]>()
 return <div className={style} ref={ref} data-group={group} onPointerDown={onPointerDown} onContextMenu={e=>{if(actions.length){e.preventDefault();e.stopPropagation();set([e.clientX,e.clientY])}}}>{children}
 {!!actions.length&&<Tool title={'Actions for '+label} name="dots" onClick={()=>{const rect=ref.current!.getBoundingClientRect();set([rect.right-24,rect.bottom])}}/>}
 {point&&<Menu point={point} label={label} actions={actions} close={()=>set(undefined)}/>}</div>
}
function Collapse({open,children}:{open:boolean;children:ReactNode}){
 return <div className="tree-collapse" data-open={open?'true':'false'}><div className="tree-collapse-inner"><div className="tree-children">{children}</div></div></div>
}
function Row({label,onClick,glyph='database',iconClass,open,selected,meta,live}:{label:string;onClick:()=>void;glyph?:Glyph;iconClass?:string;open?:boolean;selected?:boolean;meta?:string;live?:boolean}){
 return <button className={'tree-row'+(selected?' current':'')} title={label} onClick={onClick}>{open!==undefined&&<span className={'tree-caret'+(open?' open':'')}><Icon name="chevron"/></span>}<Icon name={glyph} className={iconClass}/><span className="tree-name">{label}</span>{live&&<><i className="online-dot" aria-hidden="true"/><span className="sr-only">connected</span></>}{meta&&<span className="tree-meta">{meta}</span>}</button>
}
const Queries=observer(function Queries({p,db}:{p:Connection;db:string}){
 const [open,set]=useState(false),[renaming,rename]=useState('')
 const all=p.queries.filter(q=>q.database===db),shown=all.filter(q=>q.name.toLowerCase().includes(app.filter.toLowerCase()))
 if(app.filter&&!shown.length)return null
 const actions=(q:SavedQuery):Action[]=>[['Open',()=>app.openQuery(p,q)],['Rename',()=>rename(q.name)],['Delete query',()=>app.removeQuery(p,q)]]
 return <div><Row label="Queries" glyph="folder" open={open||!!app.filter} onClick={()=>set(!open)}/>
 <Collapse open={open||!!app.filter}>{!all.length&&<div className="tree-note">Press {mod} S in a query to keep it here.</div>}
 {shown.map(q=>renaming===q.name?<NameField key={q.name} label="Query name" glyph="code" initial={q.name} save={to=>app.renameQuery(p,q,to)} close={()=>rename('')}/>
 :<MenuRow key={q.name} group="queries" label={q.name} actions={actions(q)}><Row label={q.name} glyph="code" selected={!!app.active&&app.tabsOf(p,q).includes(app.active)} onClick={()=>invoke(()=>app.openQuery(p,q))}/></MenuRow>)}</Collapse></div>
})
const Database=observer(function Database({p,db}:{p:Connection;db:string}){
 const active=app.active,place=app.place,selected=place?.profile===p&&place.database===db
 const browsing=active?.profile===p&&active.database===db&&!!active.object
 const [opened,set]=useState<string[]>([])
 const [open,setOpen]=useState(selected)
 const expanded=open||(selected&&!p.objects.has(db))
 const loaded=p.objects.has(db)
 // Closing the database drops its objects, so fold the row instead of showing it as loading.
 useEffect(()=>loaded?()=>{setOpen(false);set([])}:undefined,[loaded])
 const failure=p.failed.get(db)
 const items=p.objects.get(db),pg=p.driver==='postgres',main=p.driver==='mongo'?'Collections':'Tables'
 const shown=(items??[]).filter(o=>(o.schema+'.'+o.name).toLowerCase().includes(app.filter.toLowerCase()))
 const plain=shown.filter(o=>!isView(o)),views=shown.filter(isView)
 const schemas=[...new Set([...(pg&&items&&!app.filter?p.schemas.get(db)??[]:[]),...shown.map(o=>o.schema)])]
 // Groups start folded, but filtering reveals every match.
 const unfolded=(key:string)=>!!app.filter||opened.includes(key)
 const toggle=(key:string)=>set(opened.includes(key)?opened.filter(x=>x!==key):[...opened,key])
 const rows=(objects:Entity[],group:string)=>objects.map(o=><MenuRow key={o.name} group={group} label={o.name} actions={tableActions(p,db,o)}><Row label={o.name} glyph={isView(o)?'columns':'table'} selected={selected&&browsing&&active.object?.name===o.name&&active.object?.schema===o.schema} onClick={()=>app.open(p,db,o)}/></MenuRow>)
 /** One kind of object. An empty one offers to create the first, unless a filter hides what is there. */
 function folder(name:string,objects:Entity[],create:Action|undefined,key=name){
 if(!objects.length&&app.filter)return null
 return <div key={key}><MenuRow label={name} actions={create?[create]:[]}><Row label={name} open={unfolded(key)} glyph="folder" onClick={()=>toggle(key)}/></MenuRow>
 <Collapse open={unfolded(key)}>{!objects.length&&<div className="tree-note">Nothing here yet.{create&&<button onClick={()=>invoke(create[1])}>{create[0]}</button>}</div>}{rows(objects,name)}</Collapse></div>
 }
 const viewFolder=(schema:string)=>folder('Views',views.filter(o=>!pg||o.schema===schema&&o.kind.toLowerCase()==='view'),['Create view',()=>app.designView(p,db,schema)],schema+'/views')
 function schemaFolder(name:string){
 const tables=plain.filter(o=>o.schema===name),materialized=views.filter(o=>o.schema===name&&o.kind.toLowerCase()==='materialized view')
 return <div key={name}><MenuRow label={name} actions={[['Create table',()=>app.design(p,db,name)],['Create view',()=>app.designView(p,db,name)],['Create materialized view',()=>app.designView(p,db,name,true)],['Transfer data',()=>openTransfer(p,db,name)],[titles.renameSchema,()=>{app.modal=<TableDialog task="renameSchema" target={{p,db,schema:name}}/>}],[titles.dropSchema,()=>{app.modal=<TableDialog task="dropSchema" target={{p,db,schema:name}}/>}]]}><Row label={name} open={unfolded(name)} glyph="folder" selected={selected&&!browsing&&place.schema===name} onClick={()=>{
 if(!opened.includes(name))app.browse(p,db,name)
 toggle(name)
 }}/></MenuRow>
 <Collapse open={unfolded(name)}>{!tables.length&&!app.filter&&<div className="tree-note">No tables yet.<button onClick={()=>app.design(p,db,name)}>Create table</button></div>}{rows(tables,name)}
 {viewFolder(name)}{!!materialized.length&&folder('Materialized views',materialized,['Create materialized view',()=>app.designView(p,db,name,true)],name+'/materialized')}</Collapse></div>
 }
 const title=app.alias(p,db)
 return <><MenuRow label={title} actions={[['New query',()=>app.add(p,db)],...tableActions(p,db)]}><Row label={title} open={expanded} selected={selected&&!browsing&&!(pg&&place.schema)&&active?.designer!=='users'} onClick={()=>{setOpen(!expanded);if(!expanded)void app.database(p,db)}}/></MenuRow>
 <Collapse open={expanded}>
 {!items?<div className="tree-note">{failure===undefined?'Loading objects…':<><span title={failure}>Couldn’t load this database.</span><button onClick={()=>invoke(()=>p.load(db))}>Try again</button></>}</div>
 :app.filter&&!shown.length?<div className="tree-note">No matching objects</div>
 :pg?schemas.map(schemaFolder):<>{folder(main,plain,isLocal(p.driver)?undefined:tableActions(p,db)[0])}{p.driver!=='csv'&&viewFolder(p.driver==='sqlite'?'main':'')}</>}
 {items&&<Queries p={p} db={db}/>}
 </Collapse></>
})
function Refresh(){
 const [spinning,set]=useState(false)
 const busy=useRef(false)
 async function run(){
 if(busy.current)return
 busy.current=true;set(true)
 await app.refresh()
 busy.current=false
 }
 // Stop only at the end of a turn, so a fast refresh still shows one full spin.
 return <span className={spinning?'spinning':undefined} onAnimationIteration={()=>{if(!busy.current)set(false)}}><Tool name="refresh" id="refresh" title="Refresh explorer" onClick={()=>void run()}/></span>
}
const drag=observable<{p?:Connection;over?:string;x:number;y:number}>({x:0,y:0},{p:observable.ref})
// Pointer events instead of HTML drag and drop, which Tauri’s own file-drop handling blocks on Windows.
function grab(e:Press,p:Connection){
 if(e.button||(e.target as Element).closest('.icon-button,.object-menu'))return
 const {clientX,clientY}=e
 const move=(e:PointerEvent)=>{
 if(!drag.p&&Math.hypot(e.clientX-clientX,e.clientY-clientY)<5)return
 const over=document.elementFromPoint(e.clientX,e.clientY)?.closest<HTMLElement>('[data-folder]')?.dataset.folder
 Object.assign(drag,{p,x:e.clientX,y:e.clientY,over:over===(p.folder??'')?undefined:over})
 }
 const stop=()=>{
 drag.p=drag.over=undefined
 removeEventListener('pointermove',move)
 removeEventListener('pointerup',drop)
 removeEventListener('pointercancel',stop)
 removeEventListener('keydown',key,true)
 }
 // Releasing over the same row also clicks it, which would connect.
 const swallowClick=()=>{
 const swallow=(e:MouseEvent)=>{e.preventDefault();e.stopPropagation()}
 addEventListener('click',swallow,true)
 setTimeout(()=>removeEventListener('click',swallow,true))
 }
 const drop=()=>{
 const {p:moved,over}=drag
 stop()
 if(!moved)return
 swallowClick()
 if(over!==undefined)void invoke(()=>app.arrange({[p.id]:over||null}))
 }
 const key=(e:KeyboardEvent)=>{
 if(e.key!=='Escape')return
 if(drag.p)addEventListener('pointerup',swallowClick,{once:true})
 stop()
 }
 addEventListener('pointermove',move)
 addEventListener('pointerup',drop)
 addEventListener('pointercancel',stop)
 addEventListener('keydown',key,true)
}
const Ghost=observer(function Ghost(){
 return drag.p?<div className="drag-ghost" style={{left:drag.x+12,top:drag.y+8}}><Icon name={drag.p.driver} className={'driver-icon '+drag.p.driver}/>{drag.p.name}</div>:null
})
function NameField({label,glyph='folder',initial='',taken=()=>false,save,close}:{label:string;glyph?:Glyph;initial?:string;taken?:(name:string)=>boolean;save:(name:string)=>unknown;close:()=>void}){
 const done=useRef(false)
 function finish(value:string,leaving:boolean){
 if(done.current)return
 const name=value.trim(),clash=name!==initial&&taken(name)
 if(clash)app.toast('There’s already a folder called '+name+'.')
 if(clash&&!leaving)return
 done.current=true;close()
 if(name&&name!==initial&&!clash)void invoke(()=>save(name))
 }
 return <div className="tree-row folder-name"><Icon name={glyph}/><input autoFocus aria-label={label} placeholder={label} autoComplete="off" spellCheck={false} defaultValue={initial} onFocus={e=>e.currentTarget.select()} onBlur={e=>finish(e.currentTarget.value,true)} onKeyDown={e=>{
 if(e.key==='Enter'&&!e.nativeEvent.isComposing)finish(e.currentTarget.value,false)
 if(e.key==='Escape'){done.current=true;close()}
 }}/></div>
}
const Profile=observer(function Profile({p}:{p:Connection}){
 return <div>
 <MenuRow style={'tree-profile '+p.safety.environment+' driver-'+p.driver+(app.place?.profile===p?' current':'')} label={p.name} actions={profileActions(p)} onPointerDown={e=>grab(e,p)}>
 <Row label={p.name} glyph={p.driver} iconClass={'driver-icon '+p.driver} open={p.opened} live={p.connected} meta={app.connecting===p.id?'…':p.safety.environment||undefined} onClick={()=>{if(!p.connected)void connect(p);else p.opened=!p.opened}}/>
 {p.connected&&<Tool name="unplug" title={'Disconnect '+p.name} onClick={()=>app.disconnect(p)}/>}
 </MenuRow>
 <Collapse open={p.opened}>
 {!p.databases.length&&<div className="tree-note">{p.connected?'No databases found':'Not connected'}</div>}
 {p.databases.map(db=><Database key={db} p={p} db={db}/>)}
 {p.connected&&!isLocal(p.driver)&&!app.filter&&<Row label="Users" glyph="user" selected={app.active?.designer==='users'&&app.active.profile===p} onClick={()=>app.users(p)}/>}
 </Collapse>
 </div>
})
const Folder=observer(function Folder({name,profiles}:{name:string;profiles:Connection[]}){
 const key=JSON.stringify(['folderClosed',name])
 const [open,set]=useState(()=>!localStorage.getItem(key)),[renaming,rename]=useState(false)
 // Filtering reveals every match, as it does for schemas.
 const shown=open||!!app.filter
 function toggle(){
 if(open)localStorage.setItem(key,'1');else localStorage.removeItem(key)
 set(!open)
 }
 return <div className="tree-folder" data-folder={name} data-drop={drag.over===name}>
 {renaming?<NameField label="Folder name" taken={x=>app.folders.includes(x)} initial={name} save={next=>app.renameFolder(name,next)} close={()=>rename(false)}/>:<MenuRow label={name} actions={[['New connection here',()=>editConnection(undefined,false,undefined,name)],['Rename folder',()=>rename(true)],[profiles.length?'Ungroup connections':'Delete folder',()=>app.renameFolder(name,null)]]}>
 <Row label={name} glyph="folder" open={shown} live={!shown&&profiles.some(p=>p.connected)} meta={profiles.length?String(profiles.length):undefined} onClick={toggle}/>
 </MenuRow>}
 <Collapse open={shown}>{!profiles.length&&<div className="tree-note">Drag a connection here.</div>}{profiles.map(p=><Profile key={p.id} p={p}/>)}</Collapse>
 </div>
})
export const Explorer=observer(function Explorer(){
 const profiles=[...app.profiles.values()],[naming,setNaming]=useState(false)
 return <aside className="sidebar">
 <div className="explorer-head"><span>EXPLORER</span><span className="explorer-actions"><Tool id="create" title="New connection" name="plus" onClick={()=>editConnection()}/><Tool id="new-folder" title="New folder" name="folder" onClick={()=>setNaming(true)}/><Refresh/></span></div>
 <label className="search"><Icon name="search"/><input id="search" placeholder="Filter objects…" value={app.filter} onChange={e=>app.filter=e.target.value}/><kbd>/</kbd></label>
 <nav id="tree" className="tree" data-folder="" data-drop={drag.over===''}>{naming&&<NameField label="Folder name" taken={x=>app.folders.includes(x)} save={value=>app.keepFolders([...app.folders,value])} close={()=>setNaming(false)}/>}{app.folders.map(name=><Folder key={name} name={name} profiles={profiles.filter(p=>p.folder===name)}/>)}{profiles.filter(p=>!p.folder).map(p=><Profile key={p.id} p={p}/>)}</nav><Ghost/>
 <GettingStarted/>
 <button id="prefs" onClick={()=>app.modal=<Preferences/>}><span className="labelled"><Icon name="settings"/>Preferences</span><small>{mod} ,</small></button></aside>
})
