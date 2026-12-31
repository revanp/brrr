import {Preferences} from './Preferences'
import {releaseAction,newerVersion} from '../../shared/updates'
import {when,makeAutoObservable} from 'mobx'
import {observer} from 'mobx-react-lite'
import type {UpdateInfo,UpdateProgress} from '../../shared/api'
import {formatBytes,shouldNotifyUpdate,updatePercent} from '../../shared/updates'
import {api,message} from '../api'
import {Dialog} from '../Dialog'
import {app} from './model'
import {leave} from './Leave'

const AUTO_CHECK_KEY='updates.autoCheck'
const SKIPPED_KEY='updates.skipped'

class UpdateManager{
 version=''
 available:UpdateInfo|null=null
 checking=false
 installing=false
 progress:UpdateProgress|null=null
 error=''
 status=''
 checkedAt=''
 autoCheck=true
 skipped=''
 unlisten?:()=>void

 constructor(){
  makeAutoObservable(this,{unlisten:false},{autoBind:true})
  if(typeof localStorage!=='undefined'){
   this.autoCheck=localStorage.getItem(AUTO_CHECK_KEY)!=='false'
   this.skipped=localStorage.getItem(SKIPPED_KEY)??''
  }
 }

 async init(){
  if(!api)return
  try{
   this.version=await api.appVersion()
  }catch{
   return
  }
  if(this.autoCheck){
   void this.check(false)
  }
 }

 setAutoCheck(enabled:boolean){
  this.autoCheck=enabled
  if(typeof localStorage!=='undefined'){
   localStorage.setItem(AUTO_CHECK_KEY,String(enabled))
  }
 }

 skip(version:string){
  this.skipped=version
  if(typeof localStorage!=='undefined'){
   localStorage.setItem(SKIPPED_KEY,version)
  }
  app.close()
 }

 async check(manual=false){
  if(!api||this.checking||this.installing)return
  this.checking=true
  this.error=''
  if(manual)this.status='Checking for updates…'
  try{
   const info=await api.checkUpdate()
   this.checkedAt=new Date().toLocaleTimeString()
   this.available=info
   if(info){
    this.status=`Update v${info.version} is available.`
    if(shouldNotifyUpdate(info,this.skipped,manual)){
     app.toast(`Update v${info.version} available. Click the badge below to update.`)
    }
   }else{
    this.status=this.version?`Brrr v${this.version} is up to date.`:'You are up to date.'
   }
  }catch(e){
   this.error=manual?message(e):''
   this.status=''
  }finally{
   this.checking=false
  }
 }

 async install(){
  // Restarting closes every tab.
  if(!api||this.installing||!await leave(app.tabs))return
  app.remember()
  this.installing=true
  this.error=''
  this.progress={downloaded:0,total:null,stage:'downloading'}
  this.unlisten=await api.onUpdateProgress((p)=>{
   this.progress=p
  })
  try{
   await api.installUpdate()
  }catch(e){
   this.error=message(e)
   this.installing=false
   this.progress=null
  }finally{
   this.unlisten?.()
   this.unlisten=undefined
  }
 }

 get showBadge(){
  return !!this.available&&this.available.version!==this.skipped
 }
}

export const updates=new UpdateManager()

