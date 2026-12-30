import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {join} from 'node:path'
import {test as base,expect,type Page} from '@playwright/test'

const test=base.extend<{app:Page}>({
 app:async({page},use)=>{
  const binary=join(process.env.CARGO_TARGET_DIR??'src-tauri/engine/target','debug/examples/browser')
  const engine=spawn(binary,[],{stdio:['pipe','pipe','inherit']})
  const replies=createInterface({input:engine.stdout})[Symbol.asyncIterator]()
  try{
   await page.exposeFunction('requestEngine',async(req:unknown)=>{
    engine.stdin.write(JSON.stringify(req)+'\n')
    const reply=await replies.next()
    if(reply.done)throw Error('SQLite test engine exited')
    return JSON.parse(reply.value)
   })
   await page.addInitScript(()=>{
    let profile:Record<string,unknown>
    const queries=new Map<string,string>()
    let safety={environment:'',readOnly:false}
    const callbacks:((event:unknown)=>void)[]=[],opened:unknown[]=[]
    Object.assign(window,{opened,queries,listeners:{},__TAURI_INTERNALS__:{
     transformCallback:(callback:(event:unknown)=>void)=>callbacks.push(callback)-1,
     async invoke(command:string,args:{name:string,text:string,replace:boolean,event:string,handler:number,change?:typeof safety,profile:Record<string,unknown>,req:{action:string}}){
      switch(command){
       case 'profiles_list':{
        const saved=sessionStorage.getItem('testProfile')
        if(!saved)return []
        profile={...JSON.parse(saved),uri:'',settings:{file:'demo.db'}}
        return [profile]
       }
       case 'queries_list':return [...queries.keys()].map(name=>({database:'main',name}))
       case 'queries_read':return queries.get(args.name)
       case 'queries_save':if(queries.has(args.name)&&!args.replace)return false;queries.set(args.name,args.text);return true
       case 'profiles_save':profile=args.profile;sessionStorage.setItem('testProfile',JSON.stringify({id:profile.id,name:profile.name,driver:profile.driver}));return {persistent:true}
       case 'profile_safety':if(args.change)safety=args.change;return safety
       case 'plugin:event|listen':Object.assign((window as unknown as {listeners:object}).listeners,{[args.event]:callbacks[args.handler]});return 1
       case 'agent_opened':opened.push(args);return
       case 'app_version':return '0.6.0'
       case 'check_update':return null
       case 'db_request':{
        const bridge=window as unknown as {requestEngine:(req:unknown)=>Promise<unknown>}
        return bridge.requestEngine(args.req.action==='connect'?{...profile,...args.req}:args.req)
       }
       default:throw Error('Unexpected IPC '+command)
      }
     }
    }})
   })
   await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    const file=url.pathname.slice(1)||'index.html'
    if(url.host!=='brrr.test'||!/^[-\w.]+\.(html|css|js|png|woff2?)$/.test(file))return route.abort()
    return route.fulfill({path:join('ui',file)})
   })
   await page.goto('https://brrr.test/')
   await use(page)
   expect(await page.pageErrors()).toEqual([])
  }finally{engine.stdin.end()}
 },
})

async function chooseDatabase(page:Page){
 await page.getByRole('button',{name:'Let’s go'}).click()
 await page.getByRole('button',{name:'Looks good'}).click()
}

test('onboarding remembers a skipped setup',async({app})=>{
 await chooseDatabase(app)
 await app.getByRole('button',{name:'Skip for now'}).click()
 await app.reload()
 await expect(app.getByRole('button',{name:'New query'})).toBeDisabled()
})

test('a missing SQLite file leaves the connection form open',async({app})=>{
 await chooseDatabase(app)
 await app.getByRole('button',{name:'SQLite'}).click()
 await app.getByRole('textbox',{name:/Database file/}).fill('missing.db')
 await app.getByRole('button',{name:'Save & connect'}).click()
 await expect(app.getByRole('dialog')).toContainText('There is no file')
})

async function connect(app:Page){
 await chooseDatabase(app)
 await app.getByRole('button',{name:'SQLite'}).click()
 await app.getByRole('textbox',{name:/Database file/}).fill('demo.db')
 await app.getByRole('button',{name:'Save & connect'}).click()
}

