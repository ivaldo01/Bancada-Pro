const kanbanTones = {
  Recebida: 'received',
  'Em diagnóstico': 'diagnosis',
  'Aguardando aprovação': 'approval',
  'Aguardando peça': 'parts',
  'Em reparo': 'repair',
  Pronta: 'ready',
  Entregue: 'closed',
  Cancelada: 'closed',
};
const closedStatuses = new Set(['Entregue', 'Cancelada']);
const kanbanLabels = { Pronta: 'Pronta para retirada' };

const exampleOrders = [
  { id: 107, model: 'Motorola Moto G84', customer: 'Ana Ferreira', status: 'Em diagnóstico', reported_issue: 'A tela pisca durante o uso.' },
  { id: 106, model: 'iPhone 13 Pro', customer: 'Marina Lopes', status: 'Aguardando aprovação', reported_issue: 'A tela trincou após uma queda.' },
  { id: 105, model: 'Samsung Galaxy A55', customer: 'Rafael Costa', status: 'Em reparo', reported_issue: 'O aparelho não carrega.' },
  { id: 104, model: 'Dell Inspiron 15', customer: 'Pedro Lima', status: 'Pronta', reported_issue: 'O teclado apresenta teclas intermitentes.' },
].map((order, index) => ({
  ...order,
  created_at: '2026-12-09T14:30:00Z',
  technician: ['Luana Martins', 'Lucas Fernandes', 'Lucas Fernandes', ''][index],
  due_date: sampleDueDate([2, 0, -1, 1][index]),
}));

let kanbanSearch = '';
let includeClosedOrders = false;
let kanbanTechnician = '';

function localDateKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function sampleDueDate(offset) {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return localDateKey(date);
}

function slaLabel(order, today) {
  if (order.status === 'Pronta') return { text: 'Pronta para retirada', tone: 'complete' };
  if (closedStatuses.has(order.status)) return { text: order.status, tone: 'neutral' };
  if (!order.due_date) return { text: 'Sem previsão', tone: 'neutral' };

  // Subtract calendar dates so daylight saving cannot change the day count.
  const dayCount = (Date.parse(order.due_date) - Date.parse(today)) / 86_400_000;
  if (dayCount === 0) return { text: 'Vence hoje', tone: 'today' };
  const days = Math.abs(dayCount);
  const unit = days === 1 ? 'dia' : 'dias';
  return dayCount < 0
    ? { text: `Atraso de ${days} ${unit}`, tone: 'late' }
    : { text: `${days} ${unit} restante${days === 1 ? '' : 's'}`, tone: 'on-time' };
}

function technicianKey(name) {
  return name ? `tech:${name.toLocaleLowerCase('pt-BR')}` : 'unassigned';
}

function technicianOptions(orders) {
  const names = new Map();
  for (const { technician } of orders) {
    if (technician) names.set(technicianKey(technician), technician);
  }
  if (kanbanTechnician && kanbanTechnician !== 'unassigned' && !names.has(kanbanTechnician)) {
    kanbanTechnician = '';
  }
  const sorted = [...names].sort(([, first], [, second]) => first.localeCompare(second, 'pt-BR'));
  return [['', 'Todos os técnicos'], ['unassigned', 'Sem técnico'], ...sorted]
    .map(([key, label]) => option(key, label, key === kanbanTechnician)).join('');
}

function normalizeSearch(value) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR');
}

function boardMarkup() {
  const preview = !window.bancada;
  return `
    <div class="kanban-layout">
      <section class="kanban-workspace" aria-labelledby="kanban-title">
        <header class="kanban-toolbar">
          <h1 id="kanban-title">Bancada (Kanban)</h1>
          <div class="kanban-controls">
            <label class="kanban-search">
              <span>Pesquisar OS</span>
              <input type="search" placeholder="Código, cliente ou aparelho" value="${escapeHtml(kanbanSearch)}">
            </label>
            <label class="kanban-search">
              <span>Técnico</span>
              <select data-technician-filter disabled><option>Todos os técnicos</option></select>
            </label>
            ${preview || staffRole() === 'tecnico' ? '' : '<a class="primary-button kanban-new" href="#ordens">+ Nova OS</a>'}
          </div>
        </header>
        <div class="kanban-options">
          <label><input type="checkbox"${includeClosedOrders ? ' checked' : ''}> Incluir entregues e canceladas</label>
          ${preview ? '<span>Prévia com dados de exemplo</span>' : ''}
        </div>
        <p class="kanban-summary" role="status"></p>
        <div class="kanban-scroll" tabindex="0" role="region" aria-label="Colunas da bancada">
          <div class="kanban-columns"></div>
        </div>
      </section>
      <aside class="kanban-detail" aria-label="Detalhes da ordem" hidden></aside>
    </div>`;
}

function kanbanCard(order, selectedId, today) {
  const sla = slaLabel(order, today);
  return `<a class="kanban-card" href="#bancada/${order.id}"${order.id === selectedId ? ' aria-current="true"' : ''}>
    <span class="kanban-code code">${orderCode(order.id)}</span>
    <strong>${escapeHtml(order.model)}</strong>
    <span class="kanban-customer">${escapeHtml(order.customer)}</span>
    <span class="kanban-technician">${escapeHtml(order.available ? 'Disponível para assumir' : order.technician || 'Sem técnico')}</span>
    <span class="kanban-deadline">
      <span class="sla-badge sla-${sla.tone}">${escapeHtml(sla.text)}</span>
      ${order.due_date ? `<span class="code">${escapeHtml(displayDueDate(order.due_date))}</span>` : ''}
    </span>
  </a>`;
}

