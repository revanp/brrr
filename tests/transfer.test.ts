import {Database} from 'bun:sqlite'
import {SQL} from 'bun'
import {expect,test} from 'bun:test'
import {newDesign,newField,SELF,type Design} from '../ui/tables/design'
import {fromMysql,fromPostgres,pgQuery} from '../ui/tables/read'
import {newView} from '../ui/views/design'
import {convertDefault,convertType,requalify} from '../ui/transfer/convert'
import {defaults,inOrder,planTransfer,replaced,type Input,type Item,type Loaded,type Options,type Side} from '../ui/transfer/plan'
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

const view=(name:string,body:string):Loaded=>({item:item(name,{kind:'view'}),view:{view:newView('public',{name}),body},existing:[]})
test('only what is made again is dropped, with views before what they read from',()=>{
 const loaded=[view('a','SELECT 1'),view('b','SELECT * FROM a'),{item:item('users'),table:table('users'),existing:[has('id','bigint')]}]
 const drops=(steps:ReturnType<typeof plan>['steps'])=>steps.filter(s=>s.sql.includes('DROP')).map(s=>s.sql)
 expect(drops(plan(pg,pg,loaded,{drop:true}).steps)).toEqual(['DROP VIEW "public"."b";\nDROP VIEW "public"."a";\nDROP TABLE "public"."users";'])
 expect(drops(plan(my,pg,loaded,{drop:true}).steps)).toEqual(['DROP TABLE "public"."users";'])
 expect(drops(plan(pg,pg,loaded,{drop:true,create:false}).steps)).toEqual([])
 const mongo:Side={engine:'mongo',database:'db',schema:''}
 expect(plan(mongo,mongo,[{item:item('c',{kind:'collection'}),existing:[]}],{drop:true,create:false}).steps.map(s=>s.kind)).toEqual(['copy'])
 const names=(from:Side,options:Partial<Options>)=>replaced({from,to:pg,file:false,there:[],loaded,options:{...defaults,...options}}).map(l=>l.item.name)
 expect([names(pg,{drop:true}),names(my,{drop:true}),names(pg,{drop:true,create:false}),names(pg,{})]).toEqual([['a','b','users'],['users'],[],[]])
})
test('a backslash ends no text where it means nothing',()=>{
 expect(requalify(`SELECT 'C:\\' , src.t.a, E'it\\'s src.t', "src".t`,'src','dst','"')).toBe(`SELECT 'C:\\' , "dst".t.a, E'it\\'s src.t', "dst".t`)
 expect(requalify("select 'it\\'s `src`.' , `src`.`t`",'src','dst','`')).toBe("select 'it\\'s `src`.' , `dst`.`t`")
})
test('every rule of a table follows it to another schema',()=>{
 const d=table('users'),[id]=d.fields
 d.checks.push({name:'c',expression:'src.ok(email)'},{name:'raw',expression:'',raw:'CHECK (src.ok(email)) NOT VALID'})
 d.excludes.push({name:'x',method:'gist',elements:'src.span(id) WITH &&',where:'src.ok(email)'})
 d.indexes.push({name:'i',kind:'',columns:[id.id],method:'btree',where:'src.ok(email)'})
 d.triggers.push({name:'t',timing:'BEFORE',events:['UPDATE'],level:'ROW',when:'src.ok(NEW.email)',action:'src.touch()'})
 const sql=plan({...pg,schema:'src'},{...pg,schema:'dst'},[{item:item('users'),table:d}]).steps.map(s=>s.sql).join('\n')
 expect(sql).not.toMatch(/\bsrc\b/)
 expect(sql.match(/"dst"\.ok/g)).toHaveLength(5)
})
test('a field worked out from one that changes keeps its values',()=>{
 for(const [side,locked] of [[pg,'integer GENERATED ALWAYS AS (length((email)::text)) STORED'],[my,'integer GENERATED ALWAYS AS (length(`email`)) STORED NOT NULL']] as const){
 const d=table('users');d.fields.push(newField({name:'size',type:'integer',locked}))
 const go=(to:string,picked=true)=>plan(side,side,[{item:item('users',{columns:[{from:'id',to:'id',type:'',picked:true},{from:'email',to,type:'',picked},{from:'size',to:'size',type:'',picked:true}]}),table:d}])
 const copied=(p:ReturnType<typeof go>)=>p.steps.flatMap(s=>s.kind==='copy'?s.columns.map(c=>c.from):[])
 expect(copied(go('email'))).toEqual(['id','email'])
 for(const p of [go('mail'),go('email',false)]){
 expect(p.steps[0].sql).not.toContain('GENERATED ALWAYS')
 expect(copied(p)).toContain('size')
 expect(p.notes.some(n=>n.text.includes('size'))).toBe(true)
 }}
})
test('a key never points to a field that stays behind',()=>{
 const a=table('a'),b=table('b'),columns=[{from:'id',to:'id',type:'',picked:false},{from:'email',to:'email',type:'',picked:true}]
 b.foreign.push({name:'up',columns:[b.fields[0].id],table:JSON.stringify(['public','a']),target:['id'],onDelete:'',onUpdate:''})
 a.foreign.push({name:'own',columns:[a.fields[1].id],table:SELF,target:[a.fields[0].id],onDelete:'',onUpdate:''})
 const found=plan(pg,pg,[{item:item('a',{columns}),table:a},{item:item('b'),table:b}])
 expect(found.steps.some(s=>s.label==='Add foreign key')).toBe(false)
 expect(found.notes.filter(n=>n.text.includes('foreign key')).map(n=>n.object)).toEqual(['a','b'])
})
test('a file never names a database that was chosen before',()=>{
 const steps=plan(my,{...my,database:''},[{item:item('users'),table:table('users')}],{},{file:true}).steps
 expect(steps[0].sql).toStartWith('CREATE TABLE `users`')
})
test('SQLite defaults that are worked out keep their brackets',()=>{
 const db=new Database(':memory:')
 db.exec(`CREATE TABLE a(id INTEGER PRIMARY KEY, x TEXT DEFAULT (lower('A')||'b'), n REAL DEFAULT -1.5e-3, t TEXT DEFAULT 'it''s', at TEXT DEFAULT CURRENT_TIMESTAMP, gone INT)`)
 const found=readSqlite('a',JSON.parse(String(Object.values(db.query(sqliteQuery('a')).get() as object)[0])))
 const columns=found.design.fields.map(f=>({from:f.name,to:f.name,type:'',picked:f.name!=='gone'})),copy=new Database(':memory:')
 for(const s of plan(lite,lite,[{item:item('a',{columns}),table:found.design,sqlite:found}]).steps)if(s.kind==='run')copy.exec(s.text)
 copy.exec('INSERT INTO a(id) VALUES(1)')
 expect(copy.query('SELECT x,n,t FROM a').get()).toEqual({x:'ab',n:-0.0015,t:"it's"})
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
test.skipIf(!postgres||!mysql)('keys that share a name or are long still work elsewhere',async()=>{
 await using a=new SQL(mysql!,{max:1,allowPublicKeyRetrieval:true})
 await using b=new SQL(postgres!,{max:1})
 const read=async(name:string)=>fromMysql('',name,String((await a.unsafe('SHOW CREATE TABLE brrr.'+name))[0]['Create Table']),[])
 await a.unsafe('DROP TABLE IF EXISTS brrr.keys_one,brrr.keys_two,brrr.keys_long')
 for(const name of ['keys_one','keys_two'])await a.unsafe(`CREATE TABLE brrr.${name}(id int PRIMARY KEY, email varchar(100), UNIQUE KEY email (email))`)
 await b.unsafe('DROP TABLE IF EXISTS public.keys_one,public.keys_two,public.keys_long')
 await run(b,plan({...my,database:'brrr'},pg,await Promise.all(['keys_one','keys_two'].map(async name=>({item:item(name),table:await read(name)})))))
 expect((await pgDesign(b,'keys_two')).uniques.map(u=>u.name)).toEqual(['keys_two_email'])
 await b.unsafe('CREATE TABLE public.keys_long(code varchar(1000) PRIMARY KEY, body varchar(2000), other varchar(700), more varchar(700), UNIQUE(other,more));CREATE INDEX by_body ON public.keys_long(body);CREATE INDEX by_both ON public.keys_long(other,more)')
 const found=plan(pg,{...my,database:'brrr'},[{item:item('keys_long'),table:await pgDesign(b,'keys_long')}])
 await run(a,found)
 const made=await read('keys_long')
 expect([made.fields[0].type,made.indexes.length,made.uniques.length]).toEqual(['varchar(768)',2,0])
 expect(found.notes.map(n=>n.text).join()).toMatch(/code becomes varchar\(768\).*unique key/)
 await a.unsafe('CREATE TABLE brrr.keys_old(id int PRIMARY KEY) ENGINE=MyISAM ROW_FORMAT=FIXED')
 try{
 const old=plan({...my,database:'brrr'},{...my,database:'brrr'},[{item:item('keys_old',{target:'keys_new'}),table:await read('keys_old')}])
 expect(old.steps[0].sql).toContain('InnoDB')
 expect(old.notes).toHaveLength(1)
 await run(a,old)
 }finally{await a.unsafe('DROP TABLE IF EXISTS brrr.keys_old,brrr.keys_new,brrr.keys_one,brrr.keys_two,brrr.keys_long');await b.unsafe('DROP TABLE public.keys_one,public.keys_two,public.keys_long')}
})
