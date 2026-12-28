import type {Driver} from '../../shared/api'

/** What an account may do in one place. `pass` holds the privileges it may also give to others. */
export interface Grant {
 kind:'server'|'database'|'schema'|'table'|'tables'|'sequence'|'routine'
 // The place as the server writes it on MySQL, which can hold wildcards.
 on?:string
 schema:string;name:string
 privileges:string[];pass:string[]
}
export interface Member {name:string;host:string;admin:boolean}
export interface Role {role:string;db:string}
export interface Account {
 name:string
 // The host on MySQL, and the database it signs in to on MongoDB.
 host:string
 // Can't sign in, and is there to be given to others.
 role:boolean
 // Belongs to the server, so it's only shown.
 builtin:boolean
 flags:Record<string,boolean>
 // Limits and settings with a value. Empty means none.
 values:Record<string,string>
 comment:string
 password:string
 memberOf:Member[]
 members:Member[]
 grants:Grant[]
 roles:Role[]
 // Parts the form can't show, which stay as they are.
 notes:string[]
}
export const newAccount=(driver:Driver):Account=>({name:'',host:driver==='mysql'?'%':driver==='mongo'?'admin':'',role:false,builtin:false,flags:driver==='postgres'?{login:true,inherit:true}:{},values:{},comment:'',password:'',memberOf:[],members:[],grants:[],roles:[],notes:[]})
/** What the server is, as far as writing for it goes. */
export interface Server {
 driver:Driver
 maria:boolean
 // Whether a backslash in a text needs another one.
 slashes:boolean
 // Whether _ and % in the name of a database stand for any text.
 wildcards:boolean
 // Privileges for the whole server.
 privileges:string[]
}
// `shown` is the text without the password.
export interface Step {text:string;shown:string}

export const flagsOf:[string,string,string][]=[
 ['login','LOGIN','Can sign in'],['superuser','SUPERUSER','Superuser, who skips every check'],['createdb','CREATEDB','Can create databases'],['createrole','CREATEROLE','Can create roles'],
 ['inherit','INHERIT','Uses the privileges of its roles right away'],['replication','REPLICATION','Can start replication'],['bypassrls','BYPASSRLS','Skips row security'],
]
export const limitsOf:[string,string,string][]=[['queries','MAX_QUERIES_PER_HOUR','Queries per hour'],['updates','MAX_UPDATES_PER_HOUR','Updates per hour'],['connections','MAX_CONNECTIONS_PER_HOUR','Connections per hour'],['together','MAX_USER_CONNECTIONS','Connections at once']]
const inTable=['SELECT','INSERT','UPDATE','DELETE','CREATE','DROP','REFERENCES','INDEX','ALTER','CREATE VIEW','SHOW VIEW','TRIGGER']
const mysqlPrivileges:Partial<Record<Grant['kind'],string[]>>={
 database:[...inTable,'CREATE TEMPORARY TABLES','LOCK TABLES','EXECUTE','CREATE ROUTINE','ALTER ROUTINE','EVENT'],table:inTable,routine:['EXECUTE','ALTER ROUTINE'],
}
const pgPrivileges:Partial<Record<Grant['kind'],string[]>>={
 database:['CONNECT','CREATE','TEMPORARY'],schema:['USAGE','CREATE'],table:['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'],
 tables:['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'],sequence:['USAGE','SELECT','UPDATE'],
}
export const mongoRoles=['read','readWrite','dbAdmin','userAdmin','dbOwner'],mongoServerRoles=['readAnyDatabase','readWriteAnyDatabase','userAdminAnyDatabase','dbAdminAnyDatabase','clusterMonitor','clusterManager','hostManager','clusterAdmin','backup','restore','root']
/** Everything that can be ticked in one place, with what is there but not known here. */
export function choices(s:Server,g:Grant){
 const known=g.kind==='server'?s.privileges:(s.driver==='postgres'?pgPrivileges:mysqlPrivileges)[g.kind]??[]
 return [...new Set([...known,...g.privileges])]
}

const pgName=(name:string)=>'"'+name.replaceAll('"','""')+'"',myName=(name:string)=>'`'+name.replaceAll('`','``')+'`'
const text=(s:Server,value:string)=>"'"+(s.driver==='mysql'&&s.slashes?value.replaceAll('\\','\\\\'):value).replaceAll("'","''")+"'"
/** An account as SQL writes it. MariaDB's roles have no host. */
export const who=(s:Server,a:{name:string;host:string})=>s.driver==='postgres'?pgName(a.name):a.host||!s.maria?text(s,a.name)+'@'+text(s,a.host):myName(a.name)
export const label=(a:{name:string;host:string},driver:Driver)=>driver==='mysql'&&a.host?a.name+'@'+a.host:driver==='mongo'?a.name+' on '+a.host:a.name
export const wild=(name:string)=>name.replace(/[\\_%]/g,c=>'\\'+c)

