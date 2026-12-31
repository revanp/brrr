import {observer} from 'mobx-react-lite'
import {app} from './model'
import {Icon,Tool} from '../Icon'
import {mod} from '../api'

export const GettingStarted=observer(function GettingStarted(){
 const guide=app.guide
 if(!guide||guide.closed)return null
 const steps=[
 {done:guide.connect,title:'Connect your database',hint:'Add one with + at the top.'},
 {done:guide.table,title:'Open a table',hint:'Pick a database in the explorer, then a table.'},
 {done:guide.query,title:'Run a query',hint:'Click New query, write it, then press '+mod+' Enter.'},
 ]
 const next=steps.findIndex(s=>!s.done)
 return <section id="guide" aria-label="Getting started"><div className="bar"><strong>Getting started</strong><Tool name="x" title="Dismiss getting started" onClick={()=>app.saveGuide({...guide,closed:true})}/></div>
 <ol>{steps.map((s,i)=><li key={s.title} data-done={s.done} aria-current={i===next?'step':undefined}><span aria-hidden="true">{s.done?<Icon name="check"/>:i+1}</span><div>{s.title}{s.done&&<span className="sr-only"> (done)</span>}{!s.done&&<small>{s.hint}</small>}</div></li>)}</ol></section>
})
