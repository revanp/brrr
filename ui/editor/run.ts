import { ask,get } from '../api'
import { app,type Tab } from '../workspace/model'
import { writeProblem } from '../results/data'
import { unfiltered } from './statement'

export async function run(t:Tab,query:string){
 query=query.trim()
 if(t.loading||t.draft||!t.profile.connected)return
 if(!query)return app.toast('Enter a query first.')
 if(!t.mongo){
 const broad=unfiltered(t.profile.driver,query)
 const production=t.profile.safety.environment==='Production'&&/\b(drop|delete|truncate|alter|update|insert|create|grant|revoke)\b/i.test(query)
 if((broad||production)&&!await ask((broad?'UPDATE or DELETE without WHERE. ':'')+'Run on '+t.profile.title+' / '+t.database+'?'))return
 }
 if(t.operation==='command'&&(!await ask('Execute this MongoDB command on '+t.profile.title+' / '+t.database+'?')||t.loading))return
 if(t.mongo&&t.operation==='query'&&(!Number.isInteger(t.limit)||t.limit<1||t.limit>500))return app.toast('Limit must be 1–500.')
 const {profile,database,object:item,operation,limit,sort}=t
 app.history.unshift({profile,database,item,query,operation,limit,sort,time:new Date().toLocaleTimeString(),status:'Running'})
 const entry=app.history[0]
 if(app.history.length>100)app.history.pop()
 t.offset=0
 if(t.mongo)t.browser=false
 t.index=0
 await t.execute(run=>t.mongo?get(operation,{...t.scope,query,sort,limit,run}):get('run',{...t.scope,query,run}))
 if(operation==='command'&&t.mongo&&t.result)t.error=writeProblem(query,String(t.result.rows[0][0]))??''
 if(!t.error){
 app.guideStep('query')
 if(t.once)t.clean=t.content
 }
 entry.status=(t.stopped?'Stopped':t.error?'Failed':'Completed')+' · '+t.elapsed+' ms'
}
