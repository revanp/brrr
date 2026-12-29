import {edits} from './data'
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
/** Marks the selected row for deletion, or takes the mark away again. A new row just disappears. */
export function remove(t:Tab){
 const data:Draft|undefined=t.draft??t.result,i=t.index
 if(!t.editable||!data?.rows[i])return
 if(i>=t.result!.rows.length)return draft(t,{...data,rows:data.rows.toSpliced(i,1)})
 const removed=data.removed??[]
 draft(t,{...data,removed:removed.includes(i)?removed.filter(x=>x!==i):[...removed,i]})
}
