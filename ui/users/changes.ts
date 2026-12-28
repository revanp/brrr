import {makeAutoObservable,observable} from 'mobx'
import {ask,get,message} from '../api'
import {app,type Tab} from '../workspace/model'
import {fromPostgres,label,newAccount,pgAccounts,pgGrants,planAccount,readMysqlGrants,readMysqlSettings,scram,who,dropAccount,type Account,type Grant,type Role,type Server} from './access'

export type Section='general'|'advanced'|'of'|'members'|'server'|'privileges'|'roles'|'sql'
type Known=Pick<Account,'name'|'host'|'role'|'builtin'>
const copy=<T>(x:T)=>JSON.parse(JSON.stringify(x)) as T
const text=(value:string)=>"'"+value.replaceAll('\\','\\\\').replaceAll("'","''")+"'"
const yes=(value:unknown)=>value===true||String(value)==='1'

/** Who can sign in to a server, and the one of them being looked at. */
export class Access{
 server?:Server
 // The account Brrr itself uses.
 me=''
 accounts:Known[]=[]
 // Set when this account may only see itself.
 limited=false
 before?:Account
 after?:Account
 section:Section='general'
 search=''
 busy=false
 error=''
 // The new account as it started, to tell whether anything was filled in.
 private blank=''
 private all:Account[]=[]
 constructor(private t:Tab){makeAutoObservable<Access,'t'|'all'>(this,{t:false,server:observable.ref,accounts:observable.ref,before:observable.ref,all:false},{autoBind:true})}
 get driver(){return this.t.profile.driver}
 get changed(){return !!this.after&&(this.before?!!this.plan.problem||!!this.plan.steps.length:JSON.stringify(this.after)!==this.blank)}
 get key(){return this.before&&label(this.before,this.driver)}

