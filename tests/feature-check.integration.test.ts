import {expect,test} from 'bun:test'
import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('CI checks the PR diff against its merge base and requires both kinds of tests',()=>{
 const cwd=mkdtempSync(join(tmpdir(),'brrr-check-'))
 // Git hooks can export the real repository's index to child processes.
 const env={PATH:process.env.PATH,HOME:cwd,GIT_CONFIG_NOSYSTEM:'1'}
 const git=(...args:string[])=>execFileSync('git',args,{cwd,env})
 const run=(title:string)=>Bun.spawnSync([process.execPath,join(import.meta.dir,'../scripts/feature-tests.ts'),title,'target','HEAD'],{cwd,env})
 try{
  git('init','-q')
  git('config','user.name','Fixture')
  git('config','user.email','fixture@example.org')
  git('commit','--allow-empty','-qm','base')
  git('branch','feature')
  git('checkout','-qb','target')
  writeFileSync(join(cwd,'other'),'base only')
  git('add','other')
  git('commit','-qm','base advanced')
  git('checkout','feature','-q')
  mkdirSync(join(cwd,'tests'))
  const add=(file:string)=>{
   writeFileSync(join(cwd,'tests',file),"test('example',()=>expect(true).toBe(true))")
   git('add','tests')
   git('commit','-qm','add test')
  }
  expect(run('docs: example').exitCode).toBe(0)
  expect(run('feat: example').stderr.toString()).toContain('unit and integration')
  add('sample.test.ts')
  expect(run('feat(grid): example').stderr.toString()).toContain('missing new or extended integration')
  add('sample.integration.test.ts')
  expect(run('feat(grid): example').exitCode).toBe(0)
 }finally{rmSync(cwd,{recursive:true,force:true})}
})
