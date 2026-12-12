const sections = [
  { id: 'inicio', label: 'Dashboard', icon: '▦' },
  { id: 'ordens', label: 'Ordens de serviço', icon: '▤', description: 'Cadastro, diagnóstico e acompanhamento dos reparos.' },
  { id: 'bancada', label: 'Bancada (Kanban)', icon: '▥', description: 'Acompanhe as ordens por etapa.' },
  { id: 'clientes', label: 'Clientes', icon: '♙', description: 'Cadastro e histórico de atendimento dos clientes.' },
  { id: 'equipamentos', label: 'Equipamentos', icon: '▯', description: 'Identificação de aparelhos por IMEI ou número de série.' },
  { id: 'portal', label: 'Portal da OS', icon: '↗', description: 'Acompanhamento público da OS e compartilhamento pelo WhatsApp.', milestone: 3 },
  { id: 'estoque', label: 'Estoque e peças', icon: '◇', description: 'Controle de peças e baixas por ordem de serviço.', milestone: 4 },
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

let renderVersion = 0;
let deskFeedback;
let whatsappStatus = 'WhatsApp automático indisponível na prévia.';

function render() {
  const version = ++renderVersion;
  const current = () => version === renderVersion;
  releaseDeskPhotos();
  const orderDetail = /^#ordens\/([1-9]\d*)$/.exec(location.hash);
  const boardDetail = /^#bancada\/([1-9]\d*)$/.exec(location.hash);
  const warrantyDetail = /^#garantia\/([1-9]\d*)$/.exec(location.hash);
  const route = warrantyDetail ? '#garantia' : orderDetail ? '#ordens' : boardDetail ? '#bancada' : location.hash;
  const active = sections.find(({ id }) => route === `#${id}`) ?? sections[0];
  const feedback = deskFeedback;
  deskFeedback = undefined;
  for (const link of navigation.querySelectorAll('a')) {
    if (link.hash === `#${active.id}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  document.title = `${active.label} | Bancada Pro`;
  content.classList.toggle('kanban-view', active.id === 'bancada');
  if (active.id === 'inicio') {
    void renderDashboard(current);
    return;
  }
  if (active.id === 'bancada') {
    void renderKanban(boardDetail ? Number(boardDetail[1]) : null, current, feedback);
    return;
  }
  if (active.id === 'estoque') {
    void renderInventory(current);
    return;
  }
  if (active.id === 'garantia') {
    void renderWarranty(current, warrantyDetail ? Number(warrantyDetail[1]) : null);
    return;
  }
  if (active.id === 'financeiro') {
    void renderFinance(current);
    return;
  }
  if (deskRoutes.includes(active.id)) {
    void renderDesk(active.id, orderDetail ? Number(orderDetail[1]) : null, current, feedback);
    return;
  }

  content.innerHTML = `
    <h1>${active.label}</h1>
    <p class="section-description">${active.description}</p>
    <section class="card module">
      <h2>${active.milestone ? `Disponível na etapa ${active.milestone}` : 'Banco de dados local'}</h2>
      <p>${active.milestone ? 'Este módulo ainda está em desenvolvimento.' : connectionStatus.textContent}</p>
      ${active.id === 'configuracoes' ? `<p>${whatsappStatus}</p>` : ''}
    </section>
    ${active.id === 'configuracoes' && window.bancada ? '<div id="station-license"></div><div id="local-backup"></div>' : ''}
  `;
  if (active.id === 'configuracoes' && window.bancada) {
    void renderLocalBackup(current);
    void renderStationLicense(current);
  }
}

async function renderStationLicense(current) {
  const target = content.querySelector('#station-license');
  const labels = {
    optional: 'Licenciamento desativado nesta estação.',
    unconfigured: 'Configuração da licença incompleta.',
    pending: 'Aguardando a primeira validação pelo hub.',
    active: 'Licença validada pelo hub.',
    offline: 'Usando autorização local da licença.',
    expired: 'Autorização local vencida.',
    denied: 'Licença recusada pelo hub.',
  };

  function paint(license) {
    if (!current()) return;
    target.innerHTML = `<section class="card desk-card"><h2>Licença da estação</h2>
      <p role="status">${labels[license.state]}
        ${license.validUntil ? `Autorização local até ${dateTime.format(new Date(license.validUntil))}.` : ''}
      </p>
      <p>Versão instalada ${escapeHtml(license.version)}.${license.latestVersion ? ` Versão ${escapeHtml(license.latestVersion)} disponível.` : ''}</p>
      ${license.allowed ? '' : '<p>O atendimento local e a revogação de links continuam disponíveis. Valide a licença para publicar ou enviar avisos automáticos.</p>'}
      ${license.state === 'optional' ? '' : '<button class="primary-button" type="button" data-check-license>Verificar licença</button>'}
    </section>`;
    const button = target.querySelector('[data-check-license]');
    button?.addEventListener('click', async () => {
      button.disabled = true;
      try {
        paint(await deskCall('refreshLicense'));
      } catch (error) {
        if (current()) target.querySelector('[role="status"]').textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
  }

  try {
    paint(await deskCall('licenseStatus'));
  } catch (error) {
    if (current()) target.textContent = error.message;
  }
}

async function renderLocalBackup(current) {
  const target = content.querySelector('#local-backup');
  let feedback = '';
  async function load() {
    const status = await deskCall('backupStatus');
    if (!current()) return;
    target.innerHTML = `<section class="card desk-card"><h2>Backup e restauração</h2>
      <p>${status.latest ? `Último backup automático em ${displayDueDate(status.latest)}.` : 'Nenhum backup automático registrado.'} O aplicativo mantém até sete cópias diárias.</p>
      ${status.integrationsPaused ? '<p>Após a restauração, confira os dados da loja e as OS publicadas antes de reativar o WhatsApp e o portal.</p>' : ''}
      <p class="desk-feedback" role="status">${escapeHtml(feedback || status.restoreResult || status.backupError)}</p>
      <div class="publication-actions">
        ${status.connected ? '<button class="primary-button" type="button" data-backup-action="exportBackup">Salvar backup em outra pasta</button>' : ''}
        <button class="publication-revoke" type="button" data-backup-action="restoreBackup">Restaurar backup</button>
        ${status.integrationsPaused ? '<button class="primary-button" type="button" data-backup-action="resumeIntegrations">Reativar integrações</button>' : ''}
      </div>
    </section>`;
    const buttons = [...target.querySelectorAll('[data-backup-action]')];
    for (const button of buttons) {
      button.addEventListener('click', async () => {
        buttons.forEach(control => { control.disabled = true; });
        const message = target.querySelector('[role="status"]');
        try {
          const result = await deskCall(button.dataset.backupAction);
          if (button.dataset.backupAction === 'exportBackup' && result) {
            feedback = `Backup salvo como ${result}.`;
            if (current()) await load();
          }
        } catch (error) {
          message.textContent = error.message;
        } finally {
          buttons.forEach(control => { control.disabled = false; });
        }
      });
    }
  }

  try {
    await load();
  } catch (error) {
    if (current()) target.textContent = error.message;
  }
}

async function showStorageStatus() {
  let status = 'Prévia no navegador';
  if (window.bancada) {
    try {
      const [storage, whatsapp] = await Promise.all([window.bancada.storageStatus(), deskCall('whatsappStatus')]);
      whatsappStatus = whatsapp.configured ? 'WhatsApp automático configurado.' : 'WhatsApp automático aguardando configuração da Meta.';
      whatsappStatus += whatsapp.portalLinksConfigured ? ' Envios de links configurados.' : ' Envios de links aguardando modelo aprovado.';
      whatsappStatus += whatsapp.publicUpdatesConfigured ? ' Avisos de atualização pública configurados.' : ' Avisos de atualização pública aguardando modelo aprovado.';
      whatsappStatus += whatsapp.budgetNotificationsConfigured ? ' Avisos de orçamento configurados.' : ' Avisos de orçamento aguardando modelos aprovados.';
      whatsappStatus += whatsapp.receiptConfigured && whatsapp.pickupConfigured
        ? ' Comprovantes e retirada configurados.' : ' Comprovantes e retirada aguardando modelos aprovados.';
      whatsappStatus += whatsapp.pickupReminderDays?.length
        ? ` Lembretes de retirada em ${whatsapp.pickupReminderDays.join(', ')} dias.`
        : ' Lembretes de retirada desativados.';
      whatsappStatus += whatsapp.receiptsConfigured ? ' Consulta de confirmações configurada.' : ' Consulta de confirmações aguardando configuração.';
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