 private async rows(query:string){
 const {t}=this
 return (await get('query',{connection:t.profile.id,database:this.driver==='postgres'?t.database:'',query})).rows
 }
 /** One run returns at most 500 rows, and a server can have more accounts. */
 private async pages(query:string){
 const out:unknown[][]=[]
 for(;;){
 const rows=await this.rows(query+' LIMIT 500 OFFSET '+out.length)
 out.push(...rows)
 if(rows.length<500)return out
 }
 }
 private async command(database:string,command:unknown){
 const {rows}=await get('command',{connection:this.t.profile.id,database,query:typeof command==='string'?command:JSON.stringify(command)})
 return JSON.parse(String(rows[0][0])) as Record<string,unknown>
 }
 private async busily(work:()=>Promise<void>){
 if(this.busy)return
 this.busy=true;this.error=''
 try{await work()}catch(e){this.error=message(e)}finally{this.busy=false}
 }
 private async list(){
 const base:Server={driver:this.driver,maria:false,slashes:true,wildcards:true,privileges:[]}
 this.limited=false
 if(this.driver==='postgres'){
 const found=JSON.parse(String((await this.rows(pgAccounts))[0][0])) as {me:string;roles:Parameters<typeof fromPostgres>[0][]}
 this.server=base;this.me=found.me;this.all=found.roles.map(fromPostgres)
 }else if(this.driver==='mongo'){
 const found=await this.command('admin',{usersInfo:{forAllDBs:true}}) as {users:{user:string;db:string;roles:Role[]}[]}
 const {authInfo}=await this.command('admin',{connectionStatus:1}) as {authInfo?:{authenticatedUsers?:{user:string;db:string}[]}},[me]=authInfo?.authenticatedUsers??[]
 this.server=base;this.me=me?label({name:me.user,host:me.db},'mongo'):''
 this.all=found.users.map(u=>({...newAccount('mongo'),name:u.user,host:u.db,roles:u.roles.map(({role,db})=>({role,db}))}))
 }else{
 const [[version,mode,me]]=await this.rows('SELECT VERSION(),@@sql_mode,CURRENT_USER()'),maria=/mariadb/i.test(String(version))
 const [literal,known]=await Promise.all([this.rows("SHOW VARIABLES LIKE 'partial_revokes'"),this.rows('SHOW PRIVILEGES')])
 this.server={...base,maria,slashes:!/NO_BACKSLASH_ESCAPES/.test(String(mode)),wildcards:!/^(?:ON|1)$/i.test(String(literal[0]?.[1]??'')),privileges:known.map(r=>String(r[0]).toUpperCase()).filter(p=>!/^(?:USAGE|PROXY|GRANT OPTION)$/.test(p))}
 this.me=String(me)
 const at=this.me.lastIndexOf('@')
 let rows:unknown[][]
 try{rows=await this.pages('SELECT User,Host,'+(maria?"is_role='Y'":"account_locked='Y' AND password_expired='Y' AND authentication_string=''")+' FROM mysql.user ORDER BY 1,2')}
 catch{this.limited=true;rows=[[this.me.slice(0,at),this.me.slice(at+1),0]]}
 this.all=rows.map(([name,host,role])=>({...newAccount('mysql'),name:String(name),host:String(host),role:yes(role),builtin:/^(?:mysql\.(?:sys|session|infoschema)|mariadb\.sys)$/.test(String(name))}))
 }
 this.accounts=this.all
 }
 private async read(at:{name:string;host:string}):Promise<Account>{
 const s=this.server!,found=this.all.find(a=>a.name===at.name&&a.host===at.host)
 if(!found)throw Error(label(at,this.driver)+' isn’t on the server anymore.')
 if(this.driver==='mongo')return copy(found)
 if(this.driver==='postgres')return copy({...found,grants:JSON.parse(String((await this.rows(pgGrants(at.name)))[0][0])) as Grant[]})
 const name=who(s,at),lines=await this.rows('SHOW GRANTS'+(this.limited?'':' FOR '+name))
 const [settings,members]=await Promise.all([
 found.role?undefined:this.rows('SHOW CREATE USER '+(this.limited?'CURRENT_USER()':name)).then(r=>readMysqlSettings(String(r[0][0])),()=>undefined),
 // Servers before roles existed have none of these tables.
 found.role?this.pages((s.maria?"SELECT User,Host,Admin_option='Y' FROM mysql.roles_mapping WHERE Role="+text(at.name):"SELECT TO_USER,TO_HOST,WITH_ADMIN_OPTION='Y' FROM mysql.role_edges WHERE FROM_USER="+text(at.name)+' AND FROM_HOST='+text(at.host))+' ORDER BY 1,2').catch(()=>[]):[],
 ])
 return copy({...found,...settings,...readMysqlGrants(s,lines.map(r=>String(r[0])),at),members:members.map(([n,h,admin])=>({name:String(n),host:String(h),admin:yes(admin)}))})
 }
 private show(a:Account){
 this.before=a;this.after=copy(a)
 if(!this.sections.some(([key])=>key===this.section))this.section='general'
 }
 load(){
 return this.busily(async()=>{
 const at=this.before
 await this.list()
 const next=at&&this.all.find(a=>a.name===at.name&&a.host===at.host)||this.all.find(a=>label(a,this.driver)===this.me||a.name===this.me)||this.all[0]
 if(next)this.show(await this.read(next))
 else this.start(false)
 })
 }
 private async stays(){return this.changed&&!await ask('Discard your changes to '+(this.key??'this new user')+'?')}
 async open(at:Known){
 if(this.busy||await this.stays())return
 await this.busily(async()=>this.show(await this.read(at)))
 }
 async create(role:boolean){
 if(!this.busy&&!await this.stays())this.start(role)
 }
 private start(role:boolean){
 const a=newAccount(this.driver)
 a.role=role
 if(role&&this.driver==='postgres')a.flags.login=false
 if(role&&this.server?.maria)a.host=''
 this.before=undefined;this.after=a;this.blank=JSON.stringify(a);this.error=''
 this.section='general'
 }
 /** PostgreSQL keeps privileges per database, so another one shows others. */
 async move(database:string){
 if(this.busy||await this.stays())return
 this.t.database=database
 if(!this.t.profile.objects.has(database))this.t.profile.load(database).catch(()=>{})
 await this.load()
 }
 get sections():[Section,string][]{
 const {driver,after:a}=this
 if(driver==='mongo')return [['general','General'],['roles','Roles'],['sql','Command preview']]
 const mysql=driver==='mysql'
 return [['general','General'],...(mysql&&!a?.role?[['advanced','Advanced']] as [Section,string][]:[]),['of','Member of'],...(!mysql||a?.role?[['members','Members']] as [Section,string][]:[]),...(mysql?[['server','Server privileges']] as [Section,string][]:[]),['privileges','Privileges'],['sql','SQL preview']]
 }
 get readonly(){return this.limited||!!this.after?.builtin}
 get plan(){
 try{return {steps:this.server&&this.after?planAccount(this.server,this.before,this.after):[],problem:''}}catch(e){return {steps:[],problem:message(e)}}
 }
 save(){
 return this.busily(async()=>{
 const s=this.server!,a=copy(this.after!),at={name:a.name.trim(),host:a.host.trim()}
 const steps=planAccount(s,this.before,a,this.driver==='postgres'&&a.password?await scram(a.password):a.password)
 let done=0
 try{
 // PostgreSQL runs all of it or nothing. The others can't take back what already worked.
 if(this.driver==='postgres'){if(steps.length)await this.rows(steps.map(x=>x.text).join('\n'))}
 else for(const {text:sql} of steps){await (this.driver==='mongo'?this.command(at.host,sql):this.rows(sql));done++}
 }catch(e){
 if(!done)throw e
 const mine=copy(this.after!)
 // What worked is on the server now, so only the rest is left to save.
 if(steps.slice(0,done).some(x=>x.text!==x.shown))mine.password=''
 await this.list()
 this.before=await this.read(this.all.some(x=>x.name===at.name&&x.host===at.host)?at:this.before!)
 this.after=mine
 throw Error(message(e)+' '+done+' of '+steps.length+' changes were saved before that. The rest is still here.',{cause:e})
 }
 const made=!this.before
 await this.list();this.show(await this.read(at))
 app.toast(label(at,this.driver)+(made?' was created.':' was saved.'))
 })
 }
 async drop(){
 const s=this.server!,a=this.before!
 await (this.driver==='mongo'?this.command(a.host,dropAccount(s,a)):this.rows(dropAccount(s,a)))
 this.before=this.after=undefined
 await this.load()
 app.toast(label(a,this.driver)+' was dropped.')
 }
}