test('dropping a view requires its exact name',async({app})=>{
 await connect(app)
 const main=app.getByRole('main')
 await main.getByRole('button',{name:/^summary/}).click()
 await main.getByRole('button',{name:'Drop view'}).click()
 const dialog=app.getByRole('dialog')
 const drop=dialog.getByRole('button',{name:'Drop view'})
 await dialog.getByPlaceholder('Type the exact name').fill('Summary')
 await expect(drop).toBeDisabled()
 await dialog.getByPlaceholder('Type the exact name').fill('summary')
 await drop.click()
 await expect(dialog).toBeHidden()
 await expect(main.getByRole('button',{name:/^notes/})).toBeVisible()
 await expect(main.getByRole('button',{name:/^summary/})).toHaveCount(0)
})

test('cancel closing a query preserves unsaved SQL',async({app})=>{
 await connect(app)
 await app.getByRole('button',{name:'New query',exact:true}).click()
 const editor=app.getByRole('main').getByRole('textbox')
 await editor.fill('SELECT 42')
 await app.getByRole('button',{name:/Close Query/}).click()
 await app.getByRole('dialog').getByRole('button',{name:'Cancel'}).click()
 await expect(editor).toHaveText('SELECT 42')
})

test('connect and run SQL through the Rust engine',async({app})=>{
 await connect(app)
 await app.getByRole('button',{name:'New query',exact:true}).click()
 await app.getByRole('main').getByRole('textbox').fill('SELECT body FROM notes')
 await app.getByRole('button',{name:/^Run/}).click()
 await expect(app.getByText('winter',{exact:true})).toBeVisible()
})

test('SQLite connection layout',async({app,browserName})=>{
 test.skip(browserName!=='chromium'||process.platform!=='linux','Linux Chromium baseline')
 await chooseDatabase(app)
 await app.getByRole('button',{name:'SQLite'}).click()
 await expect(app.getByRole('dialog')).toHaveScreenshot('sqlite.png')
})

test('current statement, tab pinning and reopening',async({app})=>{
 await connect(app)
 await app.locator('#newQuery').click()
 const editor=app.locator('.cm-content').first()
 await editor.fill("SELECT 'first;one'; SELECT 'second'")
 await editor.press('End')
 await editor.press('Control+Shift+Enter')
 await expect(app.locator('#output')).toContainText('second')
 await expect(app.getByText('Result 2')).toHaveCount(0)
 await app.getByTitle('Pin tab',{exact:true}).click()
 await app.getByRole('button',{name:/Close Query/}).click()
 await app.locator('#dont-save').click()
 await app.keyboard.press('Control+Shift+t')
 await expect(app.getByTitle('Unpin tab')).toBeVisible()
})
test('paste and undo are staged and never change the original table',async({app})=>{
 await connect(app)
 await app.locator('.objects-row').filter({hasText:'notes'}).dblclick()
 const cell=app.locator('#output tbody td').nth(1)
 await cell.click()
 await cell.evaluate(el=>{
 const data=new DataTransfer()
 data.setData('text/plain','spring')
 const event=new Event('paste',{bubbles:true,cancelable:true})
 Object.defineProperty(event,'clipboardData',{value:data})
 el.dispatchEvent(event)
 })
 await expect(cell).toHaveText('spring')
 await app.getByRole('button',{name:'Undo',exact:true}).click()
 await expect(cell).toHaveText('winter')
 await app.getByRole('button',{name:'Redo',exact:true}).click()
 await expect(cell).toHaveText('spring')
 await app.locator('#newQuery').click()
 await app.locator('.cm-content').first().fill('select * from notes')
 await app.locator('#run').click()
 await expect(app.locator('#output')).toContainText('winter')
})
test('upgrade announcement opens once and can be reopened from Preferences',async({app})=>{
 await app.evaluate(()=>{localStorage.setItem('skipped','1');localStorage.setItem('updates.seen','0.5.2')})
 await app.reload()
 await app.getByText('Got it',{exact:true}).click()
 await app.reload()
 await expect(app.locator('#appearance')).toBeVisible()
 await expect(app.getByRole('dialog')).toHaveCount(0)
 await app.locator('#appearance').click()
 await app.getByText('Updates',{exact:false}).first().click()
 await app.getByText('What’s New',{exact:true}).click()
 await expect(app.getByText('Got it',{exact:true})).toBeVisible()
})

