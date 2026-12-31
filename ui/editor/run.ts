import { ask,get,LocalRequestError } from '../api'
import { app,type Tab } from '../workspace/model'
import { writeProblem } from '../results/data'
import { countReturning,mayWrite,unfiltered } from './statement'

export async function run(t:Tab,query:string,atomic=false){
 query=query.trim()
 if(t.loading||t.draft||!t.profile.connected)return
 if(!query)return app.toast('Enter a query first.')
 if(!t.mongo){
 const broad=unfiltered(t.profile.driver,query)
 const production=t.profile.safety.environment==='Production'&&mayWrite(t.profile.driver,query)
 if((broad||production)&&!await ask((broad?'UPDATE or DELETE without WHERE. ':'')+'Run on '+t.profile.title+' / '+t.database+'?'))return
 }
 if(t.operation==='command'&&(!await ask('Execute this MongoDB command on '+t.profile.title+' / '+t.database+'?')||t.loading))return
 if(t.mongo&&t.operation==='query'&&(!Number.isInteger(t.limit)||t.limit<1||t.limit>500))return app.toast('Limit must be 1–500.')
 const manual=t.manual&&!t.profile.safety.readOnly
 if(t.loading||!t.profile.connected||atomic&&manual)return
 if((atomic||manual&&!t.sessionOpen)&&t.profile.driver==='mysql'&&!await ask('Use transactional tables such as InnoDB. Changes to non-transactional tables cannot be rolled back. Most DDL is blocked to prevent implicit commits. Continue?'))return
 if(t.loading||!t.profile.connected)return
 const {profile,database,object:item,operation,limit,sort}=t
 app.history.unshift({profile,database,item,query,operation,limit,sort,time:new Date().toLocaleTimeString(),status:'Running'})
 const entry=app.history[0]
 if(app.history.length>100)app.history.pop()
 t.offset=0
 if(t.mongo)t.browser=false
 t.index=0
 t.managedRun=manual||atomic
 const started=Date.now()
 let localRejection=false
 await t.execute(async run=>{
 const params={...t.scope,query,run}
 if(t.mongo)return get(operation,{...params,sort,limit})
 if(!manual&&!atomic)return get('run',params)
 const results=await (atomic?get('atomicRun',params):get(t.sessionOpen?'sessionRun':'beginRun',{...params,session:t.id})).catch(error=>{
 localRejection=error instanceof LocalRequestError
 throw error
 })
 const counted=countReturning(profile.driver,query,results)
 if(atomic)return results
 t.sessionOpen=true
 t.transactionSince||=started
 if(!counted)t.transactionRows=null
 else if(t.transactionRows!==null)t.transactionRows+=results.reduce((total,r)=>total+(r.affected??0),0)
 return results
 })
 if(manual&&t.error&&!localRejection){
 const reason=t.error
 if(await t.finish('releaseSession'))t.error=reason+' Manual session closed. Uncommitted changes were discarded.'
 }
 if(atomic&&!t.error)app.toast('Transaction committed.')
 t.managedRun=false
 if(operation==='command'&&t.mongo&&t.result)t.error=writeProblem(query,String(t.result.rows[0][0]))??''
 if(!t.error){
 app.guideStep('query')
 if(t.once)t.clean=t.content
 }
 entry.status=(t.stopped?'Stopped':t.error?'Failed':'Completed')+' · '+t.elapsed+' ms'
}
