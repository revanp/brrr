import {expect,test} from 'bun:test'
import {between,compare,names,plural,record,shown} from '../ui/results/data'
import {clipboard} from '../ui/results/range'

test('a name that a JOIN returns twice keeps both values',()=>{
 const columns=['id','id','id (2)','name']
 expect(names(columns)).toEqual(['id','id (2)','id (2) (2)','name'])
 expect(record(columns,[1,5,6,'a'])).toEqual({id:1,'id (2)':5,'id (2) (2)':6,name:'a'})
 expect(JSON.parse(clipboard('JSON',['id','id'],[[1,5]],'sqlite',''))).toEqual([{id:1,'id (2)':5}])
 const result=(second:number)=>({columns:['id','id'],rows:[[1,second]]})
 expect(compare(result(5),result(6),'id')?.rows).toEqual([['Edited',1,'id (2)',5,6]])
})
test('copying nested values writes JSON',()=>{
 const row=[{a:{b:1}},[1,2],null,'x']
 expect(clipboard('CSV',['d','l','n','t'],[row],'mongo','')).toBe('d,l,n,t\r\n"{""a"":{""b"":1}}","[1,2]",,x')
 expect(clipboard('TSV',[],[row],'mongo','')).toBe('"{""a"":{""b"":1}}"\t[1,2]\t\tx')
})
test('a selection only covers rows the filter shows',()=>{
 const data={columns:['a'],rows:[['x1'],['y'],['X2'],[null]]}
 expect(shown(data,'x')).toEqual([0,2])
 expect(shown(data,'')).toEqual([0,1,2,3])
 expect(between([0,2,5],5,0)).toEqual([0,2,5])
 expect(between([0,2,5],2,9)).toEqual([2])
 expect(between([0,2],1,0)).toEqual([])
})
test('counts read well for a single item',()=>{
 expect([0,1,2].map(n=>plural(n,'row'))).toEqual(['0 rows','1 row','2 rows'])
})
