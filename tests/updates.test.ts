import {describe,expect,test} from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createRequire} from 'node:module'
import {formatBytes,shouldNotifyUpdate,updatePercent} from '../shared/updates'

const require=createRequire(import.meta.url)
const {buildLatestJson}=require('../scripts/generate-latest-json.cjs') as {
 buildLatestJson:(input:{filesDir:string;repo:string;tag:string;version:string;notes?:string;pubDate?:string})=>{
  version:string
  notes:string
  pub_date:string
  platforms:Record<string,{signature:string;url:string}>
 }
}

describe('updater helpers',()=>{
 test('shouldNotifyUpdate respects skipped version unless manual',()=>{
  const info={version:'0.2.0',currentVersion:'0.1.0'}
  expect(shouldNotifyUpdate(null,'')).toBe(false)
  expect(shouldNotifyUpdate(info,'')).toBe(true)
  expect(shouldNotifyUpdate(info,'0.2.0',false)).toBe(false)
  expect(shouldNotifyUpdate(info,'0.2.0',true)).toBe(true)
  expect(shouldNotifyUpdate(info,'0.1.9',false)).toBe(true)
 })

 test('updatePercent computes clamped percentage safely',()=>{
  expect(updatePercent(null)).toBeNull()
  expect(updatePercent({downloaded:100,total:null,stage:'downloading'})).toBeNull()
  expect(updatePercent({downloaded:100,total:0,stage:'downloading'})).toBeNull()
  expect(updatePercent({downloaded:50,total:200,stage:'downloading'})).toBe(25)
  expect(updatePercent({downloaded:250,total:200,stage:'downloading'})).toBe(100)
 })

 test('formatBytes formats human-readable sizes',()=>{
  expect(formatBytes(512)).toBe('512 B')
  expect(formatBytes(2048)).toBe('2.0 KB')
  expect(formatBytes(5*1024*1024)).toBe('5.0 MB')
 })
})

describe('generate-latest-json',()=>{
 test('maps each signed package format to its own installer target',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'brrr-update-test-'))
  try{
   const targets={
    'linux-x86_64':'linux-x64-Brrr_0.3.1_amd64.AppImage',
    'linux-x86_64-deb':'linux-x64-Brrr_0.3.1_amd64.deb',
    'linux-x86_64-rpm':'linux-x64-Brrr-0.3.1-1.x86_64.rpm',
    'windows-x86_64':'windows-x64-Brrr_0.3.1_x64-setup.exe',
    'windows-x86_64-msi':'windows-x64-Brrr_0.3.1_x64_en-US.msi',
   }
   for(const name of Object.values(targets)){
    fs.writeFileSync(path.join(dir,name),'bin')
    fs.writeFileSync(path.join(dir,`${name}.sig`),`sig-${name}\n`)
   }

   const {platforms}=buildLatestJson({filesDir:dir,repo:'revanp/brrr',tag:'v0.3.1',version:'0.3.1'})

   expect(platforms).toEqual(Object.fromEntries(Object.entries(targets).map(([key,name])=>[key,{
    signature:`sig-${name}`,
    url:`https://github.com/revanp/brrr/releases/download/v0.3.1/${name}`,
   }])))
  }finally{
   fs.rmSync(dir,{recursive:true,force:true})
  }
 })

 test('maps prefixed signed artifacts into Tauri v2 updater manifest',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'brrr-update-test-'))
  try{
   const files:[string,string][]=[
    ['linux-x64-Brrr_0.2.0_amd64.AppImage','bin'],
    ['linux-x64-Brrr_0.2.0_amd64.AppImage.sig','sig-linux\n'],
    ['windows-x64-Brrr_0.2.0_x64-setup.exe','bin'],
    ['windows-x64-Brrr_0.2.0_x64-setup.exe.sig','sig-win\n'],
    ['macos-arm64-Brrr.app.tar.gz','bin'],
    ['macos-arm64-Brrr.app.tar.gz.sig','sig-arm\n'],
    ['macos-x64-Brrr.app.tar.gz','bin'],
    ['macos-x64-Brrr.app.tar.gz.sig','sig-x64\n'],
    ['linux-x64-Brrr_0.2.0_amd64.deb','deb-without-sig'],
   ]
   for(const [name,content] of files)fs.writeFileSync(path.join(dir,name),content)

   const manifest=buildLatestJson({
    filesDir:dir,
    repo:'revanp/brrr',
    tag:'v0.2.0',
    version:'0.2.0',
    pubDate:'2026-12-20T00:00:00Z',
   })

   expect(manifest.version).toBe('0.2.0')
   expect(manifest.pub_date).toBe('2026-12-20T00:00:00Z')
   expect(Object.keys(manifest.platforms).toSorted()).toEqual([
    'darwin-aarch64',
    'darwin-x86_64',
    'linux-x86_64',
    'windows-x86_64',
   ])
   expect(manifest.platforms['linux-x86_64']).toEqual({
    signature:'sig-linux',
    url:'https://github.com/revanp/brrr/releases/download/v0.2.0/linux-x64-Brrr_0.2.0_amd64.AppImage',
   })
   expect(manifest.platforms['windows-x86_64'].signature).toBe('sig-win')
   expect(manifest.platforms['darwin-aarch64'].signature).toBe('sig-arm')
   expect(manifest.platforms['darwin-x86_64'].signature).toBe('sig-x64')
  }finally{
   fs.rmSync(dir,{recursive:true,force:true})
  }
 })
})
