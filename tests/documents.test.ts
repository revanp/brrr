import {expect,test} from 'bun:test'
import {indent} from '../ui/editor/json'
import {writeProblem} from '../ui/results/data'

test('indenting JSON looks like JSON.stringify but keeps numbers as written',()=>{
 const value={a:[1,{b:'x, {y}: "z" \\\\'}],empty:{},none:[],t:true,n:null}
 expect(indent(JSON.stringify(value))).toBe(JSON.stringify(value,null,2))
 expect(indent('{"a":5.0,"b":9007199254740993}')).toBe('{\n  "a": 5.0,\n  "b": 9007199254740993\n}')
 expect(()=>indent('{"a":}')).toThrow()
})
test('MongoDB writes that did nothing are explained',()=>{
 const edit='{"update":"x","updates":[{"q":{"$expr":{"$eq":["$$ROOT",{}]}}}]}'
 expect(writeProblem(edit,'{"n":1,"nModified":1,"ok":1.0}')).toBeUndefined()
 expect(writeProblem(edit,'{"n":0,"nModified":0,"ok":1.0}')).toContain('nothing was saved')
 expect(writeProblem('{"delete":"x"}','{"n":0,"ok":1.0}')).toBeUndefined()
 expect(writeProblem('{"insert":"x"}','{"n":0,"writeErrors":[{"errmsg":"duplicate key"}],"ok":1.0}')).toBe('duplicate key')
})
