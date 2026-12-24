import {SQL} from 'bun'
import {expect,test} from 'bun:test'
import {alterations,newDesign,newField,SELF,statements,type Design} from '../ui/tables/design'
import {fromMysql,fromPostgres,pgQuery} from '../ui/tables/read'

// These need real servers, so they only run when their addresses are set, as they are in CI.
const {BRRR_TEST_POSTGRES:postgres,BRRR_TEST_MYSQL:mysql}=process.env

function shop(schema:string):Design{
 const d=newDesign(schema),[id]=d.fields
 const room=newField({name:'room',type:'integer',required:true,comment:"it's"}),state=newField({name:'state',type:'varchar(20)',value:"'new'"}),parent=newField({name:'parent',type:'bigint'})
 d.name='designed';d.fields.push(room,state,parent)
 d.indexes.push({name:'by_state',kind:'',columns:[state.id,room.id],method:'btree',where:''})
 d.uniques.push({name:'one_room',columns:[room.id]})
 d.checks.push({name:'has_state',expression:"state <> ''"})
 d.foreign.push({name:'up',columns:[parent.id],table:SELF,target:[id.id],onDelete:'CASCADE',onUpdate:''})
 d.comment='All rooms'
 return d
}
function change(d:Design){
 const [,room,state]=d.fields
 room.name='room_number';room.type='bigint'
 state.required=true
 d.fields.push(newField({name:'price',type:'numeric(8,2)',value:'0'}))
 d.indexes=d.indexes.filter(i=>i.name!=='by_state');d.checks=[]
 d.comment='Rooms and prices'
}
/** Creates a table, changes it, and expects the server to describe exactly what was asked for each time. */
async function roundTrip(driver:'postgres'|'mysql',db:string,schema:string,run:(sql:string)=>Promise<unknown>,read:()=>Promise<Design>){
 // MySQL adds an index for every foreign key.
 const own=driver==='mysql'?['up']:[]
 for(const sql of statements(driver,db,shop(schema)))await run(sql)
 const before=await read(),after=structuredClone(before)
 expect(before.fields.map(f=>f.name)).toEqual(['id','room','state','parent'])
 expect([before.indexes,before.uniques,before.checks,before.foreign].map(rows=>rows.map(r=>r.name))).toEqual([['by_state',...own],['one_room'],['has_state'],['up']])
 expect(before.comment).toBe('All rooms')
 expect(alterations(driver,db,before,after).steps).toEqual([])
 change(after)
 for(const {sql} of alterations(driver,db,before,after).steps)await run(sql)
 const saved=await read()
 expect(saved.fields.map(f=>[f.name,f.required])).toEqual([['id',true],['room_number',true],['state',true],['parent',false],['price',false]])
 expect([saved.indexes,saved.uniques,saved.checks,saved.foreign].map(rows=>rows.map(r=>r.name))).toEqual([own,['one_room'],[],['up']])
 expect(saved.comment).toBe('Rooms and prices')
}

test.skipIf(!postgres)('PostgreSQL keeps what the table designer asks for',async()=>{
 await using sql=new SQL(postgres!,{max:1})
 await sql.unsafe('DROP TABLE IF EXISTS public.designed')
 await roundTrip('postgres','postgres','public',q=>sql.unsafe(q),async()=>fromPostgres('public','designed',Object.values((await sql.unsafe(pgQuery('public','designed')))[0])[0] as never))
})
test.skipIf(!mysql)('MySQL keeps what the table designer asks for',async()=>{
 await using sql=new SQL(mysql!,{max:1,allowPublicKeyRetrieval:true})
 await sql.unsafe('DROP TABLE IF EXISTS brrr.designed')
 await roundTrip('mysql','brrr','',q=>sql.unsafe(q),async()=>fromMysql('','designed',String((await sql.unsafe('SHOW CREATE TABLE brrr.designed'))[0]['Create Table']),[]))
})
