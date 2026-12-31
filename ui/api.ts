import type {Bridge,Config,Op,Operations,Profile,Reply,Request,SavedQuery,SavedTransfer,Transfer,TransferProgress,UpdateInfo,UpdateProgress} from '../shared/api'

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

function listenEvent<T>(internals:TauriInternals,event:string,handler:(payload:T)=>void,target:{kind:string;label?:string}={kind:'Any'}):Promise<()=>void>{
 if(!internals.transformCallback)return Promise.resolve(()=>{})
 const callbackId=internals.transformCallback((raw)=>{
  const payload=(raw as {payload?:T})?.payload
  if(payload!==undefined)handler(payload)
 })
 return internals.invoke<number>('plugin:event|listen',{
  event,
  target,
  handler:callbackId,
 }).then((eventId)=>()=>{
  void internals.invoke('plugin:event|unlisten',{event,eventId})
 }).catch(()=>()=>{})
}

function createTauriBridge(internals:TauriInternals):Bridge{
 return {
  safety:(id,change)=>internals.invoke("profile_safety",{id,change}),
  mcp:(action,session,grants)=>internals.invoke("mcp",{action,session,grants}),
  agentOpened:(run,ok)=>internals.invoke("agent_opened",{run,ok}),
  onPair:handler=>listenEvent(internals,"agent-pair",handler),
  onWorkspace:handler=>listenEvent(internals,"agent-workspace",handler),
  request:<K extends Op>(req:Request<K>)=>internals.invoke<Reply<K>>('db_request',{req}),
  profiles:()=>internals.invoke<Profile[]>('profiles_list'),
  config:(id:string)=>internals.invoke<Config|null>('profiles_config',{id}),
  pickFile:async(folder=false)=>(await internals.invoke<string|null>('pick_file',{folder}))??undefined,
  save:(profile:Profile&Config)=>internals.invoke<{persistent:boolean}>('profiles_save',{profile}),
  arrange:(folders:Record<string,string|null>)=>internals.invoke<void>('profiles_arrange',{folders}),
  remove:(id:string)=>internals.invoke<void>('profiles_remove',{id}),
  queries:(connection:string)=>internals.invoke<SavedQuery[]>('queries_list',{connection}),
  readQuery:(connection:string,query:SavedQuery)=>internals.invoke<string>('queries_read',{connection,...query}),
  saveQuery:(connection:string,query:SavedQuery,text:string,replace:boolean)=>internals.invoke<boolean>('queries_save',{connection,...query,text,replace}),
  renameQuery:(connection:string,query:SavedQuery,to:string)=>internals.invoke<void>('queries_rename',{connection,...query,to}),
  removeQuery:(connection:string,query:SavedQuery)=>internals.invoke<void>('queries_remove',{connection,...query}),
  moveQueries:(connection:string,from:string,to:string)=>internals.invoke<void>('queries_move',{connection,from,to}),
  transfer:(order:Transfer)=>internals.invoke<boolean>('transfer',{order}),
  onTransferProgress:(handler:(progress:TransferProgress)=>void)=>listenEvent(internals,'transfer-progress',handler),
  transfers:()=>internals.invoke<SavedTransfer[]>('transfers_list'),
  saveTransfer:(name:string,plan:unknown,replace:boolean)=>internals.invoke<boolean>('transfers_save',{name,plan,replace}),
  removeTransfer:(name:string)=>internals.invoke<void>('transfers_remove',{name}),
  pickTarget:async(name:string)=>(await internals.invoke<string|null>('pick_target',{name}))??undefined,
  export:(csv:string)=>internals.invoke<boolean>('export_csv',{csv}),
  window:(action:'minimize'|'maximize'|'close'|'destroy')=>internals.invoke<void>('window_action',{action}),
  // Tauri only waits for a listener that names the window.
  onClose:(handler:()=>void)=>listenEvent(internals,'tauri://close-requested',handler,{kind:'Window',label:'main'}),
  appVersion:()=>internals.invoke<string>('app_version'),
  checkUpdate:()=>internals.invoke<UpdateInfo|null>('check_update'),
  installUpdate:()=>internals.invoke<void>('install_update'),
  onUpdateProgress:(handler:(progress:UpdateProgress)=>void)=>listenEvent(internals,'update-progress',handler),
  platform:detectPlatform(),
 }
}

export const api:Bridge|undefined=tauri?createTauriBridge(tauri):undefined
export const mac=api?.platform==='darwin'
export const mod=mac?'Cmd':'Ctrl'
// In the desktop app, Tauri's dialog plugin makes window.confirm async. Without await, its Promise always counts as yes.
export const ask=async(text:string)=>await confirm(text)
export const message=(e:unknown)=>e instanceof Error?e.message:String(e)
export class LocalRequestError extends Error {}
export async function request<K extends Op>(action:K,params:Operations[K]['params']){
 if(!api)throw new LocalRequestError('Open Brrr in the desktop app to connect to a database.')
 const payload:Request<K>={action,...params}
 if(new Blob([JSON.stringify(payload)]).size>8*1024*1024-128)throw new LocalRequestError('Request too large. Submit fewer rows at once.')
 const reply=await api.request<K>(payload)
 if(reply.error)throw Error(reply.error)
 return reply
}
export async function get<K extends Op>(action:K,params:Operations[K]['params']):Promise<Operations[K]['data']>{
 const {data}=await request(action,params)
 if(data===undefined)throw Error('No data returned by the database engine.')
 return data
}
