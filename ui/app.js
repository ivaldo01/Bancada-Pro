const sections = [
  { id: 'inicio', label: 'Visão geral', icon: '▦' },
  { id: 'ordens', label: 'Ordens de serviço', icon: '▤', description: 'Cadastro, diagnóstico e acompanhamento dos reparos.' },
  { id: 'bancada', label: 'Bancada (Kanban)', icon: '▥', description: 'Acompanhe as ordens por etapa.' },
  { id: 'clientes', label: 'Clientes', icon: '♙', description: 'Cadastro e histórico de atendimento dos clientes.' },
  { id: 'equipamentos', label: 'Equipamentos', icon: '▯', description: 'Identificação de aparelhos por IMEI ou número de série.' },
  { id: 'portal', label: 'Portal da OS', icon: '↗', description: 'Acompanhamento público da OS e compartilhamento pelo WhatsApp.', milestone: 3 },
  { id: 'estoque', label: 'Estoque', icon: '◇', description: 'Controle de peças e baixas por ordem de serviço.', milestone: 4 },
  { id: 'garantia', label: 'Garantia', icon: '✓', description: 'Histórico de reparos e garantias por aparelho.', milestone: 4 },
  { id: 'financeiro', label: 'Financeiro', icon: '＄', description: 'Caixa, pagamentos e comissões técnicas.', milestone: 4 },
  { id: 'configuracoes', label: 'Configurações', icon: '⚙', description: 'Consulte o status do armazenamento da estação.' },
];

const navigation = document.querySelector('#navigation');
const content = document.querySelector('#content');
const connectionStatus = document.querySelector('#connection-status');

navigation.innerHTML = sections.map(({ id, label, icon }) =>
  `<a href="#${id}"><span class="nav-icon" aria-hidden="true">${icon}</span>${label}</a>`
).join('');

document.querySelector('#today').textContent = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'long',
}).format(new Date());

function dashboard() {
  return `
    <section class="hero" aria-labelledby="dashboard-title">
      <div>
        <p class="eyebrow">ASSISTÊNCIA TÉCNICA</p>
        <h1 id="dashboard-title">Visão geral da bancada</h1>
        <p>Acompanhe suas ordens de serviço, equipamentos e atendimentos.</p>
        <a class="hero-link" href="#ordens">Ordens de serviço <span aria-hidden="true">↗</span></a>
      </div>
      <span class="hero-mark" aria-hidden="true">S</span>
    </section>
    <h2>Acesso rápido</h2>
    <div class="cards">
      ${sections.filter(({ id }) => ['ordens', 'clientes', 'equipamentos'].includes(id)).map(({ id, label, icon, description }) => `
        <a class="card shortcut" href="#${id}">
          <span class="tile-icon" aria-hidden="true">${icon}</span>
          <span class="arrow" aria-hidden="true">↗</span>
          <h3>${label}</h3>
          <p>${description}</p>
        </a>`).join('')}
    </div>
  `;
}

let renderVersion = 0;
let deskFeedback;

function render() {
  const version = ++renderVersion;
  const current = () => version === renderVersion;
  releaseDeskPhotos();
  const orderDetail = /^#ordens\/([1-9]\d*)$/.exec(location.hash);
  const boardDetail = /^#bancada\/([1-9]\d*)$/.exec(location.hash);
  const route = orderDetail ? '#ordens' : boardDetail ? '#bancada' : location.hash;
  const active = sections.find(({ id }) => route === `#${id}`) ?? sections[0];
  const feedback = deskFeedback;
  deskFeedback = undefined;
  for (const link of navigation.querySelectorAll('a')) {
    if (link.hash === `#${active.id}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  document.title = `${active.label} | Bancada Pro`;
  content.classList.toggle('kanban-view', active.id === 'bancada');
  if (active.id === 'bancada') {
    void renderKanban(boardDetail ? Number(boardDetail[1]) : null, current, feedback);
    return;
  }
  if (deskRoutes.includes(active.id)) {
    void renderDesk(active.id, orderDetail ? Number(orderDetail[1]) : null, current, feedback);
    return;
  }

  content.innerHTML = active.id === 'inicio' ? dashboard() : `
    <h1>${active.label}</h1>
    <p class="section-description">${active.description}</p>
    <section class="card module">
      <h2>${active.milestone ? `Disponível na etapa ${active.milestone}` : 'Banco de dados local'}</h2>
      <p>${active.milestone ? 'Este módulo ainda está em desenvolvimento.' : connectionStatus.textContent}</p>
    </section>
  `;
}

async function showStorageStatus() {
  let status = 'Prévia no navegador';
  if (window.bancada) {
    try {
      const storage = await window.bancada.storageStatus();
      status = storage.connected ? 'SQLite conectado' : 'SQLite indisponível';
      document.querySelector('#connection-dot').classList.toggle('connected', storage.connected);
    } catch {
      status = 'SQLite indisponível';
    }
  }
  connectionStatus.textContent = status;
  if (location.hash === '#configuracoes') render();
}

window.addEventListener('hashchange', () => {
  render();
  content.focus();
});
render();
showStorageStatus();
