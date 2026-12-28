// FreestyleResults – Electron main process
// Opens the database, starts the web server and shows the launcher window.
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, shell, dialog, Menu, safeStorage } = require('electron');
const { Settings } = require('./src/settings');
const { openDatabase, getDefaultLanguage } = require('./src/db');
const { WebServer, getLanAddress } = require('./src/server');
const { scanFolders } = require('./src/library');
const { OverlayCatalogue } = require('./src/overlays');
const { createPdfRenderer } = require('./src/pdf-electron');

const SCHEMA_FILE = path.join(__dirname, 'db', 'schema.sql');
const PUBLIC_DIR = path.join(__dirname, 'public');
const RULESETS_DIR = path.join(__dirname, 'rulesets');   // files shipped with the app
const OVERLAYS_DIR = path.join(__dirname, 'overlays');   // overlay packages shipped with the app
const ICON_FILE = path.join(__dirname, 'assets', process.platform === 'win32' ? 'favicon.ico' : 'icon.png');

let launcherWindow = null;
let settings = null;
let database = null;
let server = null;
let serverError = null;

// Only one instance: a second start would fight over the port and database.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (launcherWindow) {
      if (launcherWindow.isMinimized()) launcherWindow.restore();
      launcherWindow.focus();
    }
  });
  app.whenReady().then(startup);
}

function addressFor(port) {
  return `http://${getLanAddress()}:${port}`;
}

function launcherState() {
  return {
    name: 'FreestyleResults',
    version: require('./package.json').version,
    language: getDefaultLanguage(database).toUpperCase(),
    port: settings.get('port'),
    address: server.port ? addressFor(server.port) : '',
    appData: app.getPath('userData'),   // fr.db, settings.json, rulesets/ and overlays/
    error: serverError
  };
}

async function startup() {
  Menu.setApplicationMenu(null);
  settings = new Settings(app.getPath('userData'));

  try {
    // fr.db lives in the user data folder (e.g. %APPDATA%\FreestyleResults on Windows).
    const dbFile = path.join(app.getPath('userData'), 'fr.db');
    database = openDatabase(dbFile, SCHEMA_FILE).db;
  } catch (err) {
    dialog.showErrorBox('FreestyleResults', err.message);
    app.exit(1);
    return;
  }

  // Rule sets and progression systems from JSON files: the ones shipped with
  // the app and any the user drops into <user data>/rulesets.
  const userRulesets = path.join(app.getPath('userData'), 'rulesets');
  fs.mkdirSync(userRulesets, { recursive: true });
  for (const r of scanFolders(database, [RULESETS_DIR, userRulesets])) {
    if (r.action !== 'skipped') console.log(`[rulesets] ${r.action}: ${path.basename(r.file)}${r.errors ? ` – ${r.errors.join('; ')}` : ''}`);
  }

  // Streaming overlay packages: the ones shipped with the app and any the user copies
  // into <user data>/overlays (a package there replaces a shipped one with the same name).
  const userOverlays = path.join(app.getPath('userData'), 'overlays');
  fs.mkdirSync(userOverlays, { recursive: true });
  const catalogue = new OverlayCatalogue([OVERLAYS_DIR, userOverlays]);
  catalogue.scan();

  server = new WebServer({
    publicDir: PUBLIC_DIR, db: database, settings, catalogue,
    renderPdf: createPdfRenderer(BrowserWindow),  // printed results (Results › Print PDF)
    // The website token is kept encrypted with the operating system's key store when available.
    secrets: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (text) => safeStorage.encryptString(text).toString('base64'),
      decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64'))
    }
  });
  try {
    await server.start(settings.get('port'));
  } catch (err) {
    serverError = portErrorText(err, settings.get('port'));
  }

  registerIpc();
  createLauncherWindow();
}

function portErrorText(err, port) {
  if (err.code === 'EADDRINUSE') return `Port ${port} is already in use.`;
  if (err.code === 'EACCES') return `No permission to use port ${port}.`;
  return err.message;
}

function createLauncherWindow() {
  launcherWindow = new BrowserWindow({
    width: 500,
    height: 680,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    title: 'FreestyleResults',
    icon: ICON_FILE,
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  launcherWindow.loadFile(path.join(__dirname, 'launcher', 'launcher.html'));
  launcherWindow.once('ready-to-show', () => launcherWindow.show());
  launcherWindow.on('closed', () => { launcherWindow = null; });
}

function registerIpc() {
  ipcMain.handle('launcher:state', () => launcherState());

  ipcMain.handle('launcher:setPort', async (_e, value) => {
    const port = Number(value);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      return { ...launcherState(), error: 'Port must be a number between 1024 and 65535.' };
    }
    if (port === server.port) {
      serverError = null;
      settings.set('port', port);
      return launcherState();
    }
    try {
      if (server.port) await server.restart(port);
      else await server.start(port);
      settings.set('port', port);
      serverError = null;
    } catch (err) {
      serverError = portErrorText(err, port);
    }
    return launcherState();
  });

  ipcMain.handle('launcher:open', async () => {
    if (!server.port) return false;
    await shell.openExternal(`http://localhost:${server.port}/index.html`);
    return true;
  });

  ipcMain.handle('launcher:quit', () => app.quit());
}

app.on('window-all-closed', () => app.quit());

app.on('will-quit', () => {
  if (server) server.stop();
  if (database) database.close();
});
