import { test, expect } from 'bun:test';
import { schemaStatement, type Change } from '../ui/schema';

test('PostgreSQL creates a quoted table with a composite key', () => {
  expect(
    schemaStatement('postgres', 'store', {
      kind: 'create',
      schema: 'sales',
      name: 'line"items',
      columns: [
        { name: 'order', type: 'bigint', key: true },
        { name: 'position', type: 'integer', key: true },
      ],
    }),
  ).toBe(
    'CREATE TABLE "sales"."line""items" (\n  "order" bigint NOT NULL,\n  "position" integer NOT NULL,\n  PRIMARY KEY ("order", "position")\n);',
  );
});
test('MySQL column renames target the selected database', () => {
  expect(
    schemaStatement('mysql', 'a`b', { kind: 'column', original: 'people', column: 'first', name: 'first name' }),
  ).toBe('ALTER TABLE `a``b`.`people` RENAME COLUMN `first` TO `first name`;');
});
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
test('invalid settings and unsupported column types are rejected', () => {
  expect(() => schemaStatement('postgres', 'db', { kind: 'database', name: '0' })).toThrow();
  expect(() => schemaStatement('mysql', 'db', { kind: 'database', name: 'unsupported' })).toThrow();
  expect(() =>
    schemaStatement('postgres', 'db', {
      kind: 'add',
      name: 'items',
      original: 'items',
      schema: 'public',
      columns: [{ name: 'price', type: 'unknown' }],
    }),
  ).toThrow();
});
test('table maintenance scopes names and never adds a cascading drop', () => {
  const pg = (change: Change) => schemaStatement('postgres', 'db', { schema: 'app', original: 'notes', ...change });
  const my = (change: Change) => schemaStatement('mysql', 'db', { original: 'notes', ...change });
  expect(pg({ kind: 'drop', name: 'notes' })).toBe('DROP TABLE "app"."notes";');
  expect(pg({ kind: 'dropColumn', name: 'notes', column: 'a"b' })).toBe(
    'ALTER TABLE "app"."notes" DROP COLUMN "a""b";',
  );
  expect(my({ kind: 'duplicate', name: 'copy', data: false })).toBe('CREATE TABLE `db`.`copy` LIKE `db`.`notes`;');
  expect(pg({ kind: 'duplicate', name: 'copy', data: true })).toBe(
    'CREATE TABLE "app"."copy" AS SELECT * FROM "app"."notes";',
  );
  expect(pg({ kind: 'index', name: 'idx', unique: true, columns: ['b', 'a'] })).toBe(
    'CREATE UNIQUE INDEX "idx" ON "app"."notes" ("b", "a");',
  );
  expect(my({ kind: 'dropIndex', name: 'idx' })).toBe('DROP INDEX `idx` ON `db`.`notes`;');
  expect(pg({ kind: 'foreign', name: 'fk', column: 'owner', reference: 'people', target: 'id' })).toBe(
    'ALTER TABLE "app"."notes" ADD CONSTRAINT "fk" FOREIGN KEY ("owner") REFERENCES "app"."people" ("id");',
  );
  expect(my({ kind: 'dropForeign', name: 'fk' })).toBe('ALTER TABLE `db`.`notes` DROP FOREIGN KEY `fk`;');
});
