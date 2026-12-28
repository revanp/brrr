import type {Driver} from '../../shared/api'
import {identifier} from '../schema'

export type ViewDriver=Exclude<Driver,'csv'>
/** What a view is, apart from the query it runs, which lives in the tab's editor. */
export interface View {
 name:string;schema:string;materialized:boolean
 // MySQL and SQLite: names for the columns, as typed between the brackets.
 columns:string
 // MySQL. `definer` is `user@host`.
 algorithm:string;definer:string;security:string
 // MySQL and PostgreSQL: '', 'LOCAL' or 'CASCADED'.
 check:string
 // PostgreSQL. `keep` holds storage options the form doesn't show.
 barrier:boolean;invoker:boolean;owner:string;comment:string;keep:string[]
 // MongoDB: the collection it reads, and how it compares text, which can't change later.
 source:string;collation?:object
 // Set when it was read from the server.
 was?:Origin
}
/** What only the server knows, needed to put back what replacing the view would lose. */
export interface Origin {
 owner?:string;comment?:string
 // SQLite drops these with the view.
 triggers?:string[]
 // Materialized views can only be replaced by dropping them.
 indexes?:string[];grants?:string[];comments?:string[];columnGrants?:boolean;populated?:boolean;tablespace?:string|null;method?:string|null
}
export interface Definition {view:View;body:string}

export const newView=(schema:string,patch:Partial<View>={}):View=>({name:'',schema,materialized:false,columns:'',algorithm:'',definer:'',security:'',check:'',barrier:false,invoker:false,owner:'',comment:'',keep:[],source:'',...patch})
const text=(value:string)=>"'"+value.replaceAll("'","''")+"'"
// SQLite puts no limit on the length of a name.
const id=(driver:ViewDriver,value:string)=>driver==='sqlite'?'"'+value.replaceAll('"','""')+'"':identifier(driver==='mysql'?'mysql':'postgres',value)
const trimmed=(body:string)=>body.trim().replace(/(?:\s*;)+$/,'')

