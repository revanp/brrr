import {expect,test} from 'bun:test'
import {edits,operatorsFor,withOperator} from '../ui/results/data'

const original={columns:['id','name'],rows:[['1','a'],['2','b']]}
test('clearing a cell, deleting a row and adding one are separate changes',()=>{
 const draft={columns:['id','name'],rows:[['1',null],['2','changed'],[undefined,'new'],[undefined,undefined]],removed:[1]}
 expect(edits(original,draft)).toEqual([
 {i:0,values:{name:null},before:{id:'1',name:'a'}},
 {i:1,values:{},before:{id:'2',name:'b'},remove:true},
 {i:2,values:{name:'new'},before:undefined},
 {i:3,values:{},before:undefined},
 ])
 expect(edits(original,{...original,removed:[]})).toEqual([])
})
test('filter operators follow the column type',()=>{
 const names=(type:string)=>operatorsFor(type).map(([o])=>o)
 expect(names('varchar')[0]).toBe('contains')
 expect(names('int8')).not.toContain('contains')
 expect(names('json')).toEqual(['contains','starts','null','notnull'])
 const between=withOperator({column:'id',operator:'=',values:['5']},'between')
 expect(between.values).toEqual(['5',''])
 expect(withOperator(between,'null').values).toEqual([])
})
