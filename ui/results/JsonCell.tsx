import {useState} from 'react'
import {Dialog} from '../Dialog'
import {message} from '../api'
import {app} from '../workspace/model'
import {indent} from '../editor/json'
import {Tree} from './Inspector'

export function JsonCell({value,save}:{value:string;save:(text:string)=>void}){
 const [text,set]=useState(value)
 let error='',parsed:unknown
 try{parsed=JSON.parse(text)}catch(e){error=message(e)}
 return <Dialog title="Edit JSON" kind="wide"><div className="dialog-form">
 <div className="form-body"><textarea rows={10} aria-label="JSON value" value={text} onChange={e=>set(e.target.value)}/>
 {error?<small className="danger">{error}</small>:<Tree name="Document" value={parsed}/>}</div>
 <div className="dialog-actions"><button className="button aside" disabled={!!error} onClick={()=>set(indent(text))}>Format</button>
 <button className="button primary" disabled={!!error} onClick={()=>{save(text);app.close()}}>Stage change</button></div></div></Dialog>
}
