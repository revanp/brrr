import type {Bridge,Config,Op,Operations,Profile,Reply,Request,UpdateInfo,UpdateProgress} from '../shared/api'

type TauriInternals={
 invoke:<T>(cmd:string,args?:Record<string,unknown>)=>Promise<T>
 transformCallback?:(callback:(payload:unknown)=>void,once?:boolean)=>number
}
const tauri=(window as unknown as {__TAURI_INTERNALS__?:TauriInternals}).__TAURI_INTERNALS__

function detectPlatform(){
 if(typeof navigator==='undefined')return ''
 const ua=navigator.userAgent.toLowerCase()
 if(ua.includes('mac'))return 'darwin'
 if(ua.includes('win'))return 'win32'
 return 'linux'
}

function listenEvent<T>(internals:TauriInternals,event:string,handler:(payload:T)=>void):Promise<()=>void>{
 if(!internals.transformCallback)return Promise.resolve(()=>{})
 const callbackId=internals.transformCallback((raw)=>{
  const payload=(raw as {payload?:T})?.payload
  if(payload!==undefined)handler(payload)
 })
 return internals.invoke<number>('plugin:event|listen',{
  event,
  target:{kind:'Any'},
  handler:callbackId,
 }).then((eventId)=>()=>{
  void internals.invoke('plugin:event|unlisten',{event,eventId})
 }).catch(()=>()=>{})
}

function createTauriBridge(internals:TauriInternals):Bridge{
 return {
  request:<K extends Op>(req:Request<K>)=>internals.invoke<Reply<K>>('db_request',{req}),
  profiles:()=>internals.invoke<Profile[]>('profiles_list'),
  config:(id:string)=>internals.invoke<Config|null>('profiles_config',{id}),
  pickFile:async(folder=false)=>(await internals.invoke<string|null>('pick_file',{folder}))??undefined,
  save:(profile:Profile&Config)=>internals.invoke<{persistent:boolean}>('profiles_save',{profile}),
  arrange:(folders:Record<string,string|null>)=>internals.invoke<void>('profiles_arrange',{folders}),
  remove:(id:string)=>internals.invoke<void>('profiles_remove',{id}),
  export:(csv:string)=>internals.invoke<boolean>('export_csv',{csv}),
  window:(action:'minimize'|'maximize'|'close')=>internals.invoke<void>('window_action',{action}),
  appVersion:()=>internals.invoke<string>('app_version'),
  checkUpdate:()=>internals.invoke<UpdateInfo|null>('check_update'),
  installUpdate:()=>internals.invoke<void>('install_update'),
  onUpdateProgress:(handler:(progress:UpdateProgress)=>void)=>listenEvent(internals,'update-progress',handler),
  platform:detectPlatform(),
 }
}

export const api:Bridge|undefined=tauri?createTauriBridge(tauri):undefined
export const mac=api?.platform==='darwin'
// In the desktop app, Tauri's dialog plugin makes window.confirm async. Without await, its Promise always counts as yes.
export const ask=async(text:string)=>await confirm(text)
export const message=(e:unknown)=>e instanceof Error?e.message:String(e)
export async function request<K extends Op>(action:K,params:Operations[K]['params']){
 if(!api)throw Error('Open Brrr in the desktop app to connect to a database.')
 const payload:Request<K>={action,...params}
 if(new Blob([JSON.stringify(payload)]).size>8*1024*1024-128)throw Error('Request too large. Submit fewer rows at once.')
 const reply=await api.request<K>(payload)
 if(reply.error)throw Error(reply.error)
 return reply
}
export async function get<K extends Op>(action:K,params:Operations[K]['params']):Promise<Operations[K]['data']>{
 const {data}=await request(action,params)
 if(data===undefined)throw Error('No data returned by the database engine.')
 return data
}
