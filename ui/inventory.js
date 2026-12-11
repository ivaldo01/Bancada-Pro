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

function partForm() {
  return form('Cadastrar peça', 'savePart', `
    <input type="hidden" name="id">
    ${textInput('Código da peça', 'sku', 50, { required: true })}
    ${textInput('Nome', 'name', 120, { required: true })}
    <label>Estoque mínimo<input name="minimum" type="number" min="0" step="1" value="0" required></label>
  `, 'Salvar peça');
}

function inventoryContent({ parts, movements }) {
  const catalog = table('Peças cadastradas', parts, [
    ['Código', row => `<span class="code">${escapeHtml(row.sku)}</span>`],
    ['Peça', row => escapeHtml(row.name)], ['Saldo', row => row.balance], ['Mínimo', row => row.minimum],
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
    <div>${catalog}${movementTable('Últimas movimentações', movements)}</div>
    <div><button class="stock-edit" type="button" data-new-stock-part hidden>Novo cadastro</button>${partForm()}${adjustment}</div>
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
    const data = await deskCall('inventory');
    if (!active()) return;
    content.innerHTML = `<h1>Estoque e peças</h1><p class="desk-feedback" role="status">${escapeHtml(feedback)}</p>${inventoryContent(data)}`;
    bindInventoryForms(content, async (action, values) => {
      if (action === 'savePart') {
        await deskCall(action, {
          id: values.id ? Number(values.id) : null, sku: values.sku, name: values.name, minimum: Number(values.minimum),
        });
      } else {
        await deskCall(action, stockPayload(values));
      }
      if (active()) await load(action === 'savePart' ? 'Peça salva.' : 'Movimento registrado.');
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
        editor.elements.namedItem('name').focus();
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
    const { parts, movements } = await deskCall('orderInventory', id);
    if (!current()) return;
    const available = parts.filter(part => part.balance > 0);
    const closed = ['Entregue', 'Cancelada'].includes(order.status);

    target.innerHTML = `<p class="desk-feedback" role="status">${escapeHtml(feedback)}</p>
      ${closed ? '<p>Reabra a ordem para dar baixa em novas peças.</p>' : available.length
        ? form('Dar baixa em peça', 'consumePart', stockFields(available), 'Registrar baixa')
        : '<p>Sem peças com saldo disponível. Registre uma entrada em <a class="text-link" href="#estoque">Estoque e peças</a>.</p>'}
      ${movementTable('Histórico de peças da OS', movements, { inOrder: true })}`;

    bindInventoryForms(target, async (_action, values) => {
      await deskCall('consumePart', id, stockPayload(values));
      if (current()) await load('Baixa registrada.');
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
