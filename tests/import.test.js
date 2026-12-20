import { test, expect } from 'bun:test';
import { parseCSV, csvEdits } from '../ui/import';
test('CSV preserves identifiers, escaped quotes and multiline cells', () => {
  const { rows, headers } = parseCSV('\uFEFFid,text,empty\r\n001,"a, ""quote""\nline",\r\n');
  expect(headers).toEqual(['id', 'text', 'empty']);
  expect(csvEdits(rows, ['id', 'description', 'other'], true)).toEqual([
    { values: { id: '001', description: 'a, "quote"\nline', other: null } },
  ]);
  expect(csvEdits(rows, ['id', '', 'empty'], false)[0].values).toEqual({ id: '001', empty: '' });
});
test('invalid CSV and ambiguous mapping fail before submission', () => {
  for (const csv of ['id,id\n1,2', 'id,\n1,2', 'id,name\n1', 'id\n"open', 'x\n' + 'a\n'.repeat(5001)])
    expect(() => parseCSV(csv)).toThrow();
  for (const mapping of [
    ['', ''],
    ['name', 'name'],
  ])
    expect(() => csvEdits([['1', '2']], mapping, true)).toThrow();
});