const token='(?:`(?:[^`]|``)*`|\'(?:[^\']|\'\')*\'|"(?:[^"]|"")*"|[^\\s@.,`\'"]+)'
const bare=(quoted:string)=>/^[`'"]/.test(quoted)?quoted.slice(1,-1).replaceAll(quoted[0]+quoted[0],quoted[0]):quoted
/** Splits at commas, but not inside a list of columns or a name. */
const split=(list:string)=>list.match(/(?:`(?:[^`]|``)*`|'(?:[^']|'')*'|\([^)]*\)|[^,])+/g)?.map(x=>x.trim())??[]
const account=(raw:string)=>{const [,name,host]=new RegExp('^('+token+')(?:@('+token+'))?$').exec(raw.trim())??[];return name?{name:bare(name),host:host?bare(host):''}:undefined}
/** Reads SHOW GRANTS. Lines about anyone else, such as a role that is in use, are left out. */
export function readMysqlGrants(s:Server,rows:string[],a:{name:string;host:string}):Pick<Account,'grants'|'memberOf'|'notes'>{
 const grants:Grant[]=[],memberOf:Member[]=[],notes:string[]=[]
 for(const row of rows){
 const at=new RegExp('^GRANT (.+) ON (?:(TABLE|FUNCTION|PROCEDURE|PACKAGE|PACKAGE BODY) )?(\\*|'+token+')\\.(\\*|'+token+') TO ('+token+'(?:@'+token+')?)(.*)$','s').exec(row)
 if(at&&!/^PROXY$/i.test(at[1])){
 const [,list,sort,db,object,to,rest]=at,mine=account(to)
 if(mine?.name!==a.name)continue
 const kind=db==='*'?'server':object==='*'?'database':sort&&sort!=='TABLE'?'routine':'table'
 const g:Grant={kind,on:(sort&&sort!=='TABLE'?sort+' ':'')+db+'.'+object,schema:db==='*'?'':kind==='database'&&s.wildcards?bare(db).replace(/\\([\\_%])/g,'$1'):bare(db),name:object==='*'?'':bare(object),privileges:[],pass:[]}
 g.privileges=split(list).filter(p=>!/^USAGE$/i.test(p)).flatMap(p=>/^ALL(?: PRIVILEGES)?$/i.test(p)?choices(s,g):[p])
 if(/\bGRANT OPTION\b/.test(rest))g.pass=g.privileges.length?[...g.privileges]:['GRANT OPTION']
 // MySQL lists the privileges for the whole server in two rows.
 const same=grants.find(x=>x.on===g.on)
 if(same){same.privileges.push(...g.privileges.filter(p=>!same.privileges.includes(p)));same.pass.push(...g.pass)}
 else if(g.privileges.length||g.pass.length)grants.push(g)
 continue
 }
 const given=/^GRANT (.+) TO (.+?)( WITH ADMIN OPTION)?$/s.exec(row)
 if(given&&!at&&!/^GRANT PROXY /i.test(row)){
 if(account(given[2])?.name===a.name)for(const raw of split(given[1])){const role=account(raw);if(role)memberOf.push({...role,admin:!!given[3]})}
 }else if(!/^SET DEFAULT ROLE/i.test(row))notes.push(row.replace(/ TO [^']*$/s,''))
 }
 // One grant option covers everything in its place.
 for(const g of grants)if(g.pass.length)g.pass=g.privileges.length?[...g.privileges]:g.pass
 return {grants,memberOf,notes}
}
/** Reads SHOW CREATE USER, leaving the hash of the password alone. */
export function readMysqlSettings(row:string):Pick<Account,'flags'|'values'>{
 const rest=row.replace(/'(?:[^'\\]|''|\\.)*'/gs,x=>/^'[\w ]*'$/.test(x)?x:"''"),of=(pattern:RegExp)=>pattern.exec(rest)?.[1]??''
 const ssl=of(/ REQUIRE (NONE|SSL|X509|SUBJECT|ISSUER|CIPHER)/)
 return {
 flags:{locked:/ACCOUNT LOCK/.test(rest),starts:/ DEFAULT ROLE /.test(rest)},
 values:{plugin:of(/IDENTIFIED (?:WITH|VIA) '?(\w+)/),ssl:/^(?:SUBJECT|ISSUER|CIPHER)$/.test(ssl)?'other':ssl==='NONE'?'':ssl,...Object.fromEntries(limitsOf.map(([key,name])=>[key,of(RegExp(name+' (\\d+)')).replace(/^0$/,'')]))},
 }
}

/** All roles of a PostgreSQL server at once, with what they may do in the current database. */
export const pgAccounts=`SELECT json_build_object('me',current_user,'version',current_setting('server_version_num')::int,'roles',(SELECT coalesce(json_agg(json_build_object(
 'name',r.rolname,'flags',json_build_object('login',r.rolcanlogin,'superuser',r.rolsuper,'createdb',r.rolcreatedb,'createrole',r.rolcreaterole,'inherit',r.rolinherit,'replication',r.rolreplication,'bypassrls',r.rolbypassrls),
 'limit',r.rolconnlimit,'until',CASE WHEN isfinite(r.rolvaliduntil) THEN r.rolvaliduntil::text END,'comment',shobj_description(r.oid,'pg_authid'),
 'memberOf',(SELECT coalesce(json_agg(DISTINCT jsonb_build_object('name',g.rolname,'host','','admin',m.admin_option)),'[]') FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.roleid WHERE m.member=r.oid),
 'members',(SELECT coalesce(json_agg(DISTINCT jsonb_build_object('name',g.rolname,'host','','admin',m.admin_option)),'[]') FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.member WHERE m.roleid=r.oid)) ORDER BY r.rolname),'[]') FROM pg_roles r))`
const quoted=(value:string)=>"'"+value.replaceAll("'","''")+"'"
export const pgGrants=(name:string)=>`SELECT coalesce(json_agg(json_build_object('kind',kind,'schema',schema,'name',name,'privileges',privileges,'pass',pass) ORDER BY rank,schema,name),'[]') FROM (
SELECT rank,kind,schema,name,array_agg(DISTINCT x.privilege_type) AS privileges,coalesce(array_agg(DISTINCT x.privilege_type) FILTER (WHERE x.is_grantable),'{}') AS pass FROM (
 SELECT 1 AS rank,'database' AS kind,'' AS schema,datname::text AS name,datacl AS acl FROM pg_database WHERE datname=current_database()
 UNION ALL SELECT 2,'schema',nspname::text,'',nspacl FROM pg_namespace WHERE nspname!~'^pg_' AND nspname<>'information_schema'
 UNION ALL SELECT CASE relkind WHEN 'S' THEN 4 ELSE 3 END,CASE relkind WHEN 'S' THEN 'sequence' ELSE 'table' END,nspname::text,relname::text,relacl FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE relkind IN ('r','p','v','m','f','S') AND nspname!~'^pg_' AND nspname<>'information_schema'
) o CROSS JOIN LATERAL aclexplode(o.acl) x WHERE x.grantee=(SELECT oid FROM pg_roles WHERE rolname=${quoted(name)}) GROUP BY rank,kind,schema,name) g`
interface PgRole {name:string;flags:Record<string,boolean>;limit:number;until:string|null;comment:string|null;memberOf:Member[];members:Member[]}
export const fromPostgres=(r:PgRole):Account=>({...newAccount('postgres'),name:r.name,role:!r.flags.login,builtin:r.name.startsWith('pg_'),flags:r.flags,values:{limit:r.limit<0?'':String(r.limit),until:r.until??''},comment:r.comment??'',memberOf:r.memberOf,members:r.members})

/** A password the way PostgreSQL stores it, so the text itself never reaches the server or its logs. */
export async function scram(password:string,salt=crypto.getRandomValues(new Uint8Array(16))){
 // Other characters would first have to be rewritten in the way only the server knows for sure.
 if(!/^[ -~]*$/.test(password))return password
 const bytes=(value:string)=>new TextEncoder().encode(value),base=(value:ArrayBuffer|Uint8Array<ArrayBuffer>)=>btoa(String.fromCharCode(...new Uint8Array(value))),rounds=4096
 const salted=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt,iterations:rounds},await crypto.subtle.importKey('raw',bytes(password),'PBKDF2',false,['deriveBits']),256)
 const key=await crypto.subtle.importKey('raw',salted,{name:'HMAC',hash:'SHA-256'},false,['sign']),sign=(value:string)=>crypto.subtle.sign('HMAC',key,bytes(value))
 const stored=await crypto.subtle.digest('SHA-256',await sign('Client Key'))
 return 'SCRAM-SHA-256$'+rounds+':'+base(salt)+'$'+base(stored)+':'+base(await sign('Server Key'))
}

const same=(a:{name:string;host:string},b:{name:string;host:string})=>a.name===b.name&&a.host===b.host
const spot=(g:Grant)=>g.on??[g.kind,g.schema,g.name].join('\n')
/** Where a new grant goes, as MySQL writes it. */
export const place=(s:Server,g:Grant)=>g.kind==='server'?'*.*':myName(g.kind==='database'&&s.wildcards?wild(g.schema):g.schema)+'.'+(g.kind==='database'?'*':myName(g.name))
function target(s:Server,g:Grant){
 if(s.driver==='mysql')return g.on??place(s,g)
 if(g.kind==='database')return 'DATABASE '+pgName(g.name)
 if(g.kind==='schema')return 'SCHEMA '+pgName(g.schema)
 if(g.kind==='tables')return 'ALL TABLES IN SCHEMA '+pgName(g.schema)
 return (g.kind==='sequence'?'SEQUENCE ':'TABLE ')+pgName(g.schema)+'.'+pgName(g.name)
}
/** What gives and takes away privileges. Nothing here asks for a cascade, so the server refuses when others depend on it. */
function grantSteps(s:Server,name:string,before:Grant[],after:Grant[]){
 const out:string[]=[],mysql=s.driver==='mysql'
 for(const old of before){
 const now=after.find(g=>spot(g)===spot(old)),gone=old.privileges.filter(p=>!now?.privileges.includes(p)),stop=old.pass.filter(p=>!now?.pass.includes(p)&&!gone.includes(p)),on=' ON '+target(s,old)
 // On MySQL this option is one more privilege, for everything in that place.
 if(mysql&&old.pass.length&&!now?.pass.length)out.push('REVOKE GRANT OPTION'+on+' FROM '+name)
 else if(!mysql&&stop.length)out.push('REVOKE GRANT OPTION FOR '+stop.join(', ')+on+' FROM '+name)
 if(gone.length)out.push('REVOKE '+gone.join(', ')+on+' FROM '+name)
 }
 for(const now of after){
 const old=before.find(g=>spot(g)===spot(now)),on=' ON '+target(s,now)+' TO '+name,known=choices(s,{...now,privileges:[]})
 const fresh=now.privileges.filter(p=>!old?.privileges.includes(p)),all=!old?.privileges.length&&known.length>0&&known.every(p=>fresh.includes(p))&&fresh.length===known.length
 if(mysql){
 const pass=now.pass.length>0&&!old?.pass.length
 if(fresh.length)out.push('GRANT '+(all?'ALL PRIVILEGES':fresh.join(', '))+on+(pass?' WITH GRANT OPTION':''))
 else if(pass)out.push('GRANT GRANT OPTION'+on)
 continue
 }
 const passing=now.pass.filter(p=>now.privileges.includes(p)&&!old?.pass.includes(p)),plain=fresh.filter(p=>!passing.includes(p))
 if(plain.length)out.push('GRANT '+plain.join(', ')+on)
 if(passing.length)out.push('GRANT '+passing.join(', ')+on+' WITH GRANT OPTION')
 }
 return out
}
function memberSteps(s:Server,name:string,before:Account,after:Account){
 const out:string[]=[],mine=(m:Member,given:boolean)=>given?[who(s,m),name]:[name,who(s,m)]
 for(const [old,now,given] of [[before.memberOf,after.memberOf,true],[before.members,after.members,false]] as const){
 for(const m of old){
 const kept=now.find(x=>same(x,m)),[role,to]=mine(m,given)
 // MySQL has no way to take away only the option.
 if(!kept||s.driver==='mysql'&&!s.maria&&m.admin&&!kept.admin)out.push('REVOKE '+role+' FROM '+to)
 else if(m.admin&&!kept.admin)out.push('REVOKE ADMIN OPTION FOR '+role+' FROM '+to)
 }
 for(const m of now){
 const was=old.find(x=>same(x,m)),[role,to]=mine(m,given)
 if(!was||m.admin!==was.admin&&(m.admin||s.driver==='mysql'&&!s.maria))out.push('GRANT '+role+' TO '+to+(m.admin?' WITH ADMIN OPTION':''))
 }
 }
 return out
}
const numeric=(value:string|undefined,what:string)=>{
 const v=(value??'').trim()
 if(v&&!/^\d+$/.test(v))throw Error(what+' has to be a number.')
 return v
}
const mask='********'
/** What turns one account into the other, in order. `secret` is what goes to the server in place of the password. */
export function planAccount(s:Server,before:Account|undefined,after:Account,secret=after.password):Step[]{
 const name=after.name.trim(),{driver}=s,old=before??newAccount(driver),fresh=!before
 if(!name)throw Error('Enter a name first.')
 const steps:Step[]=[],add=(...list:string[])=>{for(const sql of list)steps.push({text:sql+';',shown:sql+';'})}
 const hidden=(write:(password:string)=>string)=>steps.push({text:write(secret),shown:write(mask)})
 if(driver==='mongo'){
 const same=JSON.stringify(old.roles)===JSON.stringify(after.roles)
 if(after.roles.some(r=>!r.role.trim()||!r.db.trim()))throw Error('Choose a role and a database in every row.')
 if(fresh&&!after.password)throw Error('Enter a password first.')
 if(fresh||!same||after.password)hidden(pwd=>JSON.stringify({[fresh?'createUser':'updateUser']:name,...(after.password&&{pwd}),...((fresh||!same)&&{roles:after.roles.map(r=>({role:r.role.trim(),db:r.db.trim()}))})},null,2))
 return steps
 }
 const me=who(s,{name,host:after.host.trim()}),was=who(s,old),flag=(key:string)=>!!after.flags[key]!==!!old.flags[key]
 if(driver==='postgres'){
 const limit=numeric(after.values.limit,'The connection limit'),until=(after.values.until??'').trim()
 const options=flagsOf.filter(([key])=>fresh?key==='login'||flag(key):flag(key)).map(([key,word])=>(after.flags[key]?'':'NO')+word)
 if(limit!==(old.values.limit??''))options.push('CONNECTION LIMIT '+(limit||'-1'))
 if(until!==(old.values.until??''))options.push('VALID UNTIL '+text(s,until||'infinity'))
 if(!fresh&&me!==was)add('ALTER ROLE '+was+' RENAME TO '+me)
 const head=(fresh?'CREATE':'ALTER')+' ROLE '+me+(options.length?' '+options.join(' '):'')
 if(after.password)hidden(password=>head+' PASSWORD '+text(s,password)+';')
 else if(fresh||options.length)add(head)
 if(after.comment!==old.comment)add('COMMENT ON ROLE '+me+' IS '+(after.comment?text(s,after.comment):'NULL'))
 }else{
 if(!fresh&&me!==was){
 if(after.role)throw Error('MySQL can’t rename a role.')
 add('RENAME USER '+was+' TO '+me)
 }
 if(after.role){if(fresh)add('CREATE ROLE '+me)}
 else{
 const limits=limitsOf.flatMap(([key,word,title])=>{const v=numeric(after.values[key],title);return v!==(old.values[key]??'')?[word+' '+(v||'0')]:[]})
 const {plugin='',ssl=''}=after.values,changed=!!plugin&&plugin!==old.values.plugin
 if(changed&&!after.password&&!fresh)throw Error('Enter a password too, because another sign-in method needs it again.')
 const rest=[...(ssl!==(old.values.ssl??'')&&ssl!=='other'?['REQUIRE '+(ssl||'NONE')]:[]),...(limits.length?['WITH '+limits.join(' ')]:[]),...(flag('locked')?['ACCOUNT '+(after.flags.locked?'LOCK':'UNLOCK')]:[])]
 const write=(password?:string)=>[(fresh?'CREATE':'ALTER')+' USER '+me,...(password===undefined?[]:[changed&&!s.maria?'IDENTIFIED WITH '+plugin+' BY '+text(s,password):'IDENTIFIED BY '+text(s,password)]),...rest].join(' ')+';'
 if(after.password)hidden(write)
 else if(fresh)throw Error('Enter a password first.')
 else if(rest.length)add(write().slice(0,-1))
 }
 }
 add(...grantSteps(s,me,old.grants,after.grants),...memberSteps(s,me,old,after))
 // A role does nothing until it's switched on, which this does at every sign-in.
 if(driver==='mysql'&&!s.maria&&!after.role&&(flag('starts')||after.flags.starts&&JSON.stringify(old.memberOf)!==JSON.stringify(after.memberOf)))add('ALTER USER '+me+' DEFAULT ROLE '+(after.flags.starts?'ALL':'NONE'))
 return steps
}
export const dropAccount=(s:Server,a:Account)=>s.driver==='mongo'?JSON.stringify({dropUser:a.name},null,2):'DROP '+(s.driver==='postgres'||a.role?'ROLE ':'USER ')+who(s,a)+';'
