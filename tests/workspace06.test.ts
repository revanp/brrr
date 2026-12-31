import {expect,test} from 'bun:test'
import {binary,clipboard,conditionsFor,generated,paste,related} from '../ui/results/range'
import {dialectOf,mayWrite,statementAt,unfiltered} from '../ui/editor/statement'
import {releaseAction} from '../shared/updates'
import {bookmarks} from '../ui/workspace/session'
import type {Tab} from '../ui/workspace/model'

test('release notes only appear for upgrades and legacy installs',()=>{
 expect(releaseAction('0.6.0',null,true)).toBe('baseline')
 expect(releaseAction('0.6.0',null,false)).toBe('show')
 expect(releaseAction('0.6.0','0.6.0',false)).toBe('skip')
 expect(releaseAction('0.6.10','0.6.9',false)).toBe('show')
 expect(releaseAction('0.5.1','0.6.1',false)).toBe('skip')
 expect(releaseAction('0.6.0','0.6.0-rc.1',false)).toBe('show')
})
test('bookmarks exclude draft text, parameters and result values',()=>{
 const data={profile:{id:'profile'},database:'main',content:'secret',result:{rows:[['secret']]},applied:{conditions:[{values:['secret']}]},offset:10} as Tab
 const saved={...data,saved:'query'} as Tab
 const restored=bookmarks([data,saved],saved)
 expect(restored).toHaveLength(1)
 expect(restored[0]).toMatchObject({active:true,saved:'query',offset:0})
 expect(JSON.stringify(restored)).not.toContain('secret')
})
test('composite relationships follow both directions and never query missing keys',()=>{
 const rows=[[1,'sales','orders','x','accounts','users','a'],[1,'sales','orders','y','accounts','users','b']]
 const [link]=related(rows,'sales','orders')
 expect(conditionsFor(link,['y','x'],[2,1])).toEqual([{column:'a',operator:'=',values:['1']},{column:'b',operator:'=',values:['2']}])
 expect(()=>conditionsFor(link,['x','y'],[1,null])).toThrow()
 expect(related(rows,'accounts','users')[0]).toMatchObject({reverse:true,source:['a','b'],target:['x','y']})
})
test('paste uses visible coordinates, rejects overflow and preserves the source',()=>{
 const data={columns:['id','name'],rows:[[1,'a'],[2,'b']]}
 expect(paste('winter\t5\n',data,[1],[1,0],[]).rows[1]).toEqual(['5','winter'])
 expect(()=>paste('a\nb',data,[0,1],[1],[1])).toThrow()
 expect(()=>paste('a\tb',data,[0],[1],[])).toThrow()
 expect(data.rows).toEqual([[1,'a'],[2,'b']])
 expect(clipboard('SQL INSERT',['a'],[["it's"],[null]],'sqlite','a"b')).toContain('"a""b" ("a") VALUES (\'it\'\'s\')')
})

test('insert distinguishes omitted defaults, null and empty text',async()=>{
 const {edits}=await import('../ui/results/data')
 const original={columns:['id','title','body'],rows:[]}
 expect(edits(original,{...original,rows:[[undefined,null,'']]})).toMatchObject([{values:{title:null,body:''}}])
})

test('only a WHERE of its own silences the UPDATE and DELETE warning',()=>{
 for(const sql of [
 "UPDATE t SET a='where'",'DELETE FROM t -- where','DELETE FROM t /* where */','DELETE FROM "where"',
 'UPDATE t SET a=(SELECT 1 FROM b WHERE b.id=1)','DELETE FROM a; DELETE FROM b WHERE id=1','WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d WHERE id=1',
 ])expect([sql,unfiltered('postgres',sql)]).toEqual([sql,true])
 expect(unfiltered('postgres','DO $x$ BEGIN DELETE FROM t; END $x$')).toBe(true)
 expect(unfiltered('mysql',String.raw`UPDATE t SET a='it\'s where'`)).toBe(true)
 for(const sql of [
 "DELETE FROM t WHERE a='x;y'","SELECT 'delete; update'",'SELECT * FROM t FOR UPDATE',
 'CREATE TABLE a(b int REFERENCES c ON DELETE CASCADE)','INSERT INTO t VALUES(1) ON CONFLICT(id) DO UPDATE SET a=1','WITH d AS (SELECT 1) DELETE FROM t WHERE id=1',
 ])expect([sql,unfiltered('postgres',sql)]).toEqual([sql,false])
})
test('MySQL backslashes do not end a string early',()=>{
 const statements=dialectOf('mysql').language.parser.parse(String.raw`SELECT 'it\'s; one'; SELECT 2`).topNode.getChildren('Statement')
 expect(statements).toHaveLength(2)
})
test('copying cells keeps NULL and DEFAULT apart from empty text',()=>{
 const copy=(rows:unknown[][])=>clipboard('TSV',[],rows,'sqlite','')
 const data={columns:['a','b'],rows:[['x','x'],['x','x'],['x','x']]}
 const text=copy([[null,''],['','NULL'],['z',null]])
 expect(paste(text,data,[0,1,2],[0,1],[]).rows).toEqual([[null,''],['','NULL'],['z',null]])
 expect(paste(text.replaceAll('\r\n','\n'),data,[0,1,2],[0,1],[]).rows[0]).toEqual([null,''])
 // A trailing NULL used to be read as the end of the text.
 expect(paste(copy([['z'],[null]]),data,[0,1],[0],[]).rows[1][0]).toBeNull()
 const blank=copy([[undefined,'y']])
 expect(()=>paste(blank,data,[0],[0,1],[])).toThrow('DEFAULT')
 expect(paste(blank,data,[2],[0,1],[],2).rows[2]).toEqual([undefined,'y'])
 // Text from another app has no NULLs.
 expect(paste('\tq',data,[0],[0,1],[]).rows[0]).toEqual(['','q'])
})
test('SQL INSERT leaves default columns out',()=>{
 const sql=(driver:'mysql'|'sqlite',row:unknown[])=>clipboard('SQL INSERT',['id','a'],[row],driver,'t')
 expect(sql('sqlite',[undefined,null])).toBe('INSERT INTO "t" ("a") VALUES (NULL);')
 expect(sql('sqlite',[undefined,undefined])).toBe('INSERT INTO "t" DEFAULT VALUES;')
 expect(sql('mysql',[undefined,undefined])).toBe('INSERT INTO `t` () VALUES ();')
})

