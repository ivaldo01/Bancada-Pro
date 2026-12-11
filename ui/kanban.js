const kanbanTones = {
  Recebida: 'received',
  'Em diagnóstico': 'diagnosis',
  'Aguardando aprovação': 'approval',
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
].map(order => ({ ...order, created_at: '2026-12-09T14:30:00Z' }));

let kanbanSearch = '';
let includeClosedOrders = false;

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
            ${preview ? '' : '<a class="primary-button kanban-new" href="#ordens">+ Nova OS</a>'}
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

function kanbanCard(order, selectedId) {
  return `<a class="kanban-card" href="#bancada/${order.id}"${order.id === selectedId ? ' aria-current="true"' : ''}>
    <span class="kanban-code code">${orderCode(order.id)}</span>
    <strong>${escapeHtml(order.model)}</strong>
    <span class="kanban-customer">${escapeHtml(order.customer)}</span>
  </a>`;
}

function updateKanbanColumns(board, { orders, statuses }, selectedId) {
  const terms = normalizeSearch(kanbanSearch.trim()).split(/\s+/).filter(Boolean);
  const visibleStatuses = statuses.filter(status => includeClosedOrders || !closedStatuses.has(status));
  const groups = new Map(visibleStatuses.map(status => [status, []]));

  for (const order of orders) {
    const group = groups.get(order.status);
    if (!group) continue;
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
        ${group.length ? group.map(order => kanbanCard(order, selectedId)).join('') : '<p>Nenhuma OS</p>'}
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
  const closed = board.querySelector('input[type="checkbox"]');
  search.addEventListener('input', () => { kanbanSearch = search.value; });
  closed.addEventListener('change', () => { includeClosedOrders = closed.checked; });

  function loadBoard(data) {
    if (!routeIsCurrent()) return;
    const update = () => updateKanbanColumns(board, data, id);
    search.addEventListener('input', update);
    closed.addEventListener('change', update);
    update();
  }

  function loadPanel(order) {
    if (!routeIsCurrent()) return;
    if (!order) throw new Error('Ordem de serviço não encontrada.');
    panel.querySelector('h2').innerHTML = `<span class="code">${orderCode(order.id)}</span> · ${escapeHtml(order.model)}`;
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
    const order = window.bancada ? deskCall('getOrder', id) : example && {
      ...example, category: 'Equipamento', checklist: ['Liga', 'Tela íntegra'], photos: [], history: [example],
    };
    pending.push(Promise.resolve(order).then(loadPanel).catch(error => {
      if (routeIsCurrent()) panel.querySelector('.kanban-panel-body').textContent = error.message;
    }));
  }

  await Promise.all(pending);
}
