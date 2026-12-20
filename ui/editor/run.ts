import { get } from '../api'
import { app,type Tab } from '../workspace/model'
import {sampleQuery,revenueResults,demoData} from '../demo'

export async function run(t:Tab,query:string){
 query=query.trim()
 if(t.loading||t.draft||!t.profile.connected)return
 if(!query)return app.toast('Enter a query first.')
 if(t.operation==='command'&&!confirm('Execute this MongoDB command on '+t.profile.name+' / '+t.database+'?'))return
 if(t.mongo&&t.operation==='query'&&(!Number.isInteger(t.limit)||t.limit<1||t.limit>500))return app.toast('Limit must be 1–500.')
 const {profile,database,object:item,operation,limit,sort}=t
 app.history.unshift({profile,database,item,query,operation,limit,sort,time:new Date().toLocaleTimeString(),status:'Running'})
 const entry=app.history[0]
 if(app.history.length>100)app.history.pop()
 t.offset=0
 if(t.mongo)t.browser=false
 await t.execute(async()=>{
 if(!profile.demo)return get(operation,{...t.scope,query,sort,limit})
 const normalize=(s:string)=>s.replace(/\s/g,'').toLowerCase()
 if(normalize(query)===normalize(sampleQuery))return revenueResults
 const table=query.match(/^select\s+\*\s+from\s+(?:public\.)?(\w+)\s*;?$/i)?.[1]?.toLowerCase()
 if(table&&Object.hasOwn(demoData,table))return structuredClone(demoData[table])
 throw Error('Connect a database to run custom queries. The demo supports the sample query and SELECT * FROM a demo table.')
 })
 entry.status=(t.error?'Failed':'Completed')+' · '+t.elapsed+' ms'
}
