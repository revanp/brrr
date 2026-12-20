import { schemaStatement } from './schema.js';
import { parseCSV, csvEdits } from './import.js';

export function tableTools(ui) {
  const {
    node,
    action,
    bar,
    textField,
    dropdown,
    toggle,
    dialog,
    sheet,
    get,
    resultTable,
    toast,
    demoData,
    refresh,
    guard,
  } = ui;
  return function entries(profile, db, item) {
    if (!item || profile.driver === 'mongo' || item.kind.toLowerCase() !== 'base table') return [];
    const demo = profile.id === 'demo',
      driver = profile.driver;
    const scope = { connection: profile.id, database: db, schema: item.schema, object: item.name };
    const name = item.name;
    const data = demo ? demoData[name] : null;
    const fields = async (table = name) =>
      demo
        ? demoData[table].columns
        : (await get('structure', { ...scope, object: table })).rows.map((row) => row[0]);

    function panel(title) {
      guard(scope);
      dialog(title, 'manage table-tools');
      const body = node('div', 'manageBody'),
        error = node('div', 'danger'),
        footer = bar(action('Cancel', () => sheet.close()));
      const target = node(
        'div',
        'scope',
        [profile.name, db, driver === 'postgres' && item.schema, name].filter(Boolean).join('  /  '),
      );
      if (demo) target.append(node('small', '', 'Demo · simulated for this session'));
      sheet.append(target, body, error, footer);
      return { body, error, footer };
    }
    async function review(change, previous) {
      const { kind } = change;
      const sql =
        kind === 'import' ? null : schemaStatement(driver, db, { ...change, original: name, schema: item.schema });
      const destructive = {
        drop: name,
        dropColumn: change.column,
        dropIndex: change.name,
        dropForeign: change.name,
      }[kind];
      const { body, footer, error } = panel('Review changes');
      if (change.kind === 'duplicate')
        body.append(
          node(
            'small',
            '',
            change.data
              ? 'Data copy · All rows, without source keys and constraints.'
              : 'Structure only · No rows. Check shared sequences before inserting data.',
          ),
        );
      const submit = action(
        destructive ? 'Confirm drop' : kind === 'import' ? 'Import rows' : 'Apply changes',
        commit,
        destructive ? 'button destructive' : 'button primary',
      );
      footer.replaceChildren(
        action('Back', () => previous()),
        submit,
      );
      if (sql) body.append(node('pre', '', sql));
      if (kind === 'import') {
        const keys = Object.keys(change.edits[0].values);
        const sample = change.edits.slice(0, 10).map((e) => keys.map((k) => e.values[k]));
        body.append(
          node('h3', '', change.edits.length + ' rows to append'),
          node('small', '', 'First ' + sample.length + ' rows · Unmapped target columns use database defaults.'),
          resultTable({ columns: keys, rows: sample }),
        );
      }
      if (destructive) {
        const confirm = textField('', 'Type the exact name');
        body.append(
          node(
            'p',
            'danger',
            kind === 'drop'
              ? 'This permanently deletes the table and all of its rows.'
              : kind === 'dropColumn'
                ? 'All values in this column will be lost. Dependent indexes or constraints may be removed.'
                : 'This removes the selected database rule or index.',
          ),
          bar('Type ' + destructive + ' to confirm', confirm),
        );
        submit.disabled = true;
        confirm.oninput = () => (submit.disabled = confirm.value !== destructive);
        confirm.focus();
      }
      async function commit() {
        if (submit.disabled) return;
        const controls = [...sheet.querySelectorAll('button,input')];
        controls.forEach((el) => (el.disabled = true));
        sheet.oncancel = (e) => e.preventDefault();
        error.textContent = '';
        let saved = false;
        try {
          guard(scope);
          if (demo) simulate(change);
          else if (kind === 'import') await get('apply', { ...scope, edits: change.edits });
          else await get('query', { ...scope, query: sql });
          saved = true;
          await refresh(profile, scope, change);
          sheet.close();
          toast(kind === 'import' ? change.edits.length + ' rows imported' : 'Changes applied');
        } catch (e) {
          if (saved) {
            sheet.close();
            toast('Saved. Refresh explorer: ' + e.message);
          } else error.textContent = e.message;
        } finally {
          sheet.oncancel = null;
          controls.forEach((el) => (el.disabled = false));
        }
      }
    }
    function simulate(c) {
      const { kind } = c;
      const list = profile.objects.get(db);
      if (kind === 'duplicate') {
        if (Object.hasOwn(demoData, c.name)) throw Error('Table already exists.');
        const copy = structuredClone(data);
        if (!c.data) copy.rows = [];
        delete copy.foreignKeys;
        delete copy.indexes;
        Object.defineProperty(demoData, c.name, {
          value: copy,
          enumerable: true,
          configurable: true,
          writable: true,
        });
        list.push({ ...item, name: c.name });
      } else if (kind === 'drop') {
        list.splice(
          list.findIndex((o) => o.name === name),
          1,
        );
        delete demoData[name];
      } else if (kind === 'dropColumn') {
        const i = data.columns.indexOf(c.column);
        data.columns.splice(i, 1);
        data.types?.splice(i, 1);
        data.rows.forEach((r) => r.splice(i, 1));
      } else if (kind === 'import') {
        data.rows.push(
          ...c.edits.map((e) => data.columns.map((k) => (Object.hasOwn(e.values, k) ? e.values[k] : null))),
        );
      } else {
        const key = ['index', 'dropIndex'].includes(kind) ? 'indexes' : 'foreignKeys';
        const rows = (data[key] ??= []);
        if (kind.startsWith('drop'))
          rows.splice(
            rows.findIndex((r) => r[0] === c.name),
            1,
          );
        else {
          if (rows.some((r) => r[0] === c.name)) throw Error('Name already exists.');
          rows.push([c.name, schemaStatement(driver, db, { ...c, original: name, schema: item.schema }), kind]);
        }
      }
    }
    function form(title, setup) {
      const { body, footer, error } = panel(title);
      const next = action(
        'Review',
        async () => {
          try {
            error.textContent = '';
            const original = [...sheet.childNodes],
              scroll = body.scrollTop;
            await review(read(), () => {
              sheet.replaceChildren(...original);
              body.scrollTop = scroll;
              next.focus({ preventScroll: true });
            });
          } catch (e) {
            error.textContent = e.message;
          }
        },
        'button primary',
      );
      next.disabled = true;
      footer.append(next);
      let read;
      setup(body, error, next)
        .then((fn) => {
          read = fn;
          next.disabled = !fn || !!error.textContent || setup === csv;
        })
        .catch((e) => (error.textContent = e.message));
    }
    async function duplicate(body) {
      const field = textField(name + '_copy', 'New table name'),
        mode = dropdown([
          ['schema', 'Structure only'],
          ['data', 'Columns and rows'],
        ]);
      const note = node('small');
      mode.onchange = () =>
        (note.textContent =
          mode.value === 'data'
            ? 'Copies all rows. Keys, indexes, defaults and constraints are not preserved.'
            : 'Creates an empty table using LIKE. Foreign keys and triggers are not copied.' +
              (driver === 'postgres' ? ' Serial defaults can share the original sequence.' : ''));
      mode.onchange();
      body.append(bar('New table name', field), bar('Copy', mode), note);
      return () => ({ kind: 'duplicate', name: field.value.trim(), data: mode.value === 'data' });
    }
    async function removeColumn(body) {
      const names = await fields();
      if (names.length < 2) throw Error('Keep at least one column.');
      const field = dropdown(names);
      body.append(bar('Column', field));
      return () => ({ kind: 'dropColumn', column: field.value });
    }
    function definitions(index) {
      const title = index ? 'Indexes' : 'Foreign keys',
        key = index ? 'indexes' : 'foreignKeys';
      form(title, async (body, error, next) => {
        const rows = demo ? data[key] || [] : (await get(key, scope)).rows;
        if (!rows.length) body.append(node('small', '', 'No ' + title.toLowerCase() + ' found.'));
        for (const [label, definition, type] of rows) {
          const line = bar(node('strong', '', label));
          if (type !== 'constraint')
            line.append(
              action('Drop', async () => {
                try {
                  await review({ kind: index ? 'dropIndex' : 'dropForeign', name: label }, () =>
                    definitions(index),
                  );
                } catch (e) {
                  error.textContent = e.message;
                }
              }),
            );
          else line.append(node('small', '', 'Managed by constraint'));
          body.append(line, node('pre', '', definition));
        }
        if (!demo && rows.length >= 500) body.append(node('small', '', 'Showing the first 500 entries.'));
        const names = await fields();
        const input = textField('', index ? 'Index name' : 'Constraint name');
        body.append(node('h3', '', index ? 'Create index' : 'Add foreign key'), bar('Name', input));
        if (index) {
          const selected = new Set();
          let unique = false;
          const order = node('small', '', 'Select columns in index order.');
          body.append(
            toggle('Unique', false, (v) => (unique = v)),
            order,
          );
          const checks = node('div', 'checks');
          names.forEach((n) =>
            checks.append(
              toggle(n, false, (v) => {
                if (v) selected.add(n);
                else selected.delete(n);
                order.textContent = [...selected].join('  →  ') || 'Select columns in index order.';
              }),
            ),
          );
          body.append(checks);
          return () => ({ kind: 'index', name: input.value.trim(), columns: [...selected], unique });
        }
        const candidates = profile.objects
          .get(db)
          .filter((o) => o.schema === item.schema && o.kind.toLowerCase() === 'base table');
        const source = dropdown(names),
          targetTable = dropdown(candidates.map((o) => o.name)),
          targetField = dropdown([]);
        body.append(
          bar('Local column', source),
          bar('Referenced table', targetTable),
          bar('Referenced column', targetField),
          node('small', '', 'Choose a compatible primary or unique key in the same schema.'),
        );
        let generation = 0;
        targetTable.onchange = async () => {
          const current = ++generation;
          next.disabled = true;
          targetField.replaceChildren();
          error.textContent = '';
          try {
            const columns = await fields(targetTable.value);
            if (current !== generation) return;
            columns.forEach((n) => targetField.add(new Option(n, n)));
            next.disabled = !columns.length;
          } catch (e) {
            if (current === generation) error.textContent = e.message;
          }
        };
        await targetTable.onchange();
        return () => ({
          kind: 'foreign',
          name: input.value.trim(),
          column: source.value,
          reference: targetTable.value,
          target: targetField.value,
        });
      });
    }
    async function csv(body, error, next) {
      const names = await fields(),
        file = node('input'),
        mapping = node('div');
      file.type = 'file';
      file.accept = '.csv,text/csv';
      body.append(
        node('small', '', 'UTF-8 CSV with header · up to 5,000 rows and 5 MiB · append only'),
        file,
        mapping,
      );
      let rows,
        selectors,
        nulls = false;
      file.onchange = async () => {
        next.disabled = true;
        mapping.replaceChildren();
        error.textContent = '';
        const selected = file.files[0];
        if (!selected) return;
        try {
          if (selected.size > 5 * 1024 * 1024) throw Error('File exceeds 5 MiB.');
          const parsed = parseCSV(new TextDecoder('utf-8', { fatal: true }).decode(await selected.arrayBuffer()));
          if (file.files[0] !== selected) return;
          rows = parsed.rows;
          if (parsed.headers.length > 256 || parsed.headers.length * names.length > 100000)
            throw Error('Choose fewer CSV columns for this table. Maximum 256.');
          mapping.append(
            node('h3', '', rows.length + ' rows · Match columns'),
            toggle('Treat empty fields as NULL', nulls, (v) => (nulls = v)),
          );
          selectors = parsed.headers.map((h) => {
            const s = dropdown([['', 'Skip'], ...names]);
            s.value = names.includes(h) ? h : '';
            mapping.append(bar(node('span', '', h), s));
            return s;
          });
          next.disabled = false;
        } catch (e) {
          error.textContent = e.message;
        }
      };
      return () => ({
        kind: 'import',
        edits: csvEdits(
          rows,
          selectors.map((s) => s.value),
          nulls,
        ),
      });
    }
    return [
      ['Duplicate table', () => form('Duplicate table', duplicate)],
      ['Import CSV', () => form('Import CSV', csv)],
      ['Indexes', () => definitions(true)],
      ['Foreign keys', () => definitions(false)],
      ['Drop column', () => form('Drop column', removeColumn)],
      ['Drop table', () => review({ kind: 'drop' }, () => sheet.close())],
    ];
  };
}
