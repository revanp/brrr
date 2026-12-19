const { app, BrowserWindow, ipcMain, dialog, safeStorage } = require('electron');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const fs = require('node:fs/promises');
const path = require('node:path');

let engine;
let nextId = 0;
const pending = new Map();
const profiles = new Map();
const sessionSecrets = new Map();
const profilePath = () => path.join(app.getPath('userData'), 'connections.json');
let persist = Promise.resolve();

function startEngine() {
  const home = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..');
  const binary = process.platform === 'win32' ? 'brrr-engine.exe' : 'brrr-engine';
  const child = spawn(path.join(home, 'bin', binary), [], {
    stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true
  });
  engine = child;
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    let response;
    try { response = JSON.parse(line); } catch { return; }
    const finish = pending.get(response.id);
    if (!finish) return;
    pending.delete(response.id);
    finish(response);
  });
  const stopped = () => {
    if (engine !== child) return;
    engine = undefined;
    for (const finish of pending.values()) finish({ error: 'The database engine stopped. Reconnect to continue.' });
    pending.clear();
  };
  child.on('error', stopped);
  child.on('exit', stopped);
  child.stdin.on('error', stopped);
  return child;
}

function database(request) {
  const child = engine || startEngine();
  const id = ++nextId;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ ...request, id }) + '\n');
  });
}

function saveProfiles() {
  const payload = JSON.stringify([...profiles.values()], null, 2);
  const target = profilePath();
  const write = persist.catch(() => {}).then(async () => {
    await fs.writeFile(target + '.tmp', payload, { mode: 0o600 });
    await fs.rename(target + '.tmp', target);
  });
  persist = write;
  return write;
}

function canStoreSecrets() {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
}

function createWindow() {
  const mac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 850, minHeight: 620,
    backgroundColor: '#101116', frame: true, titleBarStyle: mac ? 'hiddenInset' : 'default',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadFile(path.join(__dirname, '../ui/index.html'));
}

app.whenReady().then(async () => {
  try {
    for (const profile of JSON.parse(await fs.readFile(profilePath(), 'utf8'))) {
      profiles.set(profile.id, profile);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      dialog.showErrorBox('Could not load Brrr connections', error.message);
      app.quit();
      return;
    }
  }
  ipcMain.handle('profiles:list', () => [...profiles.values()].map(({ secret, ...profile }) => profile));
  ipcMain.handle('profiles:save', async (_, profile) => {
    const { id, name, driver, endpoint, uri } = profile;
    const previous = profiles.get(id);
    let secret = previous?.secret;
    if (uri) {
      if (canStoreSecrets()) secret = safeStorage.encryptString(uri).toString('base64');
      else secret = undefined;
      sessionSecrets.set(id, uri);
    }
    profiles.set(id, { id, name, driver, endpoint, secret });
    await saveProfiles();
    return { persistent: Boolean(secret) };
  });
  ipcMain.handle('profiles:remove', async (_, id) => {
    profiles.delete(id);
    sessionSecrets.delete(id);
    await saveProfiles();
    await database({ action: 'disconnect', connection: id });
  });
  ipcMain.handle('database:request', async (_, request) => {
    if (request.action === 'connect' && !request.uri) {
      const profile = profiles.get(request.connection);
      if (!profile) return { error: 'Connection profile not found.' };
      request.driver = profile.driver;
      request.uri = sessionSecrets.get(profile.id);
      if (!request.uri && profile.secret && canStoreSecrets()) {
        try { request.uri = safeStorage.decryptString(Buffer.from(profile.secret, 'base64')); }
        catch { return { needsURI: true }; }
      }
      if (!request.uri) return { needsURI: true };
    }
    if (request.uri) {
      const result = await database(request);
      if (result.error) result.error = result.error.replaceAll(request.uri, '[connection string]');
      return result;
    }
    return database(request);
  });
  ipcMain.handle('result:export', async (event, csv) => {
    const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
      defaultPath: 'brrr-results.csv', filters: [{ name: 'CSV', extensions: ['csv'] }]
    });
    if (canceled) return false;
    await fs.writeFile(filePath, csv, 'utf8');
    return true;
  });
  ipcMain.handle('window:action', (event, action) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (action === 'minimize') win.minimize();
    if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
    if (action === 'close') win.close();
  });
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => engine?.kill());
