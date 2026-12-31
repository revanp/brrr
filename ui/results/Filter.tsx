import {observer} from 'mobx-react-lite'
import {Icon,Tool} from '../Icon'
import type {Operator} from '../../shared/api'
import type {Tab} from '../workspace/model'
import {operatorsFor,withOperator} from './data'

/** Conditions the server applies to the whole table. */
export const Filter=observer(function Filter({t}:{t:Tab}){
 const locked=t.loading||!!t.draft,type=(name:string)=>t.fields.find(f=>f.name===name)?.type??''
 function add(){const [field]=t.fields;if(field)t.conditions.push(withOperator({column:field.name,operator:'=',values:[]},operatorsFor(field.type)[0][0]))}
 return <form id="table-filter" onSubmit={e=>{e.preventDefault();if(!locked)void t.applyFilter()}}>
 {t.conditions.map((c,i)=>{
 const operators=operatorsFor(type(c.column))
 return <div className="condition" key={i}><span>{i===0?'Where':i===1?<select aria-label="Combine conditions" value={t.any?'or':'and'} onChange={e=>t.any=e.target.value==='or'}><option value="and">and</option><option value="or">or</option></select>:t.any?'or':'and'}</span>
 <select aria-label="Column" value={c.column} onChange={e=>{
 const column=e.target.value,allowed=operatorsFor(type(column))
 t.conditions[i]=withOperator({...c,column},allowed.some(([o])=>o===c.operator)?c.operator:allowed[0][0])
 }}>{t.fields.map(f=><option key={f.name}>{f.name}</option>)}</select>
 <select aria-label="Operator" value={c.operator} onChange={e=>t.conditions[i]=withOperator(c,e.target.value as Operator)}>{operators.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select>
 {c.values.map((value,j)=><input key={j} autoFocus={!j&&!value} required={c.operator!=='='&&c.operator!=='!='} aria-label={j?'To':'Value'} autoComplete="off" spellCheck={false} placeholder={c.operator==='in'?'Separate with commas':c.operator==='between'?j?'to':'from':'Value'} value={value} onChange={e=>c.values[j]=e.target.value}/>)}
 <Tool name="x" title="Remove condition" onClick={()=>t.conditions.splice(i,1)}/></div>
 })}
 <div className="condition"><button type="button" className="labelled" id="add-condition" disabled={!t.fields.length} onClick={add}><Icon name="plus"/>Add condition</button>
 <button className="button primary" id="apply-filter" disabled={locked}>Apply</button>
 {(t.applied.conditions.length>0||t.conditions.length>0)&&<button type="button" id="clear-filter" disabled={locked} onClick={()=>void t.clearFilter()}>Clear</button>}
 {!!t.draft&&<small>Save or discard your changes first.</small>}</div></form>
})
