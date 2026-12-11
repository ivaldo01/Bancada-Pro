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
    columns.push(['OS', row => row.order_id ? `<a class="text-link code" href="#ordens/${row.order_id}">${orderCode(row.order_id)}</a>` : '—']);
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
        ['Quantidade sugerida', row => row.suggested],
      ], '')}
      <div class="publication-actions">
        <button class="primary-button" type="button" data-purchase-copy="${group.id ?? ''}">Copiar lista</button>
        ${group.phone ? `<button class="primary-button" type="button" data-purchase-whatsapp="${group.id}">Abrir no WhatsApp</button>` : ''}
      </div>`).join('') || '<p>Nenhuma peça precisa de reposição.</p>'}
  </details>`;
}

function inventoryContent({ parts, movements, suppliers, purchases }) {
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

  const adjustment = parts.length ? form('Movimentar estoque', 'adjustStock', `
    <label>Operação<select name="kind" required>
      ${option('entry', 'Entrada')}${option('exit', 'Saída manual')}
    </select></label>${stockFields(parts)}
  `, 'Registrar movimento') : '';

  return `<section class="inventory-layout" aria-label="Controle de estoque">
    <div>${catalog}${purchasesSection(purchases)}${movementTable('Últimas movimentações', movements)}</div>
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

  async function load(feedback = '') {
    const suppliersOpen = content.querySelector('[data-supplier-section]')?.open ?? false;
    const purchasesOpen = content.querySelector('[data-purchase-section]')?.open ?? false;
    const data = await deskCall('inventory');
    if (!active()) return;
    content.innerHTML = `<h1>Estoque e peças</h1><p class="desk-feedback" role="status">${escapeHtml(feedback)}</p>${inventoryContent(data)}`;
    content.querySelector('[data-supplier-section]').open = suppliersOpen;
    content.querySelector('[data-purchase-section]').open = purchasesOpen;
    bindInventoryForms(content, async (action, values) => {
      if (action === 'savePart') {
        await deskCall(action, {
          id: values.id ? Number(values.id) : null, sku: values.sku, name: values.name,
          minimum: Number(values.minimum), supplierId: values.supplierId ? Number(values.supplierId) : null,
        });
      } else if (action === 'saveSupplier') {
        await deskCall(action, { id: values.id ? Number(values.id) : null, name: values.name, phone: values.phone });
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
    for (const button of content.querySelectorAll('[data-purchase-copy], [data-purchase-whatsapp]')) {
      button.addEventListener('click', async () => {
        const message = content.querySelector('[data-purchase-feedback]');
        const selected = button.dataset.purchaseCopy ?? button.dataset.purchaseWhatsapp;
        const action = button.hasAttribute('data-purchase-copy') ? 'copy' : 'whatsapp';
        button.disabled = true;
        try {
          await deskCall('purchaseMessage', selected ? Number(selected) : null, action);
          if (active()) message.textContent = action === 'copy' ? 'Lista copiada.' : 'Revise a lista no WhatsApp antes de enviar.';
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

function bindOrderStock(container, order, id, current) {
  const target = container.querySelector('[data-order-stock]');
  if (!target) return;

  async function load(feedback = '') {
    const { parts, needs, movements } = await deskCall('orderInventory', id);
    if (!current()) return;
    const available = parts.filter(part => part.balance > 0);
    const closed = ['Entregue', 'Cancelada'].includes(order.status);

    target.innerHTML = `<p class="desk-feedback" role="status">${escapeHtml(feedback)}</p>
      ${closed ? '<p>Reabra a ordem para dar baixa em novas peças.</p>' : available.length
        ? form('Dar baixa em peça', 'consumePart', stockFields(available), 'Registrar baixa')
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
      ${movementTable('Histórico de peças da OS', movements, { inOrder: true })}`;

    bindInventoryForms(target, async (action, values) => {
      await deskCall(action, id, stockPayload(values));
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
