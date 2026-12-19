const { labelCode } = require('./order-label.cjs');

const compactGuideSize = { width: 80_000, height: 120_000 };
const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function renderCompactIntakeGuide(order, brand) {
  const code = labelCode(order.id);
  const due = order.due_date ? order.due_date.split('-').reverse().join('/') : 'Sem previsão';
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Guia de entrada · ${code}</title>
<style>
  @page { size: 80mm 120mm; margin: 4mm; }
  body { margin: 0; color: #000; font: 9pt/1.2 Arial, sans-serif; overflow-wrap: anywhere; }
  header { text-align: center; padding-bottom: 2mm; border-bottom: 1px dashed; }
  header p { margin: 1mm 0; }
  h1 { margin: 1mm 0 0; font: bold 16pt monospace; }
  dl { margin: 2mm 0 0; }
  dt { font-weight: bold; }
  dd { margin: 0 0 1.5mm; }
  .dates { display: flex; gap: 4mm; }
  footer { margin-top: 2mm; border-top: 1px dashed; break-inside: avoid; }
  footer p { margin: 2mm 0 0; }
  footer .signature { margin-top: 9mm; border-top: 1px solid; padding-top: 1mm; }
</style></head><body>
<header>
  <strong>${escapeHtml(brand?.name || 'Bancada Pro')}</strong>
  <p>Guia de entrada do equipamento</p>
  <h1>${code}</h1>
</header>
<dl>
  <div><dt>Cliente</dt><dd>${escapeHtml(order.customer)}</dd></div>
  <div><dt>Equipamento</dt><dd>${escapeHtml(order.model)}</dd></div>
  <div class="dates">
    <div><dt>Entrada</dt><dd>${dateTime.format(new Date(order.created_at))}</dd></div>
    <div><dt>Previsão de entrega</dt><dd>${escapeHtml(due)}</dd></div>
  </div>
</dl>
<footer>
  <p>Confirmo a entrega do equipamento à assistência.</p>
  <p class="signature">Assinatura do cliente ou responsável</p>
  <p><strong>Apresente esta guia no balcão na retirada.</strong></p>
</footer></body></html>`;
}

module.exports = { compactGuideSize, renderCompactIntakeGuide };
