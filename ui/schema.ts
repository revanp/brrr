import type { Driver } from '../shared/api';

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
  sqlite: [],
  csv: [],
} as Record<Driver, string[]>;

export interface DatabaseOptions {owner?:string;encoding?:string;collation?:string;ctype?:string}
export type Change={schema?:string;original?:string;name:string}&(
 {kind:'duplicate';data:boolean}|
 {kind:'createDatabase';collection?:string;options?:DatabaseOptions}|
 {kind:'createSchema';owner?:string}|
 {kind:'drop';view?:'view'|'materialized view'}|
 {kind:'rename';view?:'view'|'materialized view'}|
 {kind:'truncate';restart?:boolean}|
 {kind:'create'|'dropDatabase'|'dropSchema'|'database'|'renameSchema'|'renameDatabase'})
export function identifier(driver:'postgres'|'mysql',value:unknown) {
  const mysql = driver === 'mysql';
  const quote = mysql ? '`' : '"';
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f]/.test(value))
    throw Error('Enter a valid name.');
  if (mysql ? Array.from(value).length > 64 : new TextEncoder().encode(value).length > 63)
    throw Error('Identifier is too long.');
  return quote + value.replaceAll(quote, quote + quote) + quote;
}
export function schemaStatement(driver:'postgres'|'mysql'|'sqlite', db:string, change:Change) {
  const mysql = driver === 'mysql';
  // SQLite quotes names the way PostgreSQL does.
  const id = (value: unknown) => identifier(mysql ? 'mysql' : 'postgres', value);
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
  if (kind === 'dropSchema') return 'DROP SCHEMA ' + id(name) + ';';
  if (kind === 'renameSchema') return 'ALTER SCHEMA ' + id(schema) + ' RENAME TO ' + id(name) + ';';
  if (kind === 'renameDatabase') return 'ALTER DATABASE ' + id(db) + ' RENAME TO ' + id(name) + ';';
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
  switch (kind) {
    case 'drop':
      return 'DROP ' + (change.view ?? 'table').toUpperCase() + ' ' + table + ';';
    case 'rename':
      if (!change.view) throw Error('Unknown table operation.');
      return mysql
        ? 'RENAME TABLE ' + table + ' TO ' + id(db) + '.' + id(name) + ';'
        : 'ALTER ' + change.view.toUpperCase() + ' ' + table + ' RENAME TO ' + id(name) + ';';
    case 'truncate':
      return 'TRUNCATE TABLE ' + table + (change.restart ? ' RESTART IDENTITY' : '') + ';';
    case 'duplicate': {
      const destination = id(mysql ? db : schema) + '.' + id(name);
      if (name === original) throw Error('Choose a new table name.');
      if (change.data) return 'CREATE TABLE ' + destination + ' AS SELECT * FROM ' + table + ';';
      return (
        'CREATE TABLE ' + destination + (mysql ? ' LIKE ' + table : ' (LIKE ' + table + ' INCLUDING ALL)') + ';'
      );
    }
    default:
      throw Error('Unknown table operation.');
  }
}
/** Turns what MySQL's SHOW CREATE VIEW returns into a statement that saves over the view. */
export function replaceView(sql: string) {
  return sql
    .replace(/^CREATE /, 'CREATE OR REPLACE ')
    .replace(/^(.*? VIEW (?:`(?:[^`]|``)+`\.)?`(?:[^`]|``)+`(?: \((?:`(?:[^`]|``)+`,?)+\))?) AS /, '$1 AS\n');
}
