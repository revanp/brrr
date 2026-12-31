import {between,edits,shown} from './data'
import {app,type Draft,type Tab} from '../workspace/model'

function draft(t:Tab,next:Draft){t.stage(edits(t.result!,next).length?next:undefined)}
/** Sets the focused cell to NULL, which typing can’t do. */
export function clear(t:Tab){
 const data=t.draft??t.result
 if(!t.editable||!data?.rows[t.index]||t.cell<0)return app.toast('Choose a cell first.')
 if(t.draft?.removed?.includes(t.index))return
 const rows=data.rows.slice();rows[t.index]=rows[t.index].with(t.cell,null)
 draft(t,{...data,rows})
}
function selection(t:Tab){
 const data=t.draft??t.result
 return data?between(shown(data,t.filter),t.index,t.anchor?.[0]??t.index):[]
}
/** Whether every selected row is already marked, so the button takes the marks away. */
const marked=(t:Tab)=>{
 const rows=selection(t)
 return rows.length>0&&rows.every(i=>t.draft?.removed?.includes(i))
}
export const removeLabel=(t:Tab)=>{
 const {length}=selection(t)
 return (marked(t)?'Keep ':'Delete ')+(length>1?length+' rows':'row')
}
/** Marks the selected rows for deletion, or takes the marks away again. New rows just disappear. */
export function remove(t:Tab){
 const data:Draft|undefined=t.draft??t.result,rows=selection(t)
 if(!t.editable||!data)return
 if(!rows.length)return app.toast('Choose a row first.')
 const removed=data.removed??[],saved=t.result!.rows.length
 draft(t,{...data,
 removed:marked(t)?removed.filter(i=>!rows.includes(i)):[...new Set([...removed,...rows.filter(i=>i<saved)])],
 rows:data.rows.filter((_,i)=>i<saved||!rows.includes(i))})
 t.anchor=undefined
}
