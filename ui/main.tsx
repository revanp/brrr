import '@fontsource-variable/geist/index.css'
import '@fontsource-variable/geist-mono/index.css'
import {createRoot} from 'react-dom/client'
import {useEffect,useState} from 'react'
import {observer} from 'mobx-react-lite'
import {agentEvents} from './workspace/Agents'
import {app} from './workspace/model'
import {History,Palette} from './workspace/Commands'
import {prefs,Preferences} from './workspace/Preferences'
import {announce,UpdateDialog,updates} from './workspace/Updates'
import {NoTabs} from './workspace/NoTabs'
import {Objects} from './workspace/Objects'
import {Editor,Tabs} from './editor/Editor'
import {TableDesigner} from './tables/TableDesigner'
import {Results} from './results/Results'
import {ViewDesigner} from './views/ViewDesigner'
import {Compare} from './results/Review'
import {Explorer} from './connections/Explorer'
import {FirstRun} from './connections/FirstRun'
import {engines} from './engines'
import {Icon,Tool} from './Icon'
import {api,ask,mac} from './api'
import {leave,saveQuery} from './workspace/Leave'
import {openTransfer} from './transfer/Transfer'
import {current} from './transfer/wizard'
import {Users} from './users/Users'

function palette(){
 if(!app.welcome)app.modal=<Palette at={app.place} t={app.active}/>
}
function keys(e:KeyboardEvent){
 if(app.modal||app.prompt)return
 const target=e.target
 if(e.key==='/'&&target instanceof HTMLElement&&!target.isContentEditable&&!target.matches('input,textarea,select')){
 e.preventDefault();document.getElementById('search')?.focus();return
 }
 if(!(e.ctrlKey||e.metaKey))return
 const t=app.active
 switch(e.key.toLowerCase()){
 case 't':{
 if(!e.shiftKey)return
 const tab=app.closed.shift()
 if(tab?.profile.connected&&app.profiles.get(tab.profile.id)===tab.profile){app.tabs.push(tab);app.select(tab)}
 break
 }
 case 'k':palette();break
 case 's':if(t&&!t.designer&&(!t.browser||t.mongo))void saveQuery(t);break
 case '.':if(!t?.running)return;void t.stop();break
 case ',':app.modal=<Preferences/>;break
 case 'h':if(!e.shiftKey)return;app.modal=<History/>;break
 case 'f':if(!e.shiftKey)return;t?.freeze();break
 case 'd':if(!e.shiftKey||!t)return;app.modal=<Compare t={t}/>;break
 default:return
 }
 e.preventDefault()
}
const App=observer(function App(){
 const [collapsed,set]=useState(false)
 const t=app.active,place=app.place,online=t?.profile??app.online
 // The Objects tab comes first, as undefined.
 function step(delta:number){
 const all=[undefined,...app.tabs],next=all[(all.indexOf(t)+delta+all.length)%all.length]
 if(next)app.select(next);else app.active=undefined
 }
 useEffect(()=>{
 const suppressMenu=(e:MouseEvent)=>{
 const el=e.target
 if(el instanceof HTMLElement&&el.closest('input,textarea,[contenteditable="true"]'))return
 e.preventDefault()
 }
 document.addEventListener('keydown',keys)
 document.addEventListener('contextmenu',suppressMenu)
 return ()=>{document.removeEventListener('keydown',keys);document.removeEventListener('contextmenu',suppressMenu)}
 },[])
 return <div className={'shell'+(collapsed?' collapsed':'')+(mac?' mac':'')+(app.welcome?' welcome':'')+(t?.mongo?' mongo':t?.browser?' browse':'')}>
 {!app.welcome&&<header className="titlebar"><div className="brand"><div id="home"><img className="brand-mark" src="brrr.png" alt=""/>Brrr</div><Tool id="side" name="panels" title="Toggle sidebar" onClick={()=>set(!collapsed)}/></div>
 <div className="bar"><Tool id="prevTab" name="left" title="Previous tab" onClick={()=>step(-1)}/><Tool id="nextTab" name="chevron" title="Next tab" onClick={()=>step(1)}/>
 <button id="newQuery" disabled={!place} title={place?'New query on '+place.profile.title+' / '+app.alias(place.profile,place.database):'Choose a database first'} onClick={()=>app.query()}><Icon name="code"/>New query</button>
 <button id="transfer" title="Transfer data" onClick={()=>openTransfer(place?.profile??app.host,place?.database,place?.schema)}><Icon name="transfer"/><span className="button-label">Transfer data</span></button>
 <button id="commands" onClick={palette}><Icon name="search"/>Search or run a command <kbd>{mac?'⌘':'Ctrl'} K</kbd></button>
 <button id="history" title="Query history" onClick={()=>app.modal=<History/>}><Icon name="history"/><span className="button-label">History</span></button></div></header>}
 <div className="workspace"><Explorer/>{t?.designer?<main className="main design"><div className="editor-panel"><Tabs/>{t.designer==='users'?<Users key={t.id} t={t}/>:t.designer==='view'?<ViewDesigner key={t.id} t={t}/>:<TableDesigner key={t.id} t={t}/>}</div></main>:t?<main className="main"><Editor t={t}/><Results key={t.id} t={t}/></main>:!app.welcome&&(place||app.tabs.length?<main className="main design"><div className="editor-panel"><Tabs/>{place?<Objects key={[place.profile.id,place.database,place.schema].join('/')} at={place}/>:<NoTabs/>}</div></main>:<NoTabs/>)}</div>
 <footer className="statusbar"><span>{online&&<i className="online-dot"/>}<span id="connection-name">{online?.title}</span><span className="connection-badge">{online?'Connected':'No connection'}</span>{online&&engines[online.driver].name}　{t?.loading?'Working…':t?.error?t.designer?'Needs a fix':t.stopped?'Stopped':'Query failed':'Ready'}</span><span>{updates.showBadge&&<button id="update-badge" className="update-badge" onClick={()=>app.modal=<UpdateDialog/>}>Update v{updates.available!.version}</button>}{t&&(t.designer?t.designer==='view'?'View designer':t.designer==='users'?'Users':'Table designer':<>{t.position}　 UTF-8　{t.mongo?'MongoDB':'SQL Editor'}</>)}<button id="appearance" onClick={()=>app.modal=<Preferences/>}><Icon name="sun"/>{prefs.theme}<Icon name="down"/></button></span></footer>
 {app.welcome&&(app.firstRun?<FirstRun/>:<section id="welcome"/>)}{app.modal}{app.prompt}<div id="toast" className={app.notice?'visible':''}>{app.notice}</div></div>
})
createRoot(document.getElementById('root')!).render(<App/>)
const ready=app.init()
void api?.onClose(async()=>{
 if(current.wizard?.running&&!await ask('A transfer is still running. Stop it and quit?'))return
 if(await leave(app.tabs)){app.remember();await api?.window('destroy')}
})
void Promise.all([ready,updates.init()]).then(()=>{if(app.loaded)announce()})
agentEvents()
