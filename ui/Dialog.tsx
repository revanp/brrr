import {useLayoutEffect,useRef,type ReactNode} from 'react'
import {app} from './workspace/model'
import {Tool} from './Icon'
export function Dialog({title,children,id='sheet',kind='',busy=false,close=app.close}:{title:string;children:ReactNode;id?:string;kind?:string;busy?:boolean;close?:()=>void}){
 const ref=useRef<HTMLDialogElement>(null)
 useLayoutEffect(()=>{
 const el=ref.current!
 el.showModal()
 // showModal focuses the close button, so move on to the first text field, or to nothing in particular.
 const field=[...el.querySelectorAll<HTMLInputElement>('input:not([type=checkbox],[type=file]):enabled')].find(i=>i.offsetParent)
 ;(field??el).focus()
 return ()=>el.close()
 },[])
 return <dialog ref={ref} id={id} tabIndex={-1} className={kind} aria-label={title} onCancel={e=>{e.preventDefault();if(!busy)close()}}>
 <div className="bar dialog-title"><strong id="form-title">{title}</strong><Tool title="Close" name="x" disabled={busy} onClick={close}/></div>{children}</dialog>
}