test('follow a foreign key into a filtered tab and back',async({app})=>{
 await connect(app)
 await app.locator('.objects-row').filter({hasText:'articles'}).dblclick()
 await app.getByTitle('Preview authors').click()
 await expect(app.getByRole('dialog')).toContainText('Alice')
 await app.getByText('Open in new tab').click()
 await expect(app.locator('#output')).toContainText('Alice')
 await app.getByTitle('Preview articles').click()
 await expect(app.getByRole('dialog')).toContainText('Title')
 await app.keyboard.press('Escape')
 await app.getByRole('tab',{name:'articles'}).click()
 await expect(app.locator('#output')).toContainText('Title')
})

test('environment and read-only controls follow the selected profile',async({app})=>{
 await connect(app)
 await app.locator('.objects-row').filter({hasText:'notes'}).dblclick()
 await expect(app.locator('#addRow')).toBeVisible()
 await app.locator('#appearance').click()
 await expect(app.locator('.preferences nav button > span > svg')).toHaveCount(5)
 await app.getByText('Connection safety',{exact:true}).first().click()
 await app.getByLabel(/Environment for/).selectOption('Production')
 await app.getByLabel('Read-only',{exact:true}).check()
 await app.getByRole('button',{name:'Done'}).click()
 await expect(app.locator('.query-tab.active')).toContainText('Production')
 await expect(app.locator('#addRow')).toHaveCount(0)
})

test('restores bookmarked tables only after a manual reconnect',async({app})=>{
 await connect(app)
 await expect(app.locator('.objects-row').first()).toBeVisible()
 await app.evaluate(()=>{
 const profile=JSON.parse(sessionStorage.getItem('testProfile')!)
 localStorage.setItem('restore','1')
 localStorage.setItem('session',JSON.stringify([{profile:profile.id,database:'main',item:{name:'notes',schema:'main',kind:'BASE TABLE'},size:50,offset:0,pinned:true,active:true,cursor:0}]))
 })
 await app.reload()
 await expect(app.locator('#newQuery')).toBeDisabled()
 await app.locator('.tree-profile .tree-row').first().click()
 await expect(app.locator('#output')).toContainText('winter')
 await expect(app.getByTitle('Unpin tab')).toBeVisible()
})

test('a WHERE inside a string still asks before changing every row',async({app})=>{
 await connect(app)
 await app.locator('#newQuery').click()
 const editor=app.locator('.cm-content').first()
 await editor.fill("UPDATE notes SET body='where'")
 const asked=app.waitForEvent('dialog')
 const run=app.locator('#run').click()
 const dialog=await asked
 expect(dialog.message()).toContain('without WHERE')
 await dialog.dismiss()
 await run
 await editor.fill('SELECT body FROM notes')
 await app.locator('#run').click()
 await expect(app.locator('#output')).toContainText('winter')
})
test('turning session restore off also forgets tabs waiting for a connection',async({app})=>{
 await connect(app)
 await expect(app.locator('.objects-row').first()).toBeVisible()
 await app.evaluate(()=>{
 const profile=JSON.parse(sessionStorage.getItem('testProfile')!)
 localStorage.setItem('restore','1')
 localStorage.setItem('session',JSON.stringify([{profile:profile.id,database:'main',item:{name:'notes',schema:'main',kind:'BASE TABLE'},size:50,offset:0,pinned:true,active:true,cursor:0}]))
 })
 await app.reload()
 await app.locator('#appearance').click()
 await app.getByLabel(/Restore tables and saved queries/).uncheck()
 await app.getByRole('button',{name:'Done'}).click()
 await app.locator('.tree-profile .tree-row').first().click()
 await expect(app.locator('.objects-row').first()).toBeVisible()
 await expect(app.locator('.query-tab')).toHaveCount(1)
})
test('copied NULL is still NULL after pasting into the grid',async({app})=>{
 await connect(app)
 await app.locator('#newQuery').click()
 await app.locator('.cm-content').first().fill("INSERT INTO authors VALUES(2,NULL)")
 await app.locator('#run').click()
 await expect(app.locator('#output')).not.toContainText('Working')
 await app.getByRole('tab',{name:'Objects'}).click()
 await app.locator('.objects-row').filter({hasText:'authors'}).dblclick()
 const names=app.locator('#output tbody tr td:nth-child(3)')
 await expect(names).toHaveText(['Alice','NULL'])
 const fire=(type:'copy'|'paste',row:number,text='')=>names.nth(row).evaluate((el,[type,text])=>{
 const data=new DataTransfer()
 if(text)data.setData('text/plain',text)
 const event=new Event(type,{bubbles:true,cancelable:true})
 Object.defineProperty(event,'clipboardData',{value:data})
 el.dispatchEvent(event)
 return data.getData('text/plain')
 },[type,text] as const)
 await names.nth(1).click()
 const text=await fire('copy',1)
 await names.nth(0).click()
 await fire('paste',0,text)
 await expect(names).toHaveText(['NULL','NULL'])
 await expect(names.nth(0)).toHaveClass(/changed/)
})

