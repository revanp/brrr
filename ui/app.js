import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-mono/latin-400.css';
import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { sql, PostgreSQL, MySQL } from '@codemirror/lang-sql';
import { json } from '@codemirror/lang-json';

const paths = {
  bolt: '<path d="m13 2-9 12h7l-1 8 10-12h-7l1-8z"/>',
  panels: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m0-11h12"/>',
  keyboard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M14 13h.01M18 13h.01M8 16h8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14-5L3 9m0-5v5h5m-4 4a8 8 0 0 0 14 5l3-3m0 5v-5h-5"/>',
  database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>', left: '<path d="m15 6-6 6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>',
  code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18"/>',
  play: '<path fill="currentColor" d="m8 5 11 7-11 7z"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M3 14h18M10 9v11"/>',
  columns: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m6-16v16"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/>',
  plug: '<path d="M9 3v5m6-5v5M7 8h10v3a5 5 0 0 1-10 0zm5 8v5"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 13h6m-6 4h6"/>',
  dots: '<path d="M5 12h.01m6.99 0h.01m6.99 0h.01" stroke-width="4"/>',
  folder: '<path d="M3 6h7l2 2h9v12H3z"/>'
};

const $ = (id) => document.getElementById(id);
function icon(name) {
  const span = document.createElement('span');
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' + paths[name] + '</svg>';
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
  mongo: { name: 'MongoDB', short: 'MDB', sample: 'mongodb://localhost:27017' }
};
const sampleQuery = [
  '-- Browse the most recent customers',
  'SELECT id, name, email, plan, status, created_at',
  'FROM public.customers',
  'ORDER BY created_at DESC',
  'LIMIT 100;'
].join('\n');
const demoRows = [
  ['1048','Olivia Chen','olivia@northstar.io','Team','active','2025-06-18 09:42:16'],
  ['1047','Mateo Rivera','mateo@madeby.studio','Pro','active','2025-06-18 08:23:51'],
  ['1046','Amara Okafor','amara@fieldwork.co','Free','pending','2025-06-17 17:58:04'],
  ['1045','Noah Williams','noah@papertrail.io','Team','active','2025-06-17 15:30:22'],
  ['1044','Sofia Nguyen','sofia@offgrid.design','Pro','active','2025-06-17 12:16:38'],
  ['1043','Isabella Rossi','isabella@arcandline.com','Free','archived','2025-06-16 21:40:12'],
  ['1042','Jayden Patel','jayden@parallel.dev','Pro','active','2025-06-16 18:05:44'],
  ['1041','Mina Park','mina@daybreak.so','Team','pending','2025-06-16 14:54:09'],
  ['1040','Theo Martin','theo@formless.io','Free','active','2025-06-16 11:06:23'],
  ['1039','Aisha Hassan','aisha@commonroom.co','Pro','active','2025-06-15 12:15:33']
];
const demoResults = { columns: ['id','name','email','plan','status','created_at'], rows: demoRows };
const demoObjects = ['customers', 'orders', 'products', 'subscriptions', 'invoices', 'customer_activity'].map((name) => ({ name, schema: 'public', kind: name === 'customer_activity' ? 'VIEW' : 'BASE TABLE' }));
const demoData = {
  customers: demoResults,
  orders: { columns: ['id', 'customer_id', 'total', 'status'], rows: [[312,1048,128,'active'],[311,1044,52,'pending']] },
  products: { columns: ['id', 'name', 'price'], rows: [[1,'Team',49],[2,'Pro',19]] },
  subscriptions: { columns: ['id', 'customer_id', 'plan'], rows: [[51,1048,'Team'],[50,1047,'Pro']] },
  invoices: { columns: ['id', 'order_id', 'total'], rows: [[21,312,128],[20,311,52]] },
  customer_activity: { columns: ['customer_id', 'event'], rows: [[1048,'signed_up'],[1047,'upgraded']] }
};
const connections = new Map([['demo', { id:'demo', name:'Studio Demo', driver:'postgres', connected:true, opened:true, databases:['studio'], objects:new Map([['studio', demoObjects]]) }]]);
const initial = { connection:'demo', database:'studio', object:demoObjects[0], text:sampleQuery, label:'Query 1', result:demoResults, elapsed:0, offset:0, mode:'results' };
let tabs = [initial];
let active = initial;
let queryNumber = 1;
let treeError = '';
let connecting = '';
let editProfile;
let editDriver;
let toastTimer;
const pageSize = 500;

