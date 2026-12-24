import {expect,test} from 'bun:test'
import {CompletionContext,type CompletionSource} from '@codemirror/autocomplete'
import {EditorState} from '@codemirror/state'
import {schemasIn,sqlSupport,type Known} from '../ui/editor/complete'

const table=(name:string,schema='public')=>({name,schema,kind:'BASE TABLE'})
const shop:Known={
 items:[table('orders'),table('Customers'),table('user'),table('logs','audit')],
 fields:new Map([['public',[['orders',[['id','INT',''],['order','text',''],['total','numeric','']]],['Customers',[['Full Name','text',''],['city','text','']]]]],['audit',[['logs',[['message','text','']]]]]]),
}
async function offers(text:string,known=shop,driver:Parameters<typeof sqlSupport>[0]='postgres'){
 const pos=text.indexOf('|'),state=EditorState.create({doc:text.replace('|',''),extensions:sqlSupport(driver,known)})
 const context=new CompletionContext(state,pos,false),all:Record<string,string>={}
 for(const source of state.languageDataAt<CompletionSource>('autocomplete',pos))for(const o of (await source(context))?.options??[])all[o.label]=typeof o.apply==='string'?o.apply:o.label
 return all
}
test('columns are offered for the tables a statement mentions',async()=>{
 const all=await offers('SELECT to| FROM orders; SELECT * FROM "Customers"')
 expect(all).toMatchObject({total:'total',order:'"order"',orders:'orders',user:'"user"',Customers:'"Customers"',SELECT:'SELECT',audit:'audit'})
 expect(all.city).toBeUndefined()
 expect(await offers('SELECT c| FROM "Customers"')).toMatchObject({city:'city','Full Name':'"Full Name"'})
})
test('a table, alias or schema limits what is offered',async()=>{
 expect(Object.keys(await offers('SELECT o.t| FROM orders o'))).toEqual(['id','order','total'])
 expect(Object.keys(await offers('SELECT * FROM audit.l|'))).toEqual(['logs'])
 expect(Object.keys(await offers('SELECT l.| FROM audit.logs l'))).toEqual(['message'])
})
test('nothing is offered inside text',async()=>{
 expect(await offers("SELECT 'to|' FROM orders")).toEqual({})
 expect(await offers('SELECT 1 -- to| orders')).toEqual({})
})
test('engines without schemas list tables directly',async()=>{
 const known:Known={items:[table('a.b',''),table('Sales','')],fields:new Map([['',[['Sales',[['id','INTEGER','']]]]]])}
 expect(await offers('SELECT i| FROM Sales',known,'mysql')).toMatchObject({id:'id',Sales:'Sales','a.b':'`a.b`'})
 expect(await offers('SELECT i| FROM Sales',known,'sqlite')).toMatchObject({id:'id','a.b':'"a.b"'})
})
test('only the schemas a query uses are read',()=>{
 const items=[table('a'),table('b','audit'),table('c','My schema'),table('d','other')]
 expect(schemasIn('select * from audit.b join "My schema".c',items)).toEqual(['public','audit','My schema'])
 expect(schemasIn('',items,'other')).toEqual(['public','other'])
})
