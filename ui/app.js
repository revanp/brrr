import { tableTools } from './table-tools.js';
import { schemaStatement, types, charsets } from './schema.js';
import '@fontsource-variable/geist/index.css';
import '@fontsource-variable/geist-mono/index.css';
import { format } from 'sql-formatter';
import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-mono/latin-400.css';
import { EditorState, Compartment } from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { sql, PostgreSQL, MySQL } from '@codemirror/lang-sql';
import { json } from '@codemirror/lang-json';

const paths = {
  history: '<path d="M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2"/>',
  panels: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m0-11h12"/>',
  keyboard:
    '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M14 13h.01M18 13h.01M8 16h8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14-5L3 9m0-5v5h5m-4 4a8 8 0 0 0 14 5l3-3m0 5v-5h-5"/>',
  database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18"/>',
  play: '<path fill="currentColor" d="m8 5 11 7-11 7z"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M3 14h18M10 9v11"/>',
  columns: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m6-16v16"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/>',
  plug: '<path d="M9 3v5m6-5v5M7 8h10v3a5 5 0 0 1-10 0zm5 8v5"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 13h6m-6 4h6"/>',
  dots: '<path d="M5 12h.01m6.99 0h.01m6.99 0h.01" stroke-width="4"/>',
  folder: '<path d="M3 6h7l2 2h9v12H3z"/>',
};

const $ = (id) => document.getElementById(id);
function icon(name) {
  const span = document.createElement('span');
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
    paths[name] +
    '</svg>';
  return span;
}
function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}
function iconButton(name, label, handler) {
  const button = node('button', 'icon-button');
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(icon(name));
  button.onclick = handler;
  return button;
}
document.querySelectorAll('[data-icon]').forEach((element) => element.append(icon(element.dataset.icon)));
const api = window.brrr;
const mac = api?.platform === 'darwin';
document.body.classList.toggle('mac', mac);
$('run-shortcut').textContent = mac ? '⌘ ↵' : 'Ctrl ↵';
$('shortcut-help').textContent = mac ? '⌘ + Enter' : 'Ctrl + Enter';

const engines = {
  postgres: { name: 'PostgreSQL', short: 'PG', sample: 'postgresql://user:password@localhost:5432/mydb' },
  mysql: { name: 'MySQL', short: 'MY', sample: 'user:password@tcp(localhost:3306)/mydb' },
  mongo: { name: 'MongoDB', short: 'MDB', sample: 'mongodb://localhost:27017' },
};
const sampleQuery = `-- Customer revenue by subscription plan
SELECT c.id, c.name, c.email, s.plan,
       COUNT(o.id) AS orders,
       SUM(o.total) AS revenue,
       MAX(o.created_at) AS last_order
FROM customers c
LEFT JOIN subscriptions s ON s.customer_id = c.id
LEFT JOIN orders o ON o.customer_id = c.id
WHERE o.status = 'paid'
GROUP BY c.id, s.plan
ORDER BY revenue DESC;`;
const demoRows = [
  ['1048', 'Olivia Chen', 'olivia@northstar.io', 'Team', 'active', '2025-06-18 09:42:16'],
  ['1047', 'Mateo Rivera', 'mateo@madeby.studio', 'Pro', 'active', '2025-06-18 08:23:51'],
  ['1046', 'Amara Okafor', 'amara@fieldwork.co', 'Free', 'pending', '2025-06-17 17:58:04'],
  ['1045', 'Noah Williams', 'noah@papertrail.io', 'Team', 'active', '2025-06-17 15:30:22'],
  ['1044', 'Sofia Nguyen', 'sofia@offgrid.design', 'Pro', 'active', '2025-06-17 12:16:38'],
  ['1043', 'Isabella Rossi', 'isabella@arcandline.com', 'Free', 'archived', '2025-06-16 21:40:12'],
  ['1042', 'Jayden Patel', 'jayden@parallel.dev', 'Pro', 'active', '2025-06-16 18:05:44'],
  ['1041', 'Mina Park', 'mina@daybreak.so', 'Team', 'pending', '2025-06-16 14:54:09'],
  ['1040', 'Theo Martin', 'theo@formless.io', 'Free', 'active', '2025-06-16 11:06:23'],
  ['1039', 'Aisha Hassan', 'aisha@commonroom.co', 'Pro', 'active', '2025-06-15 12:15:33'],
];
const demoResults = { columns: ['id', 'name', 'email', 'plan', 'status', 'created_at'], rows: demoRows };
const revenueResults = {
  columns: ['id', 'name', 'email', 'plan', 'orders', 'revenue', 'last_order'],
  types: ['int4', 'text', 'text', 'varchar', 'int8', 'numeric', 'timestamp'],
  rows: demoRows.map(([id, name, email, plan, , date], i) => [
    id,
    name,
    email,
    plan,
    [48, 37, 32, 29, 25, 23, 21, 18, 17, 16][i],
    [
      '12840.00',
      '9620.50',
      '8415.00',
      '7920.75',
      '6480.00',
      '5810.20',
      '4975.00',
      '4620.80',
      '4210.00',
      '3875.50',
    ][i],
    date,
  ]),
};
const demoObjects = ['customers', 'orders', 'products', 'subscriptions', 'invoices', 'customer_activity'].map(
  (name) => ({ name, schema: 'public', kind: name === 'customer_activity' ? 'VIEW' : 'BASE TABLE' }),
);
const demoData = {
  customers: demoResults,
  orders: {
    columns: ['id', 'customer_id', 'total', 'status'],
    rows: [
      [312, 1048, 128, 'active'],
      [311, 1044, 52, 'pending'],
    ],
  },
  products: {
    columns: ['id', 'name', 'price'],
    rows: [
      [1, 'Team', 49],
      [2, 'Pro', 19],
    ],
  },
  subscriptions: {
    columns: ['id', 'customer_id', 'plan'],
    rows: [
      [51, 1048, 'Team'],
      [50, 1047, 'Pro'],
    ],
  },
  invoices: {
    columns: ['id', 'order_id', 'total'],
    rows: [
      [21, 312, 128],
      [20, 311, 52],
    ],
  },
  customer_activity: {
    columns: ['customer_id', 'event'],
    rows: [
      [1048, 'signed_up'],
      [1047, 'upgraded'],
    ],
  },
};
const connections = new Map([
  [
    'demo',
    {
      id: 'demo',
      name: 'Studio Demo',
      driver: 'postgres',
      connected: true,
      opened: true,
      databases: ['studio'],
      objects: new Map([['studio', demoObjects]]),
    },
  ],
]);
const initial = {
  connection: 'demo',
  database: 'studio',
  object: demoObjects[0],
  text: sampleQuery,
  label: 'Customer revenue',
  result: revenueResults,
  elapsed: 0,
  offset: 0,
  mode: 'results',
};
let tabs = [
  initial,
  ...['orders', 'subscriptions'].map((name, i) => ({
    ...initial,
    label: i ? 'Subscriptions' : 'Recent orders',
    text: 'SELECT * FROM ' + name + ';',
    object: demoObjects.find((o) => o.name === name),
    result: demoData[name],
  })),
];
let active = initial;
let queryNumber = 1;
let treeError = '';
let connecting = '';
let editProfile;
let editDriver;
let toastTimer;
const pageSize = 500;