const dialect = new Compartment();
const theme = EditorView.theme({
  '&': { color:'#e8e8f2', fontSize:'13px' },
  '&.cm-focused': { outline:'none' },
  '.cm-scroller': { fontFamily:'var(--mono)', lineHeight:'24px' },
  '.cm-content': { padding:'12px 0', caretColor:'#adff86' },
  '.cm-line': { padding:'0 12px' },
  '.cm-gutters': { background:'#12141a', color:'#7e849a', border:'0', minWidth:'47px', justifyContent:'end' },
  '.cm-lineNumbers .cm-gutterElement': { padding:'0 10px 0 14px' },
  '.cm-activeLine, .cm-activeLineGutter': { background:'#1a1d26' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { background:'#394064 !important' }
}, { dark:true });
function extensions() {
  const driver = connection()?.driver;
  return driver === 'mongo' ? json() : sql({ dialect: driver === 'mysql' ? MySQL : PostgreSQL });
}
function editorState(text) {
  return EditorState.create({ doc:text, extensions:[
    dialect.of(extensions()), theme, history(), lineNumbers(), drawSelection(), highlightActiveLine(), highlightActiveLineGutter(),
    syntaxHighlighting(HighlightStyle.define([
      { tag:tags.keyword, color:'#c4a7ff' }, { tag:tags.comment, color:'#8d96aa', fontStyle:'italic' },
      { tag:tags.number, color:'#f3c783' }, { tag:tags.string, color:'#b0e8a3' },
      { tag:tags.propertyName, color:'#a6d5ff' }, { tag:tags.operator, color:'#b2c1d8' }
    ])),
    keymap.of([{ key:'Mod-Enter', run:() => { runQuery(); return true; } }, indentWithTab, ...defaultKeymap, ...historyKeymap]),
    EditorView.updateListener.of((event) => updatePosition(event.state))
  ] });
}
const editor = new EditorView({ parent:$('editor'), state:editorState(sampleQuery) });
function updatePosition(state) {
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  $('position').textContent = 'Ln ' + line.number + ', Col ' + (pos - line.from + 1);
}

function connection(tab = active) { return connections.get(tab.connection); }
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 4500);
}
async function request(action, params) {
  if (!api) throw new Error('Open the Brrr desktop app to connect to a database.');
  const response = await api.request({ action, ...params });
  if (response.error) throw new Error(response.error);
  return response;
}
async function get(action, params) { return (await request(action,params)).data; }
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
  if (secondary) row.append(node('span','tree-meta',secondary));
  row.onclick = handler;
  return row;
}
function renderTree() {
  const fragment = document.createDocumentFragment();
  const filter = $('search').value.trim().toLowerCase();
  for (const profile of connections.values()) {
    const parent = node('div','tree-profile');
    parent.append(treeRow({
      text:profile.name, symbol:'database', caret:profile.opened ? 'down' : 'chevron', bold:true,
      secondary:connecting === profile.id ? '…' : engines[profile.driver].short, symbolClass:'engine'
    }, () => toggleConnection(profile)));
    if (profile.id !== 'demo' && profile.connected) parent.append(iconButton('plug','Disconnect ' + profile.name,async () => {
      await get('disconnect',{connection:profile.id});
      profile.connected = false;
      profile.opened = false;
      render();
    }));
    if (profile.id !== 'demo') parent.append(iconButton('dots', 'Edit ' + profile.name, () => openConnection(profile)));
    fragment.append(parent);
    if (!profile.opened) continue;
    const databases = node('div','tree-children');
    for (const database of profile.databases || []) {
      const selected = active.connection === profile.id && active.database === database;
      databases.append(treeRow({ text:database, symbol:'database', caret:selected ? 'down' : 'chevron', current:selected && !active.object },
        () => selectDatabase(profile,database)));
      if (!selected) continue;
      const list = node('div','tree-children');
      const items = profile.objects?.get(database);
      if (!items) list.append(node('div','tree-note','Loading objects…'));
      else {
        const visible = items.filter((item) => (item.schema + '.' + item.name).toLowerCase().includes(filter));
        let group;
        for (const item of visible) {
          const label = profile.driver === 'postgres' ? item.schema : profile.driver === 'mysql' ? 'Tables & views' : 'Collections';
          if (group !== label) {
            list.append(treeRow({ text:label, symbol:'folder', caret:'down' }, () => {
              list.querySelectorAll('[data-group]').forEach((row) => {
                if (row.dataset.group === label) row.hidden = !row.hidden;
              });
            }));
            group = label;
          }
          const current = active.object?.name === item.name && active.object?.schema === item.schema;
          const row = treeRow({ text:item.name, symbol:item.kind.toLowerCase() === 'view' ? 'columns' : 'table', current }, () => selectObject(item));
          row.dataset.group = group;
          list.append(row);
        }
        if (!visible.length) list.append(node('div','tree-note',filter ? 'No matching objects' : 'No objects found'));
      }
      databases.append(list);
    }
    fragment.append(databases);
  }
  if (treeError) fragment.append(node('div','tree-note',treeError));
  $('tree').replaceChildren(fragment);
  const count = [...connections.values()].filter((item) => item.id !== 'demo' && item.connected).length;
  $('workspace-status').textContent = count ? count + (count === 1 ? ' active connection' : ' active connections') : 'Sample workspace';
}
function renderTabs() {
  $('tabs').replaceChildren(...tabs.map((tab) => {
    const wrap = node('div', 'query-tab' + (tab === active ? ' active' : ''));
    const button = node('button');
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(tab === active));
    button.append(icon(tab.previewTab ? 'table' : 'file'), node('span', '', tab.label));
    button.onclick = () => switchTab(tab);
    wrap.append(button, iconButton('x', 'Close ' + tab.label, () => closeTab(tab)));
    return wrap;
  }));
}
function renderContext() {
  const profile = connection();
  $('connection-name').textContent = profile?.name || 'No connection';
  $('database-name').textContent = active.database || 'Select a database';
  $('connection-badge').replaceChildren(node('i'), document.createTextNode(profile?.id === 'demo' ? 'Demo mode' : profile?.connected ? 'Connected' : 'Disconnected'));
  $('mongo-mode').hidden = profile?.driver !== 'mongo';
  $('mongo-mode').value = active.operation || 'query';
  $('editor-label').textContent = profile?.driver === 'mongo' ? 'MongoDB' : 'SQL Editor';
  $('editor-mode').textContent = profile ? engines[profile.driver].name : 'SQL';
  $('run').disabled = active.loading || !profile?.connected;
}
function showState(title, detail, kind) {
  const state = node('div','state ' + (kind || ''));
  state.append(kind === 'loading' ? node('div','spinner') : icon(kind === 'error' ? 'x' : 'table'), node('strong','',title));
  if (detail) state.append(node('span','',detail));
  return state;
}
function displayValue(value) {
  return typeof value === 'object' && value !== null ? JSON.stringify(value) : (value ?? 'NULL');
}
function resultTable(result) {
  const grid = node('table','data-grid');
  const head = grid.createTHead().insertRow();
  for (const [index,title] of ['#',...result.columns].entries()) {
    const cell = node('th',index === 0 ? 'row-number' : '',title);
    cell.scope = 'col';
    head.append(cell);
  }
  const body = grid.createTBody();
  for (const [index,row] of result.rows.entries()) {
    const line = body.insertRow();
    line.append(node('td','row-number',(active.mode === 'structure' ? 0 : active.offset) + index + 1));
    for (const [column,value] of row.entries()) {
      const cell = line.insertCell();
      const text = displayValue(value);
      cell.title = String(text);
      cell.className = value == null ? 'null' : typeof value === 'number' || result.columns[column] === 'id' ? 'numeric' : '';
      if (result.columns[column] === 'status' && ['active','pending','archived'].includes(value)) cell.append(node('span','pill ' + value,text));
      else cell.textContent = text;
      if (result.columns.length === 1 && result.columns[0] === 'Document') {
        cell.tabIndex = 0;
        cell.setAttribute('aria-label','Open document');
        cell.ondblclick = () => showDocument(text);
        cell.onkeydown = (event) => { if (event.key === 'Enter') showDocument(text); };
      }
    }
  }
  return grid;
}
function showDocument(text) {
  const dialog = node('dialog');
  const content = node('div','help');
  const heading = node('div','dialog-title');
  heading.append(node('h1','', 'Document'), iconButton('x','Close document',() => dialog.close()));
  const formatted = node('pre','document-json',JSON.stringify(JSON.parse(text),null,2));
  content.append(heading,formatted);
  dialog.append(content);
  dialog.addEventListener('close',() => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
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
    content = resultTable(result);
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
}
function render() { renderTree(); renderTabs(); renderContext(); renderResult(); }
function switchTab(tab) {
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
    connection:profile?.id, database, object:item, text, offset:0, mode:'results',
    label:preview ? item.name : 'Query ' + ++queryNumber, previewTab:preview
  };
  tabs.push(tab);
  switchTab(tab);
  if (!preview) editor.focus();
  return tab;
}
function closeTab(tab) {
  const index = tabs.indexOf(tab);
  tabs.splice(index,1);
  if (tab !== active) return renderTabs();
  if (tabs.length) switchTab(tabs[Math.max(0,index-1)]);
  else newTab();
}

