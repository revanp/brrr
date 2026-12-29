import type {Entity} from '../../shared/api'
import type {Tab} from './model'
export interface Bookmark {profile:string;database:string;item?:Entity;saved?:string;offset:number;size:number;active:boolean;pinned:boolean;cursor:number}
export function bookmarks(tabs:Tab[],active?:Tab):Bookmark[]{
 return tabs.flatMap(t=>t.designer||!t.saved&&(!t.browser||!t.object)?[]:[{
 profile:t.profile.id,database:t.database,item:t.browser?t.object:undefined,saved:t.saved,
 offset:t.applied.conditions.length?0:t.offset,size:t.size,active:t===active,pinned:t.pinned,cursor:t.saved?t.cursor:0
 }])
}
export function previousSession():Bookmark[]{
 if(localStorage.getItem('restore')!=='1')return []
 try{const saved=JSON.parse(localStorage.getItem('session')??'[]');return Array.isArray(saved)?saved:[]}catch{return []}
}
