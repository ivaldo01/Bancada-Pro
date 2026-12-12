const { projectStoreBrand } = require('./portal/store-brand.cjs');
const { BrowserWindow } = require('electron');

const formatDateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

async function renderWhatsAppReceipt({ code, model, category, receivedAt }, storeBrand) {
  const brand = projectStoreBrand(storeBrand);
  const html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>Comprovante de entrada</title>
<style>
  @page { size: A4; margin: 20mm; }
  body { font: 14px/1.55 Arial, sans-serif; color: #172b43; margin: 0; }
  header { border-bottom: 2px solid #c99839; padding-bottom: 12px; }
  header img { display: block; max-width: 54px; max-height: 54px; margin-bottom: 6px; }
  header strong { font-size: 19px; color: #0d2c54; }
  header span { display: block; color: #526277; }
  h1 { font-size: 25px; margin: 20px 0 16px; color: #0d2c54; }
  dl { border: 1px solid #dfe6ee; border-radius: 8px; padding: 14px 18px; margin: 0; }
  dt { font-weight: bold; margin-top: 8px; }
  dt:first-child { margin-top: 0; }
  dd { margin: 0; overflow-wrap: anywhere; }
</style></head><body>
<header>${brand?.logo ? `<img src="data:image/png;base64,${brand.logo}" alt="">` : ''}
<strong>${escapeHtml(brand?.name || 'Bancada Pro')}</strong><span>${brand?.name ? 'Bancada Pro · ' : ''}Silva &amp; CO. Systems</span></header>
<h1>Comprovante de entrada da OS</h1>
<dl>
  <dt>Ordem de serviço</dt><dd>${escapeHtml(code)}</dd>
  <dt>Equipamento</dt><dd>${escapeHtml(category)} · ${escapeHtml(model)}</dd>
  <dt>Data de entrada</dt><dd>${escapeHtml(formatDateTime.format(new Date(receivedAt)))}</dd>
</dl>
</body></html>`;

  const window = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  try {
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return await window.webContents.printToPDF({ pageSize: 'A4', preferCSSPageSize: true });
  } finally {
    if (!window.isDestroyed()) window.destroy();
  }
}

module.exports = { renderWhatsAppReceipt };
