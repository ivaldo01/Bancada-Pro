const purchaseCode = id => `PC-${String(id).padStart(6, '0')}`;

const rmaStatuses = ['Aberto', 'Em análise', 'Resolvido', 'Cancelado'];
const lotLabel = lot => lot.code || (lot.entry_id ? 'Lote #' + (lot.lot_id ?? lot.id) : 'Saldo anterior');

const movementLabels = {
  entry: 'Entrada', exit: 'Saída manual', consumption: 'Baixa na OS', reversal: 'Estorno de baixa',
};

function movementTable(title, movements, { inOrder = false } = {}) {
  const columns = [
    ['Data', row => dateTime.format(new Date(row.created_at))],
    ['Peça', row => `${escapeHtml(row.sku)} · ${escapeHtml(row.name)}`],
    ['Movimento', row => movementLabels[row.kind]],
    ['Quantidade', row => `${row.delta > 0 ? '+' : ''}${row.delta}`],
    ['Saldo após movimento', row => row.balance_after],
    ['Observação', row => escapeHtml(row.note || '—')],
  ];
  if (inOrder) {
    columns.push(['Ações', row => {
      if (row.kind !== 'consumption') return '—';
      return row.reversed_by ? 'Estornado' : `<button class="publication-revoke" type="button" data-reverse-part="${row.id}">Estornar</button>`;
    }]);
  } else {
    columns.push(['Origem', row => row.order_id ? `<a class="text-link code" href="#ordens/${row.order_id}">${orderCode(row.order_id)}</a>`
      : row.purchase_id ? `<span class="code">${purchaseCode(row.purchase_id)}</span>` : '—']);
  }
  return table(title, movements, columns, 'Nenhuma movimentação registrada.');
}

function partOptions(parts) {
  return option('', 'Selecione a peça') + parts.map(part =>
    option(part.id, `${part.sku} · ${part.name} · saldo ${part.balance}`)
  ).join('');
}

function stockFields(parts) {
  return `
    <label>Peça<select name="partId" required>${partOptions(parts)}</select></label>
    <label>Quantidade<input type="number" name="quantity" min="1" step="1" required></label>
    <label class="full-width">Observação<input name="note" maxlength="500"></label>`;
}

function stockPayload(values) {
  return { partId: Number(values.partId), quantity: Number(values.quantity), note: values.note, kind: values.kind };
}

function partForm(suppliers) {
  return form('Cadastrar peça', 'savePart', `
    <input type="hidden" name="id">
    ${textInput('Código da peça', 'sku', 50, { required: true })}
    ${textInput('Nome', 'name', 120, { required: true })}
    <label>Estoque mínimo<input name="minimum" type="number" min="0" step="1" value="0" required></label>
    <label>Fornecedor preferencial<select name="supplierId">
      ${option('', 'Sem fornecedor')}${suppliers.map(supplier => option(supplier.id, supplier.name)).join('')}
    </select></label>
  `, 'Salvar peça');
}

function supplierSection(suppliers) {
  return `<details class="card desk-card portal-publication" data-supplier-section>
    <summary>Fornecedores</summary>
    ${table('Fornecedores cadastrados', suppliers, [
      ['Fornecedor', row => escapeHtml(row.name)], ['WhatsApp', row => escapeHtml(row.phone ? '+' + row.phone : '—')],
      ['Ações', row => `<button class="stock-edit" type="button" data-edit-supplier="${row.id}">Editar</button>`],
    ], 'Nenhum fornecedor cadastrado.')}
    <button class="stock-edit" type="button" data-new-supplier hidden>Novo fornecedor</button>
    ${form('Cadastrar fornecedor', 'saveSupplier', `<input type="hidden" name="id">
      ${textInput('Nome do fornecedor', 'name', 120, { required: true })}
      ${textInput('WhatsApp', 'phone', 40, { type: 'tel' })}
    `, 'Salvar fornecedor')}
  </details>`;
}