async function perform(tab, operation) {
  if (tab.loading) return;
  tab.loading = true;
  tab.error = '';
  const start = performance.now();
  if (tab === active) { renderResult(); renderContext(); }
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
    if (tab === active) { renderResult(); renderContext(); }
  }
}

function target(tab) {
  return { connection:tab.connection, database:tab.database, object:tab.object?.name, schema:tab.object?.schema };
}
function runQuery() {
  const tab = active;
  if (tab.loading || !connection(tab)?.connected) return;
  const { from, to } = editor.state.selection.main;
  const query = (from === to ? editor.state.doc.toString() : editor.state.sliceDoc(from,to)).trim();
  if (!query) { toast('Enter a query first.'); return; }
  tab.mode = 'results';
  tab.offset = 0;
  tab.preview = false;
  perform(tab, async () => {
    if (tab.connection !== 'demo') return get(tab.operation || 'query',{ ...target(tab), query });
    if (query === sampleQuery.trim() || /^select\s+\*\s+from\s+(?:public\.)?customers\s*;?$/i.test(query)) return demoResults;
    throw new Error('The demo runs its sample query. Connect to a database to execute your own queries.');
  });
}
function preview(tab,offset = 0) {
  if (tab.loading) return;
  tab.offset = offset;
  tab.mode = 'results';
  tab.preview = true;
  perform(tab, () => tab.connection === 'demo' ? demoData[tab.object.name] : get('preview',{ ...target(tab), offset }));
}
function selectObject(item) {
  const profile = connection();
  const database = active.database;
  const existing = tabs.find((tab) => tab.previewTab && tab.connection === profile.id && tab.database === database &&
    tab.object?.name === item.name && tab.object?.schema === item.schema);
  const tab = existing || newTab(profile,database,item,true);
  switchTab(tab);
  if (!existing) preview(tab);
}
async function loadObjects(profile,database) {
  if (!database || profile.id === 'demo') return;
  profile.objects.set(database,await get('objects',{connection:profile.id,database}) || []);
}
async function selectDatabase(profile,database) {
  treeError = '';
  const existing = tabs.find((tab) => tab.connection === profile.id && tab.database === database && !tab.previewTab);
  if (existing) switchTab(existing);
  else newTab(profile,database,null);
  try { if (!profile.objects.has(database)) await loadObjects(profile,database); }
  catch (error) { treeError = error.message; }
  renderTree();
}
async function toggleConnection(profile) {
  if (connecting) return;
  if (profile.connected) {
    profile.opened = !profile.opened;
    if (profile.opened && active.connection !== profile.id) await selectDatabase(profile,profile.databases[0]);
    else renderTree();
    return;
  }
  await connect(profile);
}
async function connect(profile) {
  connecting = profile.id;
  treeError = '';
  renderTree();
  try {
    const response = await request('connect',{ connection:profile.id });
    if (response.needsURI) { openConnection(profile,true); return; }
    profile.connected = true;
    profile.opened = true;
    profile.databases = [];
    profile.objects = new Map();
    profile.databases = await get('databases',{ connection:profile.id }) || [];
    const preferred = profile.databases.includes(response.defaultDB) ? response.defaultDB : profile.databases[0];
    await selectDatabase(profile,preferred);
  } catch (error) {
    profile.opened = true;
    treeError = error.message;
    toast(error.message);
  } finally { connecting = ''; render(); }
}

