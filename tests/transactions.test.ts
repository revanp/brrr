import {expect,test} from 'bun:test'
import type {Result} from '../shared/api'
import {countReturning} from '../ui/editor/statement'

test('RETURNING counts only writes, including rows beyond the grid limit',()=>{
 const results:Result[]=[
 {columns:['id'],rows:[[1]]},
 {columns:['id'],rows:Array.from({length:500},(_,i)=>[i]),more:true,returned:510},
 {columns:['id'],rows:[]},
 {columns:[],rows:[],affected:2},
 ]
 expect(countReturning('postgres',`SELECT 'returning';
 WITH x AS (SELECT id FROM a) UPDATE t SET v='a;b' FROM x WHERE t.id=x.id RETURNING t.id;
 DELETE FROM t WHERE false RETURNING id;
 INSERT INTO t VALUES (1),(2)`,results)).toBe(true)
 expect(results.map(r=>r.affected)).toEqual([undefined,510,0,2])
})

test('MariaDB RETURNING and SQLite engine counts are preserved',()=>{
 const rows:Result[]=[{columns:['id'],rows:[[1],[2]]}]
 expect(countReturning('mysql','INSERT INTO t VALUES (1),(2) RETURNING id',rows)).toBe(true)
 expect(rows[0].affected).toBe(2)
 rows[0].affected=700
 expect(countReturning('sqlite','UPDATE t SET v=1 RETURNING id',rows)).toBe(true)
 expect(rows[0].affected).toBe(700)
})

test('an ambiguous or truncated result cannot be reported as zero affected',()=>{
 const sql='UPDATE t SET v=2 RETURNING id'
 expect(countReturning('postgres',sql, [{columns:['id'],rows:[[1]],more:true}])).toBe(false)
 expect(countReturning('postgres',sql+'; SELECT 1', [{columns:['id'],rows:[]}])).toBe(false)
})
