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
