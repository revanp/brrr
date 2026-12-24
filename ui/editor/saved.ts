/** A MongoDB filter only means something with its collection, so it’s saved as the command that runs it. */
export interface Find {collection:string;filter:string;sort:string;limit:number}
export function packFind({collection,filter,sort,limit}:Find){
 return '{\n  "find": '+JSON.stringify(collection)+',\n  "filter": '+(filter.trim()||'{}').replaceAll('\n','\n  ')+',\n  "sort": '+(sort.trim()||'{}')+',\n  "limit": '+limit+'\n}'
}
/** Undoes `packFind`. Anything else is a command to run as it is. Parsing would round large numbers. */
export function unpackFind(text:string):Find|undefined{
 const [,name,filter,sort,limit]=/^\{\n {2}"find": (".*"),\n {2}"filter": ([\s\S]*),\n {2}"sort": (.*),\n {2}"limit": (\d+)\n\}\s*$/.exec(text)??[]
 if(!name)return
 try{return {collection:JSON.parse(name),filter:filter.replaceAll('\n  ','\n'),sort:sort==='{}'?'':sort,limit:Number(limit)}}catch{return}
}
