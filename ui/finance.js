const financePercent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 });
const financeMoney = cents => budgetCurrency.format(cents / 100);
const displayCardRate = row => `${row.terminal} · ${row.installments}x · ${financePercent.format(row.fee_bps / 10000)}`;

function hundredths(value) {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!match) throw new Error('Informe um valor com até duas casas decimais.');
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

function cardPaymentTable(payments, inOrder) {
  return table(inOrder ? 'Histórico de pagamentos no cartão' : 'Últimos 100 registros no cartão', payments, [
    ...(!inOrder ? [['OS', row => `<a class="text-link code" href="#ordens/${row.order_id}">${orderCode(row.order_id)}</a>`]] : []),
    ['Data', row => dateTime.format(new Date(row.created_at))],
    ['Maquininha e taxa aplicada', row => escapeHtml(displayCardRate(row))],
    ['Bruto', row => financeMoney(row.gross_cents)],
    ['Taxa', row => financeMoney(row.fee_cents)],
    ['Líquido', row => financeMoney(row.net_cents)],
    ['Custos', row => financeMoney(row.cost_cents)],
    ['Lucro do reparo', row => financeMoney(row.profit_cents)],
    ['Registro', row => row.voided_at
      ? `Estornado em ${dateTime.format(new Date(row.voided_at))} · ${escapeHtml(row.void_reason)}`
      : 'Ativo'],
  ], 'Nenhum pagamento registrado.');
}

async function renderFinance(current) {
  content.innerHTML = '<h1>Financeiro</h1><p role="status">Consultando pagamentos…</p>';
  if (!window.bancada) {
    content.innerHTML = '<h1>Financeiro</h1><p>Configure as maquininhas e registre pagamentos no aplicativo desktop.</p>';
    return;
  }

  async function load(feedback = '') {
    const { rates, payments } = await deskCall('cardFinance');
    if (!current()) return;
    content.innerHTML = `<h1>Financeiro</h1><p class="desk-feedback" role="status">${escapeHtml(feedback)}</p>
      ${form('Taxas de cartão', 'saveCardRate', `
        ${textInput('Maquininha', 'terminal', 80, { required: true })}
        <label>Número de parcelas<input name="installments" type="number" min="1" max="36" value="1" required></label>
        <label>Taxa total (%)<input name="fee" inputmode="decimal" maxlength="6" placeholder="3,49" required></label>
      `, 'Salvar taxa')}
      ${table('Taxas configuradas', rates, [
        ['Maquininha', row => escapeHtml(row.terminal)],
        ['Parcelas', row => row.installments],
        ['Taxa total', row => financePercent.format(row.fee_bps / 10000)],
        ['Ação', row => `<button class="stock-edit" type="button" data-edit-rate="${row.id}">Editar</button>`],
      ], 'Cadastre uma taxa para cada quantidade de parcelas usada na loja.')}
      ${cardPaymentTable(payments, false)}`;
    const editor = content.querySelector('form[data-action="saveCardRate"]');
    for (const button of content.querySelectorAll('[data-edit-rate]')) {
      button.addEventListener('click', () => {
        const rate = rates.find(row => row.id === Number(button.dataset.editRate));
        editor.elements.terminal.value = rate.terminal;
        editor.elements.installments.value = rate.installments;
        editor.elements.fee.value = (rate.fee_bps / 100).toFixed(2).replace('.', ',');
        editor.elements.fee.focus();
      });
    }
    bindInventoryForms(content, async (_, values) => {
      await deskCall('saveCardRate', { terminal: values.terminal, installments: Number(values.installments), feeBps: hundredths(values.fee) });
      if (current()) await load('Taxa salva para novos pagamentos.');
    });
  }

  try {
    await load();
  } catch (error) {
    if (current()) content.innerHTML = `<h1>Financeiro</h1><p role="alert">${escapeHtml(error.message)}</p>`;
  }
}

function cardPaymentSection() {
  return `<details class="card desk-card portal-publication"><summary>Pagamento no cartão</summary>
    <div data-order-card-payments></div></details>`;
}

function bindOrderCardPayments(container, order, id, current) {
  const target = container.querySelector('[data-order-card-payments]');
  if (!target) return;

  async function load(feedback = '') {
    const { rates, payments } = await deskCall('orderCardPayments', id);
    if (!current()) return;
    const active = payments.find(row => !row.voided_at);
    const suggested = order.budget?.totalCents;
    target.innerHTML = `<p class="desk-feedback" role="status">${escapeHtml(feedback)}</p>
      ${cardPaymentTable(payments, true)}
      ${active ? form('Estornar registro local', 'voidCardPayment', `
        <p class="full-width">Esta ação corrige o histórico do Bancada Pro. Faça o estorno do cartão na operadora, quando aplicável.</p>
        ${textInput('Motivo do estorno', 'reason', 300, { required: true })}
      `, 'Estornar registro') : order.status === 'Cancelada' ? '<p>Esta OS está cancelada.</p>'
      : !rates.length ? '<p>Cadastre uma taxa em <a class="text-link" href="#financeiro">Financeiro</a>.</p>'
      : form('Registrar pagamento no cartão', 'registerCardPayment', `
        <label class="full-width">Maquininha e parcelamento<select name="rateId" required>
          ${option('', 'Selecione a taxa')}${rates.map(row => option(row.id, displayCardRate(row))).join('')}
        </select></label>
        <label>Valor recebido (R$)<input name="gross" inputmode="decimal" maxlength="12" required
          value="${suggested ? (suggested / 100).toFixed(2).replace('.', ',') : ''}"></label>
        <label>Custos do reparo (R$)<input name="cost" inputmode="decimal" maxlength="12" required></label>
        <p class="full-width">Some os custos de peças e outros custos diretos. Informe zero se não houver custos.</p>
      `, 'Registrar pagamento')}`;
    bindInventoryForms(target, async (action, values) => {
      if (action === 'voidCardPayment') {
        if (!window.confirm('Estornar o registro local deste pagamento?')) return;
        await deskCall(action, id, active.id, values.reason);
      } else {
        const rateId = Number(values.rateId);
        const rate = rates.find(row => row.id === rateId);
        await deskCall(action, id, {
          rateId, expectedFeeBps: rate?.fee_bps, grossCents: hundredths(values.gross), costCents: hundredths(values.cost),
        });
      }
      if (current()) await load(action === 'voidCardPayment' ? 'Registro estornado.' : 'Pagamento registrado.');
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
