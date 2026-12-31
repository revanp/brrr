import {useLayoutEffect,useRef,useState,type FormEvent,type ReactNode} from 'react'
import type {Config,Driver} from '../../shared/api'
import {Dialog} from '../Dialog'
import {Connection,app} from '../workspace/model'
import {api,ask,message,get} from '../api'
import {engines,isLocal} from '../engines'
import {Icon,Tool} from '../Icon'
import {engineOf,explain,suggestName} from './explain'
import {Fold} from './Fold'
import {Combo} from '../tables/Combo'

const ports={postgres:'5432',mysql:'3306',mongo:'27017',sqlite:'',csv:''}
const users={postgres:'e.g. postgres',mysql:'e.g. root',mongo:'Leave blank if there’s no login',sqlite:'',csv:''}
const fileName=(path:string)=>path.replace(/[\\/]+$/,'').split(/[\\/]/).at(-1)!.replace(/\.\w+$/,'')
type Feedback={tone:'ok'|'busy'|'err';text:string;detail?:string}
export function connect(p:Connection){return app.connect(p,()=>void editConnection(p,true))}
export async function editConnection(p?:Connection,missing=false,driver?:Driver,folder?:string){
 try{
 const config=p&&!missing?await api?.config(p.id):null
 app.modal=<ConnectionForm profile={p} config={config??undefined} initialDriver={driver} initialFolder={folder}/>
 }catch(e){app.toast(message(e))}
}
function ConnectionForm({profile:p,config,initialDriver='postgres',initialFolder=''}:{profile?:Connection;config?:Config;initialDriver?:Driver;initialFolder?:string}){
 const defaults=config?.settings??{}
 const [driver,choose]=useState<Driver>(p?.driver??initialDriver)
 const [uri,setUri]=useState(!!config?.uri),[ssh,setSSH]=useState(!!defaults.ssh),[key,setKey]=useState(defaults.method==='key'),[tls,setTLS]=useState(defaults.tlsMode==='verify')
 const [busy,setBusy]=useState(false),[feedback,say]=useState<Feedback|undefined>(p&&!config?{tone:'busy',text:'Please enter the details again. They couldn’t be read from your system keyring.'}:undefined)
 const [folder,setFolder]=useState(p?.folder??initialFolder)
 const form=useRef<HTMLFormElement>(null)
 const local=isLocal(driver)
 const [suggested,suggest]=useState(local?fileName(String(defaults.file??''))||engines[driver].name:suggestName(engines[driver].name,'localhost',''))
 useLayoutEffect(()=>{(form.current!.querySelector<HTMLInputElement>(uri?'[name=uri]':'[name=user]'))?.focus()},[uri])
 function pick(d:Driver){
 const port=form.current!.port
 if(!port.value||port.value===ports[driver])port.value=ports[d]||ports.postgres
 choose(d);refresh(d)
 }
 function refresh(d:Driver){
 const el=form.current!
 if(isLocal(d))return suggest(fileName(el.file.value)||engines[d].name)
 suggest(suggestName(engines[d].name,el.host.value.trim(),el.db.value.trim(),uri?el.uri.value.trim():''))
 }
 function edited(e:FormEvent){
 const target=e.target as HTMLInputElement
 const found=target.name==='uri'?engineOf(target.value):undefined
 if(found&&found!==driver)pick(found);else refresh(driver)
 if(!busy)say(undefined)
 }
 function field(name:string,label:string,{required=false,initial='',type='text',placeholder='',hint}:{required?:boolean;initial?:string;type?:string;placeholder?:string;hint?:ReactNode}={}){
 const path=['keyFile','ca','cert','certKey'].includes(name)
 const input=<input name={name} placeholder={placeholder} required={required} autoComplete={type==='password'?'new-password':'off'} type={type} min={type==='number'?1:undefined} max={type==='number'?name==='timeout'?30:name==='pool'?100:65535:undefined} defaultValue={String(defaults[name]??initial)}/>
 return <label>{label}{path?<span className="file-field">{input}<Tool name="folder" title={'Browse '+label} onClick={async()=>{const file=await api?.pickFile();if(file&&form.current)form.current[name].value=file}}/></span>:input}{hint&&<small>{hint}</small>}</label>
 }
 function choice(name:string,label:string,options:[string,string][],hint?:string){
 return <label>{label}<select name={name} defaultValue={String(defaults[name]??'')}>{options.map(([value,text])=><option key={value} value={value}>{text}</option>)}</select>{hint&&<small>{hint}</small>}</label>
 }
 async function browse(folder=false){
 const path=await api?.pickFile(folder)
 if(!path||!form.current)return
 form.current.file.value=path;refresh(driver);say(undefined)
 }
 async function submit(save:boolean){
 const el=form.current!
 if(!el.reportValidity())return
 const data=new FormData(el)
 const name=String(data.get('name')).trim()||suggested
 if(!api)return say({tone:'err',text:'Open Brrr in the desktop app to connect.'})
 const uri=String(data.get('uri')??'').trim()
 data.delete('uri');data.delete('name')
 const settings=local?Object.fromEntries(Array.from(data,([k,v])=>[k,String(v)])):{...Object.fromEntries(Array.from(data,([k,v])=>[k,String(v)])),ssh,tlsMode:tls?'verify':'default',timeout:Number(data.get('timeout')),pool:Number(data.get('pool'))}
 const tabs=app.tabs.filter(t=>t.profile===p)
 if(save&&tabs.length&&!await ask('Reconnect this profile and close all its tabs? Pending changes will be lost.'))return
 setBusy(true);say({tone:'busy',text:'Knocking on the door…'})
 try{
 await get('test',{driver,uri,settings})
 if(!save)return say({tone:'ok',text:'It works! Save it to start exploring.'})
 const profile={id:p?.id??crypto.randomUUID(),name,driver,folder:folder.trim()||undefined}
 if(!await app.releaseTabs(tabs))return
 const {persistent}=await api.save({...profile,uri,settings})
 if(p)app.remove(tabs)
 app.keepFolders()
 const next=new Connection(profile)
 if(api.safety)next.safety=await api.safety(profile.id)
 app.profiles.set(profile.id,next);app.firstRun=false;app.close()
 if(!persistent)app.toast('Keyring unavailable. Re-enter details after restart.')
 await connect(next)
 }catch(e){say(local?{tone:'err',text:message(e)}:{tone:'err',text:explain(message(e)),detail:message(e)})}finally{setBusy(false)}
 }
 async function remove(){
 if(!p)return
 setBusy(true)
 try{if(await app.forget(p))app.close()}catch(e){say({tone:'err',text:'We couldn’t remove this connection.',detail:message(e)})}finally{setBusy(false)}
 }
 return <Dialog id="connection-dialog" title={p?'Edit connection':'Connect a database'} busy={busy}>
 <form className="dialog-form" id="connection-form" ref={form} onInput={edited} onInvalid={e=>{const more=(e.target as HTMLElement).closest('details');if(more)more.open=true}} onSubmit={e=>{e.preventDefault();void submit(true)}}>
 <div className="form-body">
 <div id="driver-options">{(Object.keys(engines) as Driver[]).map(d=><button type="button" key={d} className="driver-card" aria-pressed={d===driver} onClick={()=>pick(d)}><Icon name={d} className={'driver-icon '+d}/><span>{engines[d].name}</span></button>)}</div>
 {!p&&<p>{driver==='csv'?'Query your files with SQL. Brrr reads a copy and never changes the files.':driver==='sqlite'?'Choose a database file on this computer.':'Fill in what you know, or ask whoever set up the database.'}</p>}
 <fieldset hidden={!local} disabled={!local}><label>{driver==='csv'?'File or folder':'Database file'}<span className="file-field"><input name="file" required autoComplete="off" spellCheck={false} defaultValue={String(defaults.file??'')}/><Tool name="file" title="Browse files" onClick={()=>browse()}/>{driver==='csv'&&<Tool name="folder" title="Browse folders" onClick={()=>browse(true)}/>}</span>
 <small>{driver==='csv'?'With a folder, every CSV and TSV file in it becomes a table.':'It usually ends in .db, .sqlite or .sqlite3.'}</small></label>
 {driver==='csv'&&<div className="more"><Fold title="How to read the files" note="Detected for each file" open={!!(defaults.delimiter||defaults.header||defaults.types)}><div>
 {choice('delimiter','Columns are separated by',[['','Detect'],[',','Commas'],[';','Semicolons'],['tab','Tabs'],['|','Vertical bars']])}
 {choice('header','First row',[['','Detect'],['yes','Holds the column names'],['no','Is data']])}
 {choice('types','Column types',[['','Detect numbers'],['text','Read everything as text']],'Codes such as 007 always stay text.')}</div></Fold></div>}</fieldset>
 <fieldset hidden={local} disabled={local}><div className="mode-switch"><button type="button" aria-pressed={!uri} onClick={()=>setUri(false)}>Enter details</button><button type="button" aria-pressed={uri} onClick={()=>setUri(true)}>Paste a connection string</button></div>
 <fieldset hidden={uri} disabled={uri}><div className="pair address">{field('host','Host',{required:true,initial:'localhost',hint:'Use localhost if it runs on this computer.'})}{field('port','Port',{required:true,initial:ports[driver],type:'number'})}</div>
 <div className="pair">{field('user','Username',{placeholder:users[driver]})}{field('password','Password',{type:'password',hint:'Kept in your system keyring.'})}</div>
 <div className={driver==='mongo'?'pair':''}>{field('db','Database',{placeholder:'Optional',hint:'Leave blank to choose after connecting.'})}{driver==='mongo'&&field('authSource','Login database',{placeholder:'Optional',hint:'Where your user was created, usually admin.'})}</div></fieldset>
 <fieldset hidden={!uri} disabled={!uri}>{field('uri','Connection string',{required:true,initial:config?.uri,placeholder:engines[driver].sample,hint:<>Looks like <code>{engines[driver].sample}</code></>})}</fieldset></fieldset>
 {field('name','Name this connection',{initial:p?.name,placeholder:suggested,hint:'Optional. This is how it appears in your list.'})}
 <label>Folder<Combo label="Folder" placeholder="No folder" value={folder} onChange={setFolder} options={app.folders}/><small>Optional. Groups connections, like staging and production of one project.</small></label>
 <fieldset hidden={local} disabled={local}><div className="more"><Fold title="Connect through SSH" note={ssh?'On':'For databases you can only reach through another server'} open={!!defaults.ssh}><div>
 <label className="toggle"><input name="ssh" type="checkbox" checked={ssh} onChange={e=>setSSH(e.target.checked)}/>Use an SSH tunnel</label>
 <fieldset hidden={!ssh} disabled={!ssh}><div className="pair address">{field('jumpHost','SSH host',{required:true})}{field('jumpPort','Port',{required:true,initial:'22',type:'number'})}</div>
 <div className="pair">{field('jumpUser','SSH username',{required:true})}<label>Sign in with<select name="method" value={key?'key':'password'} onChange={e=>setKey(e.target.value==='key')}><option value="password">Password</option><option value="key">Private key</option></select></label></div>
 {key?<>{field('keyFile','Private key file',{required:true})}{field('passphrase','Passphrase',{type:'password',hint:'Only if your key has one.'})}</>:field('jumpPassword','SSH password',{required:true,type:'password'})}
 {field('fingerprint','Host key fingerprint',{placeholder:'Optional',hint:'If blank, the server must be listed in ~/.ssh/known_hosts.'})}</fieldset></div></Fold>
 <Fold title="Secure connection" note={tls?'On':'Require TLS and check the server’s certificate'} open={defaults.tlsMode==='verify'}><div>
 <label className="toggle"><input type="checkbox" checked={tls} onChange={e=>setTLS(e.target.checked)}/>Require TLS and verify the server</label>
 <fieldset hidden={!tls} disabled={!tls}>{field('ca','CA certificate',{placeholder:'Optional',hint:'Only if your provider gave you one.'})}{field('serverName','Server name',{placeholder:'Optional',hint:'Only if the certificate names something other than the host.'})}{field('cert','Client certificate',{placeholder:'Optional'})}{field('certKey','Client private key',{placeholder:'Optional'})}</fieldset></div></Fold>
 <Fold title="Limits" note="Timeout and number of connections"><div className="pair">{field('timeout','Timeout (seconds)',{required:true,initial:'10',type:'number'})}{field('pool','Max connections',{required:true,initial:'4',type:'number'})}</div></Fold></div></fieldset>
 </div>
 <div id="form-feedback" data-tone={feedback?.tone} role="status">{feedback&&<><strong>{feedback.text}</strong>{feedback.detail&&<Fold title="Technical details"><code>{feedback.detail}</code></Fold>}</>}</div>
 <div className="dialog-actions">
 {p&&<button type="button" className="button danger aside" id="remove" disabled={busy} onClick={remove}>Remove</button>}
 <button type="button" id="test" className={'button'+(p?'':' aside')} disabled={busy} onClick={()=>submit(false)}>Test connection</button>
 <button className="button primary" id="save" disabled={busy}>{busy?'Connecting…':'Save & connect'}</button></div>
 </form></Dialog>
}
