import type {UpdateInfo,UpdateProgress} from './api'

export function shouldNotifyUpdate(info:UpdateInfo|null,skipped:string,manual=false){
 if(!info)return false
 if(manual)return true
 return info.version!==skipped
}

export function updatePercent(progress:UpdateProgress|null){
 if(!progress?.total||progress.total<=0)return null
 return Math.min(100,Math.round((progress.downloaded/progress.total)*100))
}

export function formatBytes(bytes:number){
 if(bytes<1024)return `${bytes} B`
 if(bytes<1024*1024)return `${(bytes/1024).toFixed(1)} KB`
 return `${(bytes/(1024*1024)).toFixed(1)} MB`
}

export function newerVersion(current:string,previous:string){
 const [a,pre]=current.split('-',2),[b,old]=previous.split('-',2)
 const order=a.localeCompare(b,'en',{numeric:true})
 if(order)return order>0
 if(!pre||!old)return !!old&&!pre
 return pre.localeCompare(old,'en',{numeric:true})>0
}
export function releaseAction(version:string,seen:string|null,firstRun:boolean){
 if(!version||version==='0.0.0')return 'skip'
 if(!seen&&firstRun)return 'baseline'
 return !seen||newerVersion(version,seen)?'show':'skip'
}
