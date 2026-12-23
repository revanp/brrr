import {useState,useEffect,useLayoutEffect,useRef,type ReactNode} from 'react'
import {observer} from 'mobx-react-lite'
import type {Entity} from '../../shared/api'
import {app,type Connection} from '../workspace/model'
import {message} from '../api'
import {Icon,Tool,type Glyph} from '../Icon'
import {engines} from '../engines'
import {connect,editConnection} from './ConnectionForm'
import {FirstRun} from './FirstRun'
import {TableDialog,titleFor,type Task} from '../tables/TableDialog'
import {Preferences} from '../workspace/Preferences'
import {GettingStarted} from '../workspace/GettingStarted'

export type Action=[string,()=>unknown,Glyph?]
export function profileActions(p:Connection):Action[]{
 return [['Edit connection',()=>editConnection(p),'database'],p.connected?['Disconnect',()=>app.disconnect(p),'unplug']:['Connect',()=>connect(p),'plug']]
}
export function tableActions(p:Connection,db:string,item?:Entity):Action[]{
 const target={p,db,item,schema:item?.schema||(app.active?.profile===p&&app.active.database===db&&app.active.object?.schema)||'public'}
 const actions:Action[]=[]
 function add(task:Task){
 const scope=task==='create'?{...target,item:undefined}:target
 actions.push([titleFor(task,scope),()=>{app.modal=<TableDialog task={task} target={scope}/>},task==='create'?'plus':'table'])
 }
 if(item){
 if(item.kind.toLowerCase()==='view')return []
 add('rename');add('create')
 if(p.driver!=='mongo'&&item.kind.toLowerCase()==='base table')for(const task of ['duplicate','import','index','foreign','dropColumn','drop'] as const)add(task)
 }else{
 add('create');add('database')
 actions.push(['Close database',()=>app.disconnect(p,db),'x'])
 }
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
 }}><small>{label}</small>{actions.map(([name,fn])=><button key={name} data-danger={name.startsWith('Drop ')?'true':undefined} onClick={()=>{menu.current?.hidePopover();set(undefined);void invoke(fn)}}>{name}</button>)}</div>}</div>
}
function Collapse({open,children}:{open:boolean;children:ReactNode}){
 return <div className="tree-collapse" data-open={open?'true':'false'}><div className="tree-collapse-inner"><div className="tree-children">{children}</div></div></div>
}
function Row({label,onClick,glyph='database',iconClass,open,selected,meta,live}:{label:string;onClick:()=>void;glyph?:Glyph;iconClass?:string;open?:boolean;selected?:boolean;meta?:string;live?:boolean}){
 return <button className={'tree-row'+(selected?' current':'')} title={label} onClick={onClick}>{open!==undefined&&<span className={'tree-caret'+(open?' open':'')}><Icon name="chevron"/></span>}<Icon name={glyph} className={iconClass}/><span className="tree-name">{label}</span>{live&&<><i className="online-dot" aria-hidden="true"/><span className="sr-only">connected</span></>}{meta&&<span className="tree-meta">{meta}</span>}</button>
}
const Database=observer(function Database({p,db}:{p:Connection;db:string}){
 const active=app.active,selected=active?.profile===p&&active.database===db
 const [collapsed,set]=useState<string[]>([])
 const [open,setOpen]=useState(selected)
 const expanded=open||(selected&&!p.objects.has(db))
 const loaded=p.objects.has(db)
 // Closing the database drops its objects, so fold the row instead of showing it as loading.
 useEffect(()=>loaded?()=>{if(p.connected)setOpen(false)}:undefined,[loaded,p])
 const failure=p.failed.get(db)
 const items=p.objects.get(db),groups=new Map<string,Entity[]>()
 for(const item of items??[]){
 if(!(item.schema+'.'+item.name).toLowerCase().includes(app.filter.toLowerCase()))continue
 const name=p.driver==='mongo'?'Collections':p.driver==='mysql'?'Tables & views':item.schema
 if(!groups.has(name))groups.set(name,[])
 groups.get(name)!.push(item)
 }
 const title=app.alias(p,db)
 return <><MenuRow label={title} actions={tableActions(p,db)}><Row label={title} open={expanded} selected={selected&&!active?.object} onClick={()=>{const next=!expanded;setOpen(next);if(next)void app.database(p,db)}}/></MenuRow>
 <Collapse open={expanded}>
 {!groups.size&&<div className="tree-note">{!items?failure===undefined?'Loading objects…':<><span title={failure}>Couldn’t load this database.</span><button onClick={()=>invoke(()=>p.load(db))}>Try again</button></>:app.filter?'No matching objects':<>Nothing here yet.<button onClick={()=>invoke(tableActions(p,db)[0][1])}>{titleFor('create',{p,db,schema:''})}</button></>}</div>}
 {[...groups].map(([name,objects])=><div key={name}><Row label={name} open={!collapsed.includes(name)} glyph="folder" onClick={()=>set(collapsed.includes(name)?collapsed.filter(x=>x!==name):[...collapsed,name])}/>
 <Collapse open={!collapsed.includes(name)}>{objects.map(o=><MenuRow key={o.name} group={name} label={o.name} actions={tableActions(p,db,o)}><Row label={o.name} glyph={o.kind.toLowerCase()==='view'?'columns':'table'} selected={active?.profile===p&&active.database===db&&active.object?.name===o.name&&active.object?.schema===o.schema} onClick={()=>app.open(p,db,o)}/></MenuRow>)}</Collapse></div>)}
 </Collapse></>
})
export const Explorer=observer(function Explorer(){
 const profiles=[...app.profiles.values()]
 return <aside className="sidebar">
 <div className="explorer-head"><button id="manager" onClick={()=>app.welcome=true}>EXPLORER</button><span className="explorer-actions"><Tool id="create" title="New connection" name="plus" onClick={()=>editConnection()}/><Tool name="refresh" id="refresh" title="Refresh explorer" onClick={app.refresh}/></span></div>
 <label className="search"><Icon name="search"/><input id="search" placeholder="Filter objects…" value={app.filter} onChange={e=>app.filter=e.target.value}/><kbd>/</kbd></label>
 <nav id="tree" className="tree">{profiles.map(p=><div key={p.id}>
 <MenuRow style={'tree-profile driver-'+p.driver+(app.active?.profile===p?' current':'')} label={p.name} actions={profileActions(p)}>
 <Row label={p.name} glyph={p.driver} iconClass={'driver-icon '+p.driver} open={p.opened} live={p.connected} meta={app.connecting===p.id?'…':undefined} onClick={()=>{if(!p.connected)void connect(p);else p.opened=!p.opened}}/>
 {p.connected&&<Tool name="unplug" title={'Disconnect '+p.name} onClick={()=>app.disconnect(p)}/>}
 </MenuRow>
 <Collapse open={p.opened}>
 {!p.databases.length&&<div className="tree-note">{p.connected?'No databases found':'Not connected'}</div>}
 {p.databases.map(db=><Database key={db} p={p} db={db}/>)}
 </Collapse>
 </div>)}</nav>
 <GettingStarted/>
 <button id="prefs" onClick={()=>app.modal=<Preferences/>}>⚙　Preferences <small>⌘ ,</small></button></aside>
})
export const Welcome=observer(function Welcome(){
 const [term,search]=useState(''),[selected,select]=useState<Connection>()
 const list=[...app.profiles.values()].filter(p=>p.name.toLowerCase().includes(term.toLowerCase()))
 const current=selected&&list.includes(selected)?selected:list[0]
 if(app.loaded===undefined)return <section id="welcome"/>
 if(app.firstRun)return <FirstRun/>
 if(app.loaded&&!app.profiles.size)return <section id="welcome"><div className="no-connections"><img src="brrr.png" width="84" alt=""/><h2>No connections yet</h2><p>Whenever you’re ready, add a database and we’ll take it from there.</p><button className="button primary" id="welcomeNew" onClick={()=>editConnection()}>＋ New connection</button></div></section>
 return <section id="welcome"><div><div className="bar"><img src="brrr.png" width="68" alt=""/><div><h2>Welcome back</h2>Pick up where you left off, or add another database.</div></div>
 <div className="bar"><input id="findProfile" placeholder="Search connections" value={term} onChange={e=>search(e.target.value)} onKeyDown={e=>{if(current&&e.key==='Enter')void connect(current)}}/><button className="button primary" id="welcomeNew" onClick={()=>editConnection()}>＋ New connection</button></div>
 <div id="choices">{list.map(p=><MenuRow style="bar" key={p.id} label={p.name} actions={profileActions(p).filter(([label])=>label!=='Connect')}><button className={'profile'+(current===p?' current':'')} onClick={()=>select(p)} onDoubleClick={()=>connect(p)}><Icon name={p.driver} className={'driver-icon '+p.driver}/><div>{p.name}<small>{engines[p.driver].name}</small></div></button></MenuRow>)}{!list.length&&<p className="no-match">{term?<>No connections match “{term}”.</>:'We couldn’t read your saved connections. Restart Brrr to try again.'}</p>}</div>
 <div className="bar welcome-actions"><button className="button primary" id="enter" disabled={!current||!!app.connecting} onClick={()=>connect(current)}>Connect ↵</button></div></div></section>
})