function updateKanbanColumns(board, { orders, statuses }, selectedId) {
  const terms = normalizeSearch(kanbanSearch.trim()).split(/\s+/).filter(Boolean);
  const visibleStatuses = statuses.filter(status => includeClosedOrders || !closedStatuses.has(status));
  const today = localDateKey(new Date());
  const groups = new Map(visibleStatuses.map(status => [status, []]));

  for (const order of orders) {
    const group = groups.get(order.status);
    if (!group || (kanbanTechnician && technicianKey(order.technician) !== kanbanTechnician)) continue;
    const text = normalizeSearch(`${orderCode(order.id)} #${order.id} ${order.customer} ${order.model}`);
    if (terms.every(term => text.includes(term))) group.push(order);
  }

  const shown = [...groups.values()].reduce((total, group) => total + group.length, 0);
  board.querySelector('.kanban-summary').textContent = shown === 1 ? '1 ordem exibida' : `${shown} ordens exibidas`;
  board.querySelector('.kanban-columns').innerHTML = [...groups].map(([status, group], index) => `
    <section class="kanban-column" aria-labelledby="column-${index}">
      <header class="kanban-column-header tone-${kanbanTones[status] ?? 'closed'}">
        <h2 id="column-${index}">${escapeHtml(kanbanLabels[status] ?? status)}</h2>
        <span class="code" aria-label="${group.length} ordens">${String(group.length).padStart(2, '0')}</span>
      </header>
      <div class="kanban-stack">
        ${group.length ? group.map(order => kanbanCard(order, selectedId, today)).join('') : '<p>Nenhuma OS</p>'}
      </div>
    </section>`).join('');
}

async function renderKanban(id, current, feedback) {
  const url = location.hash;
  const routeIsCurrent = () => current() && location.hash === url;
  content.innerHTML = boardMarkup();
  const board = content.querySelector('.kanban-workspace');
  const panel = content.querySelector('.kanban-detail');
  const summary = board.querySelector('.kanban-summary');
  summary.textContent = 'Carregando ordens…';

  if (id) {
    panel.hidden = false;
    panel.innerHTML = `<div class="kanban-panel-header">
      <h2>Detalhes da OS</h2>
      <a class="kanban-close" href="#bancada" aria-label="Fechar detalhes da ordem">×</a>
    </div>
    <p class="desk-feedback" role="status">${escapeHtml(feedback || '')}</p>
    <div class="kanban-panel-body"><p role="status">Carregando detalhes…</p></div>`;
  }

  const search = board.querySelector('input[type="search"]');
  const technician = board.querySelector('[data-technician-filter]');
  const closed = board.querySelector('input[type="checkbox"]');
  search.addEventListener('input', () => { kanbanSearch = search.value; });
  closed.addEventListener('change', () => { includeClosedOrders = closed.checked; });

  function loadBoard(data) {
    if (!routeIsCurrent()) return;
    const update = () => updateKanbanColumns(board, data, id);
    technician.innerHTML = technicianOptions(data.orders);
    technician.disabled = false;
    technician.addEventListener('change', () => {
      kanbanTechnician = technician.value;
      update();
    });
    search.addEventListener('input', update);
    closed.addEventListener('change', update);
    update();
  }

  function loadPanel(order) {
    if (!routeIsCurrent()) return;
    if (!order) throw new Error('Ordem de serviço não encontrada.');
    panel.querySelector('h2').innerHTML = `<span class="code">${orderCode(order.id)}</span> · ${escapeHtml(order.model)}`;
    if (order.available) {
      const body = panel.querySelector('.kanban-panel-body');
      body.innerHTML = form('OS disponível', 'staffHandoff', '<p>Assuma esta OS para abrir a ficha e atualizar o reparo.</p>', 'Assumir OS');
      bindInventoryForms(body, async () => {
        await deskCall('staffHandoff', id);
        if (routeIsCurrent()) { deskFeedback = 'OS atribuída a você.'; render(); }
      });
      return;
    }
    panel.querySelector('.kanban-panel-body').innerHTML = detailPage(order, { inBoard: true, readOnly: !window.bancada });
    if (window.bancada) bindDeskActions(panel, order, id, routeIsCurrent);
  }

  const data = window.bancada ? deskCall('list') : {
    orders: exampleOrders, statuses: Object.keys(kanbanTones),
  };
  const pending = [Promise.resolve(data).then(loadBoard).catch(error => {
    if (routeIsCurrent()) summary.textContent = error.message;
  })];

  if (id) {
    const example = exampleOrders.find(order => order.id === id);
    const order = window.bancada ? Promise.resolve(data).then(({ orders }) => {
      const selected = orders.find(row => row.id === id);
      return selected?.available ? selected : deskCall('getOrder', id);
    }) : example && {
      ...example, category: 'Equipamento', checklist: ['Liga', 'Tela íntegra', 'Carcaça conferida', 'Conector conferido'], photos: [], history: [example],
    };
    pending.push(Promise.resolve(order).then(loadPanel).catch(error => {
      if (routeIsCurrent()) panel.querySelector('.kanban-panel-body').textContent = error.message;
    }));
  }

  await Promise.all(pending);
}
