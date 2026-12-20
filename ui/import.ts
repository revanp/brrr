import Papa from 'papaparse';

export function parseCSV(text:string) {
  const { data, errors } = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), {
    delimiter: ',',
    skipEmptyLines: true,
    preview: 5002,
  });
  if (errors.length) throw Error(errors[0].message);
  const headers = data.shift()?.map((s) => s.trim());
  if (!headers?.length || headers.some((s) => !s) || new Set(headers).size !== headers.length)
    throw Error('Use unique, non-empty column headers.');
  if (!data.length) throw Error('No data rows found.');
  if (data.length > 5000) throw Error('Import up to 5,000 rows per file.');
  const bad = data.findIndex((r) => r.length !== headers.length);
  if (bad !== -1) throw Error('Record ' + (bad + 1) + ' does not match the header width.');
  return { headers, rows: data };
}

export function csvEdits(rows:string[][], mapping:string[], nulls:boolean) {
  const selected = mapping.filter(Boolean);
  if (!selected.length || new Set(selected).size !== selected.length)
    throw Error('Map at least one column and avoid duplicate targets.');
  return rows.map((row) => ({
    values: Object.fromEntries(
      mapping.flatMap((column, i) => (column ? [[column, nulls && row[i] === '' ? null : row[i]]] : [])),
    ),
  }));
}
