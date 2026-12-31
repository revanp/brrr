import { format } from 'sql-formatter';
import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-mono/latin-400.css';
import { EditorState, Compartment } from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { acceptCompletion, autocompletion } from '@codemirror/autocomplete';
import { json } from '@codemirror/lang-json';

const dialect = new Compartment();
const theme = EditorView.theme(
  {
    '&': { color: 'var(--text)', fontSize: 'var(--size)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.53' },
    '.cm-content': { padding: '12px 0', caretColor: 'var(--accent)' },
    '.cm-line': { padding: '0 12px' },
    '.cm-gutters': {
      background: 'var(--panel)',
      color: 'var(--muted)',
      border: '0',
      minWidth: '47px',
      justifyContent: 'end',
    },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 10px 0 14px' },
    '.cm-activeLine, .cm-activeLineGutter': { background: 'var(--lineFocus)' },
    '.cm-tooltip': { background: 'var(--panel)', color: 'var(--text)', border: '1px solid var(--line)', borderRadius: '8px', overflow: 'hidden', boxShadow: '0 8px 24px #00000026' },
    '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--mono)', fontSize: '12.5px', maxHeight: '230px', minWidth: '220px' },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { display: 'flex', alignItems: 'baseline', gap: '14px', padding: '4px 10px' },
    '.cm-tooltip-autocomplete ul li[aria-selected]': { background: 'var(--selected)', color: 'var(--text)' },
    '.cm-completionMatchedText': { textDecoration: 'none', fontWeight: '650' },
    '.cm-completionDetail': { marginLeft: 'auto', fontStyle: 'normal', fontSize: '11px', color: 'var(--faint)' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { background: 'var(--selected) !important' },
  },
  { dark: true },
);
const highlighting = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.keyword, color: 'var(--keyword)' },
    { tag: tags.comment, color: 'var(--muted)', fontStyle: 'italic' },
    { tag: tags.number, color: 'var(--literal)' },
    { tag: tags.string, color: 'var(--literal)' },
    { tag: tags.propertyName, color: 'var(--keyword)' },
    { tag: tags.operator, color: 'var(--text)' },
  ]),
);
function extensions(driver:Driver, known:Known = {items:[],fields:new Map()}) {
  return driver === 'mongo' ? json() : sqlSupport(driver, known);
}
function runCurrent(tab:Tab,state:EditorState){
 const {from,to}=state.selection.main
 const statement=statementAt(tab.profile.driver,state.doc.toString(),from,to)
 if(statement)void run(tab,statement)
 else app.toast('Place the cursor inside a complete SQL statement, or select what to run.')
}

