import {SQL} from 'bun'
import {expect,test} from 'bun:test'
import {fromPostgres,label,newAccount,pgAccounts,pgGrants,planAccount,readMysqlGrants,readMysqlSettings,scram,type Account,type Grant,type Server} from '../ui/users/access'

const {BRRR_TEST_POSTGRES:postgres,BRRR_TEST_MYSQL:mysql,BRRR_TEST_MARIADB:mariadb}=process.env
const server=(patch:Partial<Server>):Server=>({driver:'mysql',maria:false,slashes:true,wildcards:true,privileges:['SELECT','INSERT','PROCESS'],...patch})
const grant=(patch:Partial<Grant>):Grant=>({kind:'database',schema:'',name:'',privileges:[],pass:[],...patch})
const texts=(...args:Parameters<typeof planAccount>)=>planAccount(...args).map(s=>s.text)

test('the password is never in what is shown',()=>{
 for(const driver of ['postgres','mysql','mongo'] as const){
 const steps=planAccount(server({driver}),undefined,{...newAccount(driver),name:'a',password:"it's secret"})
 expect(steps.some(s=>s.text.includes('secret'))).toBe(true)
 expect(steps.map(s=>s.shown).join()).not.toContain('secret')
 }
})
test('names and passwords can’t end the text they are in',()=>{
 expect(texts(server({}),undefined,{...newAccount('mysql'),name:"o'x",password:"a\\' b"})[0]).toBe("CREATE USER 'o''x'@'%' IDENTIFIED BY 'a\\\\'' b';")
 expect(texts(server({slashes:false}),undefined,{...newAccount('mysql'),name:'x',password:'a\\'})[0]).toBe("CREATE USER 'x'@'%' IDENTIFIED BY 'a\\';")
 expect(texts(server({driver:'postgres'}),undefined,{...newAccount('postgres'),name:'a"b'})[0]).toBe('CREATE ROLE "a""b" LOGIN;')
})
test('PostgreSQL gets a password it can check but not read',async()=>{
 // From the example in RFC 7677.
 expect(await scram('pencil',Uint8Array.from(atob('W22ZaJ0SNY7soEsUEjb6gQ=='),c=>c.charCodeAt(0)))).toBe('SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=:wfPLwcE6nTWhTAmQ7tl2KeoiWGPlZqQxSrmfPwDl2dU=')
})
test('MySQL grants are read as they are written',()=>{
 const s=server({}),found=readMysqlGrants(s,['GRANT PROCESS ON *.* TO `z`@`%` WITH GRANT OPTION','GRANT ALL PRIVILEGES ON `a\\_b`.* TO `z`@`%`','GRANT SELECT (`x`, `y`), UPDATE ON `d`.`t` TO `z`@`%`','GRANT `r`@`%`,`q`@`%` TO `z`@`%`','GRANT SELECT ON `d`.* TO `r`@`%`','GRANT EXECUTE ON PROCEDURE `d`.`p` TO `z`@`%`',"GRANT PROXY ON ``@`` TO `z`@`%`"],{name:'z',host:'%'})
 expect(found.grants.map(g=>[g.kind,g.schema,g.name,g.privileges.length,g.pass.length])).toEqual([['server','','',1,1],['database','a_b','',18,0],['table','d','t',2,0],['routine','d','p',1,0]])
 expect(found.grants[2].privileges[0]).toBe('SELECT (`x`, `y`)')
 expect(found.memberOf.map(m=>m.name)).toEqual(['r','q'])
 expect(found.notes).toHaveLength(1)
 const a={...newAccount('mysql'),name:'z',...found},b=structuredClone(a)
 expect(planAccount(s,a,b)).toEqual([])
 b.grants[2].privileges.shift();b.grants[0].pass=[];b.grants.push(grant({schema:'n_w',privileges:['SELECT']}))
 expect(texts(s,a,b)).toEqual(["REVOKE GRANT OPTION ON *.* FROM 'z'@'%';","REVOKE SELECT (`x`, `y`) ON `d`.`t` FROM 'z'@'%';","GRANT SELECT ON `n\\_w`.* TO 'z'@'%';"])
})
test('the settings of a MySQL user are read without its hash',()=>{
 const found=readMysqlSettings("CREATE USER `z`@`%` IDENTIFIED WITH 'caching_sha2_password' AS '$A$ ACCOUNT LOCK REQUIRE SSL '' x' REQUIRE NONE WITH MAX_QUERIES_PER_HOUR 5 PASSWORD EXPIRE DEFAULT ACCOUNT UNLOCK")
 expect(found).toEqual({flags:{locked:false,starts:false},values:{plugin:'caching_sha2_password',ssl:'',queries:'5',updates:'',connections:'',together:''}})
})
test('what is left of a new user can be saved after the server made it',()=>{
 const s=server({}),made={...newAccount('mysql'),name:'z',values:{plugin:'caching_sha2_password',queries:''}},wanted={...newAccount('mysql'),name:'z',grants:[grant({schema:'d',privileges:['SELECT']})]}
 expect(texts(s,made,wanted)).toEqual(["GRANT SELECT ON `d`.* TO 'z'@'%';"])
})
test('taking privileges away never cascades',()=>{
 const s=server({driver:'postgres'}),a={...newAccount('postgres'),name:'r',grants:[grant({kind:'table',schema:'p',name:'t',privileges:['SELECT','INSERT'],pass:['SELECT','INSERT']})]}
 expect(texts(s,a,{...a,grants:[grant({kind:'table',schema:'p',name:'t',privileges:['SELECT']})]})).toEqual(['REVOKE GRANT OPTION FOR SELECT ON TABLE "p"."t" FROM "r";','REVOKE INSERT ON TABLE "p"."t" FROM "r";'])
})

