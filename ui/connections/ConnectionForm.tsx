import {useState,useRef} from 'react'
import type {Config,Driver} from '../../shared/api'
import {Dialog} from '../Dialog'
import {Connection,app} from '../workspace/model'
import {api,message,get} from '../api'
import {engines} from '../demo'
import {Icon,Tool} from '../Icon'

const ports={postgres:'5432',mysql:'3306',mongo:'27017'}
export function connect(p:Connection){return app.connect(p,()=>void editConnection(p,true))}
export async function editConnection(p?:Connection,missing=false){
 try{
 const config=p&&!p.demo&&!missing?await api?.config(p.id):null
 app.modal=<ConnectionForm profile={p} config={config??undefined}/>
 }catch(e){app.toast(message(e))}
}
function ConnectionForm({profile:p,config}:{profile?:Connection;config?:Config}){
 const defaults=config?.settings??{}
 const [driver,choose]=useState<Driver>(p?.driver??'postgres'),[page,go]=useState('general')
 const [uri,setUri]=useState(!!config?.uri),[ssh,setSSH]=useState(!!defaults.ssh),[key,setKey]=useState(defaults.method==='key'),[tls,setTLS]=useState(defaults.tlsMode==='verify')
 const [busy,setBusy]=useState(false),[feedback,say]=useState(p&&!config&&!p.demo?'Re-enter connection details for this session.':'')
 const form=useRef<HTMLFormElement>(null)
 function field(name:string,label:string,required=false,initial='',type='text'){
 const path=['keyFile','ca','cert','certKey'].includes(name)
 const input=<input name={name} required={required} autoComplete={type==='password'?'new-password':'off'} type={type} min={type==='number'?1:undefined} max={type==='number'?name==='timeout'?30:name==='pool'?100:65535:undefined} defaultValue={String(defaults[name]??initial)}/>
 return <label>{label}{path?<span className="file-field">{input}<Tool name="folder" title={'Browse '+label} onClick={async()=>{const file=await api?.pickFile();if(file&&form.current)form.current[name].value=file}}/></span>:input}</label>
 }
 async function submit(save:boolean){
 const el=form.current!
 if(!el.reportValidity())return
 const data=new FormData(el)
 const name=String(data.get('name')).trim()
 if(!name)return say('Enter a connection name.')
 if(p?.demo){p.profile.name=name;app.close();return}
 if(!api)return say('Open Brrr in the desktop app.')
 const uri=String(data.get('uri')??'').trim()
 data.delete('uri');data.delete('name');data.delete('mode')
 const settings={...Object.fromEntries(Array.from(data,([k,v])=>[k,String(v)])),ssh,timeout:Number(data.get('timeout')),pool:Number(data.get('pool'))}
 const tabs=app.tabs.filter(t=>t.profile===p)
 if(save&&tabs.length&&!confirm('Reconnect this profile and close all its tabs? Pending changes will be lost.'))return
 setBusy(true);say('Connecting…')
 try{
 await get('test',{driver,uri,settings})
 if(!save)return say('Connection successful')
 const profile={id:p?.id??crypto.randomUUID(),name,driver}
 const {persistent}=await api.save({...profile,uri,settings})
 if(p)app.remove(tabs)
 const next=new Connection(profile)
 app.profiles.set(profile.id,next);app.close()
 if(!persistent)app.toast('Keyring unavailable. Re-enter details after restart.')
 await connect(next)
 }catch(e){say(message(e))}finally{setBusy(false)}
 }
 async function remove(){
 if(!p||!api||!confirm('Remove '+p.name+' and close its tabs?'))return
 setBusy(true)
 try{await api.remove(p.id);app.remove(app.tabs.filter(t=>t.profile===p));app.profiles.delete(p.id);app.close()}catch(e){say(message(e))}finally{setBusy(false)}
 }
 return <Dialog id="connection-dialog" title={p?'Edit connection':'New connection'} busy={busy}>
 <form id="connection-form" ref={form} onInvalid={e=>go((e.target as HTMLElement).closest('section')?.dataset.panel??'general')} onSubmit={e=>{e.preventDefault();void submit(true)}}>
 {!p?.demo&&<><div id="driver-options">{(Object.keys(engines) as Driver[]).map(d=><button type="button" key={d} className="driver-card" aria-pressed={d===driver} onClick={()=>{const port=form.current!.port;if(port.value===ports[driver])port.value=ports[d];choose(d)}}><Icon name={d} className={'driver-icon '+d}/><span>{engines[d].name}</span></button>)}</div>
 <nav id="config-nav">{Object.entries({general:'General',ssh:'SSH tunnel',tls:'SSL / TLS',advanced:'Advanced'}).map(([id,title])=><button key={id} type="button" data-page={id} aria-pressed={id===page} onClick={()=>go(id)}>{title}</button>)}</nav></>}
 <section data-panel="general" hidden={page!=='general'}>{field('name','Connection name',true,p?.name)}
 {!p?.demo&&<><div className="mode-switch" role="tablist"><button type="button" className={!uri?'active':''} onClick={()=>setUri(false)}>Host &amp; credentials</button><button type="button" className={uri?'active':''} onClick={()=>setUri(true)}>Connection string</button></div>
 <fieldset hidden={uri} disabled={uri}><div className="pair address">{field('host','Host',true,'localhost')}{field('port','Port',true,ports[driver],'number')}</div>
 <div className="pair">{field('user','Username')}{field('password','Password',false,'','password')}</div>
 <div className={driver==='mongo'?'pair':''}>{field('db','Database')}{driver==='mongo'&&field('authSource','Authentication database')}</div></fieldset>
 <fieldset hidden={!uri} disabled={!uri}>{field('uri','Connection string',true,config?.uri)}<small>{engines[driver].sample}</small></fieldset></>}</section>
 {!p?.demo&&<>
 <section data-panel="ssh" hidden={page!=='ssh'}><label className="toggle"><input name="ssh" type="checkbox" checked={ssh} onChange={e=>setSSH(e.target.checked)}/>Connect through SSH</label>
 <fieldset hidden={!ssh} disabled={!ssh}><div className="pair address">{field('jumpHost','SSH host',true)}{field('jumpPort','Port',true,'22','number')}</div>
 <div className="pair">{field('jumpUser','SSH username',true)}<label>Authentication<select name="method" value={key?'key':'password'} onChange={e=>setKey(e.target.value==='key')}><option value="password">Password</option><option value="key">Private key</option></select></label></div>
 {key?<>{field('keyFile','Private key file',true)}{field('passphrase','Passphrase',false,'','password')}</>:field('jumpPassword','SSH password',true,'','password')}
 {field('fingerprint','Host key fingerprint')}<small>Leave blank to use ~/.ssh/known_hosts.</small></fieldset></section>
 <section data-panel="tls" hidden={page!=='tls'}><label>Transport security<select name="tlsMode" value={tls?'verify':'default'} onChange={e=>setTLS(e.target.value==='verify')}><option value="default">Use driver or connection string settings</option><option value="verify">Require TLS and verify server identity</option></select></label>
 <fieldset hidden={!tls} disabled={!tls}>{field('ca','CA certificate')}{field('serverName','Server name')}{field('cert','Client certificate')}{field('certKey','Client private key')}</fieldset></section>
 <section data-panel="advanced" hidden={page!=='advanced'}><div className="pair">{field('timeout','Timeout (seconds)',true,'10','number')}{field('pool','Max connections',true,'4','number')}</div></section></>}
 <div id="form-feedback" data-tone={feedback==='Connection successful'?'ok':feedback==='Connecting…'?'busy':feedback?'err':undefined} role="status">{feedback}</div><div className="dialog-actions">
 {p&&!p.demo&&<button type="button" className="button danger" id="remove" disabled={busy} onClick={remove}>Remove</button>}
 {!p?.demo&&<button type="button" id="test" className="button" disabled={busy} onClick={()=>submit(false)}>Test connection</button>}
 <button className="button primary" id="save" disabled={busy}>{p?.demo?'Save':'Save & connect'}</button></div>
 </form></Dialog>
}
