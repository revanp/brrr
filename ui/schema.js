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
export const charsets = ['utf8mb4', 'ascii', 'latin1'];

export function schemaStatement(driver, db, change) {
  const mysql = driver === 'mysql';
  const quote = mysql ? '`' : '"';
  function id(value) {
    if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f]/.test(value))
      throw Error('Enter a valid name.');
    if (mysql ? Array.from(value).length > 64 : new TextEncoder().encode(value).length > 63)
      throw Error('Identifier is too long.');
    return quote + value.replaceAll(quote, quote + quote) + quote;
  }
  const { kind, name, original, columns, schema } = change;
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
  function definition(c) {
    if (!types[driver].includes(c.type)) throw Error('Choose a column type.');
    return id(c.name) + ' ' + c.type + (c.required || c.key ? ' NOT NULL' : '');
  }
  switch (kind) {
    case 'create': {
      if (!columns.length) throw Error('Add a column.');
      const fields = columns.map(definition);
      const keys = columns.filter((c) => c.key).map((c) => id(c.name));
      if (keys.length) fields.push('PRIMARY KEY (' + keys.join(', ') + ')');
      return 'CREATE TABLE ' + table + ' (\n  ' + fields.join(',\n  ') + '\n);';
    }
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
      if (!columns?.length) throw Error('Select at least one column.');
      return (
        'CREATE ' +
        (change.unique ? 'UNIQUE ' : '') +
        'INDEX ' +
        id(name) +
        ' ON ' +
        table +
        ' (' +
        columns.map(id).join(', ') +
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
      return 'ALTER TABLE ' + table + ' ADD COLUMN ' + definition(columns[0]) + ';';
    case 'column':
      return 'ALTER TABLE ' + table + ' RENAME COLUMN ' + id(change.column) + ' TO ' + id(name) + ';';
    default:
      throw Error('Unknown table operation.');
  }
}