function purchasesSection(purchases) {
  return `<details class="card desk-card portal-publication" data-purchase-section>
    <summary>Lista de compras</summary>
    <p class="desk-feedback" role="status" data-purchase-feedback></p>
    ${purchases.map(group => `
      ${table(escapeHtml(group.name), group.items, [
        ['Código', row => escapeHtml(row.sku)], ['Peça', row => escapeHtml(row.name)],
        ['Saldo', row => row.balance], ['Mínimo', row => row.minimum], ['Pendente em OS', row => row.waiting],
        ['Em pedido', row => row.on_order], ['Quantidade sugerida', row => row.suggested],
      ], '')}
      <div class="publication-actions">
        <button class="primary-button" type="button" data-purchase-copy="${group.id ?? ''}">Copiar lista</button>
        ${group.phone ? `<button class="primary-button" type="button" data-purchase-whatsapp="${group.id}">Abrir no WhatsApp</button>` : ''}
      </div>
      ${group.id == null ? '' : `<details class="purchase-entry">
        <summary>Registrar pedido</summary>
        <p>Confirme as quantidades pedidas. Use zero para tirar uma peça deste pedido.</p>
        ${form('Itens do pedido', 'createPurchaseOrder', `
          <input type="hidden" name="supplierId" value="${group.id}">
          ${group.items.map(item => `<input type="hidden" name="suggested-${item.id}" value="${item.suggested}">
          <label>${escapeHtml(item.sku)} · ${escapeHtml(item.name)}
            <input name="item-${item.id}" type="number" min="0" max="${Math.min(2147483647, item.suggested)}" step="1"
              value="${Math.min(2147483647, item.suggested)}" required></label>`).join('')}
          ${textInput('Referência do fornecedor', 'reference', 120)}
        `, 'Salvar pedido em aberto')}
      </details>`}`).join('') || '<p>Nenhuma peça precisa de reposição.</p>'}
  </details>`;
}

function purchaseOrdersSection(orders, openOrderId) {
  return `<details class="card desk-card portal-publication" data-purchase-orders-section>
    <summary>Pedidos registrados</summary>
    <p class="desk-feedback" role="status" data-purchase-orders-feedback></p>
    ${orders.map(order => {
      const pending = !order.canceled_at && order.pending > 0;
      const status = order.canceled_at ? (order.received ? 'Saldo cancelado' : 'Cancelado')
        : !pending ? 'Recebido' : order.received ? 'Recebido parcialmente' : 'Em aberto';
      return `<details class="purchase-entry" data-purchase-order="${order.id}"${order.id === openOrderId ? ' open' : ''}>
        <summary><span class="code">${purchaseCode(order.id)}</span> · ${escapeHtml(order.supplier)} · ${status}</summary>
        <p>${dateTime.format(new Date(order.created_at))}${order.reference ? ` · Ref. ${escapeHtml(order.reference)}` : ''}</p>
        ${table('Itens do pedido', order.items, [
          ['Peça', item => `${escapeHtml(item.sku)} · ${escapeHtml(item.name)}`],
          ['Pedidos', item => item.ordered],
          ['Recebidos', item => item.received],
          [order.canceled_at ? 'Cancelados' : 'Pendentes', item => item.pending],
          ['Receber', item => pending && item.pending ? `
            <form class="purchase-receive" data-action="receivePurchaseItem">
              <input type="hidden" name="itemId" value="${item.id}">
              <input type="hidden" name="purchaseId" value="${order.id}">
              <input type="hidden" name="expectedReceived" value="${item.received}">
              <input type="number" name="quantity" min="1" max="${item.pending}" step="1" required
                aria-label="Quantidade recebida de ${escapeHtml(item.name)}" placeholder="${item.pending}">
              <input name="lotCode" maxlength="120" aria-label="Código do lote do fornecedor" placeholder="Lote (opcional)">
              <button class="primary-button" type="submit">Receber</button>
              <p class="form-message" role="alert"></p>
            </form>` : '—'],
        ], '')}
        ${pending ? `<div class="publication-actions">
          <button class="primary-button" type="button" data-order-copy="${order.id}">Copiar saldo</button>
          ${order.phone ? `<button class="primary-button" type="button" data-order-whatsapp="${order.id}">Abrir no WhatsApp</button>` : ''}
          <button class="publication-revoke" type="button" data-cancel-purchase="${order.id}">Cancelar saldo pendente</button>
        </div>` : ''}
      </details>`;
    }).join('') || '<p>Nenhum pedido registrado.</p>'}
  </details>`;
}

