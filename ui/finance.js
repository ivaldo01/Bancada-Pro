const financePercent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 });
const financeMoney = cents => budgetCurrency.format(cents / 100);
const displayCardRate = row => `${row.terminal} · ${row.installments}x · ${financePercent.format(row.fee_bps / 10000)}`;

function hundredths(value) {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!match) throw new Error('Informe um valor com até duas casas decimais.');
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

const paymentMethods = { card: 'Cartão', pix: 'Pix', cash: 'Dinheiro' };

function cardPaymentTable(payments, inOrder) {
  return table(inOrder ? 'Histórico de pagamentos da OS' : 'Últimos 100 pagamentos de OS', payments, [
    ...(!inOrder ? [['OS', row => `<a class="text-link code" href="#ordens/${row.order_id}">${orderCode(row.order_id)}</a>`]] : []),
    ['Data', row => dateTime.format(new Date(row.created_at))],
    ['Forma de pagamento', row => row.method === 'card' && staffRole() === 'admin'
      ? escapeHtml(displayCardRate(row)) : paymentMethods[row.method]],
    ['Bruto', row => financeMoney(row.gross_cents)],
    ...(staffRole() === 'admin' ? [['Receita de peças', row => row.parts_cents == null ? '—' : financeMoney(row.parts_cents)],
    ['Taxa', row => financeMoney(row.fee_cents)],
    ['Líquido', row => financeMoney(row.net_cents)],
    ['Custos', row => financeMoney(row.cost_cents)],
    ['Comissão', row => row.commission_cents ? `${financeMoney(row.commission_cents)} · ${escapeHtml(row.technician)}` : '—'],
    ['Lucro do reparo', row => financeMoney(row.profit_cents)]] : []),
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
    const { rates, payments, cashBalance, cashMovements } = await deskCall('cardFinance');
    if (!current()) return;
    content.innerHTML = `<h1>Financeiro</h1><p class="desk-feedback" role="status">${escapeHtml(feedback)}</p>
      <section class="card desk-card"><h2>Caixa em dinheiro</h2><p>Saldo registrado <strong>${financeMoney(cashBalance)}</strong></p></section>
      ${form('Movimentar caixa', 'addCashMovement', `
        <label>Operação<select name="kind">${option('entry', 'Entrada')}${option('exit', 'Saída')}</select></label>
        <label>Valor (R$)<input name="amount" inputmode="decimal" maxlength="12" required></label>
        ${textInput('Descrição', 'description', 300, { required: true })}
      `, 'Registrar movimento')}
      ${table('Últimos 100 movimentos de caixa', cashMovements, [
        ['Data', row => dateTime.format(new Date(row.created_at))],
        ['OS', row => row.order_id ? `<a class="text-link code" href="#ordens/${row.order_id}">${orderCode(row.order_id)}</a>` : '—'],
        ['Descrição', row => row.source === 'void' ? `Estorno · ${escapeHtml(row.description)}` : escapeHtml(row.description)],
        ['Valor', row => financeMoney(row.amount_cents)],
      ], 'Nenhuma movimentação em dinheiro registrada.')}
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
    bindInventoryForms(content, async (action, values) => {
      if (action === 'addCashMovement') {
        await deskCall(action, { kind: values.kind, amountCents: hundredths(values.amount), description: values.description });
        if (current()) await load('Movimento registrado.');
        return;
      }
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
  return `<details class="card desk-card portal-publication"><summary>Pagamento da OS</summary>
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
      ${active && staffRole() !== 'admin' ? '' : active ? form('Estornar registro local', 'voidCardPayment', `
        <p class="full-width">Esta ação corrige o histórico do Bancada Pro. Faça a devolução ao cliente pelo meio de pagamento original, quando aplicável.</p>
        ${textInput('Motivo do estorno', 'reason', 300, { required: true })}
      `, 'Estornar registro') : order.status === 'Cancelada' ? '<p>Esta OS está cancelada.</p>'
      : form('Registrar pagamento da OS', 'registerCardPayment', `
        <label>Forma de pagamento<select name="method" required>${option('', 'Selecione')}
          ${Object.entries(paymentMethods).map(([method, label]) => option(method, label)).join('')}
        </select></label>
        <label data-rate-field hidden>Maquininha e parcelamento<select name="rateId" disabled>
          ${option('', 'Selecione a taxa')}${rates.map(row => option(row.id, displayCardRate(row))).join('')}
        </select></label>
        ${rates.length ? '' : '<p class="full-width" data-rate-help hidden>Cadastre uma taxa de cartão em <a class="text-link" href="#financeiro">Financeiro</a>.</p>'}
        <label>Valor recebido (R$)<input name="gross" inputmode="decimal" maxlength="12" required
          value="${suggested ? (suggested / 100).toFixed(2).replace('.', ',') : ''}"></label>
        <label>Do total, quanto é de peças? (R$)<input name="parts" inputmode="decimal" maxlength="12"></label>
        <p class="full-width">O restante será registrado como serviço. Informe zero se for só serviço ou deixe em branco se a divisão for desconhecida.</p>
        <label>Custos do reparo (R$)<input name="cost" inputmode="decimal" maxlength="12" required></label>
        ${order.technician && staffRole() === 'admin' ? `<label>Comissão de ${escapeHtml(order.technician)} (R$)
          <input name="commission" inputmode="decimal" maxlength="12"></label>` : ''}
        <p class="full-width">Some os custos de peças e outros custos diretos. Informe zero se não houver custos.</p>
      `, 'Registrar pagamento')}`;
    const payment = target.querySelector('[data-action="registerCardPayment"]');
    if (payment) {
      const { method, rateId } = payment.elements;
      const rateField = payment.querySelector('[data-rate-field]');
      const rateHelp = payment.querySelector('[data-rate-help]');
      method.addEventListener('change', () => {
        const usesCard = method.value === 'card';
        rateField.hidden = !usesCard;
        rateId.disabled = !usesCard;
        rateId.required = usesCard;
        if (rateHelp) rateHelp.hidden = !usesCard;
      });
    }
    bindInventoryForms(target, async (action, values) => {
      if (action === 'voidCardPayment') {
        if (!window.confirm('Estornar o registro local deste pagamento?')) return;
        await deskCall(action, id, active.id, values.reason);
      } else {
        const rateId = Number(values.rateId);
        const rate = rates.find(row => row.id === rateId);
        await deskCall(action, id, {
          method: values.method, rateId, expectedFeeBps: rate?.fee_bps,
          grossCents: hundredths(values.gross), costCents: hundredths(values.cost),
          partsCents: values.parts?.trim() ? hundredths(values.parts) : null,
          commissionCents: values.commission ? hundredths(values.commission) : 0,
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
