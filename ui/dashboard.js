const activityPeriods = new Map([[7, 1], [30, 5], [90, 15]]);
let activityDays = 30;
const shortDate = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
const percentage = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 });

function dateOffset(day, offset) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function activityBuckets(activity, today, days) {
  const byDay = new Map(activity.map(day => [day.day, day]));
  const size = activityPeriods.get(days);
  const buckets = [];
  for (let offset = 1 - days; offset <= 0; offset += size) {
    const bucket = { first: dateOffset(today, offset), last: dateOffset(today, offset + size - 1), opened: 0, completed: 0 };
    for (let step = 0; step < size; step += 1) {
      const row = byDay.get(dateOffset(today, offset + step));
      bucket.opened += row?.opened ?? 0;
      bucket.completed += row?.completed ?? 0;
    }
    buckets.push(bucket);
  }
  return buckets;
}

function activityChart(data, days) {
  const buckets = activityBuckets(data.activity, data.metrics.today, days);
  const peak = Math.max(...buckets.flatMap(({ opened, completed }) => [opened, completed]));
  if (!peak) return '<p class="dashboard-empty">Nenhuma entrada ou conclusão no período.</p>';

  const maximum = Math.ceil(peak / 4) * 4;
  return `<div class="activity-frame">
    <div class="activity-axis code" aria-hidden="true">
      ${[4, 3, 2, 1, 0].map(step => `<span>${step * maximum / 4}</span>`).join('')}
    </div>
    <div class="activity-chart" aria-label="Entradas e conclusões por período">
    ${buckets.map(({ first, last, opened, completed }) => {
      const begin = shortDate.format(new Date(first));
      const end = shortDate.format(new Date(last));
      const range = first === last ? begin : `${begin} a ${end}`;
      return `<div class="activity-bucket" title="${range}: ${opened} entradas e ${completed} concluídas">
        <div class="activity-bars">
          <meter class="opened-bar" value="${opened}" min="0" max="${maximum}" aria-label="${range}, entradas: ${opened}"></meter>
          <meter class="completed-bar" value="${completed}" min="0" max="${maximum}" aria-label="${range}, concluídas: ${completed}"></meter>
        </div>
        <span>${begin}</span>
      </div>`;
    }).join('')}
    </div>
  </div>
  <ul class="activity-legend"><li>Entradas</li><li>Concluídas</li></ul>`;
}

function operationsMetrics({ inProgress, awaitingApproval, ready, onTime, scheduled }, currentMonth) {
  const cards = [
    ['OS em bancada', inProgress, 'Ordens em andamento', 'metric-navy'],
    ['Aguardando aprovação', awaitingApproval, 'Pendentes de resposta', ''],
    ['Prontas para retirada', ready, 'Aguardando entrega', ''],
    ...(currentMonth ? [['Faturamento do mês', financeMoney(currentMonth.gross), 'Recebimentos de OS', 'metric-gold']] : []),
    ['SLA no prazo', scheduled ? percentage.format(onTime / scheduled) : '—',
      scheduled ? `${onTime} de ${scheduled} OS ativas com previsão` : 'Sem OS ativas com previsão', ''],
  ];

  return `<section class="dashboard-metrics${currentMonth ? ' dashboard-metrics-finance' : ''}" aria-label="Indicadores operacionais">
    ${cards.map(([label, value, description, tone]) => `
      <article class="card dashboard-metric ${tone}">
        <h2>${label}</h2><strong class="code">${value}</strong><p>${description}</p>
      </article>`).join('')}
  </section>`;
}

const financeMonthLabel = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function dashboardMonths(today, paymentMonths) {
  const byMonth = new Map(paymentMonths.map(row => [row.month, row]));
  const date = new Date(today.slice(0, 7) + '-01T00:00:00Z');
  return Array.from({ length: 12 }, () => {
    const key = date.toISOString().slice(0, 7);
    const label = financeMonthLabel.format(date);
    date.setUTCMonth(date.getUTCMonth() - 1);
    return { count: 0, gross: 0, fees: 0, net: 0, profit: 0, services: 0, parts: 0,
      unclassified: 0, ...byMonth.get(key), key, label };
  });
}

function dashboardRevenue(month) {
  if (!month.count) return '<p class="dashboard-empty">Nenhum pagamento ativo neste mês.</p>';
  const categories = [['Serviços', month.services], ['Peças', month.parts], ['Sem classificação', month.unclassified]];
  return `<dl class="dashboard-revenue-summary">
    ${[['Bruto', month.gross], ['Taxas', month.fees], ['Líquido', month.net], ['Lucro após custos e comissões', month.profit]]
      .map(([label, total]) => `<div><dt>${label}</dt><dd class="code">${financeMoney(total)}</dd></div>`).join('')}
    </dl>
    <ul class="dashboard-revenue-categories">${categories.map(([label, total]) => `
      <li><span>${label}</span><meter min="0" max="${month.gross}" value="${total}" aria-label="${label}"></meter>
        <strong class="code">${financeMoney(total)}</strong></li>`).join('')}</ul>`;
}