test('running at the cursor takes a whole trigger or procedure',()=>{
 const trigger='CREATE TRIGGER x AFTER INSERT ON t BEGIN DELETE FROM log WHERE id=1; UPDATE t SET a=1 WHERE id=2; END;'
 const sql='SELECT 1; '+trigger+' SELECT 2'
 expect(statementAt('sqlite',sql,sql.indexOf('UPDATE'))).toBe(trigger)
 expect(statementAt('sqlite',sql,sql.indexOf('CREATE'))).toBe(trigger)
 expect(statementAt('sqlite',sql,sql.length)).toBe('SELECT 2')
 expect(statementAt('sqlite',sql,3)).toBe('SELECT 1;')
 const procedure="CREATE DEFINER=`a`@`%` PROCEDURE p() BEGIN DECLARE n INT; IF n IS NULL THEN SET n=CASE WHEN 1 THEN IF(1,2,3) ELSE 4 END; END IF; WHILE n>0 DO SET n=n-1; END WHILE; UPDATE t SET a=1 WHERE id=2; END;"
 expect(statementAt('mysql',procedure+' SELECT 1',procedure.indexOf('UPDATE'))).toBe(procedure)
 expect(statementAt('mysql',procedure+' SELECT 1',procedure.length+5)).toBe('SELECT 1')
 const postgres="CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; SELECT 2; END;"
 expect(statementAt('postgres',postgres,postgres.indexOf('SELECT 2'))).toBe(postgres)
 // No END yet, so running just the UPDATE would be a surprise.
 const open='CREATE TRIGGER x AFTER INSERT ON t BEGIN UPDATE t SET a=1 WHERE id=2; '
 expect(statementAt('sqlite',open,open.indexOf('UPDATE'))).toBeUndefined()
 const table='CREATE TABLE event(id int); SELECT 1'
 expect(statementAt('mysql',table,table.length)).toBe('SELECT 1')
})
test('Production asks before anything that is not clearly a read',()=>{
 for(const sql of ["REPLACE INTO users VALUES(1,'x')",'CALL purge()','RENAME TABLE a TO b','DO $$ BEGIN PERFORM f(); END $$','SELECT 1; CALL purge()','-- note\nMERGE USING x','SET GLOBAL a=1','VACUUM','SELECT * INTO copy FROM a'])expect([sql,mayWrite('mysql',sql)]).toEqual([sql,true])
 for(const sql of ["SELECT replace(a,'b','c') FROM t",'/* call */ SHOW TABLES','WITH a AS (SELECT 1) SELECT * FROM a','(SELECT 1) UNION (SELECT 2)','EXPLAIN SELECT 1;',''])expect([sql,mayWrite('mysql',sql)]).toEqual([sql,false])
})
test('an expression default is not a generated column',()=>{
 for(const extra of ['DEFAULT_GENERATED','DEFAULT_GENERATED on update CURRENT_TIMESTAMP','auto_increment','identity (by default)',null])expect(generated(extra)).toBe(false)
 for(const extra of ['VIRTUAL GENERATED','STORED GENERATED','generated (stored)','identity (always)'])expect(generated(extra)).toBe(true)
})
test('binary data is never copied as the text that stands for it',()=>{
 const insert=(driver:'sqlite'|'mysql',type:string,value:string)=>clipboard('SQL INSERT',['a'],[[value]],driver,'t',undefined,[type])
 expect(insert('sqlite','blob',"X'AABB'")).toBe('INSERT INTO "t" ("a") VALUES (X\'AABB\');')
 expect(()=>insert('sqlite','text',"X'AABB'")).toThrow('binary')
 expect(()=>insert('mysql','varbinary','a\uFFFD')).toThrow('binary')
 expect(insert('mysql','blob','plain')).toContain("'plain'")
 expect(binary('mysql','varchar','\uFFFD')).toBe(false)
 expect(binary('postgres','bytea',"X'AA'")).toBe(false)
})

test('an explicit selection takes priority over statement boundaries',()=>{
 const sql='SELECT 1; SELECT 2; SELECT 3'
 expect(statementAt('sqlite',sql,0,19)).toBe('SELECT 1; SELECT 2;')
 expect(statementAt('sqlite',sql,0,0)).toBe('SELECT 1;')
 expect(statementAt('sqlite','  ',1,1)).toBeUndefined()
})