export function pgViewQuery(schema:string,name:string){
 return `SELECT json_build_object('kind',c.relkind::text,'body',pg_get_viewdef(c.oid,true),'options',coalesce(c.reloptions,'{}'),
 'owner',pg_get_userbyid(c.relowner),'comment',obj_description(c.oid,'pg_class'),'populated',c.relispopulated,
 'tablespace',(SELECT spcname FROM pg_tablespace WHERE oid=c.reltablespace),'method',(SELECT amname FROM pg_am WHERE oid=c.relam),
 'indexes',(SELECT json_agg(pg_get_indexdef(i.indexrelid)||';' ORDER BY i.indexrelid) FROM pg_index i WHERE i.indrelid=c.oid),
 'comments',(SELECT json_agg(x.line) FROM (
  -- The new query may no longer have the column, which shouldn't stop it from being saved.
  SELECT format('DO %L;',format('BEGIN COMMENT ON COLUMN %I.%I.%I IS %L; EXCEPTION WHEN undefined_column THEN NULL; END',n.nspname,c.relname,a.attname,col_description(c.oid,a.attnum))) AS line
  FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND col_description(c.oid,a.attnum) IS NOT NULL
  UNION ALL SELECT format('COMMENT ON INDEX %I.%I IS %L;',n.nspname,x.relname,obj_description(x.oid,'pg_class')) FROM pg_index i JOIN pg_class x ON x.oid=i.indexrelid WHERE i.indrelid=c.oid AND obj_description(x.oid,'pg_class') IS NOT NULL) x),
 'grants',(SELECT json_agg('GRANT '||a.privilege_type||' ON '||format('%I.%I',n.nspname,c.relname)||' TO '||CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END||CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END||';' ORDER BY a.grantee,a.privilege_type) FROM aclexplode(c.relacl) a WHERE a.grantee<>c.relowner),
 'columnGrants',EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=c.oid AND attacl IS NOT NULL))
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('v','m') AND n.nspname=${text(schema)} AND c.relname=${text(name)}`
}
export interface PgView {kind:string;body:string;options:string[];owner:string;comment:string|null;populated:boolean;tablespace:string|null;method:string|null;indexes:string[]|null;grants:string[]|null;comments:string[]|null;columnGrants:boolean}
export function viewFromPostgres(schema:string,name:string,v:PgView):Definition{
 const options=new Map(v.options.map(o=>[o.slice(0,o.indexOf('=')),o.slice(o.indexOf('=')+1)]))
 const on=(key:string)=>/^(?:true|on|yes|1)$/i.test(options.get(key)??'')
 const comment=v.comment??'',materialized=v.kind==='m'
 return {body:trimmed(v.body),view:newView(schema,{name,materialized,check:(options.get('check_option')??'').toUpperCase(),barrier:on('security_barrier'),invoker:on('security_invoker'),owner:v.owner,comment,
 keep:v.options.filter(o=>!/^(?:check_option|security_barrier|security_invoker)=/.test(o)),
 was:{owner:v.owner,comment,...(materialized&&{indexes:v.indexes??[],grants:v.grants??[],comments:v.comments??[],columnGrants:v.columnGrants,populated:v.populated,tablespace:v.tablespace,method:v.method})}})}
}
/** Reads SHOW CREATE VIEW, or nothing when it says something the form can't show. */
export function viewFromMysql(name:string,sql:string):Definition|undefined{
 const quoted='`(?:[^`]|``)*`'
 const m=new RegExp(`^CREATE (?:ALGORITHM=(\\w+) )?(?:DEFINER=(${quoted}(?:@${quoted})?) )?(?:SQL SECURITY (\\w+) )?VIEW (?:${quoted}\\.)?${quoted}(?: ?\\(((?:${quoted},? ?)+)\\))? AS (.*?)(?: WITH (LOCAL|CASCADED) CHECK OPTION)?$`,'s').exec(sql)
 if(!m)return
 const [,algorithm='',definer='',security='',columns='',body,check='']=m
 return {body,view:newView('',{name,columns,algorithm,security,check,
 definer:[...definer.matchAll(/`((?:[^`]|``)*)`/g)].map(x=>x[1].replaceAll('``','`')).join('@'),was:{}})}
}
/** Reads what SQLite stored, or nothing when it says something the form can't show. */
export function viewFromSqlite(name:string,sql:string,triggers:string[]):Definition|undefined{
 const word='(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\\[[^\\]]*\\]|[\\w$\\u0080-\\uffff]+)'
 const m=new RegExp(`^CREATE\\s+VIEW\\s+(?:${word}\\s*\\.\\s*)?${word}\\s*(?:\\((${word}(?:\\s*,\\s*${word})*)\\s*\\)\\s*)?AS\\b\\s*(.*)$`,'is').exec(sql)
 return m?{body:trimmed(m[2]),view:newView('main',{name,columns:m[1]??'',was:{triggers}})}:undefined
}
export function viewFromMongo(name:string,options:{viewOn:string;pipeline?:unknown[];collation?:object}):Definition{
 return {body:JSON.stringify(options.pipeline??[],null,2),view:newView('',{name,source:options.viewOn,...(options.collation!==undefined&&{collation:options.collation}),was:{}})}
}
function pipeline(body:string){
 let stages:unknown
 try{stages=JSON.parse(body)}catch(e){throw Error('The pipeline isn’t valid JSON. '+(e as Error).message,{cause:e})}
 if(!Array.isArray(stages))throw Error('Write the pipeline as a list of stages: [ … ].')
 return stages
}
function query(body:string){
 const sql=trimmed(body)
 if(!sql)throw Error('Write the query this view runs.')
 return sql
}
/** What Preview runs. It only ever reads, even when the body says otherwise. */
export function previewView(driver:ViewDriver,v:View,body:string,limit:number){
 if(driver!=='mongo')return 'SELECT * FROM (\n'+query(body)+'\n) AS brrr_preview LIMIT '+limit
 const stages=pipeline(body)
 if(!v.source.trim())throw Error('Choose the collection it reads from.')
 if(stages.some(s=>s&&typeof s==='object'&&('$out' in s||'$merge' in s)))throw Error('A view can’t use $out or $merge.')
 // The body is passed on as typed, because parsing it would round large numbers.
 const list=body.trim().slice(1,-1).trim()
 return '{"aggregate":'+JSON.stringify(v.source.trim())+',"pipeline":['+(stages.length?list+',':'')+'{"$limit":'+limit+'}],'+(v.collation?'"collation":'+JSON.stringify(v.collation)+',':'')+'"cursor":{"batchSize":'+limit+'},"maxTimeMS":30000}'
}
export interface Saving {
 // Empty when nothing changed. A command on MongoDB.
 text:string
 // Whether the view is dropped on the way, with data the server has to work out again.
 rebuilds:boolean
}
/** What saves a view: a new one, or changes to the one described by `before`. It runs as a whole or not at all. */
export function saveView(driver:ViewDriver,db:string,{view:v,body}:Definition,before?:Definition):Saving{
 const name=v.name.trim()
 if(!name)throw Error('Give the view a name.')
 if(driver==='mongo'){
 pipeline(body)
 if(!v.source.trim())throw Error('Choose the collection it reads from.')
 if(/[\0$]/.test(name))throw Error('Enter a valid view name.')
 if(before&&before.body===body&&before.view.source===v.source)return {text:'',rebuilds:false}
 return {rebuilds:false,text:'{\n"'+(before?'collMod':'create')+'": '+JSON.stringify(name)+',\n"viewOn": '+JSON.stringify(v.source.trim())+(v.collation&&!before?',\n"collation": '+JSON.stringify(v.collation):'')+',\n"pipeline": '+body.trim()+'\n}'}
 }
 const sql=query(body),self=id(driver,driver==='mysql'?db:v.schema)+'.'+id(driver,name)
 const columns=v.columns.trim()?' ('+v.columns.trim()+')':''
 const same=!!before&&trimmed(before.body)===sql&&(['columns','algorithm','definer','security','check','barrier','invoker'] as const).every(k=>before.view[k]===v[k])
 if(driver==='mysql'){
 if(same)return {text:'',rebuilds:false}
 // The host follows the last @, because user names can hold one too.
 const at=v.definer.lastIndexOf('@'),account=(at<0?[v.definer]:[v.definer.slice(0,at),v.definer.slice(at+1)]).map(x=>'`'+x.trim().replaceAll('`','``')+'`').join('@')
 return {rebuilds:false,text:'CREATE '+(before?'OR REPLACE ':'')+(v.algorithm?'ALGORITHM = '+v.algorithm+' ':'')+(v.definer.trim()?'DEFINER = '+account+' ':'')+(v.security?'SQL SECURITY '+v.security+' ':'')+'VIEW '+self+columns+' AS\n'+sql+(v.check?'\nWITH '+v.check+' CHECK OPTION':'')+'\n;'}
 }
 if(driver==='sqlite'){
 if(same)return {text:'',rebuilds:false}
 // SQLite accepts a view that can't work, so it's read once before anything is kept.
 return {rebuilds:false,text:['BEGIN;',...(before?['DROP VIEW '+self+';']:[]),'CREATE VIEW '+self+columns+' AS\n'+sql+'\n;','SELECT * FROM '+self+' LIMIT 0;',...(before?.view.was?.triggers??[]).map(t=>trimmed(t)+'\n;'),'COMMIT;'].join('\n')}
 }
 const kind=v.materialized?'MATERIALIZED VIEW ':'VIEW ',was=before?.view.was
 const options=[...(v.barrier?['security_barrier=true']:[]),...(v.invoker?['security_invoker=true']:[]),...(v.check?['check_option='+v.check.toLowerCase()]:[]),...v.keep]
 const out:string[]=[],rebuilds=v.materialized&&!!before&&!same
 if(!same){
 if(rebuilds)out.push('DROP MATERIALIZED VIEW '+self+';')
 // Replacing a view resets the options that aren't repeated.
 out.push('CREATE '+(before&&!rebuilds?'OR REPLACE ':'')+kind+self+(was?.method&&was.method!=='heap'?' USING '+id(driver,was.method):'')+(options.length?'\nWITH ('+options.join(', ')+')':'')+(was?.tablespace?'\nTABLESPACE '+id(driver,was.tablespace):'')+' AS\n'+sql+(was?.populated===false?'\nWITH NO DATA':'')+'\n;')
 if(rebuilds)out.push(...was?.indexes??[],...was?.comments??[],...was?.grants??[])
 }
 if(rebuilds?v.comment.trim():v.comment!==(was?.comment??''))out.push('COMMENT ON '+kind+self+' IS '+(v.comment.trim()?text(v.comment.trim()):'NULL')+';')
 // Last, because only the owner can still change it after this.
 if(v.owner&&(rebuilds||v.owner!==was?.owner))out.push('ALTER '+kind+self+' OWNER TO '+id(driver,v.owner)+';')
 return {text:out.join('\n'),rebuilds}
}
