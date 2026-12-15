const budgetCurrency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function budgetLine(item = {}) {
  return `<div class="budget-line">
    <label>Descrição<input name="description" required maxlength="160" value="${escapeHtml(item.description ?? '')}"></label>
    <label>Tipo<select name="kind">
      ${option('Peça', 'Peça', item.kind === 'Peça')}${option('Mão de obra', 'Mão de obra', item.kind === 'Mão de obra')}
    </select></label>
    <label>Qtd.<input name="quantity" type="number" min="1" max="999" required value="${item.quantity ?? 1}"></label>
    <label>Valor unitário (R$)<input name="price" inputmode="decimal" placeholder="0,00" required
      value="${item.unitCents === undefined ? '' : (item.unitCents / 100).toFixed(2).replace('.', ',')}"></label>
    <label class="consent-choice"><input type="checkbox" name="optional"${item.optional ? ' checked' : ''}> Adicional opcional</label>
    <button class="publication-revoke" type="button" data-remove-item aria-label="Remover item">Remover</button>
  </div>`;
}

function budgetSection(budget) {
  return `<details class="card desk-card portal-publication" data-budget>
    <summary>Orçamento da OS</summary>
    <div data-budget-content>${budgetEditor(budget)}</div>
  </details>`;
}

function budgetEditor(budget, revise = false) {
  if (budget?.approvedAt && !revise) return `
    <p class="budget-approved">Aprovado pelo link em ${dateTime.format(new Date(budget.approvedAt))}.</p>
    <ul class="budget-approved-items">${budget.items.map((item, index) =>
      `<li>${item.quantity} × ${escapeHtml(item.description)} · ${budgetCurrency.format(item.quantity * item.unitCents / 100)}
        ${item.optional ? (budget.accepted?.includes(index + 1) ? '· Adicional aceito' : '· Adicional não escolhido') : ''}</li>`).join('')}</ul>
    <p><strong>Total: ${budgetCurrency.format(budget.totalCents / 100)}</strong></p>
    <button class="primary-button" type="button" data-revise-budget>Solicitar aprovação de alteração</button>
  `;

  return `<form data-budget-form>
    ${revise ? '<p>Edite os itens e publique a nova versão para o cliente aprovar.</p>' : ''}
    <div data-budget-lines>${budget ? budget.items.map(budgetLine).join('') : budgetLine()}</div>
    <p><strong>Total do serviço sem adicionais <span data-budget-total>${budgetCurrency.format((budget?.totalCents ?? 0) / 100)}</span></strong></p>
    <div class="publication-actions">
      <button class="primary-button" type="button" data-add-item>Adicionar item</button>
      <button class="primary-button" type="submit">${revise ? 'Salvar alteração' : 'Salvar orçamento'}</button>
      ${revise ? '<button class="stock-edit" type="button" data-cancel-revision>Cancelar edição</button>' : '<button class="primary-button" type="button" data-budget-sync>Consultar aprovação</button>'}
    </div>
    <p class="form-message" data-budget-message role="status"></p>
  </form>`;
}

function readBudgetRows(lines) {
  return [...lines.children].map(row => {
    const input = name => row.querySelector(`[name="${name}"]`).value.trim();
    const amount = /^(\d{1,6})(?:[,.](\d{1,2}))?$/.exec(input('price'));
    return {
      description: input('description'),
      kind: input('kind'),
      quantity: Number(input('quantity')),
      ...(row.querySelector('[name=optional]').checked ? { optional: true } : {}),
      unitCents: amount ? Number(amount[1]) * 100 + Number((amount[2] ?? '').padEnd(2, '0')) : null,
    };
  });
}

function bindBudget(container, id, current, budget) {
  const section = container.querySelector('[data-budget-content]');
  if (!section) return;

  function show(value, revise = false) {
    section.innerHTML = budgetEditor(value, revise);
    bind(value, revise);
  }

  function bind(value, revise = false) {
    section.querySelector('[data-revise-budget]')?.addEventListener('click', () => show(value, true));
    section.querySelector('[data-cancel-revision]')?.addEventListener('click', () => show(value));
    const form = section.querySelector('form');
    if (!form) return;
    const lines = form.querySelector('[data-budget-lines]');
    const total = form.querySelector('[data-budget-total]');
    const message = form.querySelector('[data-budget-message]');
    const add = form.querySelector('[data-add-item]');
    let busy = false;

    function refreshTotal() {
      const sum = readBudgetRows(lines).filter(item => !item.optional).reduce((value, item) => value + (item.unitCents ?? 0) * item.quantity, 0);
      total.textContent = budgetCurrency.format(sum / 100);
      add.disabled = busy || lines.children.length >= 30;
      for (const button of lines.querySelectorAll('[data-remove-item]')) button.disabled = busy || lines.children.length <= 1;
    }

    add.addEventListener('click', () => {
      if (lines.children.length >= 30) return;
      lines.insertAdjacentHTML('beforeend', budgetLine());
      lines.lastElementChild.querySelector('input').focus();
      refreshTotal();
    });
    lines.addEventListener('click', event => {
      if (event.target.closest('[data-remove-item]') && lines.children.length > 1) {
        event.target.closest('.budget-line').remove();
        refreshTotal();
      }
    });
    lines.addEventListener('input', refreshTotal);
    refreshTotal();

    async function work(action, ...args) {
      if (busy) return;
      busy = true;
      const buttons = [...form.querySelectorAll('button')];
      for (const button of buttons) button.disabled = true;
      message.textContent = '';
      try {
        const result = await deskCall(action, id, ...args);
        if (!current()) return;
        if (result.budget?.approvedAt) {
          show(result.budget);
        } else {
          if (action === 'saveBudget' && revise) show(result);
          section.querySelector('[data-budget-message]').textContent = action === 'saveBudget'
            ? 'Orçamento salvo. Atualize a publicação para disponibilizá-lo no portal.'
            : result.publishedBudget ? 'O orçamento publicado aguarda aprovação.' : 'Nenhum orçamento publicado.';
        }
      } catch (error) {
        if (current()) message.textContent = error.message;
      } finally {
        busy = false;
        for (const button of buttons) button.disabled = false;
        refreshTotal();
      }
    }

    form.addEventListener('submit', event => {
      event.preventDefault();
      const items = readBudgetRows(lines);
      if (items.some(item => item.unitCents === null)) {
        message.textContent = 'Informe o valor unitário de cada item, por exemplo 125,50.';
        return;
      }
      void work('saveBudget', items, revise);
    });
    form.querySelector('[data-budget-sync]')?.addEventListener('click', () => { void work('refreshBudget'); });
  }

  bind(budget);
}
