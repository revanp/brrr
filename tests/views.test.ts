import {Database} from 'bun:sqlite'
import {SQL} from 'bun'
import {expect,test} from 'bun:test'
import {newView,pgViewQuery,previewView,saveView,viewFromMongo,viewFromMysql,viewFromPostgres,viewFromSqlite,type Definition,type View} from '../ui/views/design'

const {BRRR_TEST_POSTGRES:postgres,BRRR_TEST_MYSQL:mysql}=process.env
const change=(d:Definition,view:Partial<View>,body=d.body):Definition=>({view:{...d.view,...view},body})

test('a new view never replaces one that exists',()=>{
 const d={view:newView('app',{name:'a"b',check:'LOCAL',barrier:true,comment:"it's"}),body:'SELECT 1; -- one\n;'}
 expect(saveView('postgres','db',d).text).toBe('CREATE VIEW "app"."a""b"\nWITH (security_barrier=true, check_option=local) AS\nSELECT 1; -- one\n;\nCOMMENT ON VIEW "app"."a""b" IS \'it\'\'s\';')
 expect(saveView('mysql','db',{view:newView('',{name:'v',definer:'a@b@%',algorithm:'MERGE',security:'INVOKER',columns:'`x`',check:'CASCADED'}),body:'select 1'}).text)
 .toBe('CREATE ALGORITHM = MERGE DEFINER = `a@b`@`%` SQL SECURITY INVOKER VIEW `db`.`v` (`x`) AS\nselect 1\nWITH CASCADED CHECK OPTION\n;')
 expect(()=>saveView('postgres','db',{view:newView('app'),body:'SELECT 1'})).toThrow()
 expect(()=>saveView('postgres','db',{view:newView('app',{name:'v'}),body:' ; '})).toThrow()
})
test('MySQL definitions are read back into the form',()=>{
 const body="select 'x AS z WITH LOCAL CHECK OPTION' AS `s`"
 const found=viewFromMysql('a`b','CREATE ALGORITHM=UNDEFINED DEFINER=`ro``ot`@`%` SQL SECURITY DEFINER VIEW `a``b` (`c`,`d`) AS '+body+' WITH CASCADED CHECK OPTION')!
 expect(found.body).toBe(body)
 expect(found.view).toMatchObject({columns:'`c`,`d`',definer:'ro`ot@%',security:'DEFINER',algorithm:'UNDEFINED',check:'CASCADED'})
 expect(viewFromMysql('v','CREATE ALGORITHM=UNDEFINED DEFINER=`r`@`%` SQL SECURITY DEFINER VIEW `v` AS '+body)!.body).toBe(body)
 expect(viewFromMysql('v','CREATE TABLE `v` (a int)')).toBeUndefined()
})
test('SQLite keeps triggers, and refuses a view that can’t work',()=>{
 const db=new Database(':memory:')
 db.exec(`CREATE TABLE t(a,b);INSERT INTO t VALUES(1,2);CREATE VIEW [my view] ("x y") AS SELECT a FROM t;CREATE TRIGGER tr INSTEAD OF INSERT ON "my view" BEGIN INSERT INTO t VALUES(NEW."x y",0); END`)
 const read=()=>{
 const sql=db.query("SELECT sql FROM sqlite_schema WHERE type='view' OR type='trigger' ORDER BY type='trigger'").all().map(r=>(r as {sql:string}).sql)
 return viewFromSqlite('my view',sql[0],sql.slice(1))!
 }
 const before=read()
 expect([before.view.columns,before.body]).toEqual(['"x y"','SELECT a FROM t'])
 expect(saveView('sqlite','main',before,before).text).toBe('')
 db.exec(saveView('sqlite','main',change(before,{columns:''},'SELECT a, b FROM t -- both'),before).text)
 expect(read().body).toBe('SELECT a, b FROM t -- both')
 expect(read().view.was?.triggers).toEqual(before.view.was!.triggers!)
 expect(()=>db.exec(saveView('sqlite','main',change(read(),{},'SELECT nope FROM t'),read()).text)).toThrow()
 db.exec('ROLLBACK')
 expect(read().body).toBe('SELECT a, b FROM t -- both')
})
test('MongoDB pipelines are passed on as typed',()=>{
 const big='[{"$match":{"n":12345678901234567890}}]',view=newView('',{name:'v',source:'c'})
 const {text}=saveView('mongo','db',{view,body:big})
 expect(text).toContain('12345678901234567890')
 expect(JSON.parse(text)).toMatchObject({create:'v',viewOn:'c'})
 const before=viewFromMongo('v',{viewOn:'c',pipeline:[]})
 expect(JSON.parse(saveView('mongo','db',change(before,{source:'d'}),before).text)).toEqual({collMod:'v',viewOn:'d',pipeline:[]})
 const sorted=viewFromMongo('v',{viewOn:'c',pipeline:[],collation:{locale:'en',strength:2}})
 expect(JSON.parse(saveView('mongo','db',sorted).text)).toMatchObject({create:'v',collation:{locale:'en',strength:2}})
 expect(JSON.parse(previewView('mongo',sorted.view,'[]',5)).collation).toEqual({locale:'en',strength:2})
 // The server refuses another one, and keeps the one it has.
 expect(JSON.parse(saveView('mongo','db',change(sorted,{source:'d'}),sorted).text)).not.toHaveProperty('collation')
 expect(previewView('mongo',view,big,5)).toContain('12345678901234567890')
 expect(JSON.parse(previewView('mongo',view,'[]',5)).pipeline).toEqual([{$limit:5}])
 expect(()=>previewView('mongo',view,'[{"$out":"c"}]',5)).toThrow()
 expect(()=>saveView('mongo','db',{view,body:'{}'})).toThrow()
})

