import {useState} from 'react'
import {observable,autorun} from 'mobx'
import {observer} from 'mobx-react-lite'
import {Dialog} from '../Dialog'
import {app} from './model'
import {mac} from '../api'
import {UpdatesSettings} from './Updates'
const defaults={theme:'System',size:15,density:'Compact',font:'Geist Variable',mono:'Geist Mono Variable',lines:true,highlight:true,motion:false}
export const prefs=observable({...defaults,...JSON.parse(localStorage.getItem('appearance')||'{}')} as typeof defaults)
const systemDark=matchMedia('(prefers-color-scheme:dark)')
function apply(){
 const root=document.documentElement
 root.classList.toggle('dark',prefs.theme==='Dark'||prefs.theme==='System'&&systemDark.matches)
 root.classList.toggle('quiet',prefs.motion)
 for(const [key,value] of Object.entries({size:prefs.size+'px',font:prefs.font+', sans-serif',mono:prefs.mono+', monospace',height:prefs.density==='Compact'?'31px':'41px',vertical:prefs.lines?'var(--line)':'transparent',lineFocus:prefs.highlight?'var(--hover)':'transparent'}))root.style.setProperty('--'+key,value)
 localStorage.setItem('appearance',JSON.stringify(prefs))
}
systemDark.addEventListener('change',apply)
autorun(apply)
export function Shortcuts(){
 return <Dialog id="shortcuts-dialog" title="Keyboard shortcuts"><div className="form-body help"><dl>{Object.entries({'Query history':'Shift + H','Command palette':'K','Run query or selection':'Enter','Save query':'S','Stop query':'.','Preferences':',','Freeze results':'Shift + F','Compare results':'Shift + D','Focus object filter':'/','Close dialog':'Esc'}).map(([label,key])=><div key={label}><dt>{label}</dt><dd>{['/','Esc'].includes(key)?'':mac?'⌘ + ':'Ctrl + '}{key}</dd></div>)}</dl></div></Dialog>
}
export const Preferences=observer(function Preferences(){
 const [section,setSection]=useState<'appearance'|'updates'>('appearance')
 return <Dialog title="Preferences" kind="preferences"><div className="dialog-form"><div className="split"><nav><button className={section==='appearance'?'current':''} onClick={()=>setSection('appearance')}>☼　Appearance</button><button className={section==='updates'?'current':''} onClick={()=>setSection('updates')}>↻　Updates</button><button onClick={()=>app.modal=<Shortcuts/>}>⌨　Shortcuts</button></nav>{section==='updates'?<UpdatesSettings/>:<div className="settings">
 <h3>Appearance</h3><div className="bar">{['Light','Dark','System'].map(n=><button key={n} className={'swatch '+n+(prefs.theme===n?' chosen':'')} onClick={()=>prefs.theme=n}>{n}</button>)}</div>
 {([['font','Interface font',['Geist Variable','Inter Variable','system-ui']],['mono','Editor font',['Geist Mono Variable','IBM Plex Mono','monospace']],['size','Editor size',[12,13,14,15,16,17,18,20]],['density','Row density',['Compact','Comfortable']]] as const).map(([k,label,values])=><label className="across" key={k}><span>{label}</span><select value={prefs[k]} onChange={e=>{if(k==='size')prefs.size=Number(e.target.value);else prefs[k]=e.target.value}}>{values.map(v=><option key={v} value={v}>{String(v).replace(' Variable','')}</option>)}</select></label>)}
 {([['highlight','Highlight current line'],['lines','Show vertical grid lines'],['motion','Reduce motion']] as const).map(([k,label])=><label key={k} className="toggle"><input type="checkbox" checked={prefs[k]} onChange={e=>prefs[k]=e.target.checked}/>{label}</label>)}
 </div>}</div>
 <div className="dialog-actions">{section==='appearance'&&<button className="button aside" onClick={()=>Object.assign(prefs,defaults)}>Restore defaults</button>}<button className="button primary" onClick={app.close}>Done</button></div></div></Dialog>
})
