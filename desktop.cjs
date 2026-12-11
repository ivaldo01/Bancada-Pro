const { app, BrowserWindow, dialog, ipcMain, net } = require('electron');
const { writeFile } = require('node:fs/promises');
const { createWhatsAppQueue, metaSender } = require('./whatsapp.cjs');
const { receiptsClient } = require('./whatsapp-receipts.cjs');
const { createServiceDesk } = require('./service-desk.cjs');
const { join } = require('node:path');
const { openStorage } = require('./storage.cjs');

let database;
let whatsappTimer;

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

  const desk = database && createServiceDesk(database);
  const sender = metaSender();
  const readReceipts = receiptsClient();
  ipcMain.handle('desk:whatsappStatus', () => ({
    value: { configured: Boolean(desk && sender), receiptsConfigured: Boolean(desk && readReceipts) },
  }));
  if (desk && (sender || readReceipts)) {
    const queue = createWhatsAppQueue(database);
    let processing = false;
    const tick = async () => {
      if (processing || !net.online) return;
      processing = true;
      try {
        const operations = [];
        if (sender) operations.push(queue.deliverOne(sender));
        if (readReceipts) operations.push(queue.synchronizeReceipts(readReceipts));
        const results = await Promise.allSettled(operations);
        if (whatsappTimer && results.some(result => result.status === 'rejected')) {
          console.error('Falha ao processar a fila ou as confirmações do WhatsApp.');
        }
      } finally {
        processing = false;
      }
    };
    whatsappTimer = setInterval(tick, 5_000);
    void tick();
  }

  for (const action of ['dashboard', 'whatsappHistory', 'list', 'addCustomer', 'setWhatsAppConsent', 'addDevice', 'addOrder', 'getOrder', 'updateSchedule', 'setStatus']) {
    ipcMain.handle(`desk:${action}`, (_event, ...args) => {
      if (!desk) return { error: 'Banco de dados local indisponível.' };
      try {
        return { value: desk[action](...args) };
      } catch (error) {
        if (!error.code) return { error: error.message };
        console.error('Falha na operação da bancada:', error);
        return { error: 'Não foi possível concluir a operação no banco local.' };
      }
    });
  }

  ipcMain.handle('desk:saveReceipt', async (event, id) => {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Ordem inválida.');
    const window = BrowserWindow.fromWebContents(event.sender);
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      title: 'Salvar comprovante da OS',
      defaultPath: `OS-${String(id).padStart(6, '0')}.pdf`,
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return false;
    await writeFile(filePath, await event.sender.printToPDF({ pageSize: 'A4' }));
    return true;
  });

  createWindow();
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('will-quit', () => {
  clearInterval(whatsappTimer);
  whatsappTimer = undefined;
  database?.close();
});
