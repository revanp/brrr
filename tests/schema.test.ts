import { test, expect } from 'bun:test';
import { replaceView, schemaStatement, type Change } from '../ui/schema';

test('databases are created and dropped by quoted name', () => {
  expect(schemaStatement('postgres', '', { kind: 'createDatabase', name: 'my"shop' })).toBe('CREATE DATABASE "my""shop";');
  expect(schemaStatement('mysql', 'a`b', { kind: 'dropDatabase', name: 'a`b' })).toBe('DROP DATABASE `a``b`;');
  expect(() => schemaStatement('mysql', '', { kind: 'createDatabase', name: ' ' })).toThrow();
  expect(schemaStatement('postgres', 'db', { kind: 'createSchema', name: 'a"b', owner: 'me' })).toBe(
    'CREATE SCHEMA "a""b" AUTHORIZATION "me";',
  );
  expect(
    schemaStatement('postgres', '', { kind: 'createDatabase', name: 'shop', options: { owner: 'o"k', collation: "a'b" } }),
  ).toBe('CREATE DATABASE "shop"\n  OWNER "o""k"\n  TEMPLATE template0\n  LC_COLLATE \'a\'\'b\';');
  expect(
    schemaStatement('mysql', '', { kind: 'createDatabase', name: 'shop', options: { encoding: 'utf8mb4', collation: 'utf8mb4_bin' } }),
  ).toBe('CREATE DATABASE `shop`\n  CHARACTER SET utf8mb4\n  COLLATE utf8mb4_bin;');
  expect(() =>
    schemaStatement('mysql', '', { kind: 'createDatabase', name: 'shop', options: { collation: 'x; DROP' } }),
  ).toThrow();
});
test('invalid settings are rejected', () => {
  expect(() => schemaStatement('postgres', 'db', { kind: 'database', name: '0' })).toThrow();
  expect(() => schemaStatement('mysql', 'db', { kind: 'database', name: 'unsupported' })).toThrow();
});
test('table maintenance scopes names and never adds a cascading drop', () => {
  const pg = (change: Change) => schemaStatement('postgres', 'db', { schema: 'app', original: 'notes', ...change });
  const my = (change: Change) => schemaStatement('mysql', 'db', { original: 'notes', ...change });
  expect(pg({ kind: 'drop', name: 'notes' })).toBe('DROP TABLE "app"."notes";');
  expect(pg({ kind: 'drop', name: 'notes', view: 'materialized view' })).toBe('DROP MATERIALIZED VIEW "app"."notes";');
  expect(pg({ kind: 'truncate', name: 'notes', restart: true })).toBe('TRUNCATE TABLE "app"."notes" RESTART IDENTITY;');
  expect(my({ kind: 'truncate', name: 'notes' })).toBe('TRUNCATE TABLE `db`.`notes`;');
  expect(pg({ kind: 'renameSchema', name: 'a"b' })).toBe('ALTER SCHEMA "app" RENAME TO "a""b";');
  expect(pg({ kind: 'renameDatabase', name: 'shop' })).toBe('ALTER DATABASE "db" RENAME TO "shop";');
  expect(pg({ kind: 'dropSchema', name: 'a"b' })).toBe('DROP SCHEMA "a""b";');
  expect(pg({ kind: 'rename', name: 'n', view: 'materialized view' })).toBe('ALTER MATERIALIZED VIEW "app"."notes" RENAME TO "n";');
  expect(my({ kind: 'rename', name: 'n', view: 'view' })).toBe('RENAME TABLE `db`.`notes` TO `db`.`n`;');
  expect(() => pg({ kind: 'rename', name: 'n' })).toThrow();
  expect(schemaStatement('sqlite', 'main', { kind: 'drop', name: 'v', schema: 'main', view: 'view' })).toBe('DROP VIEW "main"."v";');
  expect(my({ kind: 'duplicate', name: 'copy', data: false })).toBe('CREATE TABLE `db`.`copy` LIKE `db`.`notes`;');
  expect(pg({ kind: 'duplicate', name: 'copy', data: true })).toBe(
    'CREATE TABLE "app"."copy" AS SELECT * FROM "app"."notes";',
  );
});
test('a MySQL view definition turns into one that replaces it', () => {
  const body = "select 'x VIEW `y` AS z' AS `s`";
  expect(replaceView('CREATE ALGORITHM=UNDEFINED DEFINER=`root`@`%` SQL SECURITY DEFINER VIEW `a``b` (`c`,`d`) AS ' + body)).toBe(
    'CREATE OR REPLACE ALGORITHM=UNDEFINED DEFINER=`root`@`%` SQL SECURITY DEFINER VIEW `a``b` (`c`,`d`) AS\n' + body,
  );
});
