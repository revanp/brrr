import type {ReactNode} from 'react'
import {observer} from 'mobx-react-lite'
import {app,type Place} from './model'
import {connect,editConnection} from '../connections/ConnectionForm'
import {Icon} from '../Icon'
import {mac} from '../api'

export const NoTabs=observer(function NoTabs({at,search}:{at?:Place;search:()=>void}){
 const connecting=app.profiles.get(app.connecting)
 const previous=app.last&&app.profiles.get(app.last.profile.id)
 const add=<button className={'button'+(previous?'':' primary')} id="emptyNew" onClick={()=>editConnection()}><Icon name="plus"/>New connection</button>
 let title:string,text:ReactNode,actions:ReactNode
 if(connecting){
 title='Connecting…';text=<>Waking up <strong>{connecting.name}</strong>. This should only take a moment.</>
 }else if(at){
 title='All quiet here'
 text=<>Pick a {at.profile.driver==='mongo'?'collection':'table'} in the explorer, or start a fresh query on <strong>{app.alias(at.profile,at.database)||at.profile.name}</strong>.</>
 actions=<><button className="button primary" id="emptyQuery" onClick={()=>app.query()}><Icon name="plus"/>New query</button>
 <button className="button" id="emptySearch" onClick={search}><Icon name="search"/>Search <kbd>{mac?'⌘':'Ctrl'} K</kbd></button></>
 }else if(app.profiles.size){
 title='Nothing connected'
 text=previous?<>Reconnect to <strong>{previous.name}</strong>, or pick another connection in the explorer.</>:'Pick a connection in the explorer, or add a new one.'
 actions=<>{previous&&<button className="button primary" id="reconnect" onClick={()=>connect(previous)}><Icon name="plug"/>Reconnect</button>}{add}</>
 }else{
 title='No connections yet';text='Whenever you’re ready, add a database and we’ll take it from there.';actions=add
 }
 return <main id="no-tabs"><div><img src="brrr.png" width="76" alt=""/><h2>{title}</h2><p>{text}</p>{actions&&<div className="bar">{actions}</div>}</div></main>
})