function inventoryContent({ parts, movements, suppliers, purchases, purchaseOrders, lots }, openOrderId) {
  const catalog = table('Peças cadastradas', parts, [
    ['Código', row => `<span class="code">${escapeHtml(row.sku)}</span>`],
    ['Peça', row => escapeHtml(row.name)], ['Fornecedor', row => escapeHtml(row.supplier || '—')], ['Saldo', row => row.balance], ['Mínimo', row => row.minimum],
    ['Situação', row => {
      if (!row.balance) return '<span class="stock-low">Sem saldo</span>';
      if (row.balance < row.minimum) return '<span class="stock-low">Abaixo do mínimo</span>';
      if (row.balance === row.minimum) return '<span class="stock-low">No mínimo</span>';
      return 'Disponível';
    }],
    ['Ações', row => `<button class="stock-edit" type="button" data-edit-part="${row.id}">Editar</button>`],
  ], 'Cadastre uma peça para registrar entradas e baixas.');

  const partById = new Map(parts.map(part => [part.id, part]));
  const lotSection = `<details class="card desk-card portal-publication"><summary>Lotes disponíveis</summary>
    ${table('Saldo por lote', lots, [
      ['Peça', row => escapeHtml(partById.get(row.part_id).name)],
      ['Lote', row => escapeHtml(lotLabel(row))],
      ['Fornecedor', row => escapeHtml(row.supplier || '—')],
      ['Pedido', row => row.purchase_id ? purchaseCode(row.purchase_id) : '—'],
      ['Saldo', row => row.available],
    ], 'Nenhum lote com saldo.')}</details>`;

  const adjustment = parts.length ? form('Movimentar estoque', 'adjustStock', `
    <label>Operação<select name="kind" required>
      ${option('entry', 'Entrada')}${option('exit', 'Saída manual')}
    </select></label>${stockFields(parts)}
  `, 'Registrar movimento') : '';

  return `<section class="inventory-layout" aria-label="Controle de estoque">
    <div>${catalog}${lotSection}${purchasesSection(purchases)}${purchaseOrdersSection(purchaseOrders, openOrderId)}${movementTable('Últimas movimentações', movements)}</div>
    <div><button class="stock-edit" type="button" data-new-stock-part hidden>Novo cadastro</button>${partForm(suppliers)}${adjustment}${supplierSection(suppliers)}</div>
  </section>`;
}