const form = $('connection-form');
const modal = $('connection-dialog');
const fields = form.elements;
const ports = {postgres:'5432',mysql:'3306',mongo:'27017'};
function showPanel(page) {
  for (const panel of form.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== page;
  for (const button of form.querySelectorAll('[data-page]')) button.setAttribute('aria-pressed',String(button.dataset.page === page));
}
function toggleFields(id,enabled) {
  const group = $(id);
  group.hidden = !enabled;
  group.disabled = !enabled;
}
function syncForm() {
  const structured = fields.mode.value === 'fields';
  toggleFields('fields-mode',structured);
  toggleFields('string-mode',!structured);
  $('auth-source').hidden = editDriver !== 'mongo';
  fields.authSource.disabled = editDriver !== 'mongo';
  toggleFields('ssh-options',fields.ssh.checked);
  const key = fields.method.value === 'key';
  toggleFields('ssh-key',key);
  $('ssh-password').hidden = key;
  fields.jumpPassword.disabled = key;
  toggleFields('tls-options',fields.tlsMode.value === 'verify');
}
for (const button of form.querySelectorAll('[data-page]')) button.onclick = () => showPanel(button.dataset.page);
for (const input of form.querySelectorAll('[data-path]')) {
  const row = node('span','file-field');
  input.replaceWith(row);
  const browse = iconButton('folder','Browse for ' + input.name,async event => {
    event.preventDefault();
    const file = await api.pickFile();
    if (file) input.value = file;
  });
  browse.type = 'button';
  row.append(input,browse);
}
form.onchange = syncForm;
form.addEventListener('invalid',event => {
  if (event.target === form.querySelector(':invalid:is(input,select)')) showPanel(event.target.closest('section').dataset.panel);
},true);
function chooseDriver(driver) {
  if (!fields.port.value || fields.port.value === ports[editDriver]) fields.port.value = ports[driver];
  editDriver = driver;
  $('uri-hint').textContent = engines[driver].sample;
  $('driver-options').replaceChildren(...Object.entries(engines).map(([key, engine]) => {
    const button = node('button','button',engine.name);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(key === driver));
    button.onclick = () => chooseDriver(key);
    return button;
  }));
  syncForm();
}
async function openConnection(profile, missing = false) {
  const config = profile && !missing ? await api.config(profile.id) : null;
  editProfile = profile;
  form.reset();
  fields.name.value = profile?.name || '';
  $('form-title').textContent = profile ? 'Edit connection' : 'New connection';
  $('remove').hidden = !profile;
  $('form-feedback').classList.remove('error');
  $('form-feedback').textContent = profile && !config ? 'Re-enter connection details for this session.' : '';
  chooseDriver(profile?.driver || 'postgres');
  for (const [name,value] of Object.entries(config?.settings || {})) {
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
  const {name,mode,uri,...settings} = Object.fromEntries(new FormData(form));
  settings.ssh = Boolean(settings.ssh);
  settings.timeout = Number(settings.timeout);
  settings.pool = Number(settings.pool);
  const profile = { id:editProfile?.id || crypto.randomUUID(), name:name.trim(), driver:editDriver };
  const feedback = $('form-feedback');
  if (!profile.name || (mode === 'string' && !uri.trim())) {
    feedback.textContent = 'Enter a name and connection details.';
    showPanel('general');
    return;
  }
  if (save && editProfile && tabs.some(tab => tab.connection === profile.id) &&
      !confirm('Saving reconnects this profile and closes its tabs. Continue?')) return;
  const config = {uri:uri?.trim() || '',settings};
  feedback.classList.remove('error');
  feedback.textContent = 'Connecting…';
  for (const control of fields) control.disabled = true;
  try {
    await get('test',{driver:profile.driver,...config});
    feedback.textContent = 'Connection successful';
    if (!save) return;
    const {persistent} = await api.save({...profile,...config});
    if (editProfile) forgetTabs(profile.id);
    connections.set(profile.id,profile);
    modal.close();
    if (!persistent) toast('Keyring unavailable. Re-enter connection details after restart.');
    await connect(profile);
  } catch (error) {
    feedback.textContent = error.message;
    feedback.classList.add('error');
  } finally {
    for (const control of fields) control.disabled = false;
    syncForm();
  }
}
function forgetTabs(id) {
  tabs = tabs.filter(tab => tab.connection !== id);
  if (active.connection === id) {
    if (tabs.length) switchTab(tabs[0]);
    else newTab(connections.get('demo'),'studio',demoObjects[0]);
  }
  render();
}
modal.oncancel = event => { if ($('save').disabled) event.preventDefault(); };
modal.onclose = () => form.reset();
form.onsubmit = event => { event.preventDefault(); submitConnection(true); };
$('test').onclick = () => submitConnection(false);
$('remove').onclick = async () => {
  const {id,name} = editProfile;
  if (!confirm('Remove ' + name + ' and close its tabs?')) return;
  await api.remove(id);
  connections.delete(id);
  forgetTabs(id);
  modal.close();
};
$('create').onclick = () => openConnection();
$('shortcuts').onclick = () => $('shortcuts-dialog').showModal();
document.querySelectorAll('[data-close]').forEach(button => {
  button.onclick = () => $(button.dataset.close).close();
});
$('run').onclick = runQuery;
$('new-query').onclick = () => newTab();
$('search').oninput = renderTree;
document.addEventListener('keydown', event => {
  if (event.key === '/' && !event.target.isContentEditable && event.target.tagName !== 'INPUT' && !document.querySelector('dialog[open]')) {
    event.preventDefault();
    $('search').focus();
  }
});
$('back').onclick = () => preview(active,Math.max(0,active.offset-pageSize));
$('next').onclick = () => preview(active,active.offset+pageSize);
$('refresh').onclick = async () => {
  const tab = active;
  const profile = connection();
  treeError = '';
  try {
    if (profile.id !== 'demo') {
      profile.databases = await get('databases',{connection:profile.id});
      await loadObjects(profile,tab.database);
    }
    if (tab.preview) preview(tab,tab.offset);
  } catch (error) { treeError = error.message; }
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
  tab.mode = 'structure';
  perform(tab, () => tab.connection === 'demo' ? {
    columns:['column_name','data_type'],
    rows:demoData[tab.object.name].columns.map(name => [name,name.endsWith('id') ? 'integer' : name === 'created_at' ? 'timestamp' : 'text'])
  } : get('structure',target(tab)));
};
$('export').onclick = async () => {
  const result = active.mode === 'structure' ? active.structure : active.result;
  const quote = value => '"' + String(value == null ? '' : displayValue(value)).replaceAll('"','""') + '"';
  const csv = [result.columns,...result.rows].map(row => row.map(quote).join(',')).join('\r\n');
  try {
    if (api) {
      if (await api.export(csv)) toast('CSV saved');
    } else {
      const link = node('a');
      link.href = URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
      link.download = 'brrr-results.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href),1000);
    }
  } catch (error) { toast(error.message); }
};
render();
if (api) api.profiles().then(profiles => {
  for (const profile of profiles) connections.set(profile.id,profile);
  renderTree();
}).catch(error => toast(error.message));

$('mongo-mode').onchange = event => { active.operation = event.target.value; };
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
  link.href = URL.createObjectURL(new Blob([text],{type:'text/plain'}));
  link.download = active.label.replace(/\.(sql|json|txt)$/i,'') + suffix;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),1000);
};
