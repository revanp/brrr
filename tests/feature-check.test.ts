import {expect,test} from 'bun:test'
import {evidence} from '../scripts/feature-tests'

test('only changed tests count in a mixed Bun suite',()=>{
 const source="test('unit',()=>{\n expect(value).toBe(2)\n})\ntest.skipIf(!postgres)('db',async()=>{\n await run()\n})"
 expect([...evidence('tests/views.test.ts',source,'@@ -2 +2 @@')]).toEqual(['unit'])
 expect([...evidence('tests/views.test.ts',source,'@@ -5 +5 @@')]).toEqual(['integration'])
 expect(evidence('tests/views.test.ts',source,'@@ -1 +0,0 @@').size).toBe(0)
})

test('Rust production changes alone do not count as tests',()=>{
 const source='fn work() {}\n#[tokio::test]\nasync fn works() {\n assert!(ok);\n}'
 expect(evidence('src-tauri/engine/src/server.rs',source,'@@ -1 +1 @@').size).toBe(0)
 expect([...evidence('src-tauri/engine/src/server.rs',source,'@@ -4 +4 @@')]).toEqual(['unit'])
 expect([...evidence('src-tauri/engine/tests/databases.rs',source,'@@ -4 +4 @@')]).toEqual(['integration'])
})
