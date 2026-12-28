import {Database} from 'bun:sqlite'
import {SQL} from 'bun'
import {expect,test} from 'bun:test'
import {newDesign,newField,type Design} from '../ui/tables/design'
import {fromMysql,fromPostgres,pgQuery} from '../ui/tables/read'
import {newView} from '../ui/views/design'
import {convertDefault,convertType,requalify} from '../ui/transfer/convert'
import {defaults,inOrder,planTransfer,type Input,type Item,type Loaded,type Options,type Side} from '../ui/transfer/plan'
import {readSqlite,sqliteQuery} from '../ui/transfer/sqlite'

const {BRRR_TEST_POSTGRES:postgres,BRRR_TEST_MYSQL:mysql,BRRR_TEST_MARIADB:mariadb}=process.env

const item=(name:string,patch:Partial<Item>={}):Item=>({name,kind:'table',picked:true,target:name,filter:'',...patch})
const pg:Side={engine:'postgres',database:'db',schema:'public'},my:Side={engine:'mysql',database:'shop',schema:''},lite:Side={engine:'sqlite',database:'main',schema:'main'}
const plan=(from:Side,to:Side,loaded:Loaded[],options:Partial<Options>={},more:Partial<Input>={})=>planTransfer({from,to,file:false,options:{...defaults,...options},loaded,there:[],...more})
const table=(name:string):Design=>{
 const d=newDesign('public');d.name=name
 d.fields.push(newField({name:'email',type:'varchar(100)',required:true}))
 return d
}
const has=(name:string,type:string)=>({name,type,generated:false,counts:false})

test('types keep their meaning between engines',()=>{
 expect(convertType('mysql','postgres','bigint unsigned')).toBe('bigint')
 expect(convertType('mysql','postgres','datetime(3)')).toBe('timestamp(3)')
 expect(convertType('mysql','postgres','decimal(12,2)')).toBe('numeric(12,2)')
 expect(convertType('postgres','postgres','integer[]')).toBe('integer[]')
 expect(convertDefault('mysql','postgres',"b'0'",'boolean')).toBe('false')
 expect(convertDefault('mysql','postgres',"'0000-00-00'",'date')).toBeUndefined()
})
test('names inside a definition follow the target, but text does not',()=>{
 expect(requalify("select `src`.`t`.`a`,'`src`.' from `src`.`t`",'src','dst','`')).toBe("select `dst`.`t`.`a`,'`src`.' from `dst`.`t`")
})
test('tables come after the ones they refer to, also when they refer to each other',()=>{
 const uses:Record<string,string[]>={a:['b'],b:['c'],c:['a'],d:[]}
 expect(inOrder(['d','a','b','c'],x=>x,x=>uses[x])).toEqual(['d','c','b','a'])
})
test('nothing is dropped unless that is asked for, and never with CASCADE',()=>{
 const loaded:Loaded[]=[{item:item('users'),table:table('users'),existing:[has('id','bigint'),has('email','text')]},{item:item('fresh'),table:table('fresh')}]
 const kept=plan(pg,pg,loaded)
 expect(kept.steps.some(s=>s.sql.includes('DROP'))).toBe(false)
 // An existing table only gets the rows.
 expect(kept.steps.filter(s=>s.object==='users').some(s=>s.sql.includes('CREATE TABLE'))).toBe(false)
 expect(kept.steps.some(s=>s.object==='users'&&s.kind==='copy')).toBe(true)
 const dropped=plan(pg,pg,loaded,{drop:true}).steps
 expect(dropped.filter(s=>s.sql.includes('DROP')).map(s=>s.sql)).toEqual(['DROP TABLE "public"."users";'])
 // What depends on the drop waits for it.
 expect(dropped.find(s=>s.object==='users'&&s.kind==='run')?.needs).toContain(0)
 expect(dropped.some(s=>/CASCADE/i.test(s.sql))).toBe(false)
})
test('names, fields and conditions that were chosen are used',()=>{
 const d=table('users')
 const steps=plan(pg,my,[{item:item('users',{target:'People',filter:'id > 5',columns:[{from:'id',to:'id',type:'',picked:true},{from:'email',to:'mail',type:'varchar(40)',picked:true}]}),table:d}]).steps
 expect(steps[0].sql).toContain('CREATE TABLE `shop`.`People`')
 expect(steps[0].sql).toContain('`mail` varchar(40)')
 expect(steps.find(s=>s.kind==='copy')).toMatchObject({from:'users',to:'People',filter:'id > 5'})
})
test('other letters for names reach every field, key and row',()=>{
 const d=table('Users');d.fields[1].name='Email';d.uniques.push({name:'one',columns:[d.fields[1].id]})
 const steps=plan(pg,pg,[{item:item('Users',{target:'users'}),table:d}],{names:'lower'}).steps
 expect(steps.map(s=>s.sql).join()).not.toContain('"Email"')
 expect(steps.find(s=>s.kind==='copy')).toMatchObject({columns:[{from:'id',to:'id'},{from:'Email',to:'email'}]})
})
test('two objects never get one name',()=>{
 expect(()=>plan(pg,pg,[{item:item('a',{target:'x'}),table:table('a')},{item:item('b',{target:'x'}),table:table('b')}])).toThrow()
})
test('views are only copied between databases of one kind',()=>{
 const view:Loaded={item:item('v',{kind:'view'}),view:{view:newView('public',{name:'v'}),body:'SELECT 1'}}
 const found=plan(pg,my,[view])
 expect(found.steps).toEqual([])
 expect(found.notes).toHaveLength(1)
})
test('a SQLite table is read back and written for another file',()=>{
 const db=new Database(':memory:')
 db.exec(`CREATE TABLE a(id INTEGER PRIMARY KEY, x TEXT DEFAULT 'it''s', half GENERATED ALWAYS AS (id/2));CREATE UNIQUE INDEX one ON a(x);CREATE INDEX part ON a(x) WHERE x>'a'`)
 const found=readSqlite('a',JSON.parse(String(Object.values(db.query(sqliteQuery('a')).get() as object)[0])))
 const copy=new Database(':memory:')
 for(const s of plan(lite,lite,[{item:item('a',{target:'b c'}),table:found.design,sqlite:found}]).steps)if(s.kind==='run')copy.exec(s.text)
 copy.exec('INSERT INTO "b c"(id) VALUES(4)')
 expect(copy.query('SELECT * FROM "b c"').get()).toEqual({id:4,x:"it's",half:2})
 expect(copy.query("SELECT count(*) AS n FROM sqlite_schema WHERE type='index'").get()).toEqual({n:1})
 // With a field left out, what was worked out becomes a plain value and has to come along.
 const steps=plan(lite,lite,[{item:item('a',{target:'c',columns:[{from:'id',to:'id',type:'',picked:true},{from:'x',to:'x',type:'',picked:false},{from:'half',to:'half',type:'',picked:true}]}),table:found.design,sqlite:found}]).steps
 expect(steps.find(s=>s.kind==='copy')).toMatchObject({columns:[{to:'id'},{to:'half'}]})
})

