import {useEffect,useState,type FormEvent} from 'react'
import {observer} from 'mobx-react-lite'
import {Dialog} from '../Dialog'
import {Icon,Tool} from '../Icon'
import {ask,message} from '../api'
import {Code} from '../editor/Editor'
import {Confirm} from '../tables/ActionForm'
import {Combo} from '../tables/Combo'
import {Options} from '../tables/Fields'
import {app,isView,type Tab} from '../workspace/model'
import {choices,flagsOf,label,limitsOf,mongoRoles,mongoServerRoles,place,type Account,type Grant,type Member} from './access'
import {Access,type Section} from './changes'

const SHOWN=100
const kinds:Record<Grant['kind'],string>={server:'Server',database:'Database',schema:'Schema',table:'Table or view',tables:'All tables in a schema',sequence:'Sequence',routine:'Routine'}
const has=(value:string,search:string)=>value.toLowerCase().includes(search.trim().toLowerCase())

function Drop({access}:{access:Access}){
 const name=access.before!.name,[typed,type]=useState(''),[error,fail]=useState(''),[busy,lock]=useState(false)
 async function submit(e:FormEvent){
 e.preventDefault()
 if(busy||typed!==name)return
 lock(true);fail('')
 try{await access.drop();app.close()}catch(err){fail(message(err));lock(false)}
 }
 return <Dialog id="action-dialog" title="Drop user" busy={busy}><form className="dialog-form" id="action-form" onSubmit={submit}>
 <div className="form-body"><p><strong>{access.key}</strong> can’t sign in anymore, and its privileges are gone. {access.driver==='postgres'?'The server refuses while it still owns something or has privileges.':'What it made stays.'}</p><Confirm name={name} noun="drop it" value={typed} onChange={type}/></div>
 <div id="form-feedback" data-tone="err" role="status">{error&&<><strong>We couldn’t drop it.</strong><code>{error}</code></>}</div>
 <div className="dialog-actions"><button type="button" className="button aside" id="cancel" disabled={busy} onClick={app.close}>Cancel</button><button className="button destructive" id="apply" disabled={busy||typed!==name}>{busy?'Dropping…':'Drop'}</button></div></form></Dialog>
}
const General=observer(function General({access,a}:{access:Access;a:Account}){
 const {driver,before}=access,fresh=!before,host=driver==='mysql'&&!(a.role&&access.server?.maria)
 return <div className="design-form">
 <label>Name<input name="name" autoComplete="off" spellCheck={false} disabled={!fresh&&(driver==='mongo'||driver==='mysql'&&a.role)} value={a.name} onChange={e=>{a.name=e.target.value}}/></label>
 {host&&<label>Host<input name="host" autoComplete="off" spellCheck={false} disabled={!fresh&&a.role} value={a.host} onChange={e=>{a.host=e.target.value}}/><small>Where it may sign in from. % means anywhere.</small></label>}
 {driver==='mongo'&&<label>Database<select name="host" disabled={!fresh} value={a.host} onChange={e=>{a.host=e.target.value}}><Options values={[...new Set(['admin',a.host,...app.active?.profile.databases??[]])]}/></select><small>Where it signs in. Its roles can be about other databases.</small></label>}
 {!(driver==='mysql'&&a.role)&&<label className={driver==='postgres'?undefined:'whole'}>Password<input type="password" name="password" autoComplete="new-password" placeholder={fresh?'':'Leave empty to keep it'} value={a.password} onChange={e=>{a.password=e.target.value}}/></label>}
 {driver==='postgres'&&<>{flagsOf.map(([key,,title])=><label key={key} className="toggle"><input type="checkbox" name={key} checked={!!a.flags[key]} onChange={e=>{a.flags[key]=e.target.checked}}/>{title}</label>)}
 <label>Connections at once<input name="limit" inputMode="numeric" autoComplete="off" placeholder="no limit" value={a.values.limit??''} onChange={e=>{a.values.limit=e.target.value}}/></label>
 <label>Password works until<input name="until" autoComplete="off" placeholder="forever" value={a.values.until??''} onChange={e=>{a.values.until=e.target.value}}/><small>For example 2030-12-31 18:00.</small></label>
 <label className="whole">Comment<textarea name="comment" rows={2} value={a.comment} onChange={e=>{a.comment=e.target.value}}/></label></>}
 {driver==='mysql'&&!a.role&&<label className="toggle whole"><input type="checkbox" name="locked" checked={!!a.flags.locked} onChange={e=>{a.flags.locked=e.target.checked}}/>Locked, so it can’t sign in</label>}
 {a.notes.length>0&&<div className="whole"><small>Brrr leaves these as they are:</small>{a.notes.map(n=><code className="raw" key={n}>{n}</code>)}</div>}</div>
})
const Advanced=observer(function Advanced({access,a}:{access:Access;a:Account}){
 const {plugin='',ssl=''}=a.values
 return <div className="design-form">
 {!access.server?.maria&&<label>Sign-in method<select name="plugin" value={plugin} onChange={e=>{a.values.plugin=e.target.value}}>{!access.before&&<option value="">Default of the server</option>}<Options values={[...new Set([...(plugin?[plugin]:[]),'caching_sha2_password','sha256_password','mysql_native_password'])]}/></select><small>Changing it needs the password again.</small></label>}
 <label>Encrypted connection<select name="ssl" value={ssl} disabled={ssl==='other'} onChange={e=>{a.values.ssl=e.target.value}}><option value="">Not required</option><option value="SSL">Required</option><option value="X509">Required, with a certificate</option>{ssl==='other'&&<option value="other">A certain certificate</option>}</select></label>
 {limitsOf.map(([key,,title])=><label key={key}>{title}<input name={key} inputMode="numeric" autoComplete="off" placeholder="no limit" value={a.values[key]??''} onChange={e=>{a.values[key]=e.target.value}}/></label>)}</div>
})
/** Roles this account has, or accounts that have this role. */
const Members=observer(function Members({access,list,given}:{access:Access;list:Member[];given:boolean}){
 const {driver,accounts,before,after}=access,[search,set]=useState('')
 const mine=(x:{name:string;host:string})=>x.name===before?.name&&x.host===before.host
 const people=[...accounts.filter(x=>!mine(x)&&(!given||driver==='postgres'||x.role)),...list.filter(m=>!accounts.some(x=>x.name===m.name&&x.host===m.host))]
 const shown=people.filter(x=>has(label(x,driver),search)),find=(x:{name:string;host:string})=>list.findIndex(m=>m.name===x.name&&m.host===x.host)
 return <><div className="bar"><p className="design-about">{given?'It can do everything these roles can.':'These can do everything this role can.'}</p>{people.length>10&&<input className="narrow" aria-label="Filter" placeholder="Filter…" value={search} onChange={e=>set(e.target.value)}/>}</div>
 {given&&driver==='mysql'&&!after?.role&&(access.server?.maria?<p className="design-about">On MariaDB a role only works after SET ROLE, or once it’s the default role.</p>:<label className="access-check"><input type="checkbox" name="starts" checked={!!after?.flags.starts} onChange={e=>{after!.flags.starts=e.target.checked}}/>Use all of them right after signing in</label>)}
 {!people.length?<p className="design-about">There are no {given?'roles':'other users'} yet.</p>:<table className="access-members"><thead><tr><th>{given?'Role':'User or role'}</th><th>Can give it to others</th></tr></thead><tbody>
 {shown.slice(0,SHOWN).map(x=>{const i=find(x),name=label(x,driver);return <tr key={name}><td><label className="access-check"><input type="checkbox" checked={i>=0} onChange={()=>{if(i>=0)list.splice(i,1);else list.push({name:x.name,host:x.host,admin:false})}}/>{name}</label></td><td><input type="checkbox" aria-label={'Can give it to others: '+name} disabled={i<0} checked={!!list[i]?.admin} onChange={e=>{list[i].admin=e.target.checked}}/></td></tr>})}</tbody></table>}
 {shown.length>SHOWN&&<p className="design-about">{shown.length-SHOWN} more. Filter to find them.</p>}</>
})
const Checks=observer(function Checks({access,g}:{access:Access;g:Grant}){
 // Fixed while it's on screen, so that a box doesn't disappear when it's unticked.
 const [known]=useState(()=>choices(access.server!,g)),mysql=access.driver==='mysql',all=known.every(p=>g.privileges.includes(p)),passing=g.pass.length>0
 const change=(privileges:string[])=>{g.privileges=privileges;g.pass=mysql&&passing?privileges.length?[...privileges]:['GRANT OPTION']:g.pass.filter(p=>privileges.includes(p))}
 return <><div className="access-privileges">{known.map(p=><label key={p} className="access-check"><input type="checkbox" checked={g.privileges.includes(p)} onChange={e=>change(e.target.checked?[...g.privileges,p]:g.privileges.filter(x=>x!==p))}/>{p}</label>)}</div>
 <div className="access-all"><button type="button" onClick={()=>change(all?[]:[...known])}>{all?'Clear all':'Choose all'}</button><label className="access-check"><input type="checkbox" checked={passing} disabled={!mysql&&!g.privileges.length} ref={el=>{if(el)el.indeterminate=!mysql&&passing&&g.pass.length<g.privileges.length}} onChange={e=>{g.pass=e.target.checked?g.privileges.length?[...g.privileges]:['GRANT OPTION']:[]}}/>Can give these to others</label></div></>
})
const Privileges=observer(function Privileges({t,access,a}:{t:Tab;access:Access;a:Account}){
 const {profile:p}=t,mysql=access.driver==='mysql',[kind,sort]=useState<Grant['kind']>(mysql?'database':'schema'),[within,choose]=useState(''),[name,pick]=useState(''),[search,set]=useState('')
 const [added,add]=useState<Grant>()
 const outer=mysql?p.databases:p.schemas.get(t.database)??[],here=p.objects.get(mysql?within:t.database)?.filter(o=>mysql||o.schema===within)
 useEffect(()=>{if(mysql&&within&&kind==='table'&&!p.objects.has(within))p.load(within).catch(e=>app.toast(message(e)))},[mysql,within,kind,p])
 const title=(g:Grant)=>g.kind==='routine'&&g.on?g.on:[g.schema,g.name].filter(Boolean).join('.')
 const rows=a.grants.filter(g=>g.kind!=='server'&&has(title(g),search))
 const needs=kind!=='database'||mysql,ready=(!needs||!!within)&&(kind!=='table'||!!name)
 function start(){
 const g:Grant={kind,schema:kind==='database'&&!mysql?'':within,name:kind==='table'?name:kind==='database'&&!mysql?t.database:'',privileges:[],pass:[]}
 if(mysql)g.on=place(access.server!,g)
 const there=a.grants.find(x=>x.kind===g.kind&&x.schema===g.schema&&x.name===g.name)
 if(!there)a.grants.unshift(g)
 add(there??a.grants[0]);set('');pick('')
 }
 return <><div className="access-add"><select aria-label="Kind" value={kind} onChange={e=>{sort(e.target.value as Grant['kind']);pick('')}}>{(mysql?['database','table'] as const:['database','schema','table','tables'] as const).map(k=><option key={k} value={k}>{kinds[k]}</option>)}</select>
 {needs&&<select aria-label={mysql?'Database':'Schema'} value={within} onChange={e=>{choose(e.target.value);pick('')}}><option value="">{mysql?'Choose a database':'Choose a schema'}</option><Options values={outer}/></select>}
 {kind==='table'&&<select aria-label="Table or view" value={name} disabled={!within} onChange={e=>pick(e.target.value)}><option value="">{within&&!here?'Loading…':'Choose a table'}</option><Options values={(here??[]).map(o=>o.name)}/></select>}
 <button type="button" className="button" id="add-place" disabled={!ready} onClick={start}><Icon name="plus"/>Add</button>
 {a.grants.length>5&&<input className="narrow" aria-label="Filter" placeholder="Filter…" value={search} onChange={e=>set(e.target.value)}/>}</div>
 {!rows.length&&<p className="design-about">{search?'Nothing found.':'Nothing is given to it directly'+(mysql?'.':' in '+t.database+'.')+(search?'':' It can still have privileges through its roles'+(mysql?', or for the whole server.':', or because it owns something.'))}</p>}
 {rows.slice(0,SHOWN).map(g=><details key={[g.kind,g.on??'',g.schema,g.name].join('\n')} className="access-place" open={g===added||rows.length===1||undefined}><summary><Icon name={g.kind==='table'?here?.some(o=>o.name===g.name&&isView(o))?'columns':'table':g.kind==='database'?'database':'folder'}/><strong>{title(g)||t.database}</strong><span>{kinds[g.kind]}</span><small>{g.privileges.length?choices(access.server!,g).every(x=>g.privileges.includes(x))?'Everything':g.privileges.slice(0,4).join(', ')+(g.privileges.length>4?' and '+(g.privileges.length-4)+' more':''):'Nothing'}</small></summary><Checks access={access} g={g}/></details>)}
 {rows.length>SHOWN&&<p className="design-about">{rows.length-SHOWN} more. Filter to find them.</p>}</>
})
const Roles=observer(function Roles({t,a}:{t:Tab;a:Account}){
 return <><div className="bar"><p className="design-about">What it may do, per database. Roles for the whole server belong to admin.</p><button type="button" className="button" id="add-role" onClick={()=>a.roles.push({role:'',db:a.host})}><Icon name="plus"/>Add role</button></div>
 {!!a.roles.length&&<table><thead><tr><th>Role</th><th>Database</th><th/></tr></thead><tbody>{a.roles.map((r,i)=><tr key={i}><td><Combo label="Role" value={r.role} options={r.db==='admin'?[...mongoRoles,...mongoServerRoles]:mongoRoles} onChange={value=>{r.role=value}}/></td>
 <td><Combo label="Database" value={r.db} options={[...new Set(['admin',...t.profile.databases])]} onChange={value=>{r.db=value}}/></td><td><div className="row-tools"><Tool name="x" title="Remove this role" onClick={()=>{a.roles.splice(i,1)}}/></div></td></tr>)}</tbody></table>}</>
})
const Editor=observer(function Editor({t,access,a}:{t:Tab;access:Access;a:Account}){
 const {driver,section,before,busy,readonly,plan}=access
 const server=a.grants.find(g=>g.kind==='server')
 useEffect(()=>{if(section==='server'&&!server)a.grants.unshift({kind:'server',on:'*.*',schema:'',name:'',privileges:[],pass:[]})},[section,server,a])
 const mine=before&&(label(before,driver)===access.me||driver==='postgres'&&before.name===access.me)
 function body(){
 if(section==='advanced')return <Advanced access={access} a={a}/>
 if(section==='of')return <Members access={access} list={a.memberOf} given/>
 if(section==='members')return <Members access={access} list={a.members} given={false}/>
 if(section==='server')return server?<><p className="design-about">These count for every database on the server.</p><Checks access={access} g={server}/></>:null
 if(section==='privileges')return <Privileges t={t} access={access} a={a}/>
 if(section==='roles')return <Roles t={t} a={a}/>
 if(section==='sql')return plan.problem?<p className="design-about">{plan.problem} Then it shows up here.</p>:!plan.steps.length?<p className="design-about">You haven’t changed anything yet.</p>:<><p className="design-about">This is what {before?'Save changes':'Create'} will run. The password stays hidden.</p><Code key={plan.steps.map(s=>s.shown).join('\n')} driver={driver} text={plan.steps.map(s=>s.shown).join('\n')}/></>
 return <General access={access} a={a}/>
 }
 return <><div className="design-head"><Icon name={a.role?'folder':'user'}/><strong className="access-name">{before?access.key:a.name.trim()||(a.role?'New role':'New user')}</strong>
 <span className="design-actions">{before&&!readonly&&<button className="button" id="drop-user" disabled={busy||!!mine} title={mine?'You’re signed in as this one':undefined} onClick={()=>{app.modal=<Drop access={access}/>}}>Drop</button>}
 {!readonly&&<button className="button primary" id="save-user" disabled={busy||!t.profile.connected||!!before&&!access.changed} onClick={()=>void access.save()}>{busy?'Working…':before?'Save changes':'Create'}</button>}</span></div>
 <div className="design-sections" role="tablist">{access.sections.map(([key,title])=><button key={key} role="tab" data-section={key} aria-selected={section===key} onClick={()=>{access.section=key as Section}}>{title}</button>)}</div>
 {access.limited&&<small className="design-about">This account may not see other users, so Brrr only shows what it can do itself.</small>}
 {a.builtin&&<small className="design-about">This one belongs to the server, so it can’t be changed here.</small>}
 {access.error&&<div id="design-error" role="alert"><strong>That didn’t work.</strong><span>{access.error}</span></div>}
 <fieldset className="design-body" key={(access.key??'')+section} disabled={busy||readonly}>{body()}</fieldset></>
})
export const Users=observer(function Users({t}:{t:Tab}){
 useEffect(()=>{if(!t.access){t.access=new Access(t);void t.access.load()}},[t])
 const {access,profile:p}=t
 if(!access?.server)return <div className="designer"><p className="tree-note">{access?.error||'Reading the users…'}{access?.error&&<button onClick={()=>void access.load()}>Try again</button>}</p></div>
 const {driver,accounts,search,busy,limited}=access,shown=accounts.filter(a=>has(label(a,driver),search)&&(driver!=='postgres'||!a.builtin))
 return <div className="designer access"><aside className="access-list" aria-label="Users"><div className="access-tools"><input aria-label="Filter users" placeholder="Filter users…" value={search} onChange={e=>{access.search=e.target.value}}/>
 <Tool name="refresh" id="reload-users" title="Reload from the server" disabled={busy||!p.connected} onClick={async()=>{if(!access.changed||await ask('Discard your changes?'))void access.load()}}/>{!limited&&<Tool name="plus" id="new-user" title="New user" disabled={busy} onClick={()=>void access.create(false)}/>}</div>
 {driver==='postgres'&&<label className="access-database">Privileges in<select aria-label="Database" value={t.database} disabled={busy} onChange={e=>void access.move(e.target.value)}><Options values={p.databases}/></select></label>}
 <div className="access-rows">{shown.map(a=>{const name=label(a,driver);return <button key={name} className={'tree-row'+(name===access.key?' current':'')} title={name} disabled={busy} onClick={()=>void access.open(a)}><Icon name={a.role?'folder':'user'}/><span className="tree-name">{name}</span>{a.role&&<span className="tree-meta">role</span>}</button>})}{!shown.length&&<p className="tree-note">{search?'Nothing found.':'No users yet.'}</p>}</div>
 {!limited&&driver!=='mongo'&&<button className="button" id="new-role" disabled={busy} onClick={()=>void access.create(true)}><Icon name="plus"/>New role</button>}</aside>
 <div className="access-editor">{access.after?<Editor t={t} access={access} a={access.after}/>:<p className="tree-note">{access.error||'Choose a user.'}</p>}</div></div>
})