test.skipIf(!postgres)('PostgreSQL keeps what the view designer asks for',async()=>{
 await using sql=new SQL(postgres!,{max:1})
 await sql.unsafe(`DROP SCHEMA IF EXISTS brrr_views CASCADE;DROP ROLE IF EXISTS brrr_reader;CREATE ROLE brrr_reader;CREATE SCHEMA brrr_views;CREATE TABLE brrr_views.t(a int,b text);INSERT INTO brrr_views.t VALUES(1,'x'),(2,'y')`)
 try{
 const read=async(name:string)=>viewFromPostgres('brrr_views',name,Object.values((await sql.unsafe(pgViewQuery('brrr_views',name)))[0])[0] as never)
 const save=async(d:Definition,before?:Definition)=>{const {text}=saveView('postgres','postgres',d,before);await sql.unsafe(text)}
 await save({view:newView('brrr_views',{name:'v',check:'CASCADED',barrier:true,comment:'One'}),body:'SELECT a FROM brrr_views.t WHERE a > 0'})
 const v=await read('v')
 expect(v.view).toMatchObject({check:'CASCADED',barrier:true,invoker:false,comment:'One',materialized:false})
 expect(saveView('postgres','postgres',v,v).text).toBe('')
 await save(change(v,{invoker:true,check:'',comment:'',owner:'brrr_reader'},'SELECT a, b FROM brrr_views.t'),v)
 expect((await read('v')).view).toMatchObject({check:'',barrier:true,invoker:true,comment:'',owner:'brrr_reader'})

 await save({view:newView('brrr_views',{name:'m',materialized:true,comment:'Kept'}),body:'SELECT a FROM brrr_views.t'})
 await sql.unsafe('CREATE UNIQUE INDEX m_a ON brrr_views.m(a);GRANT SELECT ON brrr_views.m TO brrr_reader WITH GRANT OPTION;GRANT SELECT ON brrr_views.m TO PUBLIC;COMMENT ON COLUMN brrr_views.m.a IS \'it\'\'s \\ here\';COMMENT ON INDEX brrr_views.m_a IS \'Fast\'')
 const m=await read('m'),next=change(m,{},'SELECT a, b FROM brrr_views.t')
 expect(saveView('postgres','postgres',next,m).rebuilds).toBe(true)
 expect(saveView('postgres','postgres',change(m,{comment:'New'}),m).rebuilds).toBe(false)
 await save(next,m)
 const after=await read('m')
 expect(after.view).toEqual(m.view)
 expect(after.view.was?.comments).toHaveLength(2)
 expect(after.body).toContain('b')
 await sql.unsafe('REFRESH MATERIALIZED VIEW CONCURRENTLY brrr_views.m')
 // Something depends on it, so nothing may change.
 await sql.unsafe('CREATE VIEW brrr_views.uses AS SELECT a FROM brrr_views.m')
 await expect(save(change(after,{},'SELECT a FROM brrr_views.t'),after)).rejects.toThrow()
 expect(await read('m')).toEqual(after)
 }finally{await sql.unsafe('DROP SCHEMA brrr_views CASCADE;DROP ROLE brrr_reader')}
})
test.skipIf(!mysql)('MySQL keeps what the view designer asks for',async()=>{
 await using sql=new SQL(mysql!,{max:1,allowPublicKeyRetrieval:true})
 for(const q of ['DROP VIEW IF EXISTS brrr.designed_view','DROP TABLE IF EXISTS brrr.view_source','CREATE TABLE brrr.view_source(a int,b text)'])await sql.unsafe(q)
 const read=async()=>viewFromMysql('designed_view',String((await sql.unsafe('SHOW CREATE VIEW brrr.designed_view'))[0]['Create View']))!
 await sql.unsafe(saveView('mysql','brrr',{view:newView('',{name:'designed_view',columns:'x',algorithm:'MERGE',security:'INVOKER',check:'LOCAL'}),body:'SELECT a FROM brrr.view_source WHERE a > 0 -- some'}).text)
 const v=await read()
 expect(v.view).toMatchObject({columns:'`x`',algorithm:'MERGE',security:'INVOKER',check:'LOCAL',definer:'root@%'})
 expect(saveView('mysql','brrr',v,v).text).toBe('')
 await sql.unsafe(saveView('mysql','brrr',change(v,{columns:'',check:'',algorithm:'TEMPTABLE'},"SELECT a, 'é' AS e FROM brrr.view_source"),v).text)
 expect((await read()).view).toMatchObject({algorithm:'TEMPTABLE',check:'',security:'INVOKER'})
 await sql.unsafe('DROP VIEW brrr.designed_view');await sql.unsafe('DROP TABLE brrr.view_source')
})
