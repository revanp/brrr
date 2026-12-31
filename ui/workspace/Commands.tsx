import {useEffect,useRef,useState} from 'react'
import {observer} from 'mobx-react-lite'
import {app,type Place,type Run,type Tab} from './model'
import {Dialog} from '../Dialog'
import {Icon} from '../Icon'
import {message} from '../api'
import {profileActions,tableActions,invoke,type Action} from '../connections/Explorer'
import {connect,editConnection} from '../connections/ConnectionForm'
import {WhatsNew} from './Updates'
import {Preferences,Shortcuts} from './Preferences'
import {Compare} from '../results/Review'
import {Diagram} from './Diagram'
import {openTransfer} from '../transfer/Transfer'
import {saveQuery} from './Leave'

export const History=observer(function History(){
 const [search,set]=useState(''),[error,fail]=useState('')
 const entries=app.history.filter(e=>[e.profile.title,e.database,e.query].join(' ').toLowerCase().includes(search.toLowerCase()))
 async function open(e:Run){
 const {profile:p,database:db}=e
 try{
 if(!p.objects.has(db))await p.load(db)
 const o=p.objects.get(db)?.find(x=>x.name===e.item?.name&&x.schema===e.item?.schema)
 app.close()
 const t=app.add(p,db,o,e.query)
 t.operation=e.operation;t.sort=e.sort;t.limit=e.limit
 }catch(err){fail(message(err))}
 }
 return <Dialog title="Query history" kind="wide"><div className="dialog-form"><div className="dialog-bar"><input value={search} placeholder="Search query, database or connection" onChange={e=>set(e.target.value)}/></div>
 <div className="historyList">{error&&<small className="danger">{error}</small>}{!entries.length&&<small>{app.history.length?'No matches':'Run a query to see it here.'}</small>}
 {entries.map((e,i)=><section key={i}><div className="bar"><strong>{[e.profile.title,e.database,e.profile.driver==='mongo'&&e.item?.name].filter(Boolean).join(' / ')}</strong>{e.time}</div><pre>{e.query}</pre><div className="bar">{e.status}
 <button className="button" onClick={()=>navigator.clipboard.writeText(e.query)}>Copy</button>
 <button className="button" disabled={app.profiles.get(e.profile.id)!==e.profile||!e.profile.connected||!e.profile.databases.includes(e.database)} onClick={()=>open(e)}>Open in new tab</button></div></section>)}</div><div className="dialog-actions"><small className="aside">The last 100 runs. Cleared when you close Brrr.</small><button className="button" disabled={!app.history.length} onClick={()=>app.history.splice(0)}>Clear history</button></div></div></Dialog>
})

export const Palette=observer(function Palette({at,t}:{at?:Place;t?:Tab}){
 const [query,search]=useState(''),[index,set]=useState(0)
 const list=useRef<HTMLDivElement>(null)
 const p=app.online,db=at?.database??'',item=t&&at&&t.profile===at.profile&&t.database===at.database?t.object:undefined
 const entries:Action[]=[
 ...app.tabs.map((x):Action=>[x.label,()=>app.select(x),'file']),
 ...(p?.objects.get(db)??[]).map((x):Action=>[[x.schema,x.name].filter(Boolean).join('.'),()=>app.open(p!,db,x),'table']),
 ...(p?.queries??[]).filter(q=>q.database===db).map((q):Action=>[q.name,()=>app.openQuery(p!,q),'code']),
 ...([...app.profiles.values()].filter(x=>!x.connected).map((x):Action=>['Connect to '+x.title,()=>connect(x),'plug'])),
 ['New connection',()=>editConnection(),'plus'],...(p?[]:[['Transfer data',()=>openTransfer(),'transfer']] as Action[]),
 ...(p&&at?tableActions(p,db):[]),...(p?profileActions(p).filter(([name])=>!at||name!=='Transfer data'):[]),...(p&&item?tableActions(p,db,item).filter(([name])=>!name.startsWith('Create')&&name!=='Transfer data'):[]),
 ...(at?[['New query',()=>app.query(),'plus']] as Action[]:[]),['Query history',()=>app.modal=<History/>,'history'],...(t&&!t.designer&&(!t.browser||t.mongo)?[['Save query',()=>saveQuery(t),'save']] as Action[]:[]),...(t?.running?[['Stop query',()=>t.stop(),'stop']] as Action[]:[]),...(t?[['Freeze current results',()=>t.freeze(),'table'],['Compare with checkpoint',()=>app.modal=<Compare t={t}/>,'columns'],
 ['Open schema diagram',()=>t.mongo?app.toast('Select a SQL database.'):app.modal=<Diagram t={t}/>,'columns']] as Action[]:[]),['What’s New',()=>app.modal=<WhatsNew/>,'history'],['MCP Server',()=>app.modal=<Preferences initial="agents"/>,'panels'],['Connection safety',()=>app.modal=<Preferences initial="safety"/>,'panels'],['Preferences',()=>app.modal=<Preferences/>,'panels'],['Keyboard shortcuts',()=>app.modal=<Shortcuts/>,'keyboard']]
 const choices=entries.filter(([label])=>label.toLowerCase().includes(query.toLowerCase())).slice(0,100)
 useEffect(()=>{void list.current?.children[index]?.scrollIntoView({block:'nearest'})},[index])
 function pick(i:number){if(choices[i]){app.close();void invoke(choices[i][1])}}
 return <Dialog title="Command palette" kind="wide palette"><div className="dialog-form"><div className="dialog-bar"><Icon name="search"/><input placeholder="Search tables, queries, or actions…" value={query} onChange={e=>{search(e.target.value);set(0)}} onKeyDown={e=>{
 if(e.key==='Enter')pick(index)
 if(choices.length&&['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();set((index+choices.length+(e.key==='ArrowDown'?1:-1))%choices.length)}
 }}/></div><div className="paletteList" ref={list}>{choices.map(([label,,glyph],i)=><button key={i} className={'tree-row'+(index===i?' current':'')} onClick={()=>pick(i)}><Icon name={glyph??'table'}/>{label}</button>)}{!choices.length&&<p className="no-match">Nothing found for “{query}”.</p>}</div><div className="dialog-actions"><small className="aside">Up or Down to move, Enter to open</small><small>{p?.title}</small></div></div></Dialog>
})
