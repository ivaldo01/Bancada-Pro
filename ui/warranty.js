function warrantyHistoryTable(orders, currentOrderId) {
  return table('Histórico de ordens do aparelho', orders, [
    ['OS', row => row.id === currentOrderId ? orderCode(row.id)
      : `<a class="text-link code" href="#ordens/${row.id}">${orderCode(row.id)}</a>`],
    ['Entrada', row => dateTime.format(new Date(row.created_at))],
    ['Defeito informado', row => escapeHtml(row.reported_issue)],
    ['Status da OS', row => escapeHtml(row.status)],
    ['Garantia', row => row.warrantyStatus
      ? `<strong>${row.warrantyStatus}</strong><br>${displayDueDate(row.starts_on)} a ${displayDueDate(row.ends_on)}<br>${escapeHtml(row.coverage)}`
      : 'Sem registro'],
  ], 'Nenhuma OS cadastrada para este aparelho.');
}

async function renderWarranty(current, deviceId) {
  content.innerHTML = '<h1>Garantia</h1><p role="status">Consultando o histórico…</p>';
  if (!window.bancada) {
    content.innerHTML = '<h1>Garantia</h1><p>Consulte o histórico dos aparelhos no aplicativo desktop.</p>';
    return;
  }

  try {
    if (deviceId) {
      const { device, orders } = await deskCall('deviceHistory', deviceId);
      if (!current()) return;
      content.innerHTML = `<h1>Garantia</h1><p><a class="text-link" href="#garantia">Buscar outro aparelho</a></p>
        <p>${escapeHtml(device.model)} · ${escapeHtml(device.customer)}</p>
        ${warrantyHistoryTable(orders)}`;
      return;
    }

    content.innerHTML = `<h1>Garantia</h1>${form('Buscar aparelho', 'findWarrantyDevices', `
      ${textInput('Modelo, cliente, IMEI ou número de série', 'query', 120)}
    `, 'Buscar')}<div data-warranty-results aria-live="polite"></div>`;
    const results = content.querySelector('[data-warranty-results]');
    async function search(query) {
      const devices = await deskCall('findWarrantyDevices', query);
      if (!current()) return;
      results.innerHTML = table(devices.length === 50 ? 'Primeiros 50 aparelhos encontrados' : 'Aparelhos encontrados', devices, [
        ['Aparelho', row => `<a class="text-link" href="#garantia/${row.id}">${escapeHtml(row.model)}</a>`],
        ['Cliente', row => escapeHtml(row.customer)],
        ['IMEI', row => escapeHtml(row.imei || '—')],
        ['Número de série', row => escapeHtml(row.serial || '—')],
      ], 'Nenhum aparelho encontrado.');
    }
    await search('');
    if (current()) bindInventoryForms(content, (_, values) => search(values.query));
  } catch (error) {
    if (current()) content.innerHTML = `<h1>Garantia</h1><p role="alert">${escapeHtml(error.message)}</p>
      <p><a class="text-link" href="#garantia">Buscar aparelho</a></p>`;
  }
}

function warrantySection() {
  return `<details class="card desk-card portal-publication"><summary>Histórico do aparelho e garantia</summary>
    <div data-order-warranty></div></details>`;
}

function bindOrderWarranty(container, id, current) {
  const target = container.querySelector('[data-order-warranty]');
  if (!target) return;

  async function load(feedback = '') {
    const { orders } = await deskCall('orderWarranty', id);
    if (!current()) return;
    const record = orders.find(row => row.id === id);
    target.innerHTML = `<p class="desk-feedback" role="status">${escapeHtml(feedback)}</p>
      ${record.starts_on ? '' : record.status !== 'Entregue' ? '<p>Registre a garantia após marcar esta OS como entregue.</p>'
      : form('Registrar garantia desta OS', 'registerWarranty', `
        <label>Prazo em dias corridos<input name="days" type="number" min="1" max="3650" step="1" required></label>
        <label class="full-width">Cobertura<textarea name="coverage" maxlength="1000" required></textarea></label>
        <p class="full-width">O prazo começa na data de entrega. Confira a cobertura antes de registrar.</p>
      `, 'Registrar garantia')}
      ${warrantyHistoryTable(orders, id)}`;
    bindInventoryForms(target, async (action, values) => {
      await deskCall(action, id, { days: Number(values.days), coverage: values.coverage });
      if (current()) await load('Garantia registrada.');
    });
  }

  const details = target.closest('details');
  details.addEventListener('toggle', async () => {
    if (!details.open) return;
    try {
      await load();
    } catch (error) {
      if (current()) target.textContent = error.message;
    }
  });
}