export const UpdateDialog=observer(function UpdateDialog(){
 const info=updates.available
 const percent=updatePercent(updates.progress)
 const stage=updates.progress?.stage
 return <Dialog id="update-dialog" title={info?`Update available: v${info.version}`:'Updates'} busy={updates.installing}><div className="dialog-form">
  <div className="form-body">
   {info?<p className="update-versions">Current version <strong>v{info.currentVersion}</strong> · New version <strong>v{info.version}</strong></p>:<p>No pending update found.</p>}
   {info?.body&&<pre className="update-notes">{info.body}</pre>}
   {updates.installing&&<div className="update-progress">
    <div className="update-progress-label">
     <span>{stage==='restarting'?'Restarting…':stage==='installing'?'Installing update…':'Downloading update…'}</span>
     <span>{stage==='downloading'&&updates.progress?`${formatBytes(updates.progress.downloaded)}${updates.progress.total?' / '+formatBytes(updates.progress.total):''}${percent!==null?' ('+percent+'%)':''}`:''}</span>
    </div>
    <div className="update-progress-track"><div className="update-progress-bar" style={{width:percent!==null?percent+'%':stage==='downloading'?'20%':'100%'}}/></div>
   </div>}
   {updates.error&&<small className="danger">{updates.error}</small>}
  </div>
  <div className="dialog-actions">
   {info&&<button className="button aside" disabled={updates.installing} onClick={()=>updates.skip(info.version)}>Skip this version</button>}
   <button className="button" disabled={updates.installing} onClick={app.close}>Later</button>
   {info&&<button className="button primary" disabled={updates.installing} onClick={()=>void updates.install()}>{updates.installing?'Updating…':'Update & restart'}</button>}
  </div></div>
 </Dialog>
})

export const UpdatesSettings=observer(function UpdatesSettings(){
 return <div className="settings">
  <h3>Updates</h3><button className="button" onClick={()=>app.modal=<WhatsNew/>}>What’s New</button>
  <p className="update-meta">Installed version: <strong>{updates.version?'v'+updates.version:'Unknown (dev/web)'}</strong></p>
  <label className="toggle"><input type="checkbox" checked={updates.autoCheck} onChange={e=>updates.setAutoCheck(e.target.checked)}/>Check for updates automatically</label>
  {updates.status&&<p className="update-meta">{updates.status}{updates.checkedAt&&` (checked at ${updates.checkedAt})`}</p>}
  {updates.error&&<small className="danger">{updates.error}</small>}
  <div className="bar">
   <button className="button" disabled={updates.checking||updates.installing} onClick={()=>void updates.check(true)}>{updates.checking?'Checking…':'Check for updates'}</button>
   {updates.available&&<button className="button primary" onClick={()=>app.modal=<UpdateDialog/>}>View update v{updates.available.version}</button>}
  </div>
 </div>
})

const releases=[
 {version:'0.7.0',items:[
 ['Manual commit','Keep a SQL session in one tab. Check results across runs, then commit or roll back.'],
 ['Run in transaction','Run a selection or script together. An error closes the session and discards uncommitted changes.']
 ]},
 {version:'0.6.0',items:[
 ['MCP Server','Pair an agent with selected connections, review activity and open draft queries.'],
 ['Connection safety','Label environments and restrict writes to a profile.'],
 ['Data grid','Follow related rows, paste cells and review changes before saving.'],
 ['Workspace','Restore tables and saved queries after reconnecting. Run the statement at the cursor with Ctrl or Cmd + Shift + Enter.'],
 ['macOS','Update & restart waits for the old process to exit before reopening Brrr.']
 ]}
]
export function WhatsNew({since}:{since?:string}){
 const notes=releases.filter(r=>!newerVersion(r.version,updates.version)&&(!since||newerVersion(r.version,since)))
 return <Dialog title={'What’s New in Brrr v'+updates.version}><div className="dialog-form">
 <div className="form-body">{notes.map(r=><section key={r.version}>
 {notes.length>1&&<h3>v{r.version}</h3>}
 {r.items.map(([title,body])=><p key={title}><strong>{title}</strong><br/>{body}</p>)}</section>)}
 {!notes.length&&<p>Brrr was updated to v{updates.version}.</p>}</div>
 <div className="dialog-actions"><button className="button aside" onClick={()=>app.modal=<Preferences initial="agents"/>}>Set up MCP</button><button className="button primary" onClick={app.close}>Got it</button></div></div></Dialog>
}
export function announce(){
 const seen=localStorage.getItem('updates.seen')
 const action=releaseAction(updates.version,seen,app.firstRun)
 if(action==='skip')return
 if(action==='baseline'){localStorage.setItem('updates.seen',updates.version);return}
 when(()=>!app.modal&&!app.prompt&&!app.welcome,()=>{
 app.modal=<WhatsNew since={seen??undefined}/>
 localStorage.setItem('updates.seen',updates.version)
 })
}
