import {expect,test} from 'bun:test'
import {alterations,newField,Problem,removeField,type Design} from '../ui/tables/design'
import {bare,fromMysql,fromPostgres,type PgTable} from '../ui/tables/read'

const sql="CREATE TABLE `orders` (\n"
 +"  `id` bigint NOT NULL AUTO_INCREMENT,\n"
 +"  `cust` int DEFAULT NULL,\n"
 +"  `code` varchar(20) CHARACTER SET latin1 COLLATE latin1_bin DEFAULT 'it''s, \\\\ (x)' COMMENT 'a\\nb',\n"
 +"  `at` timestamp(3) NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),\n"
 +"  `uid` varchar(36) DEFAULT (concat(')',uuid())),\n"
 +"  `twice` int GENERATED ALWAYS AS ((`cust` * 2)) VIRTUAL,\n"
 +"  `kind` enum('a,b)','c''d') NOT NULL DEFAULT 'a,b)',\n"
 +"  `hid` int DEFAULT NULL /*!80023 INVISIBLE */,\n"
 +"  PRIMARY KEY (`id`),\n"
 +"  UNIQUE KEY `u` (`cust`,`kind`),\n"
 +"  KEY `part` (`code`(5) DESC),\n"
 +"  KEY `fk` (`cust`),\n"
 +"  CONSTRAINT `fk` FOREIGN KEY (`cust`) REFERENCES `customers` (`id`) ON DELETE CASCADE,\n"
 +"  CONSTRAINT `pos` CHECK ((`cust` > 0))\n"
 +") ENGINE=InnoDB AUTO_INCREMENT=7 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin COMMENT='it''s'"
const mysql=()=>fromMysql('shop','orders',sql,[['t','BEFORE','INSERT','SET NEW.cust = 1']])
const pgTable:PgTable={
 fields:[
 {name:'id',type:'bigint',required:true,identity:'d',generated:'',value:null,comment:null,collation:null},
 {name:'state',type:'character varying(20)',required:false,identity:'',generated:'',value:"'new'::character varying",comment:'old',collation:'pg_catalog."C"'},
 {name:'price',type:'text',required:false,identity:'',generated:'',value:"'0'::text",comment:null,collation:null},
 {name:'twice',type:'integer',required:false,identity:'',generated:'s',value:'(id * 2)',comment:null,collation:null}],
 constraints:[
 {name:'orders_pkey',type:'p',def:'PRIMARY KEY (id)',columns:['id'],quoted:'id',expression:null,schema:null,table:null,self:false,targets:null,onDelete:' ',onUpdate:' ',method:'btree',where:null,uses:['id']},
 {name:'pos',type:'c',def:"CHECK ((price <> ''::text))",columns:['price'],quoted:'price',expression:"(price <> ''::text)",schema:null,table:null,self:false,targets:null,onDelete:' ',onUpdate:' ',method:null,where:null,uses:['price']},
 {name:'late',type:'f',def:'FOREIGN KEY (id) REFERENCES people(id) DEFERRABLE',columns:['id'],quoted:'id',expression:null,schema:'public',table:'people',self:false,targets:['id'],onDelete:'a',onUpdate:'a',method:null,where:null,uses:['id']}],
 indexes:[
 {name:'low',unique:false,method:'btree',columns:[null],where:null,def:'CREATE INDEX low ON app.orders USING btree (lower(state))',plain:'CREATE INDEX low ON app.orders USING btree ()',uses:['state']},
 {name:'by',unique:false,method:'btree',columns:['state','id'],where:'(id > 0)',def:'x',plain:'x',uses:['id','state']}],
 rules:[{name:'keep',def:'CREATE RULE keep AS\n    ON DELETE TO app.orders DO INSTEAD NOTHING;',plain:true}],
 triggers:[{name:'touch',def:'CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON app.orders FOR EACH ROW WHEN ((new.id > 1)) EXECUTE FUNCTION public.touch()',plain:true,uses:[]}],
 comment:null,options:{owner:'me',storage:'LOGGED'}}
const pg=()=>fromPostgres('app','orders',structuredClone(pgTable))
function change(driver:'postgres'|'mysql',from:()=>Design,edit:(d:Design)=>unknown){
 const d=from();edit(d)
 return alterations(driver,'shop',from(),d)
}
const field=(d:Design,name:string)=>d.fields.find(f=>f.was===name)!
const lines=(c:{steps:{sql:string}[]})=>c.steps.flatMap(s=>s.sql.split('\n'))

