import {useLayoutEffect,useRef,useState} from 'react'
import {observer} from 'mobx-react-lite'
import type {Driver} from '../../shared/api'
import {app} from '../workspace/model'
import {prefs} from '../workspace/Preferences'
import {engines} from '../engines'
import {Icon} from '../Icon'
import {editConnection} from './ConnectionForm'

const flakes=Array.from({length:22},(_,i)=>({left:(i*37)%100+'%',width:3+i%4*2,height:3+i%4*2,opacity:.25+i%5*.13,animationDuration:9+i%6*2+'s',animationDelay:-(i*2.3)+'s'}))

export const FirstRun=observer(function FirstRun(){
 const [step,go]=useState(app.guide?2:0)
 const heading=useRef<HTMLHeadingElement>(null)
 useLayoutEffect(()=>heading.current?.focus(),[step])
 return <section id="welcome" className="first-run">
 <div className="scene" aria-hidden="true">{flakes.map((style,i)=><i key={i} style={style}/>)}<img src="brrr.png" alt=""/></div>
 <div className="first-step" key={step}>
 {step===0&&<><h1 ref={heading} tabIndex={-1}>Hi there, welcome to Brrr!</h1>
 <p>A cozy home for your databases. Come in, warm up, and let’s get you settled.</p>
 <ul><li><Icon name="table"/>Browse your tables like a spreadsheet</li><li><Icon name="play"/>Run queries and compare the results</li><li><Icon name="file"/>Edit data, and review every change before it’s saved</li></ul>
 <button className="button primary" id="letsGo" onClick={()=>go(1)}>Let’s go</button></>}
 {step===1&&<><h1 ref={heading} tabIndex={-1}>Make yourself at home</h1>
 <p>Which look feels right? You can always change it later in Preferences.</p>
 <div className="looks">{['Light','Dark','System'].map(n=><button key={n} aria-pressed={prefs.theme===n} className={'swatch '+n+(prefs.theme===n?' chosen':'')} onClick={()=>prefs.theme=n}>{n==='System'?'Match my system':n}</button>)}</div>
 <button className="button primary" id="keepLook" onClick={()=>go(2)}>Looks good</button></>}
 {step===2&&<><h1 ref={heading} tabIndex={-1}>Got a database in mind?</h1>
 <p>Pick its type and we’ll connect it together. Not sure yet? No rush, you can add one whenever you’re ready.</p>
 <div className="engine-choices">{(Object.keys(engines) as Driver[]).map(d=><button key={d} onClick={()=>{app.startGuide();void editConnection(undefined,false,d)}}><Icon name={d} className={'driver-icon '+d}/>{engines[d].name}</button>)}</div>
 <button className="button" id="skip" onClick={app.skip}>Skip for now</button></>}
 <div className="first-nav"><span className="dots" role="img" aria-label={'Step '+(step+1)+' of 3'}>{[0,1,2].map(i=><i key={i} className={i===step?'on':''}/>)}</span>{step>0&&<button id="stepBack" onClick={()=>go(step-1)}>Back</button>}</div>
 </div></section>
})
