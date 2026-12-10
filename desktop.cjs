const { app, BrowserWindow, ipcMain } = require('electron');
const { join } = require('node:path');
const { openStorage } = require('./storage.cjs');

let database;

function createWindow() {
  const window = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 375,
    minHeight: 550,
    title: 'Bancada Pro',
    backgroundColor: '#F4F6F9',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.removeMenu();
  window.loadFile(join(__dirname, 'ui', 'index.html'));
}

app.whenReady().then(() => {
  try {
    database = openStorage(join(app.getPath('userData'), 'bancada-pro.sqlite'));
  } catch (error) {
    console.error('Falha ao inicializar SQLite:', error);
  }

  ipcMain.handle('storage:status', () => {
    if (!database) return { connected: false };
    const row = database.prepare("SELECT value FROM app_settings WHERE key = 'schema_version'").get();
    return { connected: Boolean(row), version: row?.value };
  });

  createWindow();
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('will-quit', () => database?.close());