test('untouched tables need no SQL',()=>{
 expect(change('mysql',mysql,()=>0)).toEqual({steps:[],removed:[]})
 expect(change('postgres',pg,()=>0)).toEqual({steps:[],removed:[]})
})
test('MySQL tables are read back exactly',()=>{
 const d=mysql()
 expect(field(d,'code')).toMatchObject({type:'varchar(20)',collation:'CHARACTER SET latin1 COLLATE latin1_bin',value:"'it''s, \\\\ (x)'",comment:'a\nb'})
 expect(field(d,'at')).toMatchObject({value:'CURRENT_TIMESTAMP(3)',keep:'ON UPDATE CURRENT_TIMESTAMP(3)',required:false})
 expect(field(d,'uid').value).toBe("(concat(')',uuid()))")
 expect(field(d,'kind')).toMatchObject({type:"enum('a,b)','c''d')",required:true})
 expect(field(d,'twice').locked).toContain('GENERATED ALWAYS')
 expect(d.indexes.map(x=>[x.name,!!x.raw])).toEqual([['part',true],['fk',false]])
 expect(d.foreign[0]).toMatchObject({table:'["shop","customers"]',target:['id'],onDelete:'CASCADE'})
 expect(d.checks[0].expression).toBe('`cust` > 0')
 expect(d.was).toMatchObject({comment:"it's",options:{engine:'InnoDB',charset:'utf8mb4',start:'7'}})
})
test('MySQL changes to a field keep the details the form hides',()=>{
 expect(lines(change('mysql',mysql,d=>{field(d,'code').name='sku';field(d,'at').required=true;field(d,'hid').type='bigint';field(d,'cust').name='customer'}))).toEqual([
 'ALTER TABLE `shop`.`orders`',
 '  RENAME COLUMN `cust` TO `customer`,',
 '  RENAME COLUMN `code` TO `sku`,',
 '  MODIFY COLUMN `at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),',
 '  MODIFY COLUMN `hid` bigint NULL /*!80023 INVISIBLE */;'])
 // latin1 means nothing to a number.
 expect(lines(change('mysql',mysql,d=>{field(d,'code').type='int';field(d,'code').value=''}))[1]).toBe("  MODIFY COLUMN `code` int NULL COMMENT 'a\nb';".split('\n')[0])
})
test('MySQL moves as few fields as it can',()=>{
 const c=change('mysql',mysql,d=>{d.fields.push(d.fields.splice(1,1)[0]);d.fields.splice(2,0,newField({name:'new',type:'int'}))})
 expect(lines(c)).toEqual(['ALTER TABLE `shop`.`orders`','  ADD COLUMN `new` int NULL AFTER `code`,','  MODIFY COLUMN `cust` int NULL AFTER `hid`;'])
})
test('MySQL can put back a foreign key or trigger whose replacement fails',()=>{
 const c=change('mysql',mysql,d=>{d.foreign[0].onDelete='';d.triggers[0].action='SET NEW.cust = 2'})
 expect(c.steps).toEqual([
 {sql:'ALTER TABLE `shop`.`orders` DROP FOREIGN KEY `fk`;',undo:'ALTER TABLE `shop`.`orders` ADD CONSTRAINT `fk` FOREIGN KEY (`cust`) REFERENCES `shop`.`customers` (`id`) ON DELETE CASCADE;'},
 {sql:'ALTER TABLE `shop`.`orders`\n  ADD CONSTRAINT `fk` FOREIGN KEY (`cust`) REFERENCES `shop`.`customers` (`id`);'},
 {sql:'DROP TRIGGER `shop`.`t`;',undo:'CREATE TRIGGER `shop`.`t` BEFORE INSERT ON `shop`.`orders`\nFOR EACH ROW SET NEW.cust = 1;'},
 {sql:'CREATE TRIGGER `shop`.`t` BEFORE INSERT ON `shop`.`orders`\nFOR EACH ROW SET NEW.cust = 2;'}])
 expect(c.removed).toEqual([])
})
test('PostgreSQL tables are read back, and odd definitions stay whole',()=>{
 const d=pg()
 expect(field(d,'state').value).toBe("'new'")
 expect(field(d,'twice').locked).toBe('integer GENERATED ALWAYS AS (id * 2) STORED')
 expect(d.foreign[0].raw).toContain('DEFERRABLE')
 expect(d.indexes.map(x=>!!x.raw)).toEqual([true,false])
 expect(d.rules[0]).toMatchObject({event:'DELETE',mode:'INSTEAD',action:'NOTHING'})
 expect(d.triggers[0]).toMatchObject({events:['INSERT','UPDATE'],when:'new.id > 1',action:'public.touch()'})
})
test('PostgreSQL changes run in a safe order',()=>{
 const c=change('postgres',pg,d=>{
 const price=field(d,'price');price.name='cost';price.type='numeric';price.value='0';price.required=true
 field(d,'state').type='varchar(10)';field(d,'state').comment=''
 d.checks[0].expression='cost > 0';d.indexes[0].name='lower'
 d.fields.push(newField({name:'extra',type:'date'}));d.name='sales';d.schema='public'
 })
 expect(lines(c)).toEqual([
 'ALTER TABLE "app"."orders" DROP CONSTRAINT "pos";',
 'ALTER TABLE "app"."orders" RENAME COLUMN "price" TO "cost";',
 'ALTER INDEX "app"."low" RENAME TO "lower";',
 'ALTER TABLE "app"."orders" ALTER COLUMN "state" DROP DEFAULT;',
 'ALTER TABLE "app"."orders" ALTER COLUMN "state" TYPE varchar(10) COLLATE pg_catalog."C";',
 `ALTER TABLE "app"."orders" ALTER COLUMN "state" SET DEFAULT 'new';`,
 'ALTER TABLE "app"."orders" ALTER COLUMN "cost" DROP DEFAULT;',
 'ALTER TABLE "app"."orders" ALTER COLUMN "cost" TYPE numeric USING "cost"::numeric;',
 'ALTER TABLE "app"."orders" ALTER COLUMN "cost" SET NOT NULL;',
 'ALTER TABLE "app"."orders" ALTER COLUMN "cost" SET DEFAULT 0;',
 'ALTER TABLE "app"."orders" ADD COLUMN "extra" date;',
 'ALTER TABLE "app"."orders" ADD CONSTRAINT "pos" CHECK (cost > 0);',
 'COMMENT ON COLUMN "app"."orders"."state" IS NULL;',
 'ALTER TABLE "app"."orders" RENAME TO "sales";',
 'ALTER TABLE "app"."sales" SET SCHEMA "public";'])
 expect(c.removed).toEqual([])
})
test('everything deleted is named, and nothing goes along silently',()=>{
 const gone=change('mysql',mysql,d=>{removeField(d,field(d,'cust'));d.checks=[]}).removed
 expect(gone).toEqual([{noun:'field',name:'cust'},{noun:'index',name:'fk'},{noun:'foreign key',name:'fk'},{noun:'check',name:'pos'}])
 const blocked=(run:()=>unknown)=>{try{run()}catch(e){return e instanceof Problem&&e.section}return ''}
 expect(blocked(()=>change('postgres',pg,d=>removeField(d,field(d,'price'))))).toBe('checks')
 expect(blocked(()=>change('postgres',pg,d=>removeField(d,field(d,'state'))))).toBe('indexes')
 const c=change('postgres',pg,d=>{field(d,'id').key=false;d.checks=[]})
 expect(c.removed.map(r=>r.name)).toEqual(['orders_pkey','pos'])
 expect(JSON.stringify(c.steps)).not.toContain('CASCADE')
})
test('outer brackets come off only as a pair',()=>{
 expect(bare('(a > 0)')).toBe('a > 0')
 expect(bare('(a) OR (b)')).toBe('(a) OR (b)')
 expect(bare("(a = ')')")).toBe("a = ')'")
})
test('deleting a field never rebuilds an index the form can’t express',()=>{
 const from=()=>{const d=pg();Object.assign(d.indexes[1],{raw:'CREATE INDEX by ON app.orders USING btree (state DESC, id)'});return d}
 expect(()=>change('postgres',from,d=>{d.indexes.shift();removeField(d,field(d,'state'))})).toThrow('“by” uses the field “state”')
})
test('a serial field lets go of its sequence before it becomes an identity',()=>{
 const from=()=>{const d=pg();Object.assign(field(d,'id'),{auto:false,value:"nextval('s'::regclass)",sequences:['app.s']});return d}
 const c=lines(change('postgres',from,d=>Object.assign(field(d,'id'),{auto:true,value:''})))
 expect(c[1]).toBe('ALTER SEQUENCE app.s OWNED BY NONE;')
 expect(c[2]).toContain('ADD GENERATED BY DEFAULT AS IDENTITY')
})
test('a new MySQL character set leaves existing fields alone',()=>{
 const c=lines(change('mysql',mysql,d=>{field(d,'kind').required=false;field(d,'code').required=true;d.fields.push(newField({name:'new',type:'text'}));d.options.charset='latin1'})).join('\n')
 expect(c).toContain("`kind` enum('a,b)','c''d') CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL")
 expect(c).toContain('`code` varchar(20) CHARACTER SET latin1 COLLATE latin1_bin NOT NULL')
 expect(c).toContain('ADD COLUMN `new` text NULL')
})
test('a MySQL trigger keeps the account it runs as',()=>{
 const from=()=>{const d=mysql();d.triggers[0].definer='a`d@min@%';return d}
 const [drop,make]=change('mysql',from,d=>{d.triggers[0].name='renamed'}).steps
 for(const sql of [drop.undo,make.sql])expect(sql).toStartWith('CREATE DEFINER = `a``d@min`@`%` TRIGGER ')
})