test('an agent only hears that something opened when it did',async({app})=>{
 await connect(app)
 await expect(app.locator('.objects-row').first()).toBeVisible()
 const ask=(event:Record<string,unknown>)=>app.evaluate(event=>{
 const profile=JSON.parse(sessionStorage.getItem('testProfile')!)
 const {listeners}=window as unknown as {listeners:Record<string,(e:unknown)=>void>}
 listeners['agent-workspace']({payload:{profile:profile.id,alias:'Demo',database:'main',...event}})
 },event)
 const opened=()=>app.evaluate(()=>(window as unknown as {opened:unknown[]}).opened)
 await ask({run:'1',tool:'open_table',table:'notes'})
 await expect.poll(opened).toEqual([{run:'1',ok:true}])
 await expect(app.locator('#output')).toContainText('winter')
 await ask({run:'2',tool:'open_table',table:'gone'})
 await expect.poll(opened).toContainEqual({run:'2',ok:false})
 await ask({run:'3',tool:'open_query',query:'SELECT 42',database:'elsewhere'})
 await expect.poll(opened).toContainEqual({run:'3',ok:false})
 await app.locator('#appearance').click()
 await ask({run:'4',tool:'open_diagram'})
 await expect.poll(opened).toContainEqual({run:'4',ok:false})
 await expect(app.locator('.query-tab')).toHaveCount(2)
})