function editorState(tab:Tab,execute: (state: EditorState) => void) {
  return EditorState.create({
    doc: tab.text,selection:{anchor:tab.cursor<0?tab.text.length:Math.min(tab.cursor,tab.text.length)},
    extensions: [
      dialect.of(extensions(tab.profile.driver)),
      theme,
      history(),
      autocompletion({ icons: false }),
      lineNumbers(),
      drawSelection(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      highlighting,
      keymap.of([
        {
          key:'Mod-Shift-Enter',
          run:({state})=>{
            if(tab.mongo||tab.designer)return false
            runCurrent(tab,state)
            return true
          },
        },
        {
          key: 'Mod-Enter',
          run: (view) => {
            execute(view.state);
            return true;
          },
        },
        { key: 'Tab', run: acceptCompletion },
        indentWithTab,
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      EditorView.updateListener.of((event) => {
        if (event.docChanged) tab.content = event.state.doc.toString();
        updatePosition(tab,event.state);
      }),
    ],
  });
}
import {useLayoutEffect,useRef,useState,useEffect} from 'react'
import {autorun,reaction} from 'mobx'
import {observer} from 'mobx-react-lite'
import type {Driver} from '../../shared/api'
import {app,type Tab} from '../workspace/model'
import {Icon,Tool} from '../Icon'
import {isLocal} from '../engines'
import {ask,get,message,mod} from '../api'
import {schemasIn,sqlSupport,type Known} from './complete'
import {indent} from './json'
import {run} from './run'
import {statementAt} from './statement'
import {leave,saveQuery} from '../workspace/Leave'

function updatePosition(t:Tab,s:EditorState){
 const pos=s.selection.main.head,line=s.doc.lineAt(pos)
 t.cursor=pos
 t.position='Ln '+line.number+', Col '+(pos-line.from+1)
}
export function download(text:string,name:string){
 const link=document.createElement('a')
 link.href=URL.createObjectURL(new Blob([text]));link.download=name;link.click()
 setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}
function command(tab:Tab,text:string,label:string){
 const t=app.add(tab.profile,tab.database,tab.object,text,label)
 t.operation='command';t.once=true
}
export function addDocument(tab:Tab){command(tab,JSON.stringify({insert:tab.object?.name,documents:[{}]},null,2),'Add document')}
/** `shown` is the document as the engine sent it, because parsing it would round large numbers. */
export async function editDocument(tab:Tab,shown:string){
 try{command(tab,await get('editDocument',{...tab.scope,query:shown}),'Edit document')}catch(e){app.toast(message(e))}
}

export function Code({driver,text}:{driver:Driver;text:string}){
 const host=useRef<HTMLDivElement>(null)
 useLayoutEffect(()=>{
 const view=new EditorView({parent:host.current!,doc:text,extensions:[extensions(driver),theme,highlighting,lineNumbers(),EditorView.lineWrapping,EditorState.readOnly.of(true)]})
 return ()=>view.destroy()
 },[driver,text])
 return <div className="code-view" ref={host}/>
}
const longTransaction=5*60*1000
function TransactionBadge({start,label}:{start:number;label:string}){
 const [overdue,warn]=useState(()=>Date.now()-start>=longTransaction)
 useEffect(()=>{
 if(overdue)return
 const timeout=setTimeout(()=>{
 warn(true)
 app.toast('Transaction open for 5+ minutes in '+label+'. Check for locks.')
 },start+longTransaction-Date.now())
 return ()=>clearTimeout(timeout)
 },[start,label,overdue])
 return overdue?<strong className="danger">TX 5+ min · </strong>:<>TX · </>
}
export const Tabs=observer(function Tabs(){
 const selected=useRef<HTMLDivElement>(null)
 useLayoutEffect(()=>{void selected.current?.scrollIntoView({block:'nearest',inline:'nearest'})},[app.active])
 return <div className="tabs"><div id="tabs" role="tablist"><div className={'query-tab pinned'+(app.active?'':' active')}><button role="tab" id="objects-tab" aria-selected={!app.active} onClick={()=>app.active=undefined}><Icon name="database"/><span>Objects</span></button></div>{app.tabs.toSorted((a,b)=>Number(b.pinned)-Number(a.pinned)).map(t=><div key={t.id} ref={app.active===t?selected:null} className={'query-tab'+(t===app.active?' active':'')}>
 <Tool name={t.pinned?'pinned':'pin'} title={t.pinned?'Unpin tab':'Pin tab'} onClick={()=>t.pinned=!t.pinned}/>
 <button role="tab" aria-selected={app.active===t} onClick={()=>app.select(t)}><Icon name={t.browser?'table':t.designer==='users'?'user':t.designer?'columns':'file'}/><small className={t.profile.safety.environment}>{t.profile.safety.environment}{t.profile.safety.readOnly?' · RO':''}</small><span>{!!t.transactionSince&&<TransactionBadge key={t.transactionSince} start={t.transactionSince} label={t.label}/>}{t.label}{t.unsaved||t.dirty?' •':''}</span></button>
 {t.running&&<Tool name="stop" title={'Stop '+t.label} disabled={t.stopping} onClick={()=>void t.stop()}/>}
 <Tool name="x" title={'Close '+t.label} onClick={async()=>{
 if(t.managedRun)return app.toast('Stop the query or wait for the transaction to finish.')
 if(t.running&&!t.browser&&!await ask('“'+t.label+'” is still running. Stop it and close the tab?'))return
 if(!await leave([t]))return
 void t.stop()
 if(!t.designer&&!t.draft){app.closed.unshift(t);app.closed.length=Math.min(app.closed.length,10)}
 app.remove([t])
 }}/>
 </div>)}</div><Tool id="new-query" name="plus" title="New query tab" onClick={()=>app.query()}/></div>
})
/** An editor for the tab's text, with completion. */
export function useEditor(t:Tab,execute:(state:EditorState)=>void){
 const host=useRef<HTMLDivElement>(null),view=useRef<EditorView|null>(null)
 useLayoutEffect(()=>{
 const v=new EditorView({parent:host.current!,state:t.state??editorState(t,execute)})
 view.current=v;updatePosition(t,v.state)
 if(!t.browser&&!t.text&&!t.designer)v.focus()
 // Table tabs hide the editor, so they don’t need to know every column.
 const {profile:p,database:db}=t,suggest=!t.mongo&&!t.browser
 const stops=suggest?[autorun(()=>{
 const items=p.objects.get(db)
 if(items)for(const schema of p.driver==='postgres'?schemasIn(t.content,items,t.object?.schema):[''])void p.loadFields(db,schema)
 }),reaction(()=>extensions(p.driver,{items:p.objects.get(db)??[],fields:new Map(p.fields.get(db))}),support=>v.dispatch({effects:dialect.reconfigure(support)}),{fireImmediately:true})]:[]
 // Its text was replaced when the two differ, so what this editor holds is out of date.
 return ()=>{stops.forEach(stop=>stop());t.state=v.state.doc.toString()===t.content?v.state:undefined;v.destroy();view.current=null}
 },[t])
 return {host,view}
}
const Transactions=observer(function Transactions({t,atomic}:{t:Tab;atomic:()=>void}){
 const [now,tick]=useState(Date.now)
 const start=t.transactionSince
 useEffect(()=>{
 if(!start)return
 const timer=setInterval(()=>tick(Date.now()),1000)
 return ()=>clearInterval(timer)
 },[start])
 const seconds=Math.max(0,Math.floor((now-start)/1000)),overdue=!!start&&now-start>=longTransaction
 return <div className="transaction-bar">
 <select aria-label="Commit mode" disabled={t.loading||!!start} value={t.manual?'manual':'auto'} onChange={async e=>{
 const manual=e.target.value==='manual'
 if(manual||await t.finish('releaseSession'))t.manual=manual
 }}>
 <option value="auto">Auto-commit</option><option value="manual">Manual commit</option>
 </select>
 {t.manual?<><span role="status" className={overdue?'danger':''}>{start?
 (overdue?'Open for 5+ min · Check locks':'Transaction active')+' · '+t.transactionCount+' · '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'):
 t.sessionOpen?'Session open · Next Run starts a transaction':'Next Run starts a transaction'}</span>
 <button className="button" disabled={!start||t.loading} onClick={()=>void t.finish('rollback')}>Rollback</button>
 <button className="button primary" disabled={!start||t.loading} onClick={()=>void t.finish('commit')}>Commit</button></>:
 <button className="button" disabled={t.loading||!t.profile.connected} onClick={atomic} title="Commit the selection or script only if every statement succeeds">Run in transaction</button>}
 </div>
})
export const Editor=observer(function Editor({t}:{t:Tab}){
 const file=useRef<HTMLInputElement>(null)
 // A tab keeps its key bindings after this editor unmounts, so they pass the state in.
 function execute(s:EditorState,atomic=false){
 const {from,to}=s.selection.main
 void run(t,from===to?s.doc.toString():s.sliceDoc(from,to),atomic)
 }
 const {host,view}=useEditor(t,execute)
 const text=()=>view.current!.state.doc.toString()
 function reformat(){
 try{
 const value=t.mongo?indent(text()):format(text(),{language:t.profile.driver==='mysql'?'mysql':t.profile.driver==='postgres'?'postgresql':'sqlite',keywordCase:'upper'})
 view.current!.dispatch({changes:{from:0,to:text().length,insert:value}})
 }catch(e){app.toast(message(e))}
 }
 return <div className="editor-panel"><Tabs/><div className="editor-toolbar">
 <div className="crumbs"><Icon name="database"/><strong id="database-name">{app.alias(t.profile,t.database)||'Select a database'}</strong><Icon name="chevron"/><span id="schema">{[t.object?.schema,t.browser&&t.object?.name].filter(Boolean).join(' / ')}</span></div>
 <div className="toolbar-actions">
 {t.mongo&&<>{t.object&&<button className="labelled" id="newDocument" onClick={()=>addDocument(t)}><Icon name="plus"/>Add document</button>}<select id="mongo-mode" value={t.operation} onChange={e=>t.operation=e.target.value==='command'?'command':'query'}><option value="query">Find filter</option><option value="command">Database command</option></select></>}
 <input ref={file} hidden type="file" accept=".sql,.json,.txt" onChange={async e=>{const f=e.target.files?.[0];if(f)app.add(t.profile,t.database,t.object,await f.text(),f.name)}}/>
 <Tool id="open-file" title="Open query file" name="folder" onClick={()=>file.current?.click()}/>
{(!t.browser||t.mongo)&&<Tool id="keep-query" title={'Save query ('+mod+' + S)'} name="save" onClick={()=>void saveQuery(t)}/>}
 <Tool id="save-file" title="Export as a file" name="download" onClick={()=>download(text(),t.label.replace(/\.(sql|json|txt)$/i,'')+(t.mongo?'.json':'.sql'))}/>
 <button className="labelled" id="format" onClick={reformat}><Icon name="format"/>Format</button><button id="explain" onClick={()=>app.add(t.profile,t.database,t.object,(isLocal(t.profile.driver)?'EXPLAIN QUERY PLAN ':'EXPLAIN ')+text(),'Explain')}>Explain</button>
 {!t.mongo&&!t.running&&<button id="run-current" className="button" title={'Run Current Statement ('+mod+' + Shift + Enter)'} disabled={!t.profile.connected||t.loading||!!t.draft} onClick={()=>runCurrent(t,view.current!.state)}><Icon name="play"/>Run Current Statement</button>}
 {t.running?<button className="button" id="stop" title={'Stop ('+mod+' + .)'} disabled={t.stopping} onClick={()=>void t.stop()}><Icon name="stop"/>{t.stopping?'Stopping…':'Stop'}</button>:<button className="button primary" id="run" disabled={!t.profile.connected||t.loading} onClick={()=>execute(view.current!.state)}><Icon name="play"/>{t.mongo&&t.operation==='query'?'Find':'Run'}<span id="run-shortcut">{mod} Enter</span></button>}
 </div></div>
 {!t.mongo&&!t.browser&&t.profile.driver!=='csv'&&!t.profile.safety.readOnly&&<Transactions t={t} atomic={()=>execute(view.current!.state,true)}/>}
 <div id="editor" ref={host}/>
 <div id="resize" title="Drag to resize editor" onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={e=>{
 if(!e.currentTarget.hasPointerCapture(e.pointerId))return
 const main=e.currentTarget.closest('main')!
 main.style.setProperty('--editorHeight',Math.max(160,Math.min(main.clientHeight-176,e.clientY-main.getBoundingClientRect().top))+'px')
 }} onDoubleClick={e=>e.currentTarget.closest('main')!.style.removeProperty('--editorHeight')}/>
 {t.mongo&&t.operation==='query'&&<div id="mongoOptions">Sort<input id="sort" placeholder="{}" value={t.sort} onChange={e=>t.sort=e.target.value}/>Limit<input id="limit" type="number" min={1} max={500} value={t.limit} onChange={e=>t.limit=Number(e.target.value)}/></div>}
 </div>
})
