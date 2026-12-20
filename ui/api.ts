import type {Operations,Op,Request} from '../shared/api'
export const api=window.brrr
export const mac=api?.platform==='darwin'
export const message=(e:unknown)=>e instanceof Error?e.message:String(e)
export async function request<K extends Op>(action:K,params:Operations[K]['params']){
 if(!api)throw Error('Open Brrr in Electron to connect to a database.')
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
