import {expect,test} from 'bun:test'

// Every bundled font covers these. Anything else falls back to a system font, so draw it with ui/Icon.tsx instead.
const unsupported=/[^\x00-\x7f·–—’“”•…]/gu

test('UI text only uses characters the bundled fonts have',async()=>{
 const found:Record<string,string[]>={}
 for await(const path of new Bun.Glob('ui/**/*.{ts,tsx,css,html}').scan()){
  if(path==='ui/bundle.css')continue
  const symbols=(await Bun.file(path).text()).match(unsupported)
  if(symbols)found[path]=symbols
 }
 expect(found).toEqual({})
})
