import {useLayoutEffect,useRef,type ReactNode} from 'react'
import {app} from './workspace/model'
import {Tool} from './Icon'
export function Dialog({title,children,id='sheet',kind='',busy=false}:{title:string;children:ReactNode;id?:string;kind?:string;busy?:boolean}){
 const ref=useRef<HTMLDialogElement>(null)
 useLayoutEffect(()=>{const el=ref.current!;el.showModal();return ()=>el.close()},[])
 return <dialog ref={ref} id={id} className={kind} aria-label={title} onCancel={e=>{e.preventDefault();if(!busy)app.close()}}>
 <div className="bar dialog-title"><strong id="form-title">{title}</strong><Tool title="Close" name="x" disabled={busy} onClick={app.close}/></div>{children}</dialog>
}
