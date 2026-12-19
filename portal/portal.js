const elements = Object.fromEntries([...document.querySelectorAll('[id]')].map(node => [node.id, node]));
const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
let displayedBudget;
const orderToken = /^\/os\/([A-Za-z0-9_-]+)\/?$/.exec(location.pathname)?.[1];

let displayedQuestion;
let loadingOrder = false;
let submitting = false;

function updateControls() {
  const busy = loadingOrder || submitting;
  for (const id of ['retry', 'refresh', 'approve-budget', 'question-answer', 'send-answer']) {
    elements[id].disabled = busy;
  }
  for (const choice of elements['budget-choices'].querySelectorAll('input')) choice.disabled = busy;
}

function showQuestion(question, closed) {
  displayedQuestion = question;
  elements['question-section'].hidden = !question;
  if (!question) return;
  elements['question-text'].textContent = question.text;
  const answer = elements['question-answer'];
  const labels = question.kind === 'backup'
    ? { yes: 'Sim, fiz o backup', no: 'Ainda não fiz o backup', unsure: 'Não sei confirmar' }
    : { yes: 'Sim', no: 'Não', unsure: 'Não sei' };
  for (const option of answer.options) {
    if (option.value) option.textContent = labels[option.value];
  }
  answer.value = '';
  elements['question-form'].hidden = question.answered || closed;
  elements['question-message'].textContent = question.answered ? 'Resposta recebida pela assistência.'
    : closed ? 'O atendimento foi encerrado.' : '';
}

elements['question-form'].addEventListener('submit', async event => {
  event.preventDefault();
  const question = displayedQuestion;
  if (!question || question.answered || submitting || loadingOrder || !orderToken) return;
  const answer = elements['question-answer'].value;
  submitting = true;
  updateControls();
  try {
    const response = await fetch('/api/order-question', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ action: 'respond', token: orderToken, id: question.id, answer }),
    });
    if (displayedQuestion?.id !== question.id) return;
    if (response.status === 404 || response.status === 409) {
      await loadOrder(true);
      return;
    }
    if (!response.ok || !(await response.json()).answered) throw new Error();
    showQuestion({ ...question, answered: true }, false);
  } catch {
    elements['question-message'].textContent = 'Não foi possível confirmar a resposta. Tente novamente.';
  } finally {
    submitting = false;
    updateControls();
  }
});

function showBudget(budget, example, orderStatus) {
  displayedBudget = budget;
  elements['budget-section'].hidden = !budget;
  if (!budget) return;
  const closed = orderStatus === 'Cancelada' || orderStatus === 'Entregue';
  const accepted = new Set(budget.accepted ?? []);
  const rows = budget.items.flatMap((row, index) => {
    if (row.optional && !accepted.has(index + 1)) return [];
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `${row.quantity} × ${row.description} · ${row.optional ? 'Adicional aceito' : row.kind}`;
    const value = document.createElement('strong');
    value.textContent = money.format(row.quantity * row.unitCents / 100);
    item.append(label, value);
    return [item];
  });
  elements['budget-items'].replaceChildren(...rows);
  const choices = !budget.approvedAt && !example && !closed ? budget.items.flatMap((row, index) => {
    if (!row.optional) return [];
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = String(index + 1);
    input.disabled = loadingOrder || submitting;
    const text = document.createElement('span');
    text.textContent = `${row.quantity} × ${row.description} (+ ${money.format(row.quantity * row.unitCents / 100)})`;
    label.append(input, text);
    return [label];
  }) : [];
  elements['budget-choices'].replaceChildren(...choices);
  elements['budget-addons'].hidden = choices.length === 0;
  updateBudgetTotal();
  elements['approve-budget'].hidden = Boolean(budget.approvedAt || example || closed);
  elements['budget-message'].textContent = budget.approvedAt
    ? `Aprovado em ${dateTime.format(new Date(budget.approvedAt))}.`
    : example ? 'A aprovação está disponível nas ordens publicadas.' : '';
}

function selectedAddons() {
  return [...elements['budget-choices'].querySelectorAll('input:checked')].map(input => Number(input.value));
}

function updateBudgetTotal() {
  const total = selectedAddons().reduce((sum, index) => {
    const { quantity, unitCents } = displayedBudget.items[index - 1];
    return sum + quantity * unitCents;
  }, displayedBudget.totalCents);
  elements['budget-total'].textContent = money.format(total / 100);
}

elements['budget-choices'].addEventListener('change', updateBudgetTotal);

async function approveBudget() {
  const budget = displayedBudget;
  if (!budget || budget.approvedAt || submitting || loadingOrder || !orderToken) return;
  const accepted = selectedAddons();
  if (!window.confirm(`Aprovar o orçamento de ${elements['budget-total'].textContent}?`)) return;
  submitting = true;
  updateControls();
  try {
    const response = await fetch('/api/approve-budget', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: orderToken, revision: budget.revision, accepted }),
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 409 || response.status === 404) {
      await loadOrder(true);
      if (displayedBudget && !elements.order.hidden) {
        elements['budget-message'].textContent = 'O orçamento mudou. Confira a versão atual antes de aprovar.';
      }
      return;
    }
    if (!response.ok) throw new Error('Aprovação indisponível.');
    const data = await response.json();
    showBudget(data.budget, false);
  } catch {
    elements['budget-message'].textContent = 'Não foi possível confirmar a aprovação. Atualize o acompanhamento antes de tentar novamente.';
  } finally {
    submitting = false;
    updateControls();
  }
}

