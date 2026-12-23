import {expect,test} from 'bun:test'
import {engineOf,explain,suggestName} from '../ui/connections/explain'

// Messages captured from PostgreSQL 17, MySQL 8 and MongoDB 7.
test('explains driver errors in plain words',()=>{
 for(const m of ['password authentication failed for user "postgres"',"Server error: `ERROR 1045 (28000): Access denied for user 'root'@'172.17.0.1' (using password: YES)'",'Kind: SCRAM failure: Authentication failed., labels: {}'])expect(explain(m)).toContain('username or password')
 for(const m of ['database "zzz" does not exist',"Server error: `ERROR 1049 (42000): Unknown database 'zzz''"])expect(explain(m)).toContain('no database')
 for(const m of ['error connecting to server: Connection refused (os error 111)','Kind: Server selection timeout: No available servers. Error: Kind: I/O error: Connection refused (os error 111)'])expect(explain(m)).toContain('Nothing answered')
 expect(explain('Kind: Server selection timeout: failed to lookup address information')).toContain('find that host')
 expect(explain('Kind: Server selection timeout: No available servers.')).toContain('too long')
 expect(explain('Kind: Server selection timeout: tls handshake eof')).toContain('secure connection')
 expect(explain('URL parse error: relative URL without a base')).toContain('connection string')
 expect(explain('SSH: authentication failed')).toContain('SSH tunnel')
 expect(explain('something new')).toBe('We couldn’t connect.')
})
test('suggests names without leaking credentials',()=>{
 expect(suggestName('MySQL','localhost','')).toBe('MySQL on localhost')
 expect(suggestName('PostgreSQL','','','postgresql://me:s3cret@db.example.com:5432/shop')).toBe('shop on db.example.com')
 expect(suggestName('MongoDB','','','mongodb://me:s3cret@a:1,b:2/x')).toBe('MongoDB')
})
test('detects the engine from a connection string',()=>{
 expect(engineOf('postgres://h/db')).toBe('postgres')
 expect(engineOf(' mysql://h/db')).toBe('mysql')
 expect(engineOf('mongodb+srv://h/db')).toBe('mongo')
 expect(engineOf('localhost')).toBeUndefined()
})
