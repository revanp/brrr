import {useLayoutEffect,useRef,useState} from 'react'

/** A text field that suggests values but accepts anything, for types and functions Brrr doesn't know. */
export function Combo({value,onChange,options,label,placeholder}:{value:string;onChange:(value:string)=>void;options:string[];label:string;placeholder?:string}){
 const input=useRef<HTMLInputElement>(null),list=useRef<HTMLDivElement>(null)
 const fresh=useRef(false)
 const [open,setOpen]=useState(false),[index,move]=useState(-1)
 const query=value.trim().toLowerCase()
 const shown=options.includes(value)?options:options.filter(o=>o.toLowerCase().includes(query))
 const visible=open&&shown.length>0
 // A popover escapes the scrolling table that would otherwise clip it.
 useLayoutEffect(()=>{
 const el=list.current
 if(!visible||!el)return
 const r=input.current!.getBoundingClientRect()
 el.showPopover()
 el.style.minWidth=r.width+'px'
 el.style.left=Math.min(r.left,innerWidth-el.offsetWidth-6)+'px'
 el.style.top=(r.bottom+4+el.offsetHeight>innerHeight?Math.max(6,r.top-4-el.offsetHeight):r.bottom+4)+'px'
 const close=(e:Event)=>{if(!el.contains(e.target as Node))setOpen(false)}
 addEventListener('scroll',close,true)
 return ()=>removeEventListener('scroll',close,true)
 },[visible,shown.length])
 useLayoutEffect(()=>{list.current?.children[index]?.scrollIntoView({block:'nearest'})},[index])
 function pick(v:string){onChange(v);setOpen(false);move(-1)}
 return <><input ref={input} role="combobox" aria-expanded={visible} aria-label={label} autoComplete="off" spellCheck={false} placeholder={placeholder} value={value}
 onFocus={e=>{fresh.current=true;e.currentTarget.select();setOpen(true)}} onClick={e=>{
 // Releasing the mouse drops the selection made on focus, so typing would add to the old value.
 if(fresh.current)e.currentTarget.select()
 fresh.current=false;setOpen(true)
 }} onBlur={()=>{setOpen(false);move(-1)}} onChange={e=>{onChange(e.target.value);setOpen(true);move(-1)}} onKeyDown={e=>{
 if(e.key==='Escape'&&visible){e.preventDefault();e.stopPropagation();setOpen(false)}
 if(e.key==='Enter'&&visible&&shown[index]){e.preventDefault();pick(shown[index])}
 if(shown.length&&['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();setOpen(true);move((index+(e.key==='ArrowDown'?1:-1)+shown.length)%shown.length)}
 }}/>
 {visible&&<div className="combo-list" ref={list} popover="manual">{shown.map((o,i)=><button type="button" key={o} tabIndex={-1} className={i===index?'current':''} onPointerDown={e=>e.preventDefault()} onClick={()=>pick(o)}>{o}</button>)}</div>}</>
}
