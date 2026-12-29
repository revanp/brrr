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
    Object.assign(window,{__TAURI_INTERNALS__:{
     async invoke(command:string,args:{profile:Record<string,unknown>,req:{action:string}}){
      switch(command){
       case 'profiles_list':case 'queries_list':return []
       case 'profiles_save':profile=args.profile;return {persistent:true}
       case 'app_version':return '0.0.0'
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
