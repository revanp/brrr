import '@fontsource-variable/geist/index.css'
import '@fontsource-variable/geist-mono/index.css'
import {createRoot} from 'react-dom/client'
import {useEffect,useState} from 'react'
import {observer} from 'mobx-react-lite'
import {app} from './workspace/model'
import {History,Palette} from './workspace/Commands'
import {prefs,Preferences,Shortcuts} from './workspace/Preferences'
import {UpdateDialog,updates} from './workspace/Updates'
import {Diagram} from './workspace/Diagram'
import {NoTabs} from './workspace/NoTabs'
import {Editor} from './editor/Editor'
import {Results} from './results/Results'
import {Compare} from './results/Review'
import {Explorer,Welcome} from './connections/Explorer'
import {engines} from './engines'
import {Icon,Tool} from './Icon'
import {mac} from './api'

function palette(){
 if(!app.welcome)app.modal=<Palette at={app.place} t={app.active}/>
 else document.getElementById('findProfile')?.focus()
}
function keys(e:KeyboardEvent){
 if(app.modal)return
 if(e.key==='Escape'&&(app.active||app.last))app.welcome=false
 const target=e.target
 if(e.key==='/'&&target instanceof HTMLElement&&!target.isContentEditable&&!target.matches('input,textarea,select')){
 e.preventDefault();document.getElementById(app.welcome?'findProfile':'search')?.focus();return
 }
 if(!(e.ctrlKey||e.metaKey))return
 const t=app.active
 switch(e.key.toLowerCase()){
 case 'k':palette();break
 case ',':app.modal=<Preferences/>;break
 case 'h':if(!e.shiftKey)return;app.modal=<History/>;break
 case 'f':if(app.welcome)document.getElementById('findProfile')?.focus();else if(e.shiftKey)t?.freeze();else return;break
 case 'd':if(!e.shiftKey||!t)return;app.modal=<Compare t={t}/>;break
 default:return
 }
 e.preventDefault()
}
const App=observer(function App(){
 const [collapsed,set]=useState(false)
 const t=app.active,place=app.place
 function step(delta:number){if(t)app.select(app.tabs[(app.tabs.indexOf(t)+delta+app.tabs.length)%app.tabs.length])}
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
 {!app.welcome&&<header className="titlebar"><div className="brand"><button id="home" title="Connections" onClick={()=>app.welcome=true}><img className="brand-mark" src="brrr.png" alt=""/>Brrr</button><Tool id="side" name="panels" title="Toggle sidebar" onClick={()=>set(!collapsed)}/></div>
 <div className="bar"><Tool id="prevTab" name="left" title="Previous tab" onClick={()=>step(-1)}/><Tool id="nextTab" name="chevron" title="Next tab" onClick={()=>step(1)}/>
 <button id="commands" onClick={palette}><Icon name="search"/>Search or run a command <kbd>{mac?'⌘':'Ctrl'} K</kbd></button>
 <Tool id="history" name="history" title="Query history" onClick={()=>app.modal=<History/>}/>
 <Tool id="shortcuts" name="keyboard" title="Keyboard shortcuts" onClick={()=>app.modal=<Shortcuts/>}/>
 <Tool id="diagram" name="columns" title="Schema diagram" disabled={!t||t.mongo} onClick={()=>{if(t)app.modal=<Diagram t={t}/>}}/>
 <Tool id="inspect" name="panels" title="Record inspector" disabled={!t?.current?.rows?.length} onClick={()=>{if(t)t.inspect=!(t.inspect??t.mongo)}}/></div></header>}
 <div className="workspace"><Explorer/>{t?<main className="main"><Editor t={t}/><Results key={t.id} t={t}/></main>:!app.welcome&&<NoTabs at={place} search={palette}/>}</div>
 <footer className="statusbar"><span>{place&&<i className="online-dot"/>}<span id="connection-name">{place?.profile.name}</span><span className="connection-badge">{place?'Connected':'No connection'}</span>{place&&engines[place.profile.driver].name}　{t?.loading?'Working…':t?.error?'Query failed':'Ready'}</span><span>{updates.showBadge&&<button id="update-badge" className="update-badge" onClick={()=>app.modal=<UpdateDialog/>}>Update v{updates.available!.version}</button>}{t&&<>{t.position}　 UTF-8　{t.mongo?'MongoDB':'SQL Editor'}</>}<button id="appearance" onClick={()=>app.modal=<Preferences/>}>☼　{prefs.theme} ﹀</button></span></footer>
 {app.welcome&&<Welcome/>}{app.modal}<div id="toast" className={app.notice?'visible':''}>{app.notice}</div></div>
})
createRoot(document.getElementById('root')!).render(<App/>)
void app.init()
void updates.init()
