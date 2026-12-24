import {useState,useMemo,useEffect} from 'react'
import {observer} from 'mobx-react-lite'
import {app,type Tab} from '../workspace/model'
import {api,message} from '../api'
import {documentCommand,download} from '../editor/Editor'
import {Icon,Tool} from '../Icon'
import {edits,documents,display,record} from './data'
import {Grid} from './Grid'
import {Inspector} from './Inspector'
import {Review,Compare} from './Review'

export const Results=observer(function Results({t}:{t:Tab}){
 const [filter,setFilter]=useState(!!t.filter)
 const result=t.current,structure=t.mode==='structure',mongo=t.mongo
 const docs=useMemo(()=>mongo&&result?.columns?.[0]==='Document'?documents(result):undefined,[mongo,result])
 const data=docs??result
 const count=data?.rows?.length??0
 const changes=t.draft&&t.result?edits(t.result,t.draft):[]
 const index=Math.min(t.index,Math.max(count-1,0))
 useEffect(()=>{if(!t.loading)t.index=index},[t,index,t.loading])
 const locked=t.loading||!!t.draft
 function add(){
 if(!result)return
 t.index=count;t.filter=''
 t.draft={...result,rows:[...result.rows,result.columns.map(()=>null)]}
 requestAnimationFrame(()=>{const cell=document.querySelector('#output tbody tr:last-child td:nth-child(2)');cell?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))})
 }
 async function save(){
 if(!result)return
 const csv=[result.columns,...result.rows].map(row=>row.map(v=>'"'+(v==null?'':display(v)).replaceAll('"','""')+'"').join(',')).join('\r\n')
 try{if(api){if(await api.export(csv))app.toast('CSV saved')}else download(csv,'results.csv')}catch(e){app.toast(message(e))}
 }
 const needle=t.filter.toLowerCase()
 const unmatched=!structure&&count>0&&!!needle&&!data!.rows.some(row=>row.some(v=>display(v).toLowerCase().includes(needle)))
 const kind=mongo?'collection':/view$/i.test(t.object?.kind??'')?'view':'table'
 const empty=structure||t.loading||t.error||!data||!data.columns.length&&!docs?null
 :unmatched?<div className="state no-rows"><strong>No rows match your filter</strong>Only the {count} loaded rows are searched.<button className="button" id="clearFilter" onClick={()=>t.filter=''}>Clear filter</button></div>
 :count?null
 :t.browser?<div className="state no-rows"><strong>This {kind} is empty</strong>{t.editable?'Add the first row to get going.':mongo?'Add the first document to get going.':'There’s nothing to show yet.'}
 {t.editable&&<button className="button primary" id="firstRow" onClick={add}>＋ Add row</button>}{mongo&&<button className="button primary" id="firstDocument" onClick={()=>documentCommand(t)}>＋ Add document</button>}</div>
 :<div className="state no-rows"><strong>{mongo?'No documents':'No rows'} matched</strong>The query ran fine, it just didn’t find anything.</div>
 const status=t.loading?'Working…':t.error?t.stopped?'Stopped':'Query failed':!result?'Ready':!result.columns?.length?(result.affected??0)+' rows affected':'Returned '+count+' rows'+(t.elapsed?' · '+t.elapsed+' ms':'')+(result.more?' · More available':'')+(t.affected?' · '+t.affected+' rows affected':'')
 return <section className="result-panel" aria-label="Query results"><div className="result-bar"><div className="result-tabs">
 {t.results.length>1?t.results.map((r,i)=><button key={i} disabled={locked} className={'result-tab'+(!structure&&r===t.result?' active':'')} onClick={()=>t.show(r)}><Icon name="table"/>Result {i+1}</button>)
 :<button id="result-view" disabled={t.loading} className={'result-tab'+(!structure?' active':'')} onClick={()=>{if(structure){t.mode='results';t.error=''}}}><Icon name="table"/>{mongo?'Table':'Results'}</button>}
 {!mongo&&<button id="structure-view" disabled={locked||!t.object} className={'result-tab'+(structure?' active':'')} onClick={()=>t.showStructure()}><Icon name="columns"/>Structure</button>}</div>
 <span id="result-count">{count} rows</span><div className="result-actions">
 <button id="compare" disabled={!t.result?.columns?.length||structure||locked} onClick={()=>app.modal=<Compare t={t}/>}>❄ Compare</button>
 {t.editable&&<button id="addRow" onClick={add}>＋ Add row</button>}
 <button id="filter" onClick={()=>{if(filter)t.filter='';setFilter(!filter)}}>☷　Filter</button>
 <button className="button export-button" id="export" disabled={locked||!result?.columns?.length} onClick={save}><Icon name="download"/>Export CSV</button></div></div>
 {filter&&<input autoFocus id="filterText" placeholder="Filter loaded rows…" value={t.filter} onChange={e=>t.filter=e.target.value}/>}
 <div className="split"><div id="output" className="output" aria-live="polite">
 {empty&&!data?.columns.length?empty:t.loading||t.error||!data?.columns?.length?<div className="state">{t.error||(!result&&!t.loading?'Run a query or select a table.':status)}{t.running&&t.browser&&!mongo&&<button className="button" id="stop-preview" disabled={t.stopping} onClick={()=>void t.stop()}><Icon name="stop"/>{t.stopping?'Stopping…':'Stop'}</button>}</div>:structure?<div className="structure-view">
 <section className="structure-section"><h4>Columns <small>{count}</small></h4><Grid data={data} t={t}/></section>
 <section className="structure-section"><h4>Indexes <small>{t.indexes?.rows.length??0}</small></h4>{t.indexes?.rows.length?<table className="data-grid"><thead><tr>{t.indexes.columns.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>{t.indexes.rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{display(v)}</td>)}</tr>)}</tbody></table>:<div className="structure-empty">No indexes found</div>}</section>
 <section className="structure-section"><h4>Foreign keys <small>{t.foreignKeys?.rows.length??0}</small></h4>{t.foreignKeys?.rows.length?<table className="data-grid"><thead><tr>{t.foreignKeys.columns.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>{t.foreignKeys.rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{display(v)}</td>)}</tr>)}</tbody></table>:<div className="structure-empty">No foreign keys found</div>}</section>
 </div>:<><Grid data={data} t={t}/>{empty}</>}</div>
 {!t.loading&&!t.error&&data&&count>0&&(t.inspect??!!docs)&&<Inspector t={t} count={count} doc={docs?.docs[index]??record(data.columns,data.rows[index])}/>}</div>
 {changes.length>0&&<div id="pending" className="bar"><span>●　{changes.length} pending changes</span><button className="button" onClick={()=>t.draft=undefined}>Discard</button><button className="button primary" onClick={()=>app.modal=<Review t={t}/>}>Review changes</button></div>}
 <div className="result-footer"><span id="result-status">{status}</span><div className="pagination"><Tool id="back" title="Previous page" name="left" disabled={locked||!t.browser||structure||!t.offset} onClick={()=>t.preview(t.offset-500)}/><span id="page">Page {1+t.offset/500}</span><Tool id="next" name="chevron" title="Next page" disabled={locked||!t.browser||structure||!result?.more} onClick={()=>t.preview(t.offset+500)}/></div></div></section>
})
