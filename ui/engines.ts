import type {Driver} from '../shared/api'

export const engines = {
  postgres: { name: 'PostgreSQL', short: 'PG', sample: 'postgresql://user:password@localhost:5432/mydb' },
  mysql: { name: 'MySQL', short: 'MY', sample: 'mysql://user:password@localhost:3306/mydb' },
  mongo: { name: 'MongoDB', short: 'MDB', sample: 'mongodb://localhost:27017' },
  sqlite: { name: 'SQLite', short: 'SL', sample: '' },
  csv: { name: 'CSV', short: 'CSV', sample: '' },
};
/** Engines that open files instead of reaching a server. Brrr can’t design tables for them. */
export function isLocal(driver:Driver):driver is 'sqlite'|'csv'{return driver==='sqlite'||driver==='csv'}
