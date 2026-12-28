import {useState} from 'react'
import {observer} from 'mobx-react-lite'
import {app,isView,type Place} from './model'
import {MenuRow,invoke,tableActions,type Action} from '../connections/Explorer'
import {Icon} from '../Icon'
import {isLocal} from '../engines'

const kindOf=(kind:string)=>/^base table$/i.test(kind)?'Table':kind.charAt(0).toUpperCase()+kind.slice(1).toLowerCase()

/** The tab that is always first: what's inside the selected database, or schema on PostgreSQL. */
export const Objects=observer(function Objects({at}:{at:Place}){
 const {profile:p,database:db,schema}=at
 const [picked,pick]=useState(''),[search,set]=useState('')
 const items=p.objects.get(db),failure=p.failed.get(db)
 const matches=(name:string)=>name.toLowerCase().includes(search.toLowerCase())
 const choosing=p.driver==='postgres'&&!schema
 const inside=(items??[]).filter(o=>!schema||o.schema===schema)
 const shown=inside.filter(o=>matches(o.name)),item=shown.find(o=>o.name===picked)
 const schemas=choosing?[...new Set([...p.schemas.get(db)??[],...inside.map(o=>o.schema)])].filter(matches):[]
 const noun=p.driver==='mongo'?'collection':'table'
 const actions=item?tableActions(p,db,item):[]
 const edit=actions.find(([name])=>/^(Edit|Rename|Show)/.test(name)),drop=actions.find(([name])=>name.startsWith('Drop'))
 const create:Action|undefined=choosing||isLocal(p.driver)?undefined:schema?['Create table',()=>app.design(p,db,schema)]:tableActions(p,db)[0]
 const button=(id:string,label:string,fn?:Action[1])=><button key={id} id={id} className="button" disabled={!fn} onClick={()=>fn&&void invoke(fn)}>{label}</button>
 const count=choosing?schemas.length:shown.length
 return <section className="objects" aria-label="Objects">
 <div className="editor-toolbar"><div className="crumbs"><Icon name="database"/><strong>{app.alias(p,db)}</strong>{schema&&p.driver==='postgres'&&<><Icon name="chevron"/><span>{schema}</span></>}</div>
 <div className="toolbar-actions">{!choosing&&<>{button('object-open','Open '+(isView(item)?'view':noun),item&&(()=>app.open(p,db,item)))}{p.driver!=='csv'&&<>{(!isLocal(p.driver)||edit)&&button('object-edit',edit?.[0]??(noun==='table'?'Edit table':'Rename collection'),edit?.[1])}{create&&button('object-create',create[0],create[1])}{button('object-create-view','Create view',()=>app.designView(p,db,schema??(p.driver==='sqlite'?'main':'')))}{(!isLocal(p.driver)||drop)&&button('object-drop',drop?.[0]??'Drop '+noun,drop?.[1])}</>}</>}
 <label className="search"><Icon name="search"/><input aria-label="Search objects" placeholder="Search…" value={search} onChange={e=>set(e.target.value)}/></label></div></div>
 <div className="objects-list">
 <div className="objects-head"><span>Name</span><span>{choosing?'Objects':'Type'}</span></div>
 {schemas.map(name=><button key={name} className="objects-row" onClick={()=>app.browse(p,db,name)}><Icon name="folder"/><span>{name}</span><small>{inside.filter(o=>o.schema===name).length}</small></button>)}
 {!choosing&&shown.map(o=><MenuRow key={o.name} style="objects-item" label={o.name} actions={[['Open '+(isView(o)?'view':noun),()=>app.open(p,db,o)],...tableActions(p,db,o)]}>
 <button className={'objects-row'+(o===item?' current':'')} aria-pressed={o===item} onClick={()=>pick(o.name)} onDoubleClick={()=>app.open(p,db,o)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();app.open(p,db,o)}}}><Icon name={isView(o)?'columns':'table'}/><span>{o.name}</span><small>{kindOf(o.kind)}</small></button></MenuRow>)}
 {!count&&<div className="state">{!items?failure===undefined?'Loading objects…':<><strong>Couldn’t load this database.</strong>{failure}<button className="button" onClick={()=>invoke(()=>p.load(db))}>Try again</button></>:search?'Nothing found for “'+search+'”.':'Nothing here yet.'}</div>}
 </div>
 <div className="objects-foot">{items&&count+' '+(choosing?count===1?'schema':'schemas':count===1?'object':'objects')}</div></section>
})
