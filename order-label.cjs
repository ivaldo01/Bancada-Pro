const QRCode = require('qrcode');

const labelSize = { width: 80_000, height: 50_000 };

function labelCode(id) {
  return `OS-${String(id).padStart(6, '0')}`;
}

function readLabelOrderId(value) {
  const match = typeof value === 'string' && /^(?:(?:BANCADA-PRO:)?OS-)?(\d{1,16})$/i.exec(value.trim());
  const id = Number(match?.[1]);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Leia uma etiqueta Bancada Pro ou digite o número da OS.');
  return id;
}

function escapeLabel(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

async function renderOrderLabel(order) {
  const code = labelCode(order.id);
  const qr = await QRCode.toDataURL(`BANCADA-PRO:${code}`, { margin: 4, scale: 8, errorCorrectionLevel: 'M' });
  const due = order.due_date ? order.due_date.split('-').reverse().join('/') : 'Sem previsão';

  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>Etiqueta ${code}</title>
<style>
  @page { size: 80mm 50mm; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; width: 80mm; height: 50mm; padding: 3mm; font: 10pt Arial, sans-serif; color: #000; background: #fff; }
  header { display: flex; justify-content: space-between; align-items: baseline; padding-bottom: 2mm; border-bottom: 0.3mm solid; }
  header strong { font-size: 15pt; }
  main { display: grid; grid-template-columns: minmax(0, 1fr) 26mm; gap: 2mm; align-items: center; }
  dl { margin: 2mm 0 0; }
  dt { font-size: 8pt; line-height: 1.05; font-weight: bold; }
  dd { margin: 0 0 1mm; line-height: 1.15; overflow-wrap: anywhere; }
  dd.limited { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  img { display: block; width: 26mm; height: 26mm; image-rendering: pixelated; }
</style></head><body>
<header><strong>${code}</strong><span>Bancada Pro</span></header>
<main><dl>
<dt>Aparelho</dt><dd class="limited">${escapeLabel(order.model)}</dd>
<dt>Cliente</dt><dd class="limited">${escapeLabel(order.customer)}</dd>
<dt>Prazo</dt><dd>${escapeLabel(due)}</dd>
</dl><img src="${qr}" alt="QR Code interno da ${code}"></main>
</body></html>`;
}

module.exports = { labelSize, labelCode, readLabelOrderId, renderOrderLabel };
