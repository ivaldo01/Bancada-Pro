const { createStaffAccess } = require('./staff-access.cjs');
const { createStoreBrand } = require('./store-brand.cjs');
const { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, net, safeStorage, shell } = require('electron');
const QRCode = require('qrcode');
const { renderWhatsAppReceipt } = require('./whatsapp-receipt.cjs');
const { writeFile } = require('node:fs/promises');
const { createWhatsAppQueue, metaSender } = require('./whatsapp.cjs');
const { receiptsClient } = require('./whatsapp-receipts.cjs');
const { createOrderPublication, portalClient } = require('./order-publication.cjs');
const { maxPublicPhotoBytes } = require('./portal/photo-policy.cjs');
const { createServiceDesk } = require('./service-desk.cjs');
const { join } = require('node:path');
const { openStorage } = require('./storage.cjs');
const { createStationLicense } = require('./station-license.cjs');
const { labelSize, labelCode, readLabelOrderId, renderOrderLabel } = require('./order-label.cjs');
const { compactGuideSize, renderCompactIntakeGuide } = require('./compact-intake-guide.cjs');
const { renderPickupReceipt } = require('./pickup-receipt.cjs');
const { localBackups } = require('./local-backup.cjs');

let database;
let whatsappTimer;
let budgetTimer;
let backupTimer;
let licenseTimer;

function compressPublicPhoto(bytes) {
  const image = nativeImage.createFromBuffer(Buffer.from(bytes));
  if (image.isEmpty()) throw new Error('Uma das fotos selecionadas não pôde ser lida.');
  const { width, height } = image.getSize();
  const dimension = width >= height ? 'width' : 'height';
  const longest = Math.max(width, height);
  for (const limit of [800, 560, 360]) {
    const resized = longest > limit ? image.resize({ [dimension]: limit, quality: 'good' }) : image;
    const jpeg = resized.toJPEG(72);
    if (jpeg.length && jpeg.length <= maxPublicPhotoBytes) return jpeg.toString('base64');
  }
  throw new Error('Uma das fotos selecionadas é grande demais para o portal.');
}

function normalizeStoreLogo(bytes) {
  const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
  if (!png && !jpeg) throw new Error('Use um logotipo em PNG ou JPEG.');
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) throw new Error('O arquivo do logotipo não pôde ser lido.');
  const { width, height } = image.getSize();
  const dimension = width >= height ? 'width' : 'height';
  return image.resize({ [dimension]: Math.min(128, Math.max(width, height)), quality: 'best' }).toPNG().toString('base64');
}

const applicationIcon = join(__dirname, 'ui', 'icone-bancada.png');

function createWindow(splash) {
  const window = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 375,
    minHeight: 550,
    title: 'Bancada Pro',
    icon: applicationIcon,
    show: !splash,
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
  const loaded = window.loadFile(join(__dirname, 'ui', 'index.html'));
  if (splash) {
    loaded.finally(() => {
      if (!window.isDestroyed()) window.show();
      if (!splash.isDestroyed()) splash.destroy();
    }).catch(error => console.error('Falha ao abrir a janela do Bancada Pro:', error));
  }
}

if (!app.requestSingleInstanceLock()) app.quit();

