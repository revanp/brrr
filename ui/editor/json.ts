/** Indents JSON without touching its values. Parsing would turn 5.0 into 5, and round large numbers. */
export function indent(text:string){
 JSON.parse(text)
 let depth=0,out=''
 const line=()=>'\n'+'  '.repeat(depth)
 const tokens=text.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g)??[]
 tokens.forEach((token,i)=>{
 if(token==='}'||token===']'){depth--;out+=(/[{[]/.test(tokens[i-1])&&tokens[i-1].length===1?'':line())+token}
 else if(token==='{'||token==='['){depth++;out+=token+(tokens[i+1]==='}'||tokens[i+1]===']'?'':line())}
 else out+=token===','?token+line():token===':'?': ':token
 })
 return out
}
