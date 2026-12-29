import {execFileSync} from 'node:child_process'

type Kind='unit'|'integration'

export function evidence(path:string,source:string,patch:string){
 const found=new Set<Kind>()
 const rust=path.endsWith('.rs')
 const integration=path.startsWith('e2e/')||path.includes('/tests/')||path.endsWith('.integration.test.ts')
 const added=new Set<number>()
 for(const match of patch.matchAll(/^@@ -[\d,]+ \+(\d+)(?:,(\d+))? @@/gm)){
  const start=Number(match[1])
  for(let i=0;i<Number(match[2]??1);i++)added.add(start+i)
 }
 let kind:Kind|undefined
 let indent=0
 for(const [index,line] of source.split('\n').entries()){
  const code=line.trim()
  if(!code||code.startsWith('//'))continue
  const depth=line.length-line.trimStart().length
  if(rust){
   if(/^#\[(?:tokio::)?test(?:\(.*\))?\]/.test(code)){
    indent=depth
    kind=integration?'integration':'unit'
   }
  }else if(/^test[.(]/.test(code)){
   indent=depth
   if(/^test(?:\.skipIf\(.*\))?\s*\(/.test(code)){
    kind=integration||/^test\.skipIf\([^)]*\b(postgres|mysql|mariadb)\b/.test(code)?'integration':'unit'
   }else kind=undefined
  }
  if(kind&&added.has(index+1)&&/[\w]/.test(code))found.add(kind)
  if(depth<=indent&&(rust?code.endsWith('}'): /}\s*\)\s*;?$/.test(code)))kind=undefined
 }
 return found
}

const git=(...args:string[])=>execFileSync('git',args,{encoding:'utf8',maxBuffer:16*1024*1024})

export function checkFeature(title:string,base:string,head:string){
 if(!/^feat(?:\([^)]+\))?!?:/.test(title))return
 const range=base+'...'+head
 const files=git('diff','--name-only','--diff-filter=AMR','-z',range).split('\0')
 const missing=new Set<Kind>(['unit','integration'])
 for(const file of files){
  if(!/^(tests\/.*\.test\.ts|e2e\/.*\.spec\.ts|src-tauri\/(engine\/)?(src|tests)\/.*\.rs)$/.test(file))continue
  const patch=git('diff','--no-color','-U0',range,'--',file)
  for(const kind of evidence(file,git('show',head+':'+file),patch))missing.delete(kind)
 }
 if(missing.size)throw new Error('Feature PR missing new or extended '+[...missing].join(' and ')+' tests. See docs/testing.md.')
}

if(import.meta.main){
 const [title,base,head]=process.argv.slice(2)
 checkFeature(title,base,head)
}
