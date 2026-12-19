const { labelCode } = require('./order-label.cjs');

const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function renderPickupReceipt(order, brand) {
  if (!['Pronta', 'Entregue'].includes(order.status)) {
    throw new Error('O termo de retirada fica disponível quando a OS está pronta para retirada.');
  }
  const code = labelCode(order.id);
  const delivered = order.status === 'Entregue' && order.history.find(event => event.status === 'Entregue');
  const identifiers = [order.imei && `IMEI ${order.imei}`, order.serial && `Série ${order.serial}`].filter(Boolean);

  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>Termo de retirada · ${code}</title>
<style>
  @page { size: A4; margin: 16mm; }
  body { font: 11pt Arial, sans-serif; color: #152945; margin: 0; overflow-wrap: anywhere; }
  header { display: flex; justify-content: space-between; align-items: center; gap: 18px; padding-bottom: 12px; border-bottom: 2px solid #b38b35; }
  .brand { display: flex; align-items: center; gap: 10px; }
  img { width: 40px; height: 40px; object-fit: contain; }
  h1 { margin: 22px 0 8px; font-size: 20pt; }
  dl { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 18px; margin: 18px 0 24px; }
  dt { font-weight: bold; }
  dd { margin: 4px 0 0; }
  .signatures { break-inside: avoid; margin-top: 26px; }
  .line { border-bottom: 1px solid; height: 28px; margin: 14px 0 5px; }
</style></head><body>
<header><div class="brand">
  ${brand?.logo ? `<img src="data:image/png;base64,${escapeHtml(brand.logo)}" alt="">` : ''}
  <strong>${escapeHtml(brand?.name || 'Bancada Pro')}</strong>
</div><strong>${code}</strong></header>
<h1>Termo de retirada do equipamento</h1>
<dl>
  <div><dt>Cliente da OS</dt><dd>${escapeHtml(order.customer)}</dd></div>
  <div><dt>Equipamento</dt><dd>${escapeHtml(order.model)}</dd></div>
  ${identifiers.length ? `<div><dt>Identificação do equipamento</dt><dd>${escapeHtml(identifiers.join(' · '))}</dd></div>` : ''}
  <div><dt>Data da retirada</dt><dd>${delivered ? dateTime.format(new Date(delivered.created_at)) : '____/____/________ às ____:____'}</dd></div>
</dl>
<p>Declaro que recebi o equipamento identificado neste termo, referente à ordem de serviço ${code}.</p>
<div class="signatures">
  <div class="line"></div><span>Nome completo de quem retirou o equipamento</span>
  <div class="line"></div><span>Assinatura de quem recebeu o equipamento</span>
</div>
</body></html>`;
}

module.exports = { renderPickupReceipt };