test('reopening an old tab of a saved query cannot overwrite the newer one',async({app})=>{
 await connect(app)
 const editor=app.locator('.cm-content').first(),stored=()=>app.evaluate(()=>(window as unknown as {queries:Map<string,string>}).queries.get('report'))
 await app.locator('#newQuery').click()
 await editor.fill('SELECT 1')
 await app.keyboard.press('Control+s')
 await app.locator('#save-query input[name=name]').fill('report')
 await app.locator('#save-named').click()
 await expect.poll(stored).toBe('SELECT 1')
 await app.getByRole('button',{name:'Close report'}).click()
 await app.getByText('Queries',{exact:true}).first().click()
 await app.locator('.tree-row').filter({hasText:'report'}).click()
 await expect(editor).toHaveText('SELECT 1')
 await editor.fill('SELECT 2')
 await app.keyboard.press('Control+s')
 await expect.poll(stored).toBe('SELECT 2')
 await app.keyboard.press('Control+Shift+t')
 await expect(app.locator('.query-tab').filter({hasText:'report'})).toHaveCount(2)
 await expect(editor).toHaveText('SELECT 1')
 await editor.fill('SELECT 3')
 await app.keyboard.press('Control+s')
 await expect(app.locator('#save-query')).toBeVisible()
 expect(await stored()).toBe('SELECT 2')
})
test('a tab chosen during restore keeps its own state',async({app})=>{
 await connect(app)
 await expect(app.locator('.objects-row').first()).toBeVisible()
 await app.evaluate(()=>{
 const profile=JSON.parse(sessionStorage.getItem('testProfile')!)
 const mark=(name:string,active:boolean)=>({profile:profile.id,database:'main',item:{name,schema:'main',kind:'BASE TABLE'},size:50,offset:0,pinned:active,active,cursor:0})
 localStorage.setItem('restore','1')
 localStorage.setItem('session',JSON.stringify([mark('authors',false),mark('notes',true)]))
 })
 await app.reload()
 await app.evaluate(()=>{
 const target=window as unknown as {requestEngine:(req:{action:string,object?:string})=>Promise<unknown>;go:()=>void},send=target.requestEngine
 const gate=new Promise<void>(open=>target.go=open)
 target.requestEngine=async req=>{if(req.action==='preview'&&req.object==='notes')await gate;return send(req)}
 })
 await app.locator('.tree-profile .tree-row').first().click()
 const authors=app.locator('.query-tab').filter({hasText:'authors'}),notes=app.locator('.query-tab').filter({hasText:'notes'})
 await expect(notes).toHaveClass(/active/)
 await authors.getByRole('tab').click()
 await app.evaluate(()=>(window as unknown as {go:()=>void}).go())
 await expect(notes.getByTitle('Unpin tab')).toBeVisible()
 await expect(authors.getByTitle('Pin tab',{exact:true})).toBeVisible()
 await expect(authors).toHaveClass(/active/)
})
test('duplicating a row refuses to turn a BLOB into text',async({app})=>{
 await connect(app)
 await app.locator('#newQuery').click()
 await app.locator('.cm-content').first().fill("CREATE TABLE files(id INTEGER PRIMARY KEY,data BLOB); INSERT INTO files VALUES(1,X'AABB')")
 await app.locator('#run').click()
 await expect(app.locator('#output')).toContainText('1')
 await app.getByRole('button',{name:/^Refresh/}).first().click()
 await app.getByRole('tab',{name:'Objects'}).click()
 await app.locator('.objects-row').filter({hasText:'files'}).dblclick()
 const cell=app.locator('#output tbody td').nth(2)
 await expect(cell).toHaveText("X'AABB'")
 await cell.click({button:'right'})
 await app.getByRole('button',{name:'Duplicate row'}).click()
 await expect(app.locator('#toast')).toContainText('Binary values')
 await expect(app.locator('#output tbody tr')).toHaveCount(1)
})
test('the statement shortcut runs a whole trigger, not a part of it',async({app})=>{
 await connect(app)
 await app.locator('#newQuery').click()
 const editor=app.locator('.cm-content').first()
 await editor.fill("CREATE TRIGGER shout AFTER INSERT ON authors BEGIN UPDATE notes SET body='changed' WHERE 1; END;")
 await editor.press('End')
 for(let i=0;i<12;i++)await editor.press('ArrowLeft')
 await editor.press('Control+Shift+Enter')
 await expect(app.locator('#run')).toBeVisible()
 await editor.fill("SELECT body,(SELECT name FROM sqlite_schema WHERE type='trigger') FROM notes")
 await app.locator('#run').click()
 await expect(app.locator('#output')).toContainText('shout')
 await expect(app.locator('#output')).toContainText('winter')
})

test('stopping a background query leaves the current query running',async({app})=>{
 await connect(app)
 await app.evaluate(()=>{
  const bridge=window as unknown as {requestEngine:(req:{action:string,run:string})=>Promise<unknown>}
  const original=bridge.requestEngine
  const pending=new Map<string,()=>void>()
  bridge.requestEngine=async req=>{
   if(req.action==='run')return new Promise(resolve=>pending.set(req.run,()=>resolve({error:'Query stopped.'})))
   if(req.action==='cancel'){
    pending.get(req.run)?.()
    return {data:pending.delete(req.run)}
   }
   return original(req)
  }
 })
 for(const n of [1,2]){
  await app.locator(n===1?'#newQuery':'#new-query').click()
  await app.locator('.cm-content').first().fill('SELECT '+n)
  await app.locator('#run').click()
 }
 const stops=app.locator('#tabs button[title^="Stop "]')
 await expect(stops).toHaveCount(2)
 await stops.first().click()
 await expect(stops).toHaveCount(1)
 await expect(app.locator('.query-tab.active button[title^="Stop "]')).toBeEnabled()
 await stops.click()
 await expect(app.locator('#output')).toContainText('Query stopped')
 await expect(stops).toHaveCount(0)
})