const reading=async(sql:SQL,query:string)=>Object.values((await sql.unsafe(query))[0])[0]
test.skipIf(!postgres)('PostgreSQL keeps what was chosen for a role',async()=>{
 await using sql=new SQL(postgres!,{max:1})
 const s=server({driver:'postgres'})
 await sql.unsafe('DROP TABLE IF EXISTS public.kept_by; DROP ROLE IF EXISTS "brrr one"; DROP ROLE IF EXISTS "brrr two"; DROP ROLE IF EXISTS brrr_group; CREATE ROLE brrr_group; CREATE TABLE public.kept_by(a int)')
 const read=async(name:string):Promise<Account>=>{
 const all=await reading(sql,pgAccounts) as {roles:Parameters<typeof fromPostgres>[0][]}
 return {...fromPostgres(all.roles.find(r=>r.name===name)!),grants:await reading(sql,pgGrants(name)) as Grant[]}
 }
 const made:Account={...newAccount('postgres'),name:'brrr one',password:'Pass word',comment:"it's",values:{limit:'3',until:'2030-01-01'},memberOf:[{name:'brrr_group',host:'',admin:true}],
 grants:[grant({kind:'table',schema:'public',name:'kept_by',privileges:['SELECT','INSERT'],pass:['SELECT']}),grant({kind:'schema',schema:'public',privileges:['USAGE']})]}
 await sql.unsafe(texts(s,undefined,made,await scram(made.password)).join('\n'))
 const url=new URL(postgres!);url.username='brrr one';url.password='Pass word'
 await using other=new SQL(url.href,{max:1})
 expect(await reading(other,'SELECT current_user::text')).toBe('brrr one')
 const found=await read('brrr one')
 expect(found).toMatchObject({comment:"it's",memberOf:made.memberOf,grants:[{kind:'schema'},{name:'kept_by',privileges:['INSERT','SELECT'],pass:['SELECT']}]})
 const next=structuredClone(found);next.name='brrr two';next.flags.createdb=true;next.values.limit='';next.memberOf[0].admin=false;next.grants=[]
 await sql.unsafe(texts(s,found,next).join('\n'))
 const saved=await read('brrr two')
 expect(planAccount(s,saved,next)).toEqual([])
 expect(saved.flags).toMatchObject({createdb:true,login:true})
 await other.close();await sql.unsafe('DROP ROLE "brrr two"; DROP ROLE brrr_group; DROP TABLE public.kept_by')
})
for(const [title,address,maria] of [['MySQL',mysql,false],['MariaDB',mariadb,true]] as const)test.skipIf(!address)(title+' keeps what was chosen for a user',async()=>{
 await using sql=new SQL(address!,{max:1,allowPublicKeyRetrieval:true})
 const s=server({maria,privileges:['PROCESS','RELOAD']})
 for(const name of ['brrr_one','brrr_two'])await sql.unsafe(`DROP USER IF EXISTS '${name}'@'%'`)
 await sql.unsafe('DROP ROLE IF EXISTS brrr_role');await sql.unsafe('CREATE ROLE brrr_role');await sql.unsafe('DROP TABLE IF EXISTS brrr.kept_by');await sql.unsafe('CREATE TABLE brrr.kept_by(a int)')
 const read=async(name:string):Promise<Account>=>{
 const at=`'${name}'@'%'`,rows=(await sql.unsafe('SHOW GRANTS FOR '+at)).map((r:object)=>String(Object.values(r)[0]))
 const settings=readMysqlSettings(String(await reading(sql,'SHOW CREATE USER '+at)))
 return {...newAccount('mysql'),name,...settings,...readMysqlGrants(s,rows,{name,host:'%'})}
 }
 const made:Account={...newAccount('mysql'),name:'brrr_one',password:"p'w\\1",flags:{locked:true,starts:!maria},values:{queries:'7',ssl:'SSL'},memberOf:[{name:'brrr_role',host:maria?'':'%',admin:true}],
 grants:[grant({kind:'server',on:'*.*',privileges:['PROCESS']}),grant({schema:'br_r',privileges:['SELECT','INSERT'],pass:['SELECT','INSERT']}),grant({kind:'table',schema:'brrr',name:'kept_by',privileges:['UPDATE']})]}
 for(const text of texts(s,undefined,made))await sql.unsafe(text)
 const found=await read('brrr_one')
 expect(found.grants.map(g=>[g.kind,g.schema,g.privileges.length,g.pass.length])).toEqual([['server','',1,0],['database','br_r',2,2],['table','brrr',1,0]])
 expect(found).toMatchObject({flags:{locked:true,starts:!maria},memberOf:made.memberOf,values:{queries:'7',ssl:'SSL'}})
 const next=structuredClone(found);next.name='brrr_two';next.flags={};next.values={...next.values,queries:'',ssl:''};next.grants=next.grants.slice(1);next.grants[0].pass=[];next.grants[1].privileges=[];next.memberOf=[]
 for(const text of texts(s,found,next))await sql.unsafe(text)
 const saved=await read('brrr_two')
 expect(planAccount(s,saved,{...next,grants:next.grants.slice(0,1)})).toEqual([])
 const url=new URL(address!);url.username='brrr_two';url.password=encodeURIComponent("p'w\\1");url.pathname='/information_schema'
 await using other=new SQL(url.href,{max:1,allowPublicKeyRetrieval:true})
 expect(await reading(other,'SELECT CURRENT_USER()')).toBe(label({name:'brrr_two',host:'%'},'mysql'))
 await other.close()
 for(const text of ["DROP USER 'brrr_two'@'%'",'DROP ROLE brrr_role','DROP TABLE brrr.kept_by'])await sql.unsafe(text)
})
