import {expect,test} from 'bun:test'
import {packFind,unpackFind} from '../ui/editor/saved'

test('a saved filter is a valid command and comes back as it was typed',()=>{
 for(const find of [
 {collection:'or"ders',filter:'{\n  "id": 9007199254740993,\n  "at": {\n    "sort": 1\n  }\n}',sort:'{"_id":-1}',limit:20},
 {collection:'x',filter:'{}',sort:'',limit:50},
 // Unfinished text is still worth keeping.
 {collection:'x',filter:'{"a":',sort:'{',limit:50},
 ])expect(unpackFind(packFind(find))).toEqual(find)
 expect(JSON.parse(packFind({collection:'x',filter:'{"a":1}',sort:'',limit:5}))).toEqual({find:'x',filter:{a:1},sort:{},limit:5})
 expect(unpackFind('{"ping":1}')).toBeUndefined()
 expect(unpackFind('{\n  "find": "x",\n  "filter": {}\n}')).toBeUndefined()
})