function recentOrderRows(rows) {
  if (!rows.length) return '<p class="dashboard-empty">Nenhuma ordem encontrada.</p>';
  return `<div class="table-scroll"><table>
    <thead><tr><th scope="col">OS</th><th scope="col">Cliente</th><th scope="col">Aparelho / modelo</th>
      <th scope="col">Status</th><th scope="col">Técnico</th><th scope="col">Entrada</th></tr></thead>
    <tbody>${rows.map(row => {
      const href = window.bancada ? `#ordens/${row.id}` : `#bancada/${row.id}`;
      return `<tr>
        <td><a class="text-link code" href="${href}">${orderCode(row.id)}</a></td>
        <td>${escapeHtml(row.customer)}</td><td>${escapeHtml(row.model)}</td>
        <td><span class="dashboard-status tone-${kanbanTones[row.status] ?? 'closed'}">${escapeHtml(kanbanLabels[row.status] ?? row.status)}</span></td>
        <td>${escapeHtml(row.technician || '—')}</td><td>${dateTime.format(new Date(row.created_at))}</td>
      </tr>`;
    }).join('')}</tbody></table></div>`;
}

function demoDashboard() {
  const today = localDateKey(new Date());
  const activity = Array.from({ length: 30 }, (_, index) => ({
    day: dateOffset(today, -index),
    opened: [1, 3, 2, 5, 4, 2, 3][index % 7],
    completed: [2, 2, 0, 3, 3, 2, 1][index % 7],
  }));
  return {
    metrics: { today, inProgress: 3, awaitingApproval: 1, ready: 1, onTime: 2, scheduled: 3 },
    activity,
    recent: exampleOrders,
  };
}

async function renderDashboard(current) {
  const hash = location.hash;
  const active = () => current() && location.hash === hash;
  content.innerHTML = '<h1>Dashboard</h1><p role="status">Carregando dados da bancada…</p>';

  try {
    const data = window.bancada ? await deskCall('dashboard') : demoDashboard();
    if (!active()) return;
    const months = window.bancada ? dashboardMonths(data.metrics.today, data.paymentMonths) : [];
    content.innerHTML = `<div class="dashboard">
      <div class="dashboard-header">
        <h1>Dashboard</h1>
        ${window.bancada ? '' : '<p>Prévia com dados de exemplo</p>'}
      </div>
      ${operationsMetrics(data.metrics, months[0])}
      <section class="card dashboard-section">
        <header class="dashboard-section-header">
          <h2>Entradas e conclusões</h2>
          <label>Período<select id="activity-period">
            ${[...activityPeriods.keys()].map(days => option(days, `Últimos ${days} dias`, days === activityDays)).join('')}
          </select></label>
        </header>
        <div id="dashboard-activity">${activityChart(data, activityDays)}</div>
      </section>
      ${months.length ? `<section class="card dashboard-section">
        <header class="dashboard-section-header">
          <h2>Receita de serviços e peças</h2>
          <label>Mês<select id="revenue-month">${months.map(month => option(month.key, month.label)).join('')}</select></label>
        </header>
        <div id="dashboard-revenue" aria-live="polite">${dashboardRevenue(months[0])}</div>
        <p>Pagamentos ativos agrupados pelo mês do recebimento. <a class="text-link" href="#financeiro">Ver pagamentos no Financeiro</a></p>
      </section>` : ''}
      <section class="card dashboard-section">
        <header class="dashboard-section-header">
          <h2>Últimas ordens de serviço</h2>
          <div class="dashboard-order-controls">
            <label>Pesquisar nas 12 últimas OS<input id="dashboard-search" type="search" placeholder="Código, cliente ou aparelho"></label>
            ${window.bancada ? '<a class="primary-button kanban-new" href="#ordens">+ Nova OS</a>' : ''}
          </div>
        </header>
        <div id="dashboard-recent">${recentOrderRows(data.recent)}</div>
      </section>
    </div>`;

    const revenueMonth = content.querySelector('#revenue-month');
    if (revenueMonth) {
      const revenue = content.querySelector('#dashboard-revenue');
      revenueMonth.addEventListener('change', () => {
        revenue.innerHTML = dashboardRevenue(months.find(month => month.key === revenueMonth.value));
      });
    }

    const period = content.querySelector('#activity-period');
    const chart = content.querySelector('#dashboard-activity');
    period.addEventListener('change', () => {
      activityDays = Number(period.value);
      chart.innerHTML = activityChart(data, activityDays);
    });

    const search = content.querySelector('#dashboard-search');
    const recent = content.querySelector('#dashboard-recent');
    search.addEventListener('input', () => {
      const terms = normalizeSearch(search.value.trim()).split(/\s+/).filter(Boolean);
      recent.innerHTML = recentOrderRows(data.recent.filter(row => {
        const text = normalizeSearch(`${orderCode(row.id)} #${row.id} ${row.customer} ${row.model}`);
        return terms.every(term => text.includes(term));
      }));
    });
  } catch (error) {
    if (active()) content.innerHTML = `<h1>Dashboard</h1><p role="alert">${escapeHtml(error.message)}</p>`;
  }
}