function statusLabel(status) {
  return status === 'Pronta' ? 'Pronta para retirada' : status;
}

function dateLabel(date) {
  return date ? date.split('-').reverse().join('/') : 'A confirmar';
}

function showStoreBrand(brand) {
  const logo = elements['public-store-logo'];
  logo.hidden = !brand?.logo;
  if (brand?.logo) logo.src = `data:image/png;base64,${brand.logo}`;
  else logo.removeAttribute('src');
  elements['public-store-monogram'].hidden = !logo.hidden;
  elements['public-store-brand-text'].hidden = logo.hidden && !brand?.name;
  elements['public-store-name'].textContent = brand?.name || 'Bancada Pro';
  elements['public-store-signature'].textContent = brand?.name ? 'Bancada Pro · Silva & CO. Systems' : 'Silva & CO. Systems';
}

function showOrder(order, example) {
  showStoreBrand(order.brand);
  elements['order-code'].textContent = order.orderCode;
  elements['order-status'].textContent = statusLabel(order.status);
  elements['order-heading'].hidden = false;
  elements.example.hidden = !example;
  elements.device.textContent = order.device;
  elements.customer.textContent = order.customerLabel;
  elements['customer-field'].hidden = !order.customerLabel;
  elements['due-date'].textContent = dateLabel(order.dueDate);
  elements['received-at'].textContent = dateTime.format(new Date(order.receivedAt));

  const latest = order.timeline.at(-1);
  elements.timeline.replaceChildren(...order.timeline.map(event => {
    const item = document.createElement('li');
    if (event === latest && event.status === order.status) item.setAttribute('aria-current', 'step');
    const label = document.createElement('strong');
    label.textContent = statusLabel(event.status);
    const time = document.createElement('time');
    time.dateTime = event.at;
    time.textContent = dateTime.format(new Date(event.at));
    item.append(label, time);
    return item;
  }));
  elements['empty-timeline'].hidden = order.timeline.length !== 0;

  const update = order.publicUpdate;
  const byline = [update?.technician, update?.at && dateTime.format(new Date(update.at))].filter(Boolean).join(' · ');
  elements['update-byline'].textContent = byline;
  elements['update-byline'].hidden = !byline;
  elements['update-text'].textContent = update?.text ?? '';
  elements['technician-update'].hidden = !update;
  const photos = order.photos ?? [];
  elements['photo-section'].hidden = photos.length === 0;
  elements['public-photos'].replaceChildren(...photos.map((encoded, index) => {
    const image = document.createElement('img');
    image.src = `data:image/jpeg;base64,${encoded}`;
    image.alt = `Foto do atendimento ${index + 1}`;
    image.loading = 'lazy';
    return image;
  }));
  showQuestion(example ? null : order.question, ['Entregue', 'Cancelada'].includes(order.status));
  showBudget(order.budget, example, order.status);
  elements.notice.hidden = true;
  elements.order.hidden = false;
}

function showNotice(message, retry) {
  showStoreBrand(null);
  elements['order-heading'].hidden = true;
  elements.example.hidden = true;
  elements.order.hidden = true;
  elements.message.textContent = message;
  elements.retry.hidden = !retry;
  elements.notice.hidden = false;
}

async function loadOrder(refreshing = false) {
  if (!orderToken) {
    showNotice('Link de acompanhamento indisponível. Solicite o link à assistência.', false);
    return;
  }

  if (loadingOrder) return;
  loadingOrder = true;
  updateControls();
  elements['refresh-status'].textContent = refreshing ? 'Atualizando…' : '';
  try {
    const response = await fetch(`/api/public-order?token=${encodeURIComponent(orderToken)}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 404) {
      showNotice('Link de acompanhamento indisponível. Solicite o link à assistência.', false);
      return;
    }
    if (!response.ok) throw new Error('Portal indisponível.');
    const data = await response.json();
    showOrder(data.order, data.example === true);
    if (refreshing) elements['refresh-status'].textContent = 'Acompanhamento atualizado.';
  } catch {
    if (refreshing) elements['refresh-status'].textContent = 'Não foi possível atualizar. Tente novamente.';
    else showNotice('Não foi possível consultar a ordem agora.', true);
  } finally {
    loadingOrder = false;
    updateControls();
  }
}

elements['approve-budget'].addEventListener('click', () => { void approveBudget(); });
elements.retry.addEventListener('click', () => { void loadOrder(); });
elements.refresh.addEventListener('click', () => { void loadOrder(true); });
void loadOrder();
