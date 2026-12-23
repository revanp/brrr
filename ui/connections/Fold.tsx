import {useRef,type MouseEvent,type ReactNode} from 'react'

const reduced=matchMedia('(prefers-reduced-motion:reduce)')
// A native <details> hides its content at once when closed, so closing waits for the animation.
export function Fold({title,note,open,children}:{title:string;note?:string;open?:boolean;children:ReactNode}){
 const content=useRef<HTMLDivElement>(null)
 function toggle(e:MouseEvent){
 e.preventDefault()
 const el=content.current!,details=el.closest('details')!
 const opening=!details.open||details.hasAttribute('data-closing')
 const from=details.open?el.offsetHeight:0
 el.getAnimations().forEach(a=>a.cancel())
 details.open=true
 details.toggleAttribute('data-closing',!opening)
 const still=reduced.matches||document.documentElement.classList.contains('quiet')
 const animation=el.animate({height:[from+'px',(opening?el.scrollHeight:0)+'px'],opacity:opening?[from?1:0,1]:[1,0]},{duration:still?0:220,easing:'cubic-bezier(0.22, 1, 0.36, 1)',fill:'forwards'})
 animation.onfinish=()=>{
 if(!opening){details.open=false;details.removeAttribute('data-closing')}
 animation.cancel()
 if(opening)details.scrollIntoView({block:'nearest',behavior:still?'auto':'smooth'})
 }
 }
 return <details open={open}><summary onClick={toggle}>{title}{note&&<small>{note}</small>}</summary><div className="fold" ref={content}>{children}</div></details>
}
