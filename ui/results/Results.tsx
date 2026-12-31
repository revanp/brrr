import {useState,useMemo,useEffect} from 'react'
import {observer} from 'mobx-react-lite'
import {app,type Tab} from '../workspace/model'
import {api,message} from '../api'
import {addDocument,download} from '../editor/Editor'
import {Icon,Tool} from '../Icon'
import {edits,documents,display,plural,record} from './data'
import {Grid} from './Grid'
import {Filter} from './Filter'
import {clear,remove,removeLabel} from './change'
import {Inspector} from './Inspector'
import {Review,Compare} from './Review'

export const Results=observer(function Results({t}:{t:Tab}){
 const [filter,setFilter]=useState(!!t.filter||t.conditions.length>0)
 const result=t.current,structure=t.mode==='structure',mongo=t.mongo
 const docs=useMemo(()=>mongo&&result?.columns?.[0]==='Document'?documents(result):undefined,[mongo,result])
 const data=docs??result
 const count=data?.rows?.length??0
 const changes=t.draft&&t.result?edits(t.result,t.draft):[]
 const index=Math.min(t.index,Math.max(count-1,0))
 useEffect(()=>{if(!t.loading)t.index=index},[t,index,t.loading])
 const locked=t.loading||!!t.draft,browsing=t.browser&&!structure
 // Tables are filtered by the server, other results only here.
 const table=t.browser&&!mongo,filtered=t.applied.conditions.length
 function add(){
 if(!result)return
 t.index=count;t.filter='';t.anchor=undefined
 t.stage({...result,rows:[...result.rows,result.columns.map(()=>undefined)]})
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
 :unmatched?<div className="state no-rows"><strong>No rows match your filter</strong>Only the {count===1?'loaded row is':count+' loaded rows are'} searched.<button className="button" id="clearFilter" onClick={()=>t.filter=''}>Clear filter</button></div>
 :count?null
 :table&&filtered?<div className="state no-rows"><strong>No rows match your filter</strong>The whole {kind} was searched.<button className="button" id="clearFilter" onClick={()=>void t.clearFilter()}>Clear filter</button></div>
 :browsing&&t.offset?<div className="state no-rows"><strong>No more rows</strong>This page is past the end of the {kind}.<button className="button" onClick={()=>void t.preview()}>First page</button></div>
 :t.browser?<div className="state no-rows"><strong>This {kind} is empty</strong>{t.editable?'Add the first row to get going.':mongo?'Add the first document to get going.':'There’s nothing to show yet.'}
 {t.editable&&<button className="button primary" id="firstRow" onClick={add}><Icon name="plus"/>Add row</button>}{mongo&&<button className="button primary" id="firstDocument" onClick={()=>addDocument(t)}><Icon name="plus"/>Add document</button>}</div>
 :<div className="state no-rows"><strong>{mongo?'No documents':'No rows'} matched</strong>The query ran fine, it just didn’t find anything.</div>
 const [timer,tick]=useState(0)
 useEffect(()=>{
 if(!t.running)return
 const interval=setInterval(()=>tick(performance.now()),100)
 return()=>clearInterval(interval)
 },[t,t.running])
 const status=t.running?'Running · '+(Math.max(0,timer-t.started)/1000).toFixed(1)+'s':t.loading?'Working…':t.error?t.stopped?'Stopped':'Query failed':!result?'Ready':!result.columns?.length?plural(result.affected??0,'row')+' affected':'Returned '+plural(count,'row')+(t.elapsed?' · '+t.elapsed+' ms':'')+(result.more?' · More available':'')+(t.affected?' · '+plural(t.affected,'row')+' affected':'')
 return <section className="result-panel" aria-label="Query results"><div className="result-bar"><div className="result-tabs">
 {t.results.length>1?t.results.map((r,i)=><button key={i} disabled={locked} className={'result-tab'+(!structure&&r===t.result?' active':'')} onClick={()=>t.show(r)}><Icon name="table"/>Result {i+1}</button>)
 :<button id="result-view" disabled={t.loading} className={'result-tab'+(!structure?' active':'')} onClick={()=>{if(structure){t.mode='results';t.error=''}}}><Icon name="table"/>{mongo?'Table':'Results'}</button>}
 {!mongo&&<button id="structure-view" disabled={locked||!t.object} className={'result-tab'+(structure?' active':'')} onClick={()=>t.showStructure()}><Icon name="columns"/>Structure</button>}</div>
 <span id="result-count">{plural(count,'row')}</span><div className="result-actions">
 <button className="labelled" id="compare" disabled={!t.result?.columns?.length||structure||locked} onClick={()=>app.modal=<Compare t={t}/>}><Icon name="compare"/>Compare</button>
 {t.editable&&<>{(!!t.undo.length||!!t.redo.length)&&<><button disabled={!t.undo.length} onClick={()=>t.rewind(true)}>Undo</button><button disabled={!t.redo.length} onClick={()=>t.rewind(false)}>Redo</button></>}<button className="labelled" id="addRow" onClick={add}><Icon name="plus"/>Add row</button><button className="labelled" id="deleteRow" disabled={!count} onClick={()=>remove(t)}>{removeLabel(t).startsWith('Delete')&&<Icon name="minus"/>}{removeLabel(t)}</button><button id="setNull" disabled={!count||t.cell<0} onClick={()=>clear(t)}>Set NULL</button></>}
 <button className="labelled" id="filter" disabled={structure} aria-pressed={filter} onClick={()=>{if(filter)t.filter='';setFilter(!filter)}}><Icon name="filter"/>{'Filter'+(table&&filtered?' · '+filtered:'')}</button>
 <button id="inspect" title="Record inspector" disabled={!count||t.loading||!!t.error} aria-pressed={!!(t.inspect??mongo)} onClick={()=>t.inspect=!(t.inspect??mongo)}><Icon name="file"/><span className="button-label">Inspector</span></button>
 <button className="button export-button" id="export" title="Export CSV" disabled={locked||!result?.columns?.length} onClick={save}><Icon name="download"/><span className="button-label">Export CSV</span></button></div></div>
 {filter&&!structure&&(table?<Filter t={t}/>:<input autoFocus id="filterText" placeholder="Filter loaded rows…" value={t.filter} onChange={e=>t.filter=e.target.value}/>)}
 <div className="split"><div id="output" className="output" aria-live="polite">
 {empty&&!data?.columns.length?empty:t.loading||t.error||!data?.columns?.length?<div className="state">{t.error||(!result&&!t.loading?'Run a query or select a table.':status)}{t.running&&t.browser&&!mongo&&<button className="button" id="stop-preview" disabled={t.stopping} onClick={()=>void t.stop()}><Icon name="stop"/>{t.stopping?'Stopping…':'Stop'}</button>}{!!t.error&&browsing&&t.order&&<button className="button" id="clear-sort" onClick={()=>{t.order=undefined;void t.preview()}}>Remove sorting</button>}</div>:structure?<div className="structure-view">
 <section className="structure-section"><h4>Columns <small>{count}</small></h4><Grid data={data} t={t}/></section>
 <section className="structure-section"><h4>Indexes <small>{t.indexes?.rows.length??0}</small></h4>{t.indexes?.rows.length?<table className="data-grid"><thead><tr>{t.indexes.columns.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>{t.indexes.rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{display(v)}</td>)}</tr>)}</tbody></table>:<div className="structure-empty">No indexes found</div>}</section>
 <section className="structure-section"><h4>Foreign keys <small>{t.foreignKeys?.rows.length??0}</small></h4>{t.foreignKeys?.rows.length?<table className="data-grid"><thead><tr>{t.foreignKeys.columns.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>{t.foreignKeys.rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{display(v)}</td>)}</tr>)}</tbody></table>:<div className="structure-empty">No foreign keys found</div>}</section>
 </div>:<><Grid data={data} t={t}/>{empty}</>}</div>
 {!t.loading&&!t.error&&data&&count>0&&(t.inspect??!!docs)&&<Inspector t={t} count={count} doc={docs?.docs[index]??record(data.columns,data.rows[index])}/>}</div>
 {changes.length>0&&<div id="pending" className="bar"><span className="labelled"><i className="online-dot"/>{plural(changes.length,'pending change')}</span><button className="button" onClick={()=>{t.undo=[];t.redo=[];t.draft=undefined}}>Discard</button><button className="button primary" onClick={()=>app.modal=<Review t={t}/>}>Review changes</button></div>}
 <div className="result-footer"><span id="result-status">{status}</span><div className="pagination">{browsing&&<select id="page-size" aria-label="Rows per page" disabled={locked} value={t.size} onChange={e=>void t.resize(Number(e.target.value))}>{[5,10,50,100,500,1000].map(n=><option key={n} value={n}>{n} rows</option>)}</select>}<Tool id="back" title="Previous page" name="left" disabled={locked||!t.browser||structure||!t.offset} onClick={()=>t.preview(Math.max(0,t.offset-t.size))}/><span id="page">Page {1+t.offset/t.size}</span><Tool id="next" name="chevron" title="Next page" disabled={locked||!t.browser||structure||!result?.more} onClick={()=>t.preview(t.offset+t.size)}/></div></div></section>
})