function bindInventoryForms(container, submit) {
  for (const editor of container.querySelectorAll('form[data-action]')) {
    editor.addEventListener('submit', async event => {
      event.preventDefault();
      const button = editor.querySelector('button[type="submit"]');
      const message = editor.querySelector('.form-message');
      if (button.disabled) return;
      button.disabled = true;
      message.textContent = '';
      try {
        await submit(editor.dataset.action, Object.fromEntries(new FormData(editor)));
      } catch (error) {
        message.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
  }
}

async function renderInventory(current) {
  const route = location.hash;
  const active = () => current() && location.hash === route;
  content.innerHTML = '<h1>Estoque e peças</h1><p role="status">Consultando estoque…</p>';
  if (!window.bancada) {
    content.innerHTML = '<h1>Estoque e peças</h1><section class="card module"><h2>Disponível no aplicativo desktop</h2><p>Use o Bancada Pro no computador da assistência para acessar o saldo e as movimentações.</p></section>';
    return;
  }

  async function load(feedback = '', openOrderId = null) {
    const purchaseOrdersOpen = content.querySelector('[data-purchase-orders-section]')?.open ?? false;
    const expanded = content.querySelector('[data-purchase-order][open]');
    const selectedOrder = openOrderId ?? (expanded ? Number(expanded.dataset.purchaseOrder) : null);
    const suppliersOpen = content.querySelector('[data-supplier-section]')?.open ?? false;
    const purchasesOpen = content.querySelector('[data-purchase-section]')?.open ?? false;
    const data = await deskCall('inventory');
    if (!active()) return;
    content.innerHTML = `<h1>Estoque e peças</h1><p class="desk-feedback" role="status">${escapeHtml(feedback)}</p>${inventoryContent(data, selectedOrder)}`;
    content.querySelector('[data-supplier-section]').open = suppliersOpen;
    content.querySelector('[data-purchase-section]').open = purchasesOpen;
    content.querySelector('[data-purchase-orders-section]').open = purchaseOrdersOpen || Boolean(openOrderId);
    bindInventoryForms(content, async (action, values) => {
      if (action === 'savePart') {
        await deskCall(action, {
          id: values.id ? Number(values.id) : null, sku: values.sku, name: values.name,
          minimum: Number(values.minimum), supplierId: values.supplierId ? Number(values.supplierId) : null,
        });
      } else if (action === 'saveSupplier') {
        await deskCall(action, { id: values.id ? Number(values.id) : null, name: values.name, phone: values.phone });
      } else if (action === 'createPurchaseOrder') {
        const items = Object.entries(values)
          .filter(([name, count]) => name.startsWith('item-') && Number(count) > 0)
          .map(([name, count]) => ({
            partId: Number(name.slice(5)), quantity: Number(count), expectedSuggested: Number(values[`suggested-${name.slice(5)}`]),
          }));
        const id = await deskCall(action, { supplierId: Number(values.supplierId), reference: values.reference, items });
        if (active()) await load(`Pedido ${purchaseCode(id)} registrado.`, id);
        return;
      } else if (action === 'receivePurchaseItem') {
        await deskCall(action, Number(values.itemId), {
          quantity: Number(values.quantity), expectedReceived: Number(values.expectedReceived), lotCode: values.lotCode,
        });
        if (active()) await load('Recebimento registrado no estoque.', Number(values.purchaseId));
        return;
      } else {
        await deskCall(action, stockPayload(values));
      }
      const message = { savePart: 'Peça salva.', saveSupplier: 'Fornecedor salvo.', adjustStock: 'Movimento registrado.' };
      if (active()) await load(message[action]);
    });

    const editor = content.querySelector('[data-action=savePart]');
    const title = editor.closest('section').querySelector('h2');
    const create = content.querySelector('[data-new-stock-part]');
    create.addEventListener('click', () => {
      editor.reset();
      title.textContent = 'Cadastrar peça';
      create.hidden = true;
      editor.elements.namedItem('sku').focus();
    });

    for (const button of content.querySelectorAll('[data-edit-part]')) {
      button.addEventListener('click', () => {
        const part = data.parts.find(item => item.id === Number(button.dataset.editPart));
        title.textContent = 'Editar peça';
        create.hidden = false;
        for (const name of ['id', 'sku', 'name', 'minimum']) editor.elements.namedItem(name).value = part[name];
        editor.elements.namedItem('supplierId').value = part.supplier_id ?? '';
        editor.elements.namedItem('name').focus();
      });
    }

    const supplierForm = content.querySelector('[data-action=saveSupplier]');
    const supplierTitle = supplierForm.closest('section').querySelector('h2');
    const addSupplier = content.querySelector('[data-new-supplier]');
    addSupplier.addEventListener('click', () => {
      supplierForm.reset();
      supplierTitle.textContent = 'Cadastrar fornecedor';
      addSupplier.hidden = true;
      supplierForm.elements.name.focus();
    });
    for (const button of content.querySelectorAll('[data-edit-supplier]')) {
      button.addEventListener('click', () => {
        const supplier = data.suppliers.find(item => item.id === Number(button.dataset.editSupplier));
        for (const field of ['id', 'name', 'phone']) supplierForm.elements.namedItem(field).value = supplier[field];
        if (supplier.phone) supplierForm.elements.phone.value = `+${supplier.phone}`;
        supplierTitle.textContent = 'Editar fornecedor';
        addSupplier.hidden = false;
        supplierForm.elements.name.focus();
      });
    }
    for (const button of content.querySelectorAll('[data-purchase-copy], [data-purchase-whatsapp], [data-order-copy], [data-order-whatsapp]')) {
      button.addEventListener('click', async () => {
        const order = button.dataset.orderCopy ?? button.dataset.orderWhatsapp;
        const message = content.querySelector(order ? '[data-purchase-orders-feedback]' : '[data-purchase-feedback]');
        const selected = button.dataset.purchaseCopy ?? button.dataset.purchaseWhatsapp;
        const action = button.hasAttribute('data-purchase-copy') || button.hasAttribute('data-order-copy') ? 'copy' : 'whatsapp';
        button.disabled = true;
        try {
          await deskCall('purchaseMessage', selected ? Number(selected) : null, action, order ? Number(order) : null);
          if (active()) message.textContent = action === 'copy' ? 'Lista copiada.' : 'Revise a lista no WhatsApp antes de enviar.';
        } catch (error) {
          if (active()) message.textContent = error.message;
        } finally {
          button.disabled = false;
        }
      });
    }
    for (const button of content.querySelectorAll('[data-cancel-purchase]')) {
      button.addEventListener('click', async () => {
        if (!window.confirm('Cancelar apenas as unidades pendentes deste pedido?')) return;
        const id = Number(button.dataset.cancelPurchase);
        const message = content.querySelector('[data-purchase-orders-feedback]');
        button.disabled = true;
        try {
          await deskCall('cancelPurchaseOrder', id);
          if (active()) await load('Saldo pendente cancelado.', id);
        } catch (error) {
          if (active()) message.textContent = error.message;
        } finally {
          button.disabled = false;
        }
      });
    }

  }

  try {
    await load();
  } catch (error) {
    if (active()) content.innerHTML = `<h1>Estoque e peças</h1><p role="alert">${escapeHtml(error.message)}</p>`;
  }
}

function orderStockSection() {
  return `<details class="card desk-card portal-publication">
    <summary>Peças usadas na OS</summary><div data-order-stock><p>Consultando peças…</p></div>
  </details>`;
}

function orderTraceability(usage, rmas) {
  const eligible = usage.filter(row => row.supplier && !row.reversed_by
    && row.quantity > rmas.filter(rma => rma.usage_id === row.id && rma.status !== 'Cancelado')
      .reduce((total, rma) => total + rma.quantity, 0));
  return `${table('Origem das peças aplicadas', usage, [
    ['Peça', row => escapeHtml(row.name)],
    ['Lote', row => escapeHtml(lotLabel(row))],
    ['Fornecedor', row => escapeHtml(row.supplier || '—')],
    ['Compra', row => row.purchase_id ? `${purchaseCode(row.purchase_id)} · ${dateTime.format(new Date(row.purchase_date))}` : '—'],
    ['Quantidade', row => row.reversed_by ? `${row.quantity} (estornada)` : row.quantity],
  ], 'Nenhuma baixa com lote registrado nesta OS.')}
  ${eligible.length ? form('Abrir troca com fornecedor', 'openRMA', `
    <label class="full-width">Peça aplicada<select name="usageId" required>
      ${option('', 'Selecione a peça e o lote')}
      ${eligible.map(row => option(row.id, `${row.name} · ${lotLabel(row)} · ${row.supplier}`)).join('')}
    </select></label>
    <label>Quantidade<input name="quantity" type="number" min="1" step="1" value="1" required></label>
    ${textInput('Protocolo do fornecedor', 'protocol', 120)}
    ${textInput('Motivo da troca', 'reason', 500, { required: true })}
  `, 'Registrar RMA') : ''}
  ${rmas.map(row => `<details class="purchase-entry" data-rma-case="${row.id}">
    <summary>RMA #${row.id} · ${escapeHtml(row.name)} · ${row.status}</summary>
    <p>${row.quantity} un. · ${escapeHtml(row.supplier)} · ${escapeHtml(row.reason)}</p>
    ${table('Histórico da troca', row.history, [
      ['Data', event => dateTime.format(new Date(event.created_at))],
      ['Situação', event => escapeHtml(event.status)],
      ['Protocolo', event => escapeHtml(event.protocol || '—')],
      ['Resolução', event => escapeHtml(event.resolution || '—')],
    ], '')}
    ${['Resolvido', 'Cancelado'].includes(row.status) ? '' : form('Atualizar troca', 'updateRMA', `
      <input type="hidden" name="rmaId" value="${row.id}">
      <label>Situação<select name="status">${rmaStatuses.map(status => option(status, status, status === row.status)).join('')}</select></label>
      <label>Protocolo<input name="protocol" maxlength="120" value="${escapeHtml(row.protocol)}"></label>
      <label class="full-width">Resolução<input name="resolution" maxlength="500" value="${escapeHtml(row.resolution)}"></label>
    `, 'Salvar atualização')}
  </details>`).join('')}`;
}

function bindOrderStock(container, order, id, current) {
  const target = container.querySelector('[data-order-stock]');
  if (!target) return;

  async function load(feedback = '', openRmaId) {
    const { parts, needs, movements, lots, usage, rmas } = await deskCall('orderInventory', id);
    if (!current()) return;
    const available = parts.filter(part => part.balance > 0);
    const closed = ['Entregue', 'Cancelada'].includes(order.status);

    target.innerHTML = `<p class="desk-feedback" role="status">${escapeHtml(feedback)}</p>
      ${closed ? '<p>Reabra a ordem para dar baixa em novas peças.</p>' : available.length
        ? form('Dar baixa em peça', 'consumePart', `${stockFields(available)}
          <label class="full-width">Lote retirado do estoque<select name="lotId"></select></label>
        `, 'Registrar baixa')
        : '<p>Sem peças com saldo disponível. Registre uma entrada em <a class="text-link" href="#estoque">Estoque e peças</a>.</p>'}
      ${!closed && parts.length ? form('Registrar peça pendente', 'setPartNeed', `
        <label>Peça<select name="partId" required>${partOptions(parts)}</select></label>
        <label>Quantidade pendente<input name="quantity" type="number" min="0" step="1" required></label>
        <p class="full-width">Use zero para remover a pendência. A lista de compras considera as OS em Aguardando peça.</p>
      `, 'Salvar pendência') : ''}
      ${table('Peças pendentes', needs, [
        ['Peça', row => `${escapeHtml(row.sku)} · ${escapeHtml(row.name)}`],
        ['Quantidade pendente', row => row.quantity],
      ], 'Nenhuma peça pendente nesta OS.')}
      ${movementTable('Histórico de peças da OS', movements, { inOrder: true })}
      ${orderTraceability(usage, rmas)}`;

    if (openRmaId) target.querySelector(`[data-rma-case="${openRmaId}"]`).open = true;
    const consumption = target.querySelector('[data-action="consumePart"]');
    if (consumption) {
      const { partId, lotId } = consumption.elements;
      function showLots() {
        lotId.innerHTML = option('', 'Usar os lotes mais antigos primeiro') + lots.filter(lot => lot.part_id === Number(partId.value))
          .map(lot => option(lot.id, `${lotLabel(lot)} · ${lot.supplier || 'Sem fornecedor'} · saldo ${lot.available}`)).join('');
      }
      partId.addEventListener('change', showLots);
      showLots();
    }

    bindInventoryForms(target, async (action, values) => {
      if (action === 'openRMA') {
        const rmaId = await deskCall(action, id, { ...values, usageId: Number(values.usageId), quantity: Number(values.quantity) });
        if (current()) await load('Troca registrada.', rmaId);
        return;
      }
      if (action === 'updateRMA') {
        const rmaId = Number(values.rmaId);
        await deskCall(action, id, rmaId, values);
        if (current()) await load('Troca atualizada.', rmaId);
        return;
      }
      await deskCall(action, id, { ...stockPayload(values), lotId: values.lotId ? Number(values.lotId) : null });
      if (current()) await load(action === 'setPartNeed' ? 'Pendência salva.' : 'Baixa registrada.');
    });

    for (const button of target.querySelectorAll('[data-reverse-part]')) {
      button.addEventListener('click', async () => {
        if (!window.confirm('Estornar a baixa e devolver as unidades ao estoque?')) return;
        const message = target.querySelector('.desk-feedback');
        button.disabled = true;
        try {
          await deskCall('reverseConsumption', id, Number(button.dataset.reversePart));
          if (current()) await load('Baixa estornada.');
        } catch (error) {
          if (current()) message.textContent = error.message;
        } finally {
          button.disabled = false;
        }
      });
    }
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
