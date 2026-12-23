import type {ReactNode} from 'react'
import {observer} from 'mobx-react-lite'
import {app,type Place} from './model'
import {connect,editConnection} from '../connections/ConnectionForm'
import {createDatabase} from '../connections/Explorer'
import {Icon} from '../Icon'
import {mac} from '../api'

export const NoTabs=observer(function NoTabs({at,search}:{at?:Place;search:()=>void}){
 const connecting=app.profiles.get(app.connecting)
 const online=app.online
 const previous=app.last&&app.profiles.get(app.last.profile.id)
 const target=previous??(app.profiles.size===1?[...app.profiles.values()][0]:undefined)
 const add=<button className={'button'+(target?'':' primary')} id="emptyNew" onClick={()=>editConnection()}><Icon name="plus"/>New connection</button>
 let title:string,text:ReactNode,actions:ReactNode
 if(connecting){
 title='Connecting…';text=<>Waking up <strong>{connecting.name}</strong>. This should only take a moment.</>
 }else if(at){
 title='All quiet here'
 text=<>Pick a {at.profile.driver==='mongo'?'collection':'table'} in the explorer, or start a fresh query on <strong>{app.alias(at.profile,at.database)||at.profile.name}</strong>.</>
 actions=<><button className="button primary" id="emptyQuery" onClick={()=>app.query()}><Icon name="plus"/>New query</button>
 <button className="button" id="emptySearch" onClick={search}><Icon name="search"/>Search <kbd>{mac?'⌘':'Ctrl'} K</kbd></button></>
 }else if(online){
 title=online.databases.length?'Pick a database':'No databases yet'
 text=online.databases.length?<>You’re connected to <strong>{online.name}</strong>. Choose a database in the explorer to see what’s inside.</>:<>You’re connected to <strong>{online.name}</strong>, but there are no databases here that you can open.</>
 actions=<button className="button" id="emptyDatabase" onClick={()=>createDatabase(online)}><Icon name="plus"/>Create database</button>
 }else if(app.profiles.size){
 title=previous?'Nothing connected':'Ready when you are'
 text=previous?<>Reconnect to <strong>{previous.name}</strong>, or pick another connection in the explorer.</>:target?<>Connect to <strong>{target.name}</strong>, or add another database.</>:'Pick a connection in the explorer to open it, or add a new one.'
 actions=<>{target&&<button className="button primary" id="reconnect" onClick={()=>connect(target)}><Icon name="plug"/>{previous?'Reconnect':'Connect'}</button>}{add}</>
 }else if(app.loaded===false){
 title='We couldn’t read your connections';text='Restart Brrr to try again.'
 }else{
 title='No connections yet';text='Whenever you’re ready, add a database and we’ll take it from there.';actions=add
 }
 return <main id="no-tabs"><div><img src="brrr.png" width="76" alt=""/><h2>{title}</h2><p>{text}</p>{actions&&<div className="bar">{actions}</div>}</div></main>
})