// The rows themselves are copied by the engine, whose own tests cover them. These run the SQL around them on real servers.
const run=async(sql:SQL,p:ReturnType<typeof planTransfer>)=>{for(const s of p.steps)if(s.kind==='run')await sql.unsafe(s.text)}
const source=`(id bigint unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY, email varchar(100) NOT NULL DEFAULT 'it''s', active tinyint(1) DEFAULT '1', m enum('a','b') DEFAULT 'a', doc json, price decimal(12,2) DEFAULT '0.00', at timestamp NULL DEFAULT CURRENT_TIMESTAMP, flags bit(1) DEFAULT b'0', parent bigint unsigned, UNIQUE KEY mail (email), KEY worth (price), CONSTRAINT moved_up FOREIGN KEY (parent) REFERENCES moved(id)) ENGINE=InnoDB`
const mysqlDesign=async(sql:SQL)=>{
 await sql.unsafe('DROP TABLE IF EXISTS brrr.moved');await sql.unsafe('CREATE TABLE brrr.moved'+source)
 return fromMysql('','moved',String((await sql.unsafe('SHOW CREATE TABLE brrr.moved'))[0]['Create Table']),[])
}
const pgDesign=async(sql:SQL,name:string)=>fromPostgres('public',name,Object.values((await sql.unsafe(pgQuery('public',name)))[0])[0] as never)

test.skipIf(!postgres||!mysql)('a MySQL table works on PostgreSQL, and the other way round',async()=>{
 await using a=new SQL(mysql!,{max:1,allowPublicKeyRetrieval:true})
 await using b=new SQL(postgres!,{max:1})
 await b.unsafe('DROP TABLE IF EXISTS public.moved')
 await run(b,plan({...my,database:'brrr'},pg,[{item:item('moved'),table:await mysqlDesign(a)}]))
 await b.unsafe('INSERT INTO moved(parent) VALUES(NULL),(1)').catch(e=>{throw Error('defaults: '+e.message)}).then(()=>{throw Error('the unique key is missing')},e=>expect(String(e)).toContain('mail'))
 await b.unsafe("INSERT INTO moved(email) VALUES('x')")
 const [row]=await b.unsafe('SELECT email,active,m,price::text,flags FROM moved')
 expect(row).toEqual({email:'x',active:1,m:'a',price:'0.00',flags:false})
 // MySQL adds an index for the foreign key.
 const found=await pgDesign(b,'moved')
 expect([found.uniques.length+found.indexes.length,found.foreign.map(f=>f.name)]).toEqual([3,['moved_up']])
 await a.unsafe('DROP TABLE IF EXISTS brrr.moved')
 await run(a,plan(pg,{...my,database:'brrr'},[{item:item('moved'),table:found}]))
 await a.unsafe("INSERT INTO brrr.moved(email) VALUES('y')")
 expect((await a.unsafe('SELECT email,active FROM brrr.moved'))[0]).toEqual({email:'y',active:1})
})
test.skipIf(!mariadb||!mysql)('a MariaDB table works on MySQL',async()=>{
 await using a=new SQL(mariadb!,{max:1})
 await using b=new SQL(mysql!,{max:1,allowPublicKeyRetrieval:true})
 const d=await mysqlDesign(a)
 await b.unsafe('DROP TABLE IF EXISTS brrr.moved')
 await run(b,plan({...my,database:'brrr'},{...my,database:'brrr'},[{item:item('moved'),table:d}]))
 await b.unsafe("INSERT INTO brrr.moved(email,doc) VALUES('z','{}')")
 expect((await b.unsafe('SELECT email,price FROM brrr.moved'))[0]).toEqual({email:'z',price:'0.00'})
})