app.whenReady().then(async () => {
  const splash = new BrowserWindow({
    width: 560, height: 310, frame: false, resizable: false, show: false,
    icon: applicationIcon, backgroundColor: '#0D2C54',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  splash.once('ready-to-show', () => { if (!splash.isDestroyed()) splash.show(); });
  void splash.loadFile(join(__dirname, 'ui', 'splash.html')).catch(() => {});

  const filename = join(app.getPath('userData'), 'bancada-pro.sqlite');
  const backups = localBackups(filename);
  let restoreResult = '';
  let backupError = '';
  let schedulingRestore = false;
  try {
    if (await backups.applyPending()) restoreResult = 'Backup restaurado.';
  } catch (error) {
    console.error('Falha ao aplicar a restauração:', error);
    restoreResult = 'A restauração falhou. A base anterior foi preservada.';
  }
  try {
    database = openStorage(filename);
  } catch (error) {
    console.error('Falha ao inicializar SQLite:', error);
  }

  const staff = database && createStaffAccess(database);
  const bound = new Set();
  function handle(channel, operation) {
    ipcMain.handle(channel, (event, ...args) => {
      const action = channel.slice(5);
      if (!staff?.can(event.sender.id, action, args) && action !== 'storeBrand' && !(!staff && action === 'restoreBackup')) {
        return { error: 'Seu perfil não tem permissão para esta operação.' };
      }
      return operation(event, ...args);
    });
  }
  for (const [action, method] of [['status','status'], ['setup','setup'], ['login','login'], ['logout','logout'], ['add','add'], ['directory','directory'], ['resetPassword','resetPassword'], ['setActive','setActive'], ['technicians','technicians'], ['handoff','handoff'], ['notes','notes']]) {
    ipcMain.handle(`staff:${action}`, (event, ...args) => {
      if (!staff) return { error: 'Banco de dados indisponível.' };
      const id = event.sender.id;
      if (!bound.has(id)) {
        bound.add(id);
        event.sender.once('destroyed', () => { staff.logout(id); bound.delete(id); });
      }
      try {
        return { value: staff[method](id, ...args) };
      } catch (error) {
        return { error: error.code ? 'Não foi possível concluir a operação.' : error.message };
      }
    });
  }

  ipcMain.handle('storage:status', () => {
    if (!database) return { connected: false };
    const row = database.prepare("SELECT value FROM app_settings WHERE key = 'schema_version'").get();
    return { connected: Boolean(row), version: row?.value };
  });

  const patternProtection = {
    available: () => safeStorage.isEncryptionAvailable()
      && (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())),
    encrypt: value => safeStorage.encryptString(value),
    decrypt: value => safeStorage.decryptString(value),
  };
  const desk = database && createServiceDesk(database, patternProtection);
  handle('desk:patternAvailability', () => ({ value: Boolean(desk && patternProtection.available()) }));
  handle('desk:revealDevicePattern', (event, id) => {
    const user = staff.status(event.sender.id).user;
    if (user?.role !== 'tecnico' || !staff.can(event.sender.id, 'getOrder', [id])) {
      return { error: 'A consulta é exclusiva do técnico responsável.' };
    }
    try {
      return { value: desk.revealDevicePattern(id, user.username) };
    } catch {
      return { error: 'Não foi possível consultar o padrão protegido nesta estação.' };
    }
  });
  const integrationsPaused = Boolean(database?.prepare(
    "SELECT 1 FROM app_settings WHERE key = 'integrations_paused_after_restore'",
  ).get());

  async function automaticBackup() {
    try {
      await backups.automatic(database);
      backupError = '';
    } catch (error) {
      console.error('Falha no backup automático:', error);
      backupError = 'Não foi possível gerar o backup automático.';
    }
  }

  if (database) {
    backupTimer = setInterval(automaticBackup, 60 * 60 * 1000);
    void automaticBackup();
  }

  handle('desk:backupStatus', () => ({
    value: { latest: backups.latestAutomatic(), restoreResult, backupError, integrationsPaused, connected: Boolean(database) },
  }));
  handle('desk:exportBackup', async event => {
    if (!database) return { error: 'Banco de dados local indisponível.' };
    const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      title: 'Escolher pasta para salvar o backup', properties: ['openDirectory', 'createDirectory'],
    });
    if (canceled || !filePaths[0]) return { value: null };
    try {
      return { value: await backups.export(database, filePaths[0]) };
    } catch (error) {
      console.error('Falha ao exportar backup:', error);
      return { error: error.code ? 'Não foi possível gravar o backup na pasta escolhida.' : error.message };
    }
  });
  handle('desk:restoreBackup', async event => {
    if (schedulingRestore) return { error: 'Já existe uma restauração em andamento.' };
    schedulingRestore = true;
    try {
      const window = BrowserWindow.fromWebContents(event.sender);
      const { canceled, filePaths } = await dialog.showOpenDialog(window, {
        title: 'Escolher backup do Bancada Pro', defaultPath: backups.directory, properties: ['openFile'],
        filters: [{ name: 'Backup do Bancada Pro', extensions: ['sqlite'] }],
      });
      if (canceled || !filePaths[0]) return { value: false };
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning', title: 'Restaurar backup',
        message: 'Substituir os dados locais pelo conteúdo do backup?',
        detail: 'O aplicativo reiniciará e guardará uma cópia de segurança dos dados atuais antes de aplicar a restauração.',
        buttons: ['Cancelar', 'Restaurar e reiniciar'], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (response !== 1) return { value: false };
      await backups.stage(filePaths[0]);
      app.relaunch();
      app.quit();
      return { value: true };
    } catch (error) {
      console.error('Falha ao preparar restauração:', error);
      return { error: error.code ? 'Não foi possível ler ou preparar este backup.' : error.message };
    } finally {
      schedulingRestore = false;
    }
  });
  handle('desk:resumeIntegrations', async event => {
    if (!database || !integrationsPaused) return { value: false };
    const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
      type: 'warning', title: 'Reativar integrações',
      message: 'Retomar o WhatsApp automático e a comunicação com o portal?',
      detail: 'Confirme após conferir os dados restaurados e as OS já publicadas.',
      buttons: ['Cancelar', 'Reativar e reiniciar'], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (response !== 1) return { value: false };
    database.prepare("DELETE FROM app_settings WHERE key = 'integrations_paused_after_restore'").run();
    app.relaunch();
    app.quit();
    return { value: true };
  });

  const license = createStationLicense(join(app.getPath('userData'), 'licenca.json'), app.getVersion());
  function refreshLicense() {
    return net.online ? license.refresh() : license.status();
  }
  handle('desk:licenseStatus', () => ({ value: license.status() }));
  handle('desk:refreshLicense', async () => ({ value: await refreshLicense() }));
  if (license.status().state !== 'optional') {
    let nextLicenseCheck = 0;
    const checkLicense = async () => {
      if (!net.online || Date.now() < nextLicenseCheck) return;
      nextLicenseCheck = Date.now() + 60_000;
      const state = (await refreshLicense()).state;
      if (['active', 'denied'].includes(state)) nextLicenseCheck = Date.now() + 15 * 60 * 1000;
    };
    licenseTimer = setInterval(checkLicense, 60_000);
    void checkLicense();
  }

  const storeBrand = database && createStoreBrand(database, normalizeStoreLogo);
  handle('desk:storeBrand', () => ({ value: storeBrand?.get() ?? null }));
  handle('desk:saveStoreBrand', (_event, input) => {
    if (!storeBrand) return { error: 'Banco de dados local indisponível.' };
    try {
      return { value: storeBrand.save(input) };
    } catch (error) {
      return { error: error.code ? 'Não foi possível salvar a identidade da loja.' : error.message };
    }
  });
  const hub = integrationsPaused ? null : portalClient();
  const publication = desk && createOrderPublication(database, desk.getOrder, hub, compressPublicPhoto, storeBrand?.get);
  if (publication && hub) {
    let polling = false;
    const checkBudget = async () => {
      if (polling || !net.online) return;
      polling = true;
      try {
        await publication.processPending(Date.now(), { revocationsOnly: !license.status().allowed });
        await publication.pollBudget();
      } catch {
        if (budgetTimer) console.error('Falha ao consultar a aprovação de orçamento.');
      } finally {
        polling = false;
      }
    };
    budgetTimer = setInterval(checkBudget, 5_000);
    void checkBudget();
  }
  for (const [action, method] of [['portalDetails', 'details'], ['changePortal', 'requestChange'], ['refreshBudget', 'refreshBudget'], ['orderQuestions', 'questions']]) {
    handle(`desk:${action}`, async (_event, ...args) => {
      if (!publication) return { error: 'Banco de dados local indisponível.' };
      if (!license.status().allowed && (
        (method === 'requestChange' && args[1] !== null)
        || (method === 'questions' && (args[1] !== undefined || args[2] !== undefined))
      )) {
        return { error: 'Valide a licença em Configurações para publicar no portal.' };
      }
      try {
        return { value: await publication[method](...args) };
      } catch (error) {
        return { error: error.code || error instanceof TypeError
          ? 'Não foi possível confirmar a alteração no portal.'
          : error.message };
      }
    });
  }

  handle('desk:portalQr', async (_event, id) => {
    try {
      const url = publication?.details(id).url;
      return { value: url ? await QRCode.toDataURL(url, { width: 192, margin: 4, errorCorrectionLevel: 'M' }) : null };
    } catch {
      return { error: 'Não foi possível gerar o QR Code desta ordem.' };
    }
  });

  const sender = integrationsPaused ? null : metaSender(process.env, fetch, data => renderWhatsAppReceipt(data, storeBrand?.get()));
  const readReceipts = integrationsPaused ? null : receiptsClient();
  handle('desk:whatsappStatus', () => ({
    value: {
      configured: Boolean(desk && sender && license.status().allowed), receiptsConfigured: Boolean(desk && readReceipts),
      portalLinksConfigured: Boolean(desk && sender?.portalOrigin),
      publicUpdatesConfigured: Boolean(desk && sender?.updateOrigin),
      receiptConfigured: Boolean(desk && sender?.receiptConfigured),
      pickupConfigured: Boolean(desk && sender?.pickupConfigured),
      pickupReminderDays: desk && sender?.reminderSchedule ? sender.reminderSchedule : [],
      budgetNotificationsConfigured: Boolean(desk && sender?.budgetOrigin && sender?.approvalConfigured),
    },
  }));
  if (desk && (sender || readReceipts)) {
    const queue = createWhatsAppQueue(database);
    let processing = false;
    let nextPickupCheck = 0;
    const tick = async () => {
      if (processing || !net.online) return;
      processing = true;
      try {
        const operations = [];
        if (license.status().allowed && sender?.reminderSchedule.length && Date.now() >= nextPickupCheck) {
          const now = Date.now();
          nextPickupCheck = now + 60_000;
          operations.push(Promise.resolve().then(() => queue.schedulePickupReminders(sender.reminderSchedule, now)));
        }
        if (sender && license.status().allowed) {
          const confirmQuestion = hub && (async (origin, token, id) => {
            if (hub.origin !== origin) return false;
            const latest = (await hub.questions(token)).at(-1);
            return latest?.id === id && !latest.answer;
          });
          operations.push(queue.deliverOne(sender, Date.now(), confirmQuestion));
        }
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

  handle('desk:purchaseMessage', async (_event, supplierId, action, purchaseId) => {
    if (!desk) return { error: 'Banco de dados local indisponível.' };
    try {
      const { phone, text } = purchaseId == null ? desk.purchaseMessage(supplierId) : desk.purchaseOrderMessage(purchaseId);
      if (action === 'copy') {
        clipboard.writeText(text);
      } else if (action === 'whatsapp') {
        if (!/^[1-9][0-9]{7,14}$/.test(phone ?? '')) throw new Error('Cadastre o WhatsApp deste fornecedor.');
        const url = new URL(`https://wa.me/${phone}`);
        url.searchParams.set('text', text);
        if (url.href.length > 8_000) throw new Error('A lista é longa. Use Copiar lista no lugar do link.');
        await shell.openExternal(url.href);
      } else {
        throw new Error('Ação inválida.');
      }
      return { value: true };
    } catch (error) {
      return { error: error.message };
    }
  });

  for (const action of ['repairKnowledge', 'saveRepairKnowledge', 'findWarrantyDevices', 'deviceHistory', 'orderWarranty', 'registerWarranty', 'cardFinance', 'addCashMovement', 'orderCardPayments', 'saveCardRate', 'registerCardPayment', 'voidCardPayment', 'dashboard', 'whatsappHistory', 'inventory', 'createPurchaseOrder', 'receivePurchaseItem', 'cancelPurchaseOrder', 'saveSupplier', 'savePart', 'adjustStock', 'orderInventory', 'setPartNeed', 'consumePart', 'reverseConsumption', 'openRMA', 'updateRMA', 'list', 'addCustomer', 'setWhatsAppConsent', 'addDevice', 'addOrder', 'getOrder', 'updateSchedule', 'setStatus', 'saveBudget']) {
    handle(`desk:${action}`, (event, ...args) => {
      if (!desk) return { error: 'Banco de dados local indisponível.' };
      try {
        if (action === 'addOrder') return { value: desk.addOrder(staff.assignmentInput(event.sender.id, null, args[0])) };
        if (action === 'updateSchedule') return { value: desk.updateSchedule(args[0], staff.assignmentInput(event.sender.id, args[0], args[1])) };
        const value = desk[action](...args);
        if (action === 'list') return { value: staff.limitList(event.sender.id, value) };
        if (action === 'orderCardPayments') return { value: staff.visiblePayments(event.sender.id, value) };
        return { value };
      } catch (error) {
        if (!error.code) return { error: error.message };
        console.error('Falha na operação da bancada:', error);
        return { error: 'Não foi possível concluir a operação no banco local.' };
      }
    });
  }

  handle('desk:findLabelOrder', (_event, value) => {
    try {
      if (!database) throw new Error('Banco de dados local indisponível.');
      const id = readLabelOrderId(value);
      if (!database.prepare('SELECT 1 FROM service_orders WHERE id = ?').get(id)) {
        throw new Error('Esta OS não foi encontrada nesta bancada.');
      }
      return { value: id };
    } catch (error) {
      return { error: error.code ? 'Não foi possível consultar o banco local.' : error.message };
    }
  });

  handle('desk:outputOrderLabel', async (event, id, action) => {
    if (!desk) return { error: 'Banco de dados local indisponível.' };
    if (!['print', 'pdf'].includes(action)) return { error: 'Operação inválida.' };
    let labelWindow;
    try {
      const order = desk.getOrder(id);
      const window = BrowserWindow.fromWebContents(event.sender);
      let destination;
      if (action === 'pdf') {
        const result = await dialog.showSaveDialog(window, {
          title: 'Salvar etiqueta 80 × 50 mm',
          defaultPath: `${labelCode(id)}-etiqueta.pdf`,
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        });
        if (result.canceled || !result.filePath) return { value: false };
        destination = result.filePath;
      }
      const markup = await renderOrderLabel(order);
      labelWindow = new BrowserWindow({
        show: false, parent: window, title: 'Etiqueta de bancada',
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      await labelWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(markup));
      if (destination) {
        const pdf = await labelWindow.webContents.printToPDF({ preferCSSPageSize: true });
        await writeFile(destination, pdf);
        return { value: true };
      }
      const printed = await new Promise((resolve, reject) => {
        labelWindow.webContents.print({ silent: false, pageSize: labelSize, margins: { marginType: 'none' } }, (success, reason) => {
          if (success || reason === 'Print job canceled') resolve(success);
          else reject(new Error('Não foi possível imprimir. Confira a impressora ou salve a etiqueta em PDF.'));
        });
      });
      return { value: printed };
    } catch (error) {
      return { error: error.code ? 'Não foi possível gerar a etiqueta.' : error.message };
    } finally {
      if (labelWindow && !labelWindow.isDestroyed()) labelWindow.destroy();
    }
  });

  function printDocument(contents, pageSize = 'A4') {
    return new Promise((resolve, reject) => {
      contents.print({ silent: false, pageSize }, (success, reason) => {
        if (success || reason === 'Print job canceled') resolve(success);
        else reject(new Error('Não foi possível imprimir. Confira a impressora ou salve o documento em PDF.'));
      });
    });
  }

  handle('desk:outputPickupReceipt', async (event, id, action) => {
    if (!desk) return { error: 'Banco de dados local indisponível.' };
    if (!['print', 'pdf'].includes(action)) return { error: 'Operação inválida.' };
    let receiptWindow;
    try {
      const markup = renderPickupReceipt(desk.getOrder(id), storeBrand?.get());
      const parent = BrowserWindow.fromWebContents(event.sender);
      let destination;
      if (action === 'pdf') {
        const result = await dialog.showSaveDialog(parent, {
          title: 'Salvar termo de retirada',
          defaultPath: `${labelCode(id)}-retirada.pdf`,
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        });
        if (result.canceled || !result.filePath) return { value: false };
        destination = result.filePath;
      }

      receiptWindow = new BrowserWindow({
        show: false, parent, title: 'Termo de retirada',
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      await receiptWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(markup));
      if (destination) {
        const pdf = await receiptWindow.webContents.printToPDF({ preferCSSPageSize: true });
        await writeFile(destination, pdf);
        return { value: true };
      }
      return { value: await printDocument(receiptWindow.webContents) };
    } catch (error) {
      return { error: error.code ? 'Não foi possível gerar o termo de retirada.' : error.message };
    } finally {
      if (receiptWindow && !receiptWindow.isDestroyed()) receiptWindow.destroy();
    }
  });

  handle('desk:saveReceipt', async (event, id, action = 'pdf', format = 'a4') => {
    if (!desk) return { error: 'Banco de dados local indisponível.' };
    if (!['print', 'pdf'].includes(action)) return { error: 'Operação inválida.' };
    if (!['compact', 'a4'].includes(format)) return { error: 'Formato inválido.' };
    const compact = format === 'compact';
    let guideWindow;
    try {
      const order = desk.getOrder(id);
      const parent = BrowserWindow.fromWebContents(event.sender);
      let destination;
      if (action === 'pdf') {
        const result = await dialog.showSaveDialog(parent, {
          title: 'Salvar guia de entrada da OS',
          defaultPath: `${labelCode(id)}-guia-de-entrada${compact ? '-80mm' : ''}.pdf`,
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        });
        if (result.canceled || !result.filePath) return { value: false };
        destination = result.filePath;
      }

      if (compact) {
        const markup = renderCompactIntakeGuide(order, storeBrand?.get());
        guideWindow = new BrowserWindow({
          show: false, parent, title: 'Guia de entrada compacta',
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        });
        await guideWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(markup));
      }
      const contents = guideWindow?.webContents ?? event.sender;
      if (action === 'print') return { value: await printDocument(contents, compact ? compactGuideSize : 'A4') };
      const pdf = await contents.printToPDF(compact ? { preferCSSPageSize: true } : { pageSize: 'A4' });
      await writeFile(destination, pdf);
      return { value: true };
    } catch (error) {
      return { error: error.code ? 'Não foi possível gerar a guia de entrada.' : error.message };
    } finally {
      if (guideWindow && !guideWindow.isDestroyed()) guideWindow.destroy();
    }
  });

  createWindow(splash);
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('will-quit', () => {
  clearInterval(licenseTimer);
  clearInterval(backupTimer);
  clearInterval(whatsappTimer);
  clearInterval(budgetTimer);
  budgetTimer = undefined;
  whatsappTimer = undefined;
  database?.close();
});
