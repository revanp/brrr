import {useEffect,useState} from 'react'
import {get,message} from '../api'
import {Dialog} from '../Dialog'
import {app,type Tab} from '../workspace/model'
import type {Result,Condition} from '../../shared/api'
import {Grid} from './Grid'
import {conditionsFor,related} from './range'

export function Related({t,link,row}:{t:Tab;link:ReturnType<typeof related>[number];row:unknown[]}){
 const [result,set]=useState<Result>(),[error,fail]=useState('')
 const database=t.profile.driver==='mysql'?link.schema:t.database
 const object={name:link.table,schema:link.schema,kind:'BASE TABLE'}
 const [conditions]=useState<Condition[]>(()=>conditionsFor(link,t.result!.columns,row))
 useEffect(()=>{
 get('preview',{connection:t.profile.id,database,schema:link.schema,object:link.table,conditions,offset:0,limit:10}).then(set).catch(e=>fail(message(e)))
 },[t,database,link,conditions])
 return <Dialog title={link.schema+'.'+link.table} kind="wide"><div className="dialog-form">
 <div className="form-body"><p>{conditions.map(c=>c.column+' = '+c.values[0]).join(' · ')}</p>
 {error||(!result?'Loading…':result.rows.length?<div className="output"><Grid data={result}/></div>:'No matching rows.')}</div>
 <div className="dialog-actions"><button className="button primary" disabled={!result} onClick={()=>{
 app.close()
 const tab=app.add(t.profile,database,object,'',link.table,true)
 tab.conditions=conditions
 tab.applied={conditions,any:false}
 void tab.preview()
 }}>Open in new tab</button></div></div></Dialog>
}
