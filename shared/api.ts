export type Driver='postgres'|'mysql'|'mongo'|'sqlite'|'csv'
export interface Profile { id:string; name:string;driver:Driver;folder?:string }
export interface Config {uri:string;settings?:Record<string,string|boolean|number>}
/** A query the user saved as a file, listed under its database. */
export interface SavedQuery {database:string;name:string}
export interface Entity {name:string;schema:string;kind:string}
export interface Result {columns:string[];rows:unknown[][];types?:string[];more?:boolean;affected?:number;returned?:number}
export type Diagram=[string,[string,string,string][]][]
/** `remove` deletes the row that `before` describes. */
export type Edit={values:Record<string,unknown>;before?:Record<string,unknown>;remove?:boolean}
export type Operator='='|'!='|'<'|'<='|'>'|'>='|'between'|'in'|'contains'|'starts'|'null'|'notnull'
export interface Condition {column:string;operator:Operator;values:string[]}
export interface Order {column:string;descending:boolean}
export interface Scope {connection:string;database:string;object?:string;schema?:string}
type Operation<P,R>={params:P;data:R}
export interface Operations {
 connect:Operation<{connection:string},boolean>
 disconnect:Operation<{connection:string},boolean>
 test:Operation<Config&{driver:Driver},boolean>
 databases:Operation<{connection:string},string[]>
 objects:Operation<Scope,Entity[]>
 structure:Operation<Scope,Result>
 /** One page of a table: up to 1,000 rows, 50 by default. MongoDB takes no conditions. */
 preview:Operation<Scope&{offset:number;limit:number;order?:Order;conditions?:Condition[];any?:boolean;run?:string},Result>
 query:Operation<Scope&{query:string;limit?:number;sort?:string;run?:string},Result>
 /** SQL only: one result per statement. */
 beginRun:Operation<Scope&{session:string;query:string;run:string},Result[]>
 sessionRun:Operation<Scope&{session:string;query:string;run:string},Result[]>
 atomicRun:Operation<Scope&{query:string;run:string},Result[]>
 commit:Operation<Scope&{session:string},boolean>
 rollback:Operation<Scope&{session:string},boolean>
 releaseSession:Operation<Scope&{session:string},boolean>
 run:Operation<Scope&{query:string;run:string},Result[]>
 /** Stops the request that was sent with the same `run`. False when it had already ended. */
 cancel:Operation<{run:string},boolean>
 command:Operations['query']
 /** MongoDB only: takes a document as it was shown and returns the command that edits it. */
 editDocument:Operation<Scope&{query:string},string>
 plan:Operation<Scope&{edits:Edit[]},string>
 apply:Operation<Scope&{edits:Edit[]},null>
 indexes:Operation<Scope,Result>
 foreignKeys:Operations['indexes']
 relations:Operations['indexes']
 diagram:Operation<Scope,Diagram>
}
export interface TransferPlace {connection:string;database:string;schema:string}
/** `needs` lists earlier steps that have to succeed first. The engine ignores what it doesn't know. */
export type TransferStep={needs:number[]}&(
 /** `stored` marks views and triggers, which remember the MySQL mode they are made in. */
 {kind:'run';text:string;stored?:boolean}|
 {kind:'copy';from:string;to:string;columns:{from:string;to:string;type:string}[];filter:string})
/** `lenient` goes on after a mistake. `whole` copies each table completely or not at all. */
export interface Transfer {run:string;source:TransferPlace;target:TransferPlace;file?:{path:string;driver:Driver};steps:TransferStep[];lenient:boolean;whole:boolean}
export interface TransferProgress {run:string;step:number;state:'running'|'note'|'done'|'failed'|'skipped';rows:number;refused:number;message?:string}
/** A transfer the user saved to run again. */
export interface SavedTransfer {name:string;plan:unknown}
export type Op=keyof Operations
export type Request<K extends Op=Op>={action:K}&Operations[K]['params']
export interface Reply<K extends Op=Op>{data?:Operations[K]['data'];error?:string;needsURI?:boolean}
export interface UpdateInfo{version:string;currentVersion:string;body?:string|null;date?:string|null}
export interface UpdateProgress{downloaded:number;total?:number|null;stage:'downloading'|'installing'|'restarting'}
export interface Bridge{
 safety?(id:string,change?:Safety):Promise<Safety>
 mcp?(action:string,session?:string,grants?:Grant[]):Promise<AgentState>
 agentOpened?(run:string,ok:boolean):Promise<void>
 onPair?(handler:(code:string)=>void):Promise<()=>void>
 onWorkspace?(handler:(event:AgentEvent)=>void):Promise<()=>void>
 request<K extends Op>(request:Request<K>):Promise<Reply<K>>
 profiles():Promise<Profile[]>
 config(id:string):Promise<Config|null>
 pickFile(folder?:boolean):Promise<string|undefined>
 save(profile:Profile&Config):Promise<{persistent:boolean}>
 arrange(folders:Record<string,string|null>):Promise<void>
 remove(id:string):Promise<void>
 queries(connection:string):Promise<SavedQuery[]>
 readQuery(connection:string,query:SavedQuery):Promise<string>
 /** False, without saving, when the name is taken and `replace` is off. */
 saveQuery(connection:string,query:SavedQuery,text:string,replace:boolean):Promise<boolean>
 renameQuery(connection:string,query:SavedQuery,to:string):Promise<void>
 removeQuery(connection:string,query:SavedQuery):Promise<void>
 /** Keeps saved queries with a database that was renamed. */
 moveQueries(connection:string,from:string,to:string):Promise<void>
 /** Copies between connections until it's done. False when it was stopped with "cancel". */
 transfer(order:Transfer):Promise<boolean>
 onTransferProgress(handler:(progress:TransferProgress)=>void):Promise<()=>void>
 transfers():Promise<SavedTransfer[]>
 /** False, without saving, when the name is taken and `replace` is off. */
 saveTransfer(name:string,plan:unknown,replace:boolean):Promise<boolean>
 removeTransfer(name:string):Promise<void>
 /** Asks where to save a file, without writing it. */
 pickTarget(name:string):Promise<string|undefined>
 export(csv:string):Promise<boolean>
 /** `destroy` closes without calling the `onClose` handler. */
 window(action:'minimize'|'maximize'|'close'|'destroy'):Promise<void>
 /** Once there is a handler, the window only closes when it says so. */
 onClose(handler:()=>void):Promise<()=>void>
 appVersion():Promise<string>
 checkUpdate():Promise<UpdateInfo|null>
 installUpdate():Promise<void>
 onUpdateProgress(handler:(progress:UpdateProgress)=>void):Promise<()=>void>
 platform:string
}
declare global {interface Window {brrr?:Bridge}}

export interface Safety {environment:string;readOnly:boolean}
export interface Grant {profile:string;alias:string;data:boolean;workspace:boolean}
export interface AgentState {
 enabled:boolean;error?:string;command:string
 sessions:Record<string,{client:string|null;code:string;grants:Record<string,Grant>;running:Record<string,string>}>
 activity:{run:string;time:number;session:string;alias:string;tool:string;status:string;duration?:number}[]
}
export interface AgentEvent {run:string;profile:string;alias:string;tool:string;table?:string;schema?:string;database:string;query?:string;result?:Result}
