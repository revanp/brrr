import {useState,useEffect,useLayoutEffect,useRef,type ReactNode} from 'react'
import {observer} from 'mobx-react-lite'
import type {Entity} from '../../shared/api'
import {app,type Connection} from '../workspace/model'
import {mac,message} from '../api'
import {Icon,Tool,type Glyph} from '../Icon'
import {connect,editConnection} from './ConnectionForm'
import {EditFolder,MoveToFolder} from './Folders'
import {systemDatabases} from '../schema'
import {CreateDatabase} from '../tables/CreateDatabase'
import {CreateSchema} from '../tables/CreateSchema'
import type {Target} from '../tables/operations'
import {TableDialog,noun,titles,type Task} from '../tables/TableDialog'
import {openView} from '../tables/view'
import {Preferences} from '../workspace/Preferences'
import {GettingStarted} from '../workspace/GettingStarted'

export type Action=[string,()=>unknown,Glyph?]
export function createDatabase(p:Connection){app.modal=<CreateDatabase p={p}/>}
export function profileActions(p:Connection):Action[]{
 const actions:Action[]=[['Edit connection',()=>editConnection(p),'database'],p.connected?['Disconnect',()=>app.disconnect(p),'unplug']:['Connect',()=>connect(p),'plug']]
 if(p.connected)actions.unshift(['Create database',()=>createDatabase(p),'plus'])
 actions.push(['Move to folder',()=>{app.modal=<MoveToFolder p={p}/>},'folder'],['Remove connection',()=>app.forget(p),'x'])
 return actions
}
export function tableActions(p:Connection,db:string,item?:Entity):Action[]{
 const target={p,db,item,schema:item?.schema||(app.active?.profile===p&&app.active.database===db&&app.active.object?.schema)||'public'},mongo=p.driver==='mongo'
 const open=(task:Task,glyph:Glyph='table',scope:Target=target):Action=>[mongo?titles[task].replace('table','collection'):titles[task],()=>{app.modal=<TableDialog task={task} target={scope}/>},glyph]
 const create:Action=mongo?open('create','plus',{...target,item:undefined}):['Create table',()=>app.design(p,db,target.schema),'plus']
 if(item){
 const kind=item.kind.toLowerCase()
 const system=systemDatabases[p.driver].includes(db)||mongo&&item.name.startsWith('system.')
 const drop:Action[]=system?[]:[['Drop '+noun(target),open('drop')[1],'x']]
 // PostgreSQL can’t replace a materialized view, so its definition is only shown.
 if(kind==='view'||kind==='materialized view')return [[kind==='view'?'Edit view':'Show definition',()=>openView(p,db,item),'columns'],...drop]
 if(mongo)return [open('rename'),create,...drop]
 return kind==='base table'?[['Edit table',()=>app.edit(p,db,item),'columns'],create,open('duplicate'),open('import'),...(system?[]:[open('truncate')]),...drop]:[create]
 }
 const actions=[create]
 if(p.driver==='postgres')actions.push(['Create schema',()=>{app.modal=<CreateSchema target={target}/>},'folder'])
 actions.push(open('database','database'))
 if(p.driver==='postgres')actions.push(open('renameDatabase','database'))
 actions.push(['Close database',()=>app.disconnect(p,db),'x'])
 if(!systemDatabases[p.driver].includes(db))actions.push(open('dropDatabase','x'))
 return actions
}
export async function invoke(fn:Action[1]){
 try{await fn()}catch(e){app.toast(message(e))}
}
function MenuRow({children,label,actions,style='tree-profile',group}:{children:ReactNode;label:string;actions:Action[];style?:string;group?:string}){
 const ref=useRef<HTMLDivElement>(null),menu=useRef<HTMLDivElement>(null)
 const [point,set]=useState<[number,number]>()
 useLayoutEffect(()=>{
 if(!point||!menu.current)return
 const el=menu.current
 el.showPopover()
 el.style.left=Math.max(6,Math.min(point[0]+2,innerWidth-el.offsetWidth-6))+'px'
 el.style.top=Math.max(6,Math.min(point[1]+2,innerHeight-el.offsetHeight-6))+'px'
 el.querySelector('button')?.focus()
 const close=()=>set(undefined)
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
 return <div className={style} ref={ref} data-group={group} onContextMenu={e=>{if(actions.length){e.preventDefault();e.stopPropagation();set([e.clientX,e.clientY])}}}>{children}
 {!!actions.length&&<Tool title={'Actions for '+label} name="dots" onClick={()=>{const rect=ref.current!.getBoundingClientRect();set([rect.right-24,rect.bottom])}}/>}
 {point&&<div className="object-menu" ref={menu} popover="manual" onKeyDown={e=>{
 if(!['ArrowUp','ArrowDown'].includes(e.key))return
 e.preventDefault()
 const buttons=Array.from(e.currentTarget.querySelectorAll('button'))
 buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement)+buttons.length+(e.key==='ArrowUp'?-1:1))%buttons.length].focus()
 }}><small>{label}</small>{actions.map(([name,fn])=><button key={name} data-danger={/^(Drop|Remove|Empty) /.test(name)?'true':undefined} onClick={()=>{menu.current?.hidePopover();set(undefined);void invoke(fn)}}>{name}</button>)}</div>}</div>
}
function Collapse({open,children}:{open:boolean;children:ReactNode}){
 return <div className="tree-collapse" data-open={open?'true':'false'}><div className="tree-collapse-inner"><div className="tree-children">{children}</div></div></div>
}
function Row({label,onClick,glyph='database',iconClass,open,selected,meta,live}:{label:string;onClick:()=>void;glyph?:Glyph;iconClass?:string;open?:boolean;selected?:boolean;meta?:string;live?:boolean}){
 return <button className={'tree-row'+(selected?' current':'')} title={label} onClick={onClick}>{open!==undefined&&<span className={'tree-caret'+(open?' open':'')}><Icon name="chevron"/></span>}<Icon name={glyph} className={iconClass}/><span className="tree-name">{label}</span>{live&&<><i className="online-dot" aria-hidden="true"/><span className="sr-only">connected</span></>}{meta&&<span className="tree-meta">{meta}</span>}</button>
}
const Database=observer(function Database({p,db}:{p:Connection;db:string}){
 const active=app.active,selected=active?.profile===p&&active.database===db
 const [opened,set]=useState<string[]>([])
 const [open,setOpen]=useState(selected)
 const expanded=open||(selected&&!p.objects.has(db))
 const loaded=p.objects.has(db)
 // Closing the database drops its objects, so fold the row instead of showing it as loading.
 useEffect(()=>loaded?()=>{setOpen(false);set([])}:undefined,[loaded])
 const failure=p.failed.get(db)
 const items=p.objects.get(db),groups=new Map<string,Entity[]>()
 if(items&&!app.filter)for(const name of p.schemas.get(db)??[])groups.set(name,[])
 for(const item of items??[]){
 if(!(item.schema+'.'+item.name).toLowerCase().includes(app.filter.toLowerCase()))continue
 const name=p.driver==='mongo'?'Collections':p.driver==='mysql'?'Tables & views':item.schema
 if(!groups.has(name))groups.set(name,[])
 groups.get(name)!.push(item)
 }
 // Groups start folded, but filtering reveals every match.
 const unfolded=(name:string)=>!!app.filter||opened.includes(name)
 const title=app.alias(p,db)
 return <><MenuRow label={title} actions={tableActions(p,db)}><Row label={title} open={expanded} selected={selected&&!active?.object} onClick={()=>{const next=!expanded;setOpen(next);if(next)void app.database(p,db)}}/></MenuRow>
 <Collapse open={expanded}>
 {!groups.size&&<div className="tree-note">{!items?failure===undefined?'Loading objects…':<><span title={failure}>Couldn’t load this database.</span><button onClick={()=>invoke(()=>p.load(db))}>Try again</button></>:app.filter?'No matching objects':<>Nothing here yet.<button onClick={()=>invoke(tableActions(p,db)[0][1])}>{tableActions(p,db)[0][0]}</button></>}</div>}
 {[...groups].map(([name,objects])=><div key={name}><MenuRow label={name} actions={p.driver==='postgres'?[['Create table',()=>app.design(p,db,name)],[titles.renameSchema,()=>{app.modal=<TableDialog task="renameSchema" target={{p,db,schema:name}}/>}],[titles.dropSchema,()=>{app.modal=<TableDialog task="dropSchema" target={{p,db,schema:name}}/>}]]:[]}><Row label={name} open={unfolded(name)} glyph="folder" onClick={()=>set(opened.includes(name)?opened.filter(x=>x!==name):[...opened,name])}/></MenuRow>
 <Collapse open={unfolded(name)}>{!objects.length&&<div className="tree-note">Nothing here yet.<button onClick={()=>app.design(p,db,name)}>Create table</button></div>}{objects.map(o=><MenuRow key={o.name} group={name} label={o.name} actions={tableActions(p,db,o)}><Row label={o.name} glyph={/view$/i.test(o.kind)?'columns':'table'} selected={active?.profile===p&&active.database===db&&active.object?.name===o.name&&active.object?.schema===o.schema} onClick={()=>app.open(p,db,o)}/></MenuRow>)}</Collapse></div>)}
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
const Profile=observer(function Profile({p}:{p:Connection}){
 return <div>
 <MenuRow style={'tree-profile driver-'+p.driver+(app.active?.profile===p?' current':'')} label={p.name} actions={profileActions(p)}>
 <Row label={p.name} glyph={p.driver} iconClass={'driver-icon '+p.driver} open={p.opened} live={p.connected} meta={app.connecting===p.id?'…':undefined} onClick={()=>{if(!p.connected)void connect(p);else p.opened=!p.opened}}/>
 {p.connected&&<Tool name="unplug" title={'Disconnect '+p.name} onClick={()=>app.disconnect(p)}/>}
 </MenuRow>
 <Collapse open={p.opened}>
 {!p.databases.length&&<div className="tree-note">{p.connected?'No databases found':'Not connected'}</div>}
 {p.databases.map(db=><Database key={db} p={p} db={db}/>)}
 </Collapse>
 </div>
})
const Folder=observer(function Folder({name,profiles}:{name:string;profiles:Connection[]}){
 const key=JSON.stringify(['folderClosed',name])
 const [open,set]=useState(()=>!localStorage.getItem(key))
 // Filtering reveals every match, as it does for schemas.
 const shown=open||!!app.filter
 function toggle(){
 if(open)localStorage.setItem(key,'1');else localStorage.removeItem(key)
 set(!open)
 }
 return <div>
 <MenuRow label={name} actions={[['New connection here',()=>editConnection(undefined,false,undefined,name)],['Edit folder',()=>{app.modal=<EditFolder folder={name}/>}],['Ungroup connections',()=>app.arrange(Object.fromEntries(profiles.map(p=>[p.id,null])))]]}>
 <Row label={name} glyph="folder" open={shown} live={!shown&&profiles.some(p=>p.connected)} meta={String(profiles.length)} onClick={toggle}/>
 </MenuRow>
 <Collapse open={shown}>{profiles.map(p=><Profile key={p.id} p={p}/>)}</Collapse>
 </div>
})
export const Explorer=observer(function Explorer(){
 const profiles=[...app.profiles.values()]
 return <aside className="sidebar">
 <div className="explorer-head"><span>EXPLORER</span><span className="explorer-actions"><Tool id="create" title="New connection" name="plus" onClick={()=>editConnection()}/><Tool id="new-folder" title="New folder" name="folder" onClick={()=>app.modal=<EditFolder/>}/><Refresh/></span></div>
 <label className="search"><Icon name="search"/><input id="search" placeholder="Filter objects…" value={app.filter} onChange={e=>app.filter=e.target.value}/><kbd>/</kbd></label>
 <nav id="tree" className="tree">{app.folders.map(name=><Folder key={name} name={name} profiles={profiles.filter(p=>p.folder===name)}/>)}{profiles.filter(p=>!p.folder).map(p=><Profile key={p.id} p={p}/>)}</nav>
 <GettingStarted/>
 <button id="prefs" onClick={()=>app.modal=<Preferences/>}>⚙　Preferences <small>{mac?'⌘':'Ctrl'} ,</small></button></aside>
})