const dialect = new Compartment();
const theme = EditorView.theme(
  {
    '&': { color: 'var(--text)', fontSize: 'var(--size)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.53' },
    '.cm-content': { padding: '12px 0', caretColor: 'var(--accent)' },
    '.cm-line': { padding: '0 12px' },
    '.cm-gutters': {
      background: 'var(--panel)',
      color: 'var(--muted)',
      border: '0',
      minWidth: '47px',
      justifyContent: 'end',
    },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 10px 0 14px' },
    '.cm-activeLine, .cm-activeLineGutter': { background: 'var(--lineFocus)' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { background: 'var(--selected) !important' },
  },
  { dark: true },
);
function extensions() {
  const driver = connection()?.driver;
  return driver === 'mongo' ? json() : sql({ dialect: driver === 'mysql' ? MySQL : PostgreSQL });
}
function editorState(text) {
  return EditorState.create({
    doc: text,
    extensions: [
      dialect.of(extensions()),
      theme,
      history(),
      lineNumbers(),
      drawSelection(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      syntaxHighlighting(
        HighlightStyle.define([
          { tag: tags.keyword, color: 'var(--keyword)' },
          { tag: tags.comment, color: 'var(--muted)', fontStyle: 'italic' },
          { tag: tags.number, color: 'var(--literal)' },
          { tag: tags.string, color: 'var(--literal)' },
          { tag: tags.propertyName, color: 'var(--keyword)' },
          { tag: tags.operator, color: 'var(--text)' },
        ]),
      ),
      keymap.of([
        {
          key: 'Mod-Enter',
          run: () => {
            runQuery();
            return true;
          },
        },
        indentWithTab,
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      EditorView.updateListener.of((event) => updatePosition(event.state)),
    ],
  });
}
const editor = new EditorView({ parent: $('editor'), state: editorState(sampleQuery) });
function updatePosition(state) {
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  $('position').textContent = 'Ln ' + line.number + ', Col ' + (pos - line.from + 1);
}

function connection(tab = active) {
  return connections.get(tab.connection);
}
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 4500);
}
async function request(action, params) {
  if (!api) throw new Error('Open the Brrr desktop app to connect to a database.');
  if (['plan', 'apply'].includes(action) && new Blob([JSON.stringify(params)]).size > 7 * 1024 * 1024)
    throw new Error('Change set too large. Review fewer rows at once.');
  const response = await api.request({ action, ...params });
  if (response.error) throw new Error(response.error);
  return response;
}
async function get(action, params) {
  return (await request(action, params)).data;
}
function treeRow({ text, symbol, current, caret, secondary, bold, symbolClass }, handler) {
  const row = node('button', 'tree-row' + (current ? ' current' : ''));
  row.title = text;
  if (current) row.setAttribute('aria-current', 'true');
  if (caret) {
    const arrow = icon(caret);
    arrow.className = 'tree-caret';
    row.append(arrow);
  }
  const image = icon(symbol);
  image.className = symbolClass || 'db-symbol';
  row.append(image, node(bold ? 'strong' : 'span', 'tree-name', text));
  if (secondary) row.append(node('span', 'tree-meta', secondary));
  row.onclick = handler;
  return row;
}
function renderTree() {
  const fragment = document.createDocumentFragment();
  $('profiles').replaceChildren();
  const filter = $('search').value.trim().toLowerCase();
  const multiple = [...connections.values()].filter((p) => p.opened).length > 1;
  for (const profile of connections.values()) {
    const parent = node('div', 'tree-profile');
    parent.append(
      treeRow(
        {
          text: profile.name,
          symbol: 'database',
          caret: profile.opened ? 'down' : 'chevron',
          bold: true,
          secondary: connecting === profile.id ? '…' : engines[profile.driver].short,
          symbolClass: 'engine',
        },
        () => toggleConnection(profile),
      ),
    );
    menuFor(parent, profile.name, [
      ['Edit connection', () => (profile.id === 'demo' ? editDemo(profile) : openConnection(profile))],
      ...(profile.connected
        ? [['Close connection', () => closeScope(profile)]]
        : [['Connect', () => connect(profile)]]),
    ]);
    parent.classList.toggle('current', profile.id === active.connection);
    $('profiles').append(parent);
    if (!profile.opened) continue;
    const databases = node('div', 'tree-children');
    if (multiple) databases.append(node('small', 'tree-note', profile.name));
    for (const database of profile.databases || []) {
      const selected = active.connection === profile.id && active.database === database;
      const dbRow = node('div', 'tree-profile');
      const title = databaseLabel(profile, database);
      dbRow.append(
        treeRow(
          {
            text: title,
            symbol: 'database',
            caret: selected ? 'down' : 'chevron',
            current: selected && !active.object,
          },
          () => selectDatabase(profile, database),
        ),
      );
      menuFor(dbRow, title, [
        [profile.driver === 'mongo' ? 'Create collection' : 'Create table', () => manage(profile, database)],
        ['Edit database', () => manage(profile, database, null, true)],
        ['Close database', () => closeScope(profile, database)],
      ]);
      databases.append(dbRow);
      if (!selected) continue;
      const list = node('div', 'tree-children');
      const items = profile.objects?.get(database);
      if (!items) list.append(node('div', 'tree-note', 'Loading objects…'));
      else {
        const visible = items.filter((item) => (item.schema + '.' + item.name).toLowerCase().includes(filter));
        let group;
        for (const item of visible) {
          const label =
            profile.driver === 'postgres'
              ? item.schema
              : profile.driver === 'mysql'
                ? 'Tables & views'
                : 'Collections';
          if (group !== label) {
            list.append(
              treeRow({ text: label, symbol: 'folder', caret: 'down' }, () => {
                list.querySelectorAll('[data-group]').forEach((row) => {
                  if (row.dataset.group === label) row.hidden = !row.hidden;
                });
              }),
            );
            group = label;
          }
          const current = active.object?.name === item.name && active.object?.schema === item.schema;
          const row = treeRow(
            { text: item.name, symbol: item.kind.toLowerCase() === 'view' ? 'columns' : 'table', current },
            () => selectObject(item),
          );
          const wrap = node('div', 'tree-profile');
          wrap.dataset.group = group;
          wrap.append(row);
          if (item.kind.toLowerCase() !== 'view')
            menuFor(wrap, item.name, [
              [
                profile.driver === 'mongo' ? 'Edit collection' : 'Edit table',
                () => manage(profile, database, item),
              ],
              [
                profile.driver === 'mongo' ? 'Create collection' : 'Create table',
                () => manage(profile, database, null, false, item.schema),
              ],
              ...extraActions(profile, database, item),
            ]);
          list.append(wrap);
        }
        if (!visible.length)
          list.append(node('div', 'tree-note', filter ? 'No matching objects' : 'No objects found'));
      }
      databases.append(list);
    }
    fragment.append(databases);
  }
  if (treeError) fragment.append(node('div', 'tree-note', treeError));
  $('tree').replaceChildren(fragment);
}
function renderTabs() {
  $('tabs').replaceChildren(
    ...tabs.map((tab) => {
      const wrap = node('div', 'query-tab' + (tab === active ? ' active' : ''));
      const button = node('button');
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(tab === active));
      button.append(icon(tab.previewTab ? 'table' : 'file'), node('span', '', tab.label));
      button.onclick = () => switchTab(tab);
      wrap.append(
        button,
        iconButton('x', 'Close ' + tab.label, () => closeTab(tab)),
      );
      return wrap;
    }),
  );
  $('tabs').querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function renderContext() {
  const profile = connection();
  $('connection-name').textContent = profile?.name || 'No connection';
  $('database-name').textContent = active.database ? databaseLabel(profile, active.database) : 'Select a database';
  $('connection-badge').replaceChildren(
    node('i'),
    document.createTextNode(
      profile?.id === 'demo' ? 'Demo mode' : profile?.connected ? 'Connected' : 'Disconnected',
    ),
  );
  $('mongo-mode').hidden = profile?.driver !== 'mongo';
  $('mongo-mode').value = active.operation || 'query';
  $('schema').textContent = [active.object?.schema, active.previewTab && active.object?.name]
    .filter(Boolean)
    .join('   /   ');
  const mongo = profile?.driver === 'mongo';
  $('mongoOptions').hidden = active.operation === 'command';
  $('newDocument').hidden = !mongo || !active.object;
  $('result-view').lastChild.textContent = mongo ? ' Table' : ' Results';
  $('structure-view').hidden = mongo;
  document.body.classList.toggle('browse', !!active.previewTab && !mongo);
  document.body.classList.toggle('mongo', mongo);
  $('runLabel').textContent = mongo && active.operation !== 'command' ? 'Find' : 'Run';
  $('run').title = mongo && active.operation === 'command' ? 'Execute database command' : 'Run query';
  $('sort').value = active.sort || '';
  $('limit').value = active.limit || 50;
  $('diagram').disabled = mongo;
  $('editor-label').textContent = profile?.driver === 'mongo' ? 'MongoDB' : 'SQL Editor';
  $('editor-mode').textContent = profile ? engines[profile.driver].name : 'SQL';
  $('run').disabled = active.loading || !profile?.connected;
}
function showState(title, detail, kind) {
  const state = node('div', 'state ' + (kind || ''));
  state.append(
    kind === 'loading' ? node('div', 'spinner') : icon(kind === 'error' ? 'x' : 'table'),
    node('strong', '', title),
  );
  if (detail) state.append(node('span', '', detail));
  return state;
}
function displayValue(value) {
  if (value && typeof value === 'object' && Object.keys(value).length === 1) {
    const key = Object.keys(value)[0];
    if (['$oid', '$numberInt', '$numberDouble', '$numberLong', '$numberDecimal'].includes(key)) return value[key];
  }
  return typeof value === 'object' && value !== null ? JSON.stringify(value) : (value ?? 'NULL');
}
function resultTable(result, interactive = false) {
  const grid = node('table', 'data-grid');
  const head = grid.createTHead().insertRow();
  for (const [index, title] of ['#', ...result.columns].entries()) {
    const cell = node('th', index === 0 ? 'row-number' : '', title);
    cell.scope = 'col';
    if (result.types?.[index - 1]) cell.append(node('small', '', result.types[index - 1]));
    head.append(cell);
  }
  const body = grid.createTBody();
  for (const [index, row] of result.rows.entries()) {
    const line = body.insertRow();
    if (interactive) line.onclick = (e) => selectRow(index, e.target.closest('td'));
    line.append(node('td', 'row-number', (active.mode === 'structure' ? 0 : active.offset) + index + 1));
    for (const [column, value] of row.entries()) {
      const cell = line.insertCell();
      const text = displayValue(value);
      cell.title = String(text);
      cell.className =
        value == null
          ? 'null'
          : typeof value === 'number' || ['id', 'revenue', 'orders'].includes(result.columns[column])
            ? 'numeric'
            : '';
      if (result.columns[column] === 'status' && ['active', 'pending', 'archived'].includes(value))
        cell.append(node('span', 'pill ' + value, text));
      else cell.textContent = text;
      if (interactive && editable()) {
        cell.ondblclick = () => editCell(cell, index, column);
        if (active.draft && active.result.rows[index]?.[column] !== value) cell.classList.add('changed');
      }
    }
  }
  return grid;
}
function renderResult() {
  const structure = active.mode === 'structure';
  const result = structure ? active.structure : active.result;
  const busy = active.loading;
  $('result-view').classList.toggle('active', !structure);
  $('structure-view').classList.toggle('active', structure);
  $('structure-view').disabled = !active.object || connection()?.driver === 'mongo' || busy;
  $('export').disabled = busy || !result?.columns?.length;
  $('back').disabled = busy || structure || !active.preview || active.offset === 0;
  $('next').disabled = busy || structure || !active.preview || !result?.more;
  $('page').textContent = 'Page ' + (structure ? 1 : Math.floor(active.offset / pageSize) + 1);
  $('result-count').textContent = !busy && result?.columns?.length ? result.rows.length + ' rows' : '';
  $('status').textContent = busy ? 'Working…' : active.error ? 'Query failed' : 'Ready';
  let content;
  let status = '';
  if (busy) content = showState('Working…', 'Waiting for the database', 'loading');
  else if (active.error) content = showState('Database operation failed', active.error, 'error');
  else if (result?.columns?.length) {
    content = resultTable(displayRows(), true);
    status = result.rows.length ? 'Returned ' + result.rows.length + ' rows' : 'No rows returned';
  } else if (result) {
    status = result.affected === undefined ? 'Statement completed' : result.affected + ' rows affected';
    content = showState(status);
  } else content = showState('No results yet', 'Run a query or select an object in the explorer.');
  if (status && active.elapsed > 0) status += '  ·  ' + active.elapsed.toFixed(0) + ' ms';
  if (!structure && result?.more && !active.preview) status += '  ·  first 500 rows';
  $('result-status').textContent = status;
  $('output').replaceChildren(content);
  $('output').scrollTop = 0;
  updateGrid();
}
function render() {
  renderTree();
  renderTabs();
  renderContext();
  renderResult();
}
function switchTab(tab) {
  if (!tab) return;
  $('welcome').hidden = true;
  if (tab !== active) {
    active.state = editor.state;
    active = tab;
    editor.setState(tab.state || editorState(tab.text));
    editor.dispatch({ effects: dialect.reconfigure(extensions()) });
    updatePosition(editor.state);
  }
  render();
}
function newTab(profile = connection(), database = active.database, item = active.object, preview = false) {
  const text = profile?.driver === 'mongo' ? '{}' : '';
  const tab = {
    connection: profile?.id,
    database,
    object: item,
    text,
    offset: 0,
    mode: 'results',
    label: preview ? item.name : 'Query ' + ++queryNumber,
    previewTab: preview,
  };
  tabs.push(tab);
  switchTab(tab);
  if (!preview) editor.focus();
  return tab;
}
function closeTab(tab) {
  if (tab.draft && !confirm('Discard pending changes?')) return;
  const index = tabs.indexOf(tab);
  tabs.splice(index, 1);
  if (tab !== active) return renderTabs();
  if (tabs.length) switchTab(tabs[Math.max(0, index - 1)]);
  else newTab();
}

async function perform(tab, operation) {
  if (tab.loading) return;
  tab.loading = true;
  tab.error = '';
  const start = performance.now();
  if (tab === active) {
    renderResult();
    renderContext();
  }
  try {
    const result = await operation();
    if (tab.mode === 'structure') tab.structure = result;
    else tab.result = result;
  } catch (error) {
    tab.error = error.message;
    if (tab.mode === 'structure') tab.structure = undefined;
    else tab.result = undefined;
  } finally {
    tab.loading = false;
    tab.elapsed = performance.now() - start;
    if (tab === active) {
      renderResult();
      renderContext();
    }
  }
}

function target(tab) {
  return {
    connection: tab.connection,
    database: tab.database,
    object: tab.object?.name,
    schema: tab.object?.schema,
  };
}
function runQuery() {
  const tab = active;
  if (tab.loading || !connection(tab)?.connected) return;
  const { from, to } = editor.state.selection.main;
  const query = (from === to ? editor.state.doc.toString() : editor.state.sliceDoc(from, to)).trim();
  if (!query) {
    toast('Enter a query first.');
    return;
  }
  if (tab.draft) return;
  if (
    tab.operation === 'command' &&
    !confirm('Execute this MongoDB command on ' + connection().name + ' / ' + tab.database + '?')
  )
    return;
  if (connection().driver === 'mongo' && tab.operation !== 'command' && !$('limit').checkValidity())
    return $('limit').reportValidity();
  tab.mode = 'results';
  tab.offset = 0;
  tab.preview = false;
  const entry = recordQuery(tab, query);
  perform(tab, async () => {
    if (tab.connection !== 'demo')
      return get(tab.operation || 'query', { ...target(tab), query, sort: tab.sort, limit: tab.limit });
    const normalize = (text) => text.replace(/\s/g, '').toLowerCase();
    if (normalize(query) === normalize(sampleQuery)) return revenueResults;
    const table = query.match(/^select\s+\*\s+from\s+(?:public\.)?(\w+)\s*;?$/i)?.[1]?.toLowerCase();
    if (Object.hasOwn(demoData, table)) return demoData[table];
    throw new Error('The demo runs its sample query. Connect to a database to execute your own queries.');
  }).then(() => {
    entry.status = (tab.error ? 'Failed' : 'Completed') + ' · ' + Math.round(tab.elapsed) + ' ms';
    if (sheet.open && sheet.classList.contains('query-history')) sheet.querySelector('input').oninput();
  });
}
function preview(tab, offset = 0) {
  if (tab.draft) {
    toast('Review or discard pending edits before refreshing.');
    return;
  }
  if (tab.loading) return;
  tab.offset = offset;
  tab.mode = 'results';
  tab.preview = true;
  perform(tab, () =>
    tab.connection === 'demo' ? demoData[tab.object.name] : get('preview', { ...target(tab), offset }),
  );
}
function selectObject(item) {
  const profile = connection();
  const database = active.database;
  const existing = tabs.find(
    (tab) =>
      tab.previewTab &&
      tab.connection === profile.id &&
      tab.database === database &&
      tab.object?.name === item.name &&
      tab.object?.schema === item.schema,
  );
  const tab = existing || newTab(profile, database, item, true);
  switchTab(tab);
  if (!existing) preview(tab);
}
async function loadObjects(profile, database) {
  if (!database || profile.id === 'demo') return;
  profile.objects.set(database, (await get('objects', { connection: profile.id, database })) || []);
}
async function selectDatabase(profile, database) {
  treeError = '';
  profile.opened = true;
  const existing = tabs.find(
    (tab) => tab.connection === profile.id && tab.database === database && !tab.previewTab,
  );
  if (existing) switchTab(existing);
  else newTab(profile, database, null);
  try {
    if (!profile.objects.has(database)) await loadObjects(profile, database);
  } catch (error) {
    treeError = error.message;
  }
  renderTree();
}
async function toggleConnection(profile) {
  if (connecting) return;
  if (profile.connected) {
    profile.opened = !profile.opened;
    if (profile.opened && active.connection !== profile.id) await selectDatabase(profile, profile.databases[0]);
    else renderTree();
    return;
  }
  await connect(profile);
}
async function connect(profile) {
  if (profile.id === 'demo') {
    profile.connected = true;
    profile.opened = true;
    return selectDatabase(profile, 'studio');
  }

  connecting = profile.id;
  treeError = '';
  renderTree();
  try {
    const response = await request('connect', { connection: profile.id });
    if (response.needsURI) {
      openConnection(profile, true);
      return;
    }
    profile.connected = true;
    profile.opened = true;
    profile.databases = [];
    profile.objects = new Map();
    profile.databases = (await get('databases', { connection: profile.id })) || [];
    const preferred = profile.databases.includes(response.defaultDB) ? response.defaultDB : profile.databases[0];
    await selectDatabase(profile, preferred);
  } catch (error) {
    profile.opened = true;
    treeError = error.message;
    toast(error.message);
  } finally {
    connecting = '';
    render();
  }
}

const form = $('connection-form');
const modal = $('connection-dialog');
const fields = form.elements;
const ports = { postgres: '5432', mysql: '3306', mongo: '27017' };
function showPanel(page) {
  for (const panel of form.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== page;
  for (const button of form.querySelectorAll('[data-page]'))
    button.setAttribute('aria-pressed', String(button.dataset.page === page));
}
function toggleFields(id, enabled) {
  const group = $(id);
  group.hidden = !enabled;
  group.disabled = !enabled;
}
function syncForm() {
  const structured = fields.mode.value === 'fields';
  toggleFields('fields-mode', structured);
  toggleFields('string-mode', !structured);
  $('auth-source').hidden = editDriver !== 'mongo';
  fields.authSource.disabled = editDriver !== 'mongo';
  toggleFields('ssh-options', fields.ssh.checked);
  const key = fields.method.value === 'key';
  toggleFields('ssh-key', key);
  $('ssh-password').hidden = key;
  fields.jumpPassword.disabled = key;
  toggleFields('tls-options', fields.tlsMode.value === 'verify');
}
for (const button of form.querySelectorAll('[data-page]')) button.onclick = () => showPanel(button.dataset.page);
for (const input of form.querySelectorAll('[data-path]')) {
  const row = node('span', 'file-field');
  input.replaceWith(row);
  const browse = iconButton('folder', 'Browse for ' + input.name, async (event) => {
    event.preventDefault();
    const file = await api.pickFile();
    if (file) input.value = file;
  });
  browse.type = 'button';
  row.append(input, browse);
}
form.onchange = syncForm;
form.addEventListener(
  'invalid',
  (event) => {
    if (event.target === form.querySelector(':invalid:is(input,select)'))
      showPanel(event.target.closest('section').dataset.panel);
  },
  true,
);
function chooseDriver(driver) {
  if (!fields.port.value || fields.port.value === ports[editDriver]) fields.port.value = ports[driver];
  editDriver = driver;
  $('uri-hint').textContent = engines[driver].sample;
  $('driver-options').replaceChildren(
    ...Object.entries(engines).map(([key, engine]) => {
      const button = node('button', 'button', engine.name);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(key === driver));
      button.onclick = () => chooseDriver(key);
      return button;
    }),
  );
  syncForm();
}
async function openConnection(profile, missing = false) {
  let config;
  try {
    config = profile && !missing ? await api.config(profile.id) : null;
  } catch (e) {
    toast(e.message);
    return;
  }
  editProfile = profile;
  form.reset();
  fields.name.value = profile?.name || '';
  $('form-title').textContent = profile ? 'Edit connection' : 'New connection';
  $('remove').hidden = !profile;
  $('form-feedback').classList.remove('error');
  $('form-feedback').textContent = profile && !config ? 'Re-enter connection details for this session.' : '';
  chooseDriver(profile?.driver || 'postgres');
  for (const [name, value] of Object.entries(config?.settings || {})) {
    if (name === 'ssh') fields.ssh.checked = value;
    else if (fields[name]) fields[name].value = value;
  }
  fields.mode.value = config?.uri ? 'string' : 'fields';
  fields.uri.value = config?.uri || '';
  syncForm();
  showPanel('general');
  modal.showModal();
}
async function submitConnection(save) {
  syncForm();
  if (!form.reportValidity()) return;
  const { name, mode, uri, ...settings } = Object.fromEntries(new FormData(form));
  settings.ssh = Boolean(settings.ssh);
  settings.timeout = Number(settings.timeout);
  settings.pool = Number(settings.pool);
  const profile = { id: editProfile?.id || crypto.randomUUID(), name: name.trim(), driver: editDriver };
  const feedback = $('form-feedback');
  if (!profile.name || (mode === 'string' && !uri.trim())) {
    feedback.textContent = 'Enter a name and connection details.';
    showPanel('general');
    return;
  }
  if (
    save &&
    editProfile &&
    tabs.some((tab) => tab.connection === profile.id) &&
    !confirm('Saving reconnects this profile and closes its tabs. Continue?')
  )
    return;
  const config = { uri: uri?.trim() || '', settings };
  feedback.classList.remove('error');
  feedback.textContent = 'Connecting…';
  for (const control of fields) control.disabled = true;
  try {
    await get('test', { driver: profile.driver, ...config });
    feedback.textContent = 'Connection successful';
    if (!save) return;
    const { persistent } = await api.save({ ...profile, ...config });
    if (editProfile) forgetTabs(profile.id);
    connections.set(profile.id, profile);
    modal.close();
    if (!persistent) toast('Keyring unavailable. Re-enter connection details after restart.');
    if (tabs.length) $('welcome').hidden = true;
    await connect(profile);
  } catch (error) {
    feedback.textContent = error.message;
    feedback.classList.add('error');
  } finally {
    for (const control of fields) control.disabled = false;
    syncForm();
  }
}
function forgetTabs(id, database) {
  tabs = tabs.filter((t) => t.connection !== id || (database !== undefined && t.database !== database));
  if (tabs.includes(active)) return render();
  if (tabs.length) return switchTab(tabs[0]);
  switchTab({ connection: 'demo', database: '', mode: 'results', text: '', offset: 0, empty: true });
  showConnections();
}
modal.oncancel = (event) => {
  if ($('save').disabled) event.preventDefault();
};
modal.onclose = () => {
  form.reset();
  if (!$('welcome').hidden) showConnections();
};
form.onsubmit = (event) => {
  event.preventDefault();
  submitConnection(true);
};
$('test').onclick = () => submitConnection(false);
$('remove').onclick = async () => {
  const { id, name } = editProfile;
  if (!confirm('Remove ' + name + ' and close its tabs?')) return;
  await api.remove(id);
  connections.delete(id);
  forgetTabs(id);
  modal.close();
};
$('create').onclick = () => openConnection();
$('shortcuts').onclick = () => $('shortcuts-dialog').showModal();
document.querySelectorAll('[data-close]').forEach((button) => {
  button.onclick = () => $(button.dataset.close).close();
});
$('run').onclick = runQuery;
$('new-query').onclick = () => newTab();
$('search').oninput = renderTree;
document.addEventListener('keydown', (event) => {
  if (
    event.key === '/' &&
    !event.target.isContentEditable &&
    event.target.tagName !== 'INPUT' &&
    !document.querySelector('dialog[open]')
  ) {
    event.preventDefault();
    $('search').focus();
  }
});
$('back').onclick = () => preview(active, Math.max(0, active.offset - pageSize));
$('next').onclick = () => preview(active, active.offset + pageSize);
$('refresh').onclick = async () => {
  const tab = active;
  const profile = connection();
  treeError = '';
  try {
    if (profile.id !== 'demo') {
      profile.databases = await get('databases', { connection: profile.id });
      await loadObjects(profile, tab.database);
    }
    if (tab.preview) preview(tab, tab.offset);
  } catch (error) {
    treeError = error.message;
  }
  renderTree();
};
$('result-view').onclick = () => {
  if (active.loading || active.mode === 'results') return;
  active.mode = 'results';
  active.error = '';
  renderResult();
};
$('structure-view').onclick = () => {
  const tab = active;
  if (tab.draft || tab.loading) return;
  tab.mode = 'structure';
  perform(tab, () =>
    tab.connection === 'demo'
      ? {
          columns: ['column_name', 'data_type'],
          rows: demoData[tab.object.name].columns.map((name, i) => [
            name,
            demoData[tab.object.name].types?.[i] ??
              (name.endsWith('id') ? 'integer' : name === 'created_at' ? 'timestamp' : 'text'),
          ]),
        }
      : get('structure', target(tab)),
  );
};
$('export').onclick = async () => {
  const result = active.mode === 'structure' ? active.structure : active.result;
  const quote = (value) => '"' + String(value == null ? '' : displayValue(value)).replaceAll('"', '""') + '"';
  const csv = [result.columns, ...result.rows].map((row) => row.map(quote).join(',')).join('\r\n');
  try {
    if (api) {
      if (await api.export(csv)) toast('CSV saved');
    } else {
      const link = node('a');
      link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      link.download = 'brrr-results.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }
  } catch (error) {
    toast(error.message);
  }
};
if (api)
  api
    .profiles()
    .then((profiles) => {
      for (const profile of profiles) connections.set(profile.id, profile);
      renderTree();
      if (!$('welcome').hidden) showConnections();
    })
    .catch((error) => toast(error.message));

$('mongo-mode').onchange = (event) => {
  active.operation = event.target.value;
  renderContext();
};
$('open-file').onclick = () => {
  const picker = node('input');
  picker.type = 'file';
  picker.accept = '.sql,.json,.txt';
  picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    const contents = await file.text();
    const tab = newTab();
    tab.label = file.name;
    editor.setState(editorState(contents));
    renderTabs();
  };
  picker.click();
};
$('save-file').onclick = async () => {
  const suffix = connection()?.driver === 'mongo' ? '.json' : '.sql';
  const text = editor.state.doc.toString();
  const link = node('a');
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  link.download = active.label.replace(/\.(sql|json|txt)$/i, '') + suffix;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

const sheet = $('sheet');
const defaults = {
  theme: 'System',
  size: 15,
  density: 'Compact',
  font: 'Geist Variable',
  mono: 'Geist Mono Variable',
  lines: true,
  highlight: true,
  motion: false,
};
const prefs = { ...defaults, ...JSON.parse(localStorage.getItem('appearance') || '{}') };
const systemDark = matchMedia('(prefers-color-scheme:dark)');
function applyPrefs() {
  const root = document.documentElement;
  root.classList.toggle('dark', prefs.theme === 'Dark' || (prefs.theme === 'System' && systemDark.matches));
  root.classList.toggle('quiet', prefs.motion);
  for (const [key, value] of Object.entries({
    size: prefs.size + 'px',
    font: prefs.font + ',sans-serif',
    mono: prefs.mono + ',monospace',
    height: prefs.density === 'Compact' ? '31px' : '41px',
    vertical: prefs.lines ? 'var(--line)' : 'transparent',
    lineFocus: prefs.highlight ? 'var(--hover)' : 'transparent',
  }))
    root.style.setProperty('--' + key, value);
  $('appearance').textContent = '☼　' + prefs.theme + ' ﹀';
  localStorage.setItem('appearance', JSON.stringify(prefs));
  editor.requestMeasure();
}
function action(label, handler, cls = 'button') {
  const b = node('button', cls, label);
  b.onclick = handler;
  return b;
}
function bar(...items) {
  const el = node('div', 'bar');
  el.append(...items);
  return el;
}
function dialog(title, kind = '') {
  sheet.className = kind;
  sheet.replaceChildren(
    bar(
      node('strong', '', title),
      iconButton('x', 'Close', () => sheet.close()),
    ),
  );
  if (!sheet.open) sheet.showModal();
  return sheet;
}
function toggle(label, value, change) {
  const el = node('label', 'bar'),
    box = node('input');
  box.type = 'checkbox';
  box.checked = value;
  box.onchange = () => change(box.checked);
  el.append(box, label);
  return el;
}
function preferences() {
  dialog('Preferences', 'preferences');
  const nav = node('nav'),
    body = node('div', 'settings');
  nav.append(
    action('☼　Appearance', preferences, 'current'),
    action(
      '⌨　Shortcuts',
      () => {
        sheet.close();
        $('shortcuts').click();
      },
      '',
    ),
  );
  const themes = bar(
    ...['Light', 'Dark', 'System'].map((name) =>
      action(
        name,
        () => {
          prefs.theme = name;
          applyPrefs();
          preferences();
        },
        'swatch ' + name + (prefs.theme === name ? ' chosen' : ''),
      ),
    ),
  );
  body.append(node('h3', '', 'Appearance'), themes);
  for (const [key, label, values] of [
    ['font', 'Interface font', ['Geist Variable', 'Inter Variable', 'system-ui']],
    ['mono', 'Editor font', ['Geist Mono Variable', 'IBM Plex Mono', 'monospace']],
    ['size', 'Editor size', [12, 13, 14, 15, 16, 17, 18, 20]],
    ['density', 'Row density', ['Compact', 'Comfortable']],
  ]) {
    const select = node('select');
    values.forEach((v) => select.add(new Option(String(v).replace(' Variable', ''), v)));
    select.value = prefs[key];
    select.onchange = () => {
      prefs[key] = select.value;
      applyPrefs();
    };
    body.append(bar(label, select));
  }
  for (const [key, label] of [
    ['highlight', 'Highlight current line'],
    ['lines', 'Show vertical grid lines'],
    ['motion', 'Reduce motion'],
  ])
    body.append(
      toggle(label, prefs[key], (v) => {
        prefs[key] = v;
        applyPrefs();
      }),
    );
  body.append(
    bar(
      action('Restore defaults', () => {
        Object.assign(prefs, defaults);
        applyPrefs();
        preferences();
      }),
      action('Done', () => sheet.close(), 'button primary'),
    ),
  );
  const wrap = node('div', 'split');
  wrap.append(nav, body);
  sheet.append(wrap);
}
function showConnections() {
  $('welcome').hidden = false;
  const list = $('choices');
  list.replaceChildren();
  let chosen;
  const choose = (p, b) => {
    chosen = p;
    list.querySelector('.current')?.classList.remove('current');
    b.classList.add('current');
  };
  $('enter').onclick = async () => {
    if (!chosen) return;
    if (tabs.length) $('welcome').hidden = true;
    if (!chosen.connected) await connect(chosen);
    else {
      chosen.opened = true;
      await selectDatabase(chosen, chosen.databases[0]);
    }
  };
  for (const p of connections.values()) {
    if (!p.name.toLowerCase().includes($('findProfile').value.toLowerCase())) continue;
    const b = action('', () => choose(p, b), 'profile');
    const label = node('div', '', p.name);
    label.append(node('small', '', engines[p.driver].name + (p.id === 'demo' ? ' · Sample data' : '')));
    b.append(icon('database'), label);
    b.ondblclick = () => $('enter').click();
    const row = bar(b);
    if (p.id !== 'demo')
      menuFor(row, p.name, [
        ['Edit connection', () => openConnection(p)],
        ...(p.connected ? [['Close connection', () => closeScope(p)]] : []),
      ]);
    list.append(row);
    if (!chosen) choose(p, b);
  }
  $('enter').disabled = !chosen;
}
function palette() {
  if (!tabs.length) {
    showConnections();
    $('findProfile').focus();
    return;
  }
  dialog('Search tables, queries, or actions…', 'palette');
  const field = node('input'),
    list = node('div', 'paletteList');
  field.placeholder = 'Search tables, queries, or actions…';
  sheet.firstChild.firstChild.replaceWith(field);
  sheet.append(list, bar('↑ ↓ Navigate　　 ↵ Open', connection().name));
  const entries = [
    ...tabs.map((t) => [t.label, () => switchTab(t), 'file']),
    ...(connection().objects?.get(active.database) || []).map((o) => [
      [o.schema, o.name].filter(Boolean).join('.'),
      () => selectObject(o),
      'table',
    ]),
    ['Connections', showConnections, 'database'],
    ['New connection', () => openConnection(), 'plus'],
    ...(active.database
      ? [
          [
            connection().driver === 'mongo' ? 'Create collection' : 'Create table',
            () => manage(connection(), active.database),
            'plus',
          ],
          ['Edit database', () => manage(connection(), active.database, null, true), 'database'],
          ['Close database', () => closeScope(connection(), active.database), 'x'],
          ['Close connection', () => closeScope(connection()), 'plug'],
          [
            'Edit connection',
            () => (connection().id === 'demo' ? editDemo(connection()) : openConnection(connection())),
            'database',
          ],
        ]
      : []),
    ...(active.object && active.object.kind.toLowerCase() !== 'view'
      ? [
          [
            connection().driver === 'mongo' ? 'Edit collection' : 'Edit table',
            () => manage(connection(), active.database, active.object),
            'table',
          ],
        ]
      : []),
    ...extraActions(connection(), active.database, active.object).map(([label, fn]) => [label, fn, 'table']),
    ['Query history', historyPanel, 'history'],
    ['New query', () => newTab(), 'plus'],
    ['Freeze current results', freeze, 'table'],
    ['Compare with checkpoint', compare, 'columns'],
    ['Open schema diagram', diagram, 'columns'],
    ['Preferences', preferences, 'panels'],
    ['Keyboard shortcuts', () => $('shortcuts').click(), 'keyboard'],
  ];
  let index;
  field.oninput = () => {
    index = 0;
    list.replaceChildren();
    for (const [label, fn, symbol] of entries
      .filter(([label]) => label.toLowerCase().includes(field.value.toLowerCase()))
      .slice(0, 100)) {
      const b = action(
        label,
        async () => {
          sheet.close();
          try {
            await fn();
          } catch (e) {
            toast(e.message);
          }
        },
        'tree-row',
      );
      b.prepend(icon(symbol));
      list.append(b);
    }
    list.firstChild?.classList.add('current');
  };
  field.onkeydown = (e) => {
    const rows = list.children;
    if (!rows.length) return;
    if (e.key === 'Enter') rows[index].click();
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      rows[index].classList.remove('current');
      index = (index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      rows[index].classList.add('current');
      rows[index].scrollIntoView({ block: 'nearest' });
    }
  };
  field.oninput();
  field.focus();
}
function editable() {
  return (
    active.preview &&
    active.mode === 'results' &&
    connection().driver !== 'mongo' &&
    active.object?.kind?.toLowerCase() !== 'view' &&
    !!active.result?.columns?.length &&
    !active.loading
  );
}
function displayRows() {
  if (active.mode === 'structure') return active.structure;
  const r = active.draft || active.result;
  if (connection().driver !== 'mongo' || r?.columns?.[0] !== 'Document') return r;
  const docs = r.rows.map(([text]) => JSON.parse(text));
  const columns = [...new Set(docs.flatMap((d) => Object.keys(d)))];
  if (!columns.length) return r;
  return { columns, rows: docs.map((d) => columns.map((c) => d[c])), docs };
}
function jsonTree(value, key) {
  if (!value || typeof value !== 'object') return node('pre', '', key + ': ' + displayValue(value));
  const branch = node('details');
  branch.open = key === 'Document';
  branch.append(node('summary', '', key));
  for (const [name, v] of Object.entries(value)) branch.append(jsonTree(v, name));
  return branch;
}
function selectRow(i, cell) {
  const r = displayRows();
  if (!r?.rows[i]) return;
  active.index = i;
  $('output').querySelector('.selected')?.classList.remove('selected');
  $('output').querySelector('.focused')?.classList.remove('focused');
  const row = $('output').querySelector('tbody').rows[i];
  row.classList.add('selected');
  cell?.classList.add('focused');
  const panel = $('inspector');
  if (panel.hidden) return;
  const doc = r.docs?.[i] || Object.fromEntries(r.columns.map((key, j) => [key, r.rows[i][j]]));
  const jsonText = JSON.stringify(doc, null, 2);
  const step = (n) => {
    const next = i + n;
    if (r.rows[next]) {
      selectRow(next);
      row.parentNode.rows[next].scrollIntoView({ block: 'nearest' });
    }
  };
  const close = () => {
    panel.hidden = true;
    active.inspect = false;
  };
  panel.replaceChildren(
    bar(
      node('strong', '', r.docs ? 'Document' : 'Record ' + (doc.id ?? i + 1)),
      action('↑', () => step(-1), ''),
      action('↓', () => step(1), ''),
      iconButton('x', 'Close inspector', close),
    ),
  );
  const content = node('div');
  function show(json) {
    content.replaceChildren();
    if (json) content.append(node('pre', '', jsonText));
    else
      for (const [name, value] of Object.entries(doc))
        content.append(node('small', '', name), node('pre', '', displayValue(value)));
  }
  panel.append(
    bar(
      action('Fields', () => show(false), ''),
      action('JSON', () => show(true), ''),
    ),
    content,
    action('Copy JSON', () => navigator.clipboard.writeText(jsonText)),
  );
  if (r.docs) {
    panel.append(action('Tree', () => content.replaceChildren(jsonTree(doc, 'Document'))));
    if (Object.hasOwn(doc, '_id') && active.operation !== 'command')
      panel.append(
        action('Edit document', () => {
          const t = newTab();
          t.operation = 'command';
          t.label = 'Edit document';
          const cmd = { update: t.object.name, updates: [{ q: { _id: { $eq: doc._id } }, u: doc, multi: false }] };
          editor.setState(editorState(JSON.stringify(cmd, null, 2)));
          render();
        }),
      );
  }
  show(!!r.docs);
}
function updateGrid() {
  const r = displayRows(),
    ok = !!r?.rows?.length && !active.loading && !active.error;
  $('addRow').hidden = !editable();
  $('inspect').disabled = !ok;
  $('compare').disabled = !ok || active.mode === 'structure';
  $('inspector').hidden = !ok || !(active.inspect ?? !!r?.docs);
  if (ok) selectRow(Math.min(active.index || 0, r.rows.length - 1));
  $('filterText').value = active.filter || '';
  $('filterText').hidden = !active.filter;
  filterRows();
  updatePending();
}
function filterRows() {
  const term = $('filterText').value.toLowerCase();
  active.filter = term;
  for (const row of $('output').querySelectorAll('tbody tr'))
    row.hidden = term && !row.textContent.toLowerCase().includes(term);
}
function editCell(cell, i, j) {
  if (cell.firstElementChild?.tagName === 'INPUT' || active.loading) return;
  const old = displayRows().rows[i][j],
    field = node('input');
  field.value = old ?? '';
  cell.replaceChildren(field);
  field.focus();
  field.select();
  field.onkeydown = (e) => {
    if (e.key === 'Escape') field.value = old ?? '';
    if (['Enter', 'Escape'].includes(e.key)) field.blur();
  };
  field.onblur = () => {
    if (field.value !== String(old ?? '')) {
      active.draft ??= structuredClone(active.result);
      active.draft.rows[i][j] = field.value;
    }
    const v = displayRows().rows[i][j];
    cell.textContent = displayValue(v);
    cell.title = cell.textContent;
    cell.classList.toggle('changed', v !== active.result.rows[i]?.[j]);
    updatePending();
    selectRow(i, cell);
  };
}
function changes() {
  const edits = [];
  active.draft?.rows.forEach((row, i) => {
    const original = active.result.rows[i],
      values = {};
    row.forEach((v, j) => {
      if (original ? v !== original[j] : v !== null)
        Object.defineProperty(values, active.result.columns[j], { value: v, enumerable: true });
    });
    if (!original || Object.keys(values).length)
      edits.push({
        i,
        values,
        before: original && Object.fromEntries(active.result.columns.map((key, j) => [key, original[j]])),
      });
  });
  return edits;
}
function discard() {
  delete active.draft;
  renderResult();
}
function updatePending() {
  const n = changes().length;
  if (!n && active.draft) {
    delete active.draft;
    renderResult();
    return;
  }
  $('pending').hidden = !n;
  if (n) {
    $('pending').replaceChildren(
      node('span', '', '●　' + n + ' pending change' + (n > 1 ? 's' : '')),
      action('Discard', discard),
      action('Review changes', review, 'button primary'),
    );
    for (const id of ['back', 'next', 'structure-view']) $(id).disabled = true;
  }
}
async function review() {
  const tab = active,
    edits = changes(),
    demo = tab.connection === 'demo';
  if (edits.some((e) => !Object.keys(e.values).length)) return toast('Enter at least one value for each new row.');
  dialog('Review changes', 'review');
  const body = node('div', 'reviewBody'),
    error = node('p', 'danger');
  body.append(
    node(
      'div',
      'current',
      [connection().name, tab.database, tab.object.schema, tab.object.name].filter(Boolean).join('　/　'),
    ),
  );
  for (const { before, values, i } of edits) {
    body.append(
      node('h3', '', before ? 'Update record ' + (before.id ?? i + 1) : 'Insert record'),
      resultTable({
        columns: ['Field', 'Before', 'After'],
        rows: Object.entries(values).map(([k, v]) => [k, before?.[k], v]),
      }),
    );
  }
  const commit = action(
    demo ? 'Apply to demo' : 'Commit changes',
    async () => {
      commit.disabled = true;
      sheet.oncancel = (e) => e.preventDefault();
      sheet.querySelectorAll('button,input').forEach((b) => (b.disabled = true));
      try {
        if (demo) {
          demoData[tab.object.name].rows = tab.draft.rows;
          tab.result = demoData[tab.object.name];
        } else await get('apply', { ...target(tab), edits });
        delete tab.draft;
        sheet.close();
        preview(tab, tab.offset);
      } catch (e) {
        error.textContent = e.message;
      } finally {
        sheet.oncancel = null;
        sheet.querySelectorAll('button,input').forEach((b) => (b.disabled = false));
        commit.disabled = true;
      }
    },
    'button primary',
  );
  commit.disabled = true;
  sheet.append(
    body,
    error,
    bar(
      action('Discard', () => {
        sheet.close();
        discard();
      }),
      action('Back', () => sheet.close()),
      commit,
    ),
  );
  if (demo) {
    const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
    const statements = edits.map(({ values, before }) => {
      const table = 'public.' + tab.object.name;
      const fields = Object.keys(values);
      return before
        ? 'UPDATE ' +
            table +
            '\nSET ' +
            fields.map((k) => k + ' = ' + quote(values[k])).join(', ') +
            '\nWHERE ' +
            Object.keys(before)
              .map((k) => k + ' = ' + quote(before[k]))
              .join(' AND ') +
            ';'
        : 'INSERT INTO ' +
            table +
            ' (' +
            fields.join(', ') +
            ') VALUES (' +
            Object.values(values).map(quote).join(', ') +
            ');';
    });
    body.append(node('h3', '', 'SQL preview · Demo'), node('pre', '', statements.join('\n')));
  }
  if (!demo) {
    try {
      const sql = await get('plan', { ...target(tab), edits });
      if (!body.isConnected) return;
      body.append(node('h3', '', 'SQL preview'), node('pre', '', sql));
    } catch (e) {
      error.textContent = e.message;
      return;
    }
  }
  body.append(
    toggle(
      demo ? 'Apply to sample data for this session' : 'I confirm these database changes',
      false,
      (v) => (commit.disabled = !v),
    ),
  );
}
function freeze() {
  if (!active.result?.rows?.length) return toast('Run a query first');
  active.checkpoint = structuredClone(active.result);
  active.frozen = new Date().toLocaleTimeString();
  toast('Checkpoint saved');
}
function compare() {
  const r = active.result,
    b = active.checkpoint;
  if (!r?.rows) return toast('Run a query first');
  dialog('Freeze & Compare', 'compare');
  if (!b) {
    sheet.append(
      bar(
        'Save these results, then run the query again.',
        action(
          'Save checkpoint',
          () => {
            freeze();
            sheet.close();
          },
          'button primary',
        ),
      ),
    );
    return;
  }
  const key = node('select'),
    output = node('div', 'output');
  r.columns.forEach((c) => {
    if (b.columns.includes(c)) key.add(new Option(c, c));
  });
  if (r.columns.includes('id')) key.value = 'id';
  function draw() {
    const rows = [],
      fields = [...new Set([...r.columns, ...b.columns])];
    function byKey(data) {
      return new Map(
        data.rows.map((row) => [
          JSON.stringify(row[data.columns.indexOf(key.value)]),
          Object.fromEntries(data.columns.map((c, i) => [c, row[i]])),
        ]),
      );
    }
    const old = byKey(b),
      latest = byKey(r);
    if (!key.value || old.size !== b.rows.length || latest.size !== r.rows.length) {
      output.textContent = 'Select a common column with unique values.';
      return;
    }
    for (const id of new Set([...old.keys(), ...latest.keys()])) {
      const a = old.get(id),
        z = latest.get(id);
      if (!a || !z) rows.push([a ? 'Removed' : 'Added', JSON.parse(id), '—', a, z]);
      else
        for (const field of fields)
          if (JSON.stringify(a[field]) !== JSON.stringify(z[field]))
            rows.push(['Edited', JSON.parse(id), field, a[field], z[field]]);
    }
    output.replaceChildren(
      resultTable({ columns: ['Change', key.value, 'Field', 'Baseline', 'Latest'], rows }),
      bar(rows.length + ' changes'),
    );
  }
  key.onchange = draw;
  sheet.append(
    bar(
      'Baseline · ' + active.frozen + '　→　Latest',
      'Match by',
      key,
      action(
        'Save checkpoint',
        () => {
          freeze();
          compare();
        },
        'button primary',
      ),
    ),
    output,
  );
  draw();
}
async function diagram() {
  const tab = active,
    profile = connection();
  if (profile.driver === 'mongo') return toast('Schema diagrams require a SQL database.');
  dialog('Schema diagram　 /　' + tab.database, 'diagram');
  const canvas = node('div', 'canvas'),
    viewport = node('div', 'viewport');
  viewport.append(canvas);
  let zoom = 1;
  function scale(delta) {
    zoom = Math.min(2, Math.max(0.4, zoom + delta));
    canvas.style.zoom = zoom;
  }
  sheet.append(
    bar(
      tab.object?.schema || tab.database,
      action('−', () => scale(-0.1)),
      action('+', () => scale(0.1)),
      action('Auto layout', diagram),
    ),
    viewport,
  );
  try {
    const items = (profile.objects?.get(tab.database) || []).filter(
      (o) => !tab.object?.schema || o.schema === tab.object.schema,
    );
    const data =
      profile.id === 'demo'
        ? items.map((o) => [
            o.name,
            demoData[o.name].columns.map((c) => [
              c,
              c.endsWith('id') ? 'integer' : 'text',
              c.endsWith('_id') ? c.slice(0, -3) + 's' : null,
            ]),
          ])
        : await get('diagram', { ...target(tab), schema: tab.object?.schema || items[0]?.schema });
    const cards = new Map();
    for (const [name, fields] of data) {
      const card = node('div', 'card'),
        item = items.find((x) => x.name === name);
      cards.set(name, card);
      card.append(
        action(
          '⊞　' + name,
          () => {
            if (item) {
              sheet.close();
              selectObject(item);
            }
          },
          '',
        ),
      );
      for (const [field, type, ref] of fields)
        card.append(bar((ref ? '↗　' : '#　') + field, node('small', '', type)));
      canvas.append(card);
    }
    if (!data.length) canvas.textContent = 'Select a schema with tables first.';
    for (const [name, fields] of data)
      for (const [field, , ref] of fields) {
        const from = cards.get(name),
          to = cards.get(ref);
        if (!to) continue;
        const x = from.offsetLeft + from.offsetWidth / 2,
          y = from.offsetTop + from.offsetHeight / 2;
        const dx = to.offsetLeft + to.offsetWidth / 2 - x,
          dy = to.offsetTop + to.offsetHeight / 2 - y;
        const line = node('div', 'relation');
        line.title = name + '.' + field + ' → ' + ref;
        Object.assign(line.style, {
          left: x + 'px',
          top: y + 'px',
          width: Math.hypot(dx, dy) + 'px',
          transform: 'rotate(' + Math.atan2(dy, dx) + 'rad)',
        });
        canvas.append(line);
      }
  } catch (e) {
    canvas.textContent = e.message;
  }
}
function initWorkspace() {
  const main = document.querySelector('.main'),
    handle = $('resize');
  handle.onpointerdown = (e) => handle.setPointerCapture(e.pointerId);
  handle.onpointermove = (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    const height = Math.max(160, Math.min(main.clientHeight - 176, e.clientY - main.getBoundingClientRect().top));
    main.style.setProperty('--editorHeight', height + 'px');
  };
  handle.ondblclick = () => main.style.removeProperty('--editorHeight');
  window.addEventListener('resize', () => main.style.removeProperty('--editorHeight'));
  $('findProfile').onkeydown = (e) => {
    if (e.key === 'Enter') $('enter').click();
  };

  editor.dispatch({ selection: { anchor: sampleQuery.length } });
  $('commands').querySelector('kbd').textContent = mac ? '⌘ K' : 'Ctrl K';
  applyPrefs();
  systemDark.onchange = applyPrefs;
  $('home').onclick = $('manager').onclick = showConnections;
  $('welcomeNew').onclick = () => openConnection();
  $('findProfile').oninput = showConnections;
  $('reopen').checked = localStorage.getItem('launch') !== 'manager';
  $('reopen').onchange = () => localStorage.setItem('launch', $('reopen').checked ? 'workspace' : 'manager');
  if (!$('reopen').checked) showConnections();
  $('prefs').onclick = $('appearance').onclick = preferences;
  $('side').onclick = () => document.body.classList.toggle('collapsed');
  $('commands').onclick = palette;
  $('prevTab').onclick = () => switchTab(tabs[(tabs.indexOf(active) + tabs.length - 1) % tabs.length]);
  $('nextTab').onclick = () => switchTab(tabs[(tabs.indexOf(active) + 1) % tabs.length]);
  $('diagram').onclick = diagram;
  $('newDocument').onclick = () => {
    const command = { insert: active.object.name, documents: [{}] };
    const t = newTab();
    t.operation = 'command';
    t.label = 'Add document';
    editor.setState(editorState(JSON.stringify(command, null, 2)));
    render();
  };
  $('inspect').onclick = () => {
    active.inspect = $('inspector').hidden;
    updateGrid();
  };
  $('filter').onclick = () => {
    const field = $('filterText');
    field.hidden = !field.hidden;
    if (field.hidden) {
      field.value = '';
      filterRows();
    } else field.focus();
  };
  $('filterText').oninput = filterRows;
  $('compare').onclick = compare;
  $('addRow').onclick = () => {
    active.draft ??= structuredClone(active.result);
    active.draft.rows.push(active.result.columns.map(() => null));
    active.index = active.draft.rows.length - 1;
    active.filter = '';
    renderResult();
    const cell = $('output').querySelector('tbody tr:last-child td:nth-child(2)');
    cell.scrollIntoView();
    cell.ondblclick();
  };
  $('sort').oninput = (e) => (active.sort = e.target.value);
  $('limit').oninput = (e) => (active.limit = Number(e.target.value));
  $('format').onclick = () => {
    const text = editor.state.doc.toString();
    try {
      editor.dispatch({
        changes: {
          from: 0,
          to: text.length,
          insert:
            connection().driver === 'mongo'
              ? JSON.stringify(JSON.parse(text), null, 2)
              : format(text, {
                  language: connection().driver === 'postgres' ? 'postgresql' : 'mysql',
                  keywordCase: 'upper',
                }),
        },
      });
    } catch (e) {
      toast(e.message);
    }
  };
  $('explain').onclick = () => {
    const query = editor.state.doc.toString();
    const t = newTab();
    t.label = 'Explain';
    editor.setState(editorState('EXPLAIN ' + query));
    renderTabs();
  };
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape' && tabs.length) $('welcome').hidden = true;
    if (!$('welcome').hidden && e.key === 'f' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      $('findProfile').focus();
      return;
    }
    if (!e.metaKey && !e.ctrlKey) return;
    const fn = {
      k: palette,
      h: e.shiftKey ? historyPanel : null,
      ',': preferences,
      f: e.shiftKey ? freeze : null,
      d: e.shiftKey ? compare : null,
    }[e.key.toLowerCase()];
    if (fn) {
      e.preventDefault();
      fn();
    }
  });
}
const menu = node('div', 'object-menu');
menu.popover = 'auto';
menu.onkeydown = (e) => {
  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  e.preventDefault();
  const options = Array.from(menu.querySelectorAll('button'));
  const index = options.indexOf(document.activeElement);
  options[(index + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length].focus();
};
document.body.append(menu);

function menuFor(row, label, entries) {
  function open(event) {
    event.preventDefault();
    const { right, bottom } = button.getBoundingClientRect();
    menu.replaceChildren(
      node('small', '', label),
      ...entries.map(([title, fn]) =>
        action(
          title,
          async () => {
            menu.hidePopover();
            try {
              await fn();
            } catch (e) {
              toast(e.message);
            }
          },
          '',
        ),
      ),
    );
    for (const b of menu.querySelectorAll('button'))
      if (b.textContent.startsWith('Drop ')) b.dataset.danger = 'true';
    menu.showPopover();
    const context = event.type === 'contextmenu';
    menu.style.left =
      Math.max(6, Math.min(innerWidth - menu.offsetWidth - 6, context ? event.clientX : right - 24)) + 'px';
    menu.style.top =
      Math.max(6, Math.min(innerHeight - menu.offsetHeight - 6, context ? event.clientY : bottom)) + 'px';
    menu.querySelector('button').focus();
  }
  const button = iconButton('dots', 'Actions for ' + label, open);
  button.setAttribute('aria-haspopup', 'true');
  row.append(button);
  row.oncontextmenu = open;
}
function aliasKey(p, db) {
  return JSON.stringify(['databaseLabel', p.id, db]);
}
function databaseLabel(p, db) {
  return localStorage.getItem(aliasKey(p, db)) || db;
}
function closeScope(p, db) {
  const closing = tabs.filter((t) => t.connection === p.id && (db === undefined || t.database === db));
  if (closing.some((t) => t.loading) || connecting) return toast('Wait for the current operation to finish.');
  const scope = db === undefined ? 'connection ' + p.name : 'database ' + db;
  if (
    closing.length &&
    !confirm(
      'Close ' +
        scope +
        ' and ' +
        closing.length +
        ' tab(s)? Unsaved queries and pending edits will be discarded.',
    )
  )
    return;
  return finishClose(p, db);
}
async function finishClose(p, db) {
  if (db === undefined) {
    if (p.id !== 'demo') await get('disconnect', { connection: p.id });
    p.connected = false;
    p.opened = false;
    if (p.id !== 'demo') {
      p.objects.clear();
      p.databases = [];
    }
  } else if (p.id !== 'demo') p.objects.delete(db);
  forgetTabs(p.id, db);
}
function textField(value = '', placeholder = '') {
  const input = node('input');
  input.value = value;
  input.placeholder = placeholder;
  return input;
}
function dropdown(values) {
  const select = node('select');
  for (const [value, label] of values.map((v) => (Array.isArray(v) ? v : [v, v])))
    select.add(new Option(label, value));
  return select;
}
function editDemo(profile) {
  dialog('Edit connection', 'manage');
  const name = textField(profile.name);
  sheet.append(
    bar('Sample profile name', name),
    bar(
      'Session only',
      action(
        'Save',
        () => {
          if (!name.value.trim()) return name.focus();
          profile.name = name.value.trim();
          sheet.close();
          render();
        },
        'button primary',
      ),
    ),
  );
}
function columnEditor(container, creating) {
  const name = textField('', 'Column name'),
    type = dropdown(types[creating.driver]),
    required = node('input'),
    key = node('input');
  required.type = key.type = 'checkbox';
  const row = bar(name, type);
  function check(input, label) {
    const l = node('label');
    l.append(input, label);
    return l;
  }
  row.append(check(required, 'Required'));
  if (creating.multi) {
    row.append(
      check(key, 'Key'),
      iconButton('x', 'Remove column', () => row.remove()),
    );
    key.onchange = () => {
      required.disabled = key.checked;
      if (key.checked) required.checked = true;
    };
  }
  row.read = () => ({ name: name.value.trim(), type: type.value, required: required.checked, key: key.checked });
  container.append(row);
  return { name, type, key, required };
}
async function manage(p, db, item = null, database = false, defaultSchema) {
  const driver = p.driver,
    mongo = driver === 'mongo',
    demo = p.id === 'demo';
  const scope = { connection: p.id, database: db };
  const title = database ? 'Edit database' : (item ? 'Edit ' : 'Create ') + (mongo ? 'collection' : 'table');
  dialog(title, 'manage');
  const body = node('div', 'manageBody'),
    formArea = node('div'),
    summary = node('pre'),
    error = node('div', 'danger');
  const submit = action('Review', reviewChange, 'button primary'),
    back = action('Cancel', () => sheet.close());
  body.append(
    node('small', '', [p.name, db, item?.schema, item?.name].filter(Boolean).join('　/　')),
    formArea,
    summary,
    error,
  );
  sheet.append(body, bar(back, submit));
  summary.hidden = true;
  const name = textField(item?.name || '', mongo ? 'Collection name' : 'Table name');
  const schema = textField(
    item?.schema ||
      defaultSchema ||
      (active.connection === p.id && active.database === db && active.object?.schema) ||
      'public',
  );
  const columns = node('div', 'columnList'),
    alias = textField(localStorage.getItem(aliasKey(p, db)) || '', db);
  const operation = dropdown([
    ['rename', 'Rename table'],
    ['add', 'Add column'],
    ['column', 'Rename column'],
  ]);
  let field, originalValue, selectedColumn;
  function tableFields() {
    const kind = operation.value;
    formArea.replaceChildren(bar('Operation', operation));
    columns.replaceChildren();
    if (kind === 'add') {
      columnEditor(columns, { driver });
      formArea.append(columns);
      return;
    }
    if (kind === 'column') formArea.append(bar('Column', selectedColumn));
    name.value = kind === 'rename' ? item.name : '';
    name.placeholder = kind === 'rename' ? 'New table name' : 'New column name';
    formArea.append(bar('New name', name));
  }
  try {
    if (database) {
      formArea.append(
        bar('Display name', alias),
        node('small', '', 'Saved on this device. The database name on the server stays unchanged.'),
      );
      if (!mongo && !demo) {
        submit.disabled = true;
        const query =
          driver === 'postgres'
            ? 'SELECT datconnlimit FROM pg_database WHERE datname=current_database()'
            : 'SELECT DEFAULT_CHARACTER_SET_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=DATABASE()';
        const data = await get('query', { ...scope, query });
        originalValue = String(data.rows[0][0]);
        field =
          driver === 'postgres' ? textField(originalValue) : dropdown([...new Set([originalValue, ...charsets])]);
        formArea.append(
          bar(driver === 'postgres' ? 'Connection limit' : 'Default character set', field),
          node(
            'small',
            '',
            driver === 'postgres'
              ? 'Use -1 for unlimited connections.'
              : 'Applies to new tables. Existing data is not converted.',
          ),
        );
        submit.disabled = false;
      }
    } else if (mongo) {
      formArea.append(bar('Collection name', name));
    } else if (!item) {
      if (driver === 'postgres') formArea.append(bar('Schema', schema));
      formArea.append(
        bar('Table name', name),
        node('h3', '', 'Columns'),
        columns,
        action('+ Add column', () => columnEditor(columns, { driver, multi: true })),
      );
      const first = columnEditor(columns, { driver, multi: true });
      first.name.value = 'id';
      first.key.click();
    } else {
      submit.disabled = true;
      const names = demo
        ? demoData[item.name].columns
        : (await get('structure', { ...scope, schema: item.schema, object: item.name })).rows.map((r) => r[0]);
      selectedColumn = dropdown(names);
      operation.onchange = tableFields;
      tableFields();
      submit.disabled = false;
    }
    formArea.querySelector('input,select')?.focus();
  } catch (e) {
    error.textContent = e.message;
    submit.disabled = true;
  }
  function reviewChange() {
    error.textContent = '';
    try {
      const kind = database ? 'database' : !item ? 'create' : mongo ? 'rename' : operation.value;
      const change = {
        kind,
        name: database ? field?.value.trim() : name.value.trim(),
        schema: schema.value.trim(),
        original: item?.name,
        column: selectedColumn?.value,
        columns: Array.from(columns.children, (row) => row.read()),
      };
      const related = tabs.filter(
        (t) =>
          t.connection === p.id &&
          t.database === db &&
          item &&
          t.object?.name === item.name &&
          t.object?.schema === item.schema,
      );
      if (related.some((t) => t.draft || t.loading))
        throw Error('Finish pending edits and queries on this table first.');
      if ((kind === 'rename' && change.name === item.name) || (kind === 'column' && change.name === change.column))
        throw Error('Choose a different name.');
      let sql, command;
      if (database && change.name === originalValue) {
        if (alias.value.trim() === (localStorage.getItem(aliasKey(p, db)) || ''))
          throw Error('No changes to save.');
      } else if (mongo) {
        if (!change.name || /[\0$]/.test(change.name)) throw Error('Enter a valid collection name.');
        command = item
          ? { renameCollection: db + '.' + item.name, to: db + '.' + change.name, dropTarget: false }
          : { create: change.name };
      } else {
        sql = schemaStatement(driver, db, change);
        if (demo && change.schema !== 'public') throw Error('The demo uses the public schema.');
      }
      summary.textContent = [
        demo && !database ? 'Demo only · Changes last for this session.' : '',
        database ? 'Display name: ' + (alias.value.trim() || db) : '',
        sql || (command && JSON.stringify(command, null, 2)),
      ]
        .filter(Boolean)
        .join('\n\n');
      summary.hidden = false;
      formArea.hidden = true;
      back.textContent = 'Back';
      back.onclick = () => {
        summary.hidden = true;
        formArea.hidden = false;
        error.textContent = '';
        submit.textContent = 'Review';
        submit.onclick = reviewChange;
        back.textContent = 'Cancel';
        back.onclick = () => sheet.close();
      };
      submit.textContent = sql || command ? 'Apply changes' : 'Save display name';
      submit.onclick = async () => {
        const controls = sheet.querySelectorAll('button');
        controls.forEach((b) => (b.disabled = true));
        sheet.oncancel = (e) => e.preventDefault();
        let applied = false;
        try {
          if (demo && !database) applyDemo(change);
          else if (sql) await get('query', { ...scope, query: sql });
          else if (command) {
            const result = await get('command', {
              ...scope,
              database: item ? 'admin' : db,
              query: JSON.stringify(command),
            });
            const reply = JSON.parse(result.rows[0][0]);
            if (reply.writeConcernError) throw Error(reply.writeConcernError.errmsg);
          }
          applied = true;
          if (database) {
            localStorage.setItem(aliasKey(p, db), alias.value.trim());
            render();
          } else {
            await loadObjects(p, db);
            const targetName = kind === 'rename' || kind === 'create' ? change.name : item.name;
            const updated = p.objects
              .get(db)
              .find((o) => o.name === targetName && (driver !== 'postgres' || o.schema === change.schema));
            if (!updated) throw Error('Object missing from refreshed explorer.');
            for (const t of related) {
              t.object = updated;
              t.structure = undefined;
              if (t.previewTab) {
                t.label = targetName;
                preview(t);
              } else if (t.mode === 'structure') t.mode = 'results';
            }
            $('search').value = '';
            if (kind === 'create') {
              if (active.connection !== p.id || active.database !== db) await selectDatabase(p, db);
              selectObject(updated);
            }
            render();
          }
          sheet.close();
          toast(title + ' saved');
        } catch (e) {
          if (applied) {
            sheet.close();
            toast('Saved. Refresh explorer: ' + e.message);
          } else error.textContent = e.message;
        } finally {
          sheet.oncancel = null;
          controls.forEach((b) => (b.disabled = false));
        }
      };
    } catch (e) {
      error.textContent = e.message;
    }
  }
}
function applyDemo(change) {
  const { kind, name, original, columns, column } = change;
  if ((kind === 'rename' || kind === 'create') && Object.hasOwn(demoData, name))
    throw Error('Table already exists.');
  if (kind === 'create') {
    const names = columns.map((c) => c.name);
    if (new Set(names).size !== names.length) throw Error('Column names must be unique.');
    Object.defineProperty(demoData, name, {
      value: { columns: names, rows: [], types: columns.map((c) => c.type) },
      configurable: true,
      writable: true,
      enumerable: true,
    });
    demoObjects.push({ name, schema: 'public', kind: 'BASE TABLE' });
    return;
  }
  const data = demoData[original];
  if (kind === 'rename') {
    Object.defineProperty(demoData, name, { value: data, configurable: true, writable: true, enumerable: true });
    delete demoData[original];
    demoObjects.find((o) => o.name === original).name = name;
    return;
  }
  if (data.columns.includes(kind === 'add' ? columns[0].name : name)) throw Error('Column already exists.');
  if (kind === 'column') data.columns[data.columns.indexOf(column)] = name;
  if (kind === 'add') {
    if (columns[0].required && data.rows.length) throw Error('A required column needs a value for existing rows.');
    data.columns.push(columns[0].name);
    data.types?.push(columns[0].type);
    for (const row of data.rows) row.push(null);
  }
}

function relatedTabs(scope) {
  return tabs.filter(
    (t) =>
      t.connection === scope.connection &&
      t.database === scope.database &&
      t.object?.schema === scope.schema &&
      t.object?.name === scope.object,
  );
}
function guard(scope) {
  if (relatedTabs(scope).some((t) => t.draft || t.loading))
    throw Error('Finish pending edits and queries on this table first.');
}
async function refreshTable(profile, scope, change) {
  const related = relatedTabs(scope);
  if (change.kind === 'drop') {
    tabs = tabs.filter((t) => !related.includes(t) || !t.previewTab);
    for (const t of related) {
      t.object = null;
      t.structure = undefined;
      t.mode = 'results';
    }
    if (!tabs.includes(active)) {
      const neighbour = tabs.findLast((t) => t.connection === scope.connection && t.database === scope.database);
      if (neighbour) switchTab(neighbour);
      else newTab(profile, scope.database, null);
    }
  } else if (change.kind !== 'duplicate') {
    for (const t of related) {
      t.structure = undefined;
      if (t.previewTab) preview(t);
      else if (t.mode === 'structure') t.mode = 'results';
    }
  }
  await loadObjects(profile, scope.database);
  if (change.kind === 'duplicate') {
    $('search').value = '';
    const copy = profile.objects
      .get(scope.database)
      ?.find((o) => o.name === change.name && o.schema === scope.schema);
    if (copy) selectObject(copy);
  }
  render();
}
const extraActions = tableTools({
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
  guard,
  refresh: refreshTable,
});
const recent = [];
function recordQuery(tab, query) {
  const entry = {
    query,
    profile: connection(tab).name,
    driver: connection(tab).driver,
    ...target(tab),
    operation: tab.operation,
    sort: tab.sort,
    limit: tab.limit,
    when: new Date(),
    status: 'Running',
  };
  recent.unshift(entry);
  recent.length = Math.min(100, recent.length);
  return entry;
}
function historyPanel() {
  dialog('Query history', 'query-history');
  const filter = textField('', 'Search query, database or connection'),
    list = node('div', 'historyList');
  const clear = action('Clear history', () => {
    recent.length = 0;
    draw();
  });
  sheet.append(bar(filter, clear), list, bar('Last 100 runs · This session only'));
  function draw() {
    list.replaceChildren();
    for (const entry of recent) {
      if (
        ![entry.profile, entry.database, entry.query].join(' ').toLowerCase().includes(filter.value.toLowerCase())
      )
        continue;
      const card = node('section');
      const open = action('Open in new tab', async () => {
        const profile = connections.get(entry.connection);
        if (!profile?.connected || profile.driver !== entry.driver || !profile.databases?.includes(entry.database))
          return;
        try {
          if (!profile.objects.has(entry.database)) await loadObjects(profile, entry.database);
          const item = profile.objects
            .get(entry.database)
            ?.find((o) => o.name === entry.object && o.schema === entry.schema);
          if (!card.isConnected) return;
          sheet.close();
          profile.opened = true;
          const t = newTab(profile, entry.database, item ?? null);
          Object.assign(t, { operation: entry.operation, sort: entry.sort, limit: entry.limit });
          editor.setState(editorState(entry.query));
          render();
          editor.focus();
        } catch (e) {
          card.append(node('small', 'danger', e.message));
        }
      });
      const profile = connections.get(entry.connection);
      open.disabled =
        !profile?.connected || profile.driver !== entry.driver || !profile.databases?.includes(entry.database);
      if (open.disabled) open.title = 'Reconnect to the original database first';
      card.append(
        bar(
          node(
            'strong',
            '',
            [entry.profile, entry.database, entry.driver === 'mongo' && entry.object]
              .filter(Boolean)
              .join('  /  '),
          ),
          entry.when.toLocaleTimeString(),
        ),
        node('pre', '', entry.query),
        bar(
          entry.status,
          action('Copy', () => navigator.clipboard.writeText(entry.query)),
          open,
        ),
      );
      list.append(card);
    }
    if (!list.children.length)
      list.append(node('small', '', recent.length ? 'No matching queries.' : 'Run a query to see it here.'));
    clear.disabled = !recent.length;
  }
  filter.oninput = draw;
  draw();
  filter.focus();
}
$('history').onclick = historyPanel;

initWorkspace();
render();
