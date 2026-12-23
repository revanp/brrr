import type { Driver } from '../shared/api';

// Keep identifiers separate from the fixed choices used for SQL syntax.
export const types = {
  postgres: [
    'integer',
    'bigint',
    'text',
    'varchar(255)',
    'boolean',
    'numeric',
    'date',
    'timestamp',
    'timestamptz',
    'uuid',
    'jsonb',
  ],
  mysql: [
    'int',
    'bigint',
    'varchar(255)',
    'text',
    'boolean',
    'decimal(18,2)',
    'date',
    'datetime',
    'timestamp',
    'json',
  ],
};
// Suggestions for the table designer, which also accepts any other type.
export const fieldTypes = {
  postgres: ['bigint', 'integer', 'smallint', 'text', 'varchar(255)', 'char(10)', 'boolean', 'numeric(12,2)', 'real', 'double precision', 'date', 'time', 'timestamp', 'timestamptz', 'interval', 'uuid', 'jsonb', 'json', 'bytea', 'inet', 'text[]', 'integer[]', 'tstzrange', 'daterange'],
  mysql: ['bigint', 'int', 'smallint', 'tinyint', 'bigint unsigned', 'varchar(255)', 'char(10)', 'text', 'mediumtext', 'longtext', 'boolean', 'decimal(12,2)', 'float', 'double', 'date', 'datetime', 'timestamp', 'time', 'year', 'json', "enum('a','b')", 'binary(16)', 'blob'],
};
export const charsets = ['utf8mb4', 'ascii', 'latin1'];
// Dropping one of these would break the server itself.
export const systemDatabases = {
  postgres: [],
  mysql: ['information_schema', 'mysql', 'performance_schema', 'sys'],
  mongo: ['admin', 'config', 'local'],
} as Record<Driver, string[]>;

export interface Column {name:string;type:string;required?:boolean;key?:boolean}
export interface DatabaseOptions {owner?:string;encoding?:string;collation?:string;ctype?:string}
export type Change={schema?:string;original?:string;name:string}&(
 {kind:'add';columns:Column[]}|
 {kind:'index';columns:string[];unique:boolean}|
 {kind:'foreign';column:string;reference:string;target:string}|
 {kind:'column'|'dropColumn';column:string}|
 {kind:'duplicate';data:boolean}|
 {kind:'createDatabase';collection?:string;options?:DatabaseOptions}|
 {kind:'createSchema';owner?:string}|
 {kind:'create'|'dropDatabase'|'drop'|'dropIndex'|'dropForeign'|'database'|'rename'})
export function identifier(driver:keyof typeof types,value:unknown) {
  const mysql = driver === 'mysql';
  const quote = mysql ? '`' : '"';
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f]/.test(value))
    throw Error('Enter a valid name.');
  if (mysql ? Array.from(value).length > 64 : new TextEncoder().encode(value).length > 63)
    throw Error('Identifier is too long.');
  return quote + value.replaceAll(quote, quote + quote) + quote;
}
export function schemaStatement(driver:keyof typeof types, db:string, change:Change) {
  const mysql = driver === 'mysql';
  const id = (value: unknown) => identifier(driver, value);
  const { kind, name, original, schema } = change;
  if (kind === 'createDatabase') {
    const { owner, encoding, collation, ctype } = change.options ?? {};
    const text = (value: string) => "'" + value.replaceAll("'", "''") + "'";
    const parts = ['CREATE DATABASE ' + id(name)];
    if (mysql) {
      if ([encoding, collation].some((v) => v && !/^\w+$/.test(v))) throw Error('Choose a valid character set and collation.');
      if (encoding) parts.push('CHARACTER SET ' + encoding);
      if (collation) parts.push('COLLATE ' + collation);
    } else {
      if (owner) parts.push('OWNER ' + id(owner));
      // Only template0 can be copied with a different encoding or locale.
      if (encoding || collation || ctype) parts.push('TEMPLATE template0');
      if (encoding) parts.push('ENCODING ' + text(encoding));
      if (collation) parts.push('LC_COLLATE ' + text(collation));
      if (ctype) parts.push('LC_CTYPE ' + text(ctype));
    }
    return parts.join('\n  ') + ';';
  }
  if (kind === 'createSchema')
    return 'CREATE SCHEMA ' + id(name) + (change.owner ? ' AUTHORIZATION ' + id(change.owner) : '') + ';';
  if (kind === 'dropDatabase') return 'DROP DATABASE ' + id(name) + ';';
  if (kind === 'database') {
    if (mysql) {
      if (!charsets.includes(name)) throw Error('Select a character set.');
      return 'ALTER DATABASE ' + id(db) + ' DEFAULT CHARACTER SET ' + name + ';';
    }
    if (!/^(?:-1|[1-9][0-9]*)$/.test(name) || Number(name) > 2147483647)
      throw Error('Use a positive connection limit or -1 for unlimited.');
    return 'ALTER DATABASE ' + id(db) + ' CONNECTION LIMIT ' + name + ';';
  }
  const table = id(mysql ? db : schema) + '.' + id(original ?? name);
  function definition(c:Column) {
    if (!types[driver].includes(c.type)) throw Error('Choose a column type.');
    return id(c.name) + ' ' + c.type + (c.required || c.key ? ' NOT NULL' : '');
  }
  switch (kind) {
    case 'drop':
      return 'DROP TABLE ' + table + ';';
    case 'dropColumn':
      return 'ALTER TABLE ' + table + ' DROP COLUMN ' + id(change.column) + ';';
    case 'duplicate': {
      const destination = id(mysql ? db : schema) + '.' + id(name);
      if (name === original) throw Error('Choose a new table name.');
      if (change.data) return 'CREATE TABLE ' + destination + ' AS SELECT * FROM ' + table + ';';
      return (
        'CREATE TABLE ' + destination + (mysql ? ' LIKE ' + table : ' (LIKE ' + table + ' INCLUDING ALL)') + ';'
      );
    }
    case 'index':
      if (!change.columns?.length) throw Error('Select at least one column.');
      return (
        'CREATE ' +
        (change.unique ? 'UNIQUE ' : '') +
        'INDEX ' +
        id(name) +
        ' ON ' +
        table +
        ' (' +
        change.columns.map(id).join(', ') +
        ');'
      );
    case 'dropIndex':
      return 'DROP INDEX ' + (mysql ? id(name) + ' ON ' + table : id(schema) + '.' + id(name)) + ';';
    case 'foreign':
      return (
        'ALTER TABLE ' +
        table +
        ' ADD CONSTRAINT ' +
        id(name) +
        ' FOREIGN KEY (' +
        id(change.column) +
        ') REFERENCES ' +
        id(mysql ? db : schema) +
        '.' +
        id(change.reference) +
        ' (' +
        id(change.target) +
        ');'
      );
    case 'dropForeign':
      return 'ALTER TABLE ' + table + (mysql ? ' DROP FOREIGN KEY ' : ' DROP CONSTRAINT ') + id(name) + ';';
    case 'rename':
      return 'ALTER TABLE ' + table + ' RENAME TO ' + id(name) + ';';
    case 'add':
      return 'ALTER TABLE ' + table + ' ADD COLUMN ' + definition(change.columns[0]) + ';';
    case 'column':
      return 'ALTER TABLE ' + table + ' RENAME COLUMN ' + id(change.column) + ' TO ' + id(name) + ';';
    default:
      throw Error('Unknown table operation.');
  }
}
