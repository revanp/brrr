// Matched against driver messages, which differ per engine. Unknown messages get no guess.
const causes:[RegExp,string][]=[
 [/authentication failed|access denied|password missing/i,'The username or password wasn’t accepted. Check both and try again.'],
 [/unknown database|database ".*" does not exist/i,'We reached the server, but it has no database with that name.'],
 [/failed to lookup address/i,'We couldn’t find that host. Check it for typos.'],
 [/connection refused/i,'Nothing answered at that host and port. Is the database running?'],
 [/does not support tls|tls handshake|certificate/i,'The secure connection failed. Check the certificate settings, or whether the server supports TLS.'],
 [/invalid connection string|url parse error|contains no scheme/i,'That connection string doesn’t look right. Compare it with the example.'],
 [/timed out|server selection timeout/i,'The server took too long to answer. Check the host, port and any firewall.'],
]
export function explain(message:string){
 if(message.startsWith('SSH: '))return 'The SSH tunnel couldn’t be opened. Check the SSH details and try again.'
 return causes.find(([pattern])=>pattern.test(message))?.[1]??'We couldn’t connect.'
}
export function suggestName(engine:string,host:string,db:string,uri=''){
 if(uri){
 try{const url=new URL(uri);host=url.hostname;db=decodeURIComponent(url.pathname.slice(1))}catch{return engine}
 }
 return (db||engine)+(host?' on '+host:'')
}
export function engineOf(uri:string){
 const scheme=uri.trim().match(/^(postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\//i)?.[1].toLowerCase()
 return !scheme?undefined:scheme.startsWith('postgres')?'postgres':scheme==='mysql'?'mysql':'mongo'
}
