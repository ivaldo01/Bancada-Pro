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
  { id: 'funcionarios', label: 'Funcionários', icon: '♙' },
  { id: 'configuracoes', label: 'Configurações', icon: '⚙', description: 'Consulte o status do armazenamento da estação.' },
];

const navigation = document.querySelector('#navigation');
const content = document.querySelector('#content');
const connectionStatus = document.querySelector('#connection-status');

let staffSession = null;
const roleLabel = { balcao: 'Balcão', tecnico: 'Técnico', admin: 'Administração' };
const staffRole = () => staffSession?.user?.role ?? 'admin';
const roleRoutes = { balcao: ['ordens', 'clientes', 'equipamentos', 'garantia'], tecnico: ['bancada', 'ordens'] };

function renderStaffLogin(current) {
  const setup = staffSession?.setup;
  document.title = 'Acesso | Bancada Pro';
  content.innerHTML = `<section class="login-card">
    <div class="login-brand">
      ${currentStoreBrand?.logo ? `<img class="store-logo" src="data:image/png;base64,${escapeHtml(currentStoreBrand.logo)}" alt="">` : '<span class="default-wordmark"><img src="logo-bancada.png" alt="Bancada Pro by Silva &amp; CO. Systems"></span>'}
      ${currentStoreBrand?.name || currentStoreBrand?.logo ? `<strong>${escapeHtml(currentStoreBrand.name || 'Bancada Pro')}</strong>
      ${currentStoreBrand.logo ? '<small>Bancada Pro · Silva &amp; CO. Systems</small>' : ''}` : ''}
      <p>Ordens de serviço e reparos da sua assistência.</p>
    </div>
    <form data-action="staffLogin">
      <h1>${setup ? 'Primeiro acesso' : 'Entrar'}</h1>
      <p>${setup ? 'Cadastre a conta de administração da loja.' : 'Use sua conta da equipe para acessar a bancada.'}</p>
      <label>Usuário<input name="username" maxlength="40" autocomplete="username" required></label>
      <label>Senha<input name="password" type="password" maxlength="128" minlength="4" autocomplete="${setup ? 'new-password' : 'current-password'}" required></label>
      <label class="consent-choice"><input type="checkbox" data-show-password> Mostrar senha</label>
      <p class="form-message" role="alert"></p>
      <button class="primary-button" type="submit">${setup ? 'Criar administrador' : 'Entrar'}</button>
    </form>
  </section>`;
  const editor = content.querySelector('form');
  editor.querySelector('[data-show-password]').addEventListener('change', event => {
    editor.elements.password.type = event.target.checked ? 'text' : 'password';
  });
  editor.elements.username.focus();
  bindInventoryForms(content, async (_, values) => {
    const session = await deskCall(setup ? 'staffSetup' : 'staffLogin', values);
    if (!current()) return;
    staffSession = session;
    history.replaceState(null, '', '#' + (roleRoutes[staffRole()]?.[0] ?? 'inicio'));
    render();
    void showStorageStatus();
  });
}

async function bindStaffManagement(current) {
  const target = content.querySelector('#staff-management');
  if (!target) return;
  target.innerHTML = '<div data-staff-directory></div>' + form('Cadastrar usuário da equipe', 'staffAdd', `
    <label>Usuário<input name="username" maxlength="40" autocomplete="off" required></label>
    <label>Senha inicial<input name="password" type="password" maxlength="128" minlength="4" autocomplete="new-password" required></label>
    <label>Perfil<select name="role">${Object.entries(roleLabel).map(([role, label]) => option(role, label)).join('')}</select></label>
  `, 'Cadastrar usuário') + form('Redefinir senha', 'staffResetPassword', `
    <label>Usuário<select name="username" data-staff-options required></select></label>
    <label>Nova senha<input name="password" type="password" maxlength="128" minlength="4" autocomplete="new-password" required></label>
  `, 'Redefinir senha') + form('Acesso da equipe', 'staffSetActive', `
    <label>Usuário<select name="username" data-staff-options required></select></label>
    <label>Situação<select name="active" required>
      ${option('', 'Selecione')}${option('no', 'Desativar conta')}${option('yes', 'Reativar conta')}
    </select></label>
  `, 'Salvar situação');
  async function paintDirectory() {
    const rows = await deskCall('staffDirectory');
    if (!current()) return;
    target.querySelector('[data-staff-directory]').innerHTML = table('Equipe cadastrada', rows, [
      ['Usuário', row => escapeHtml(row.username)],
      ['Perfil', row => roleLabel[row.role]],
      ['Situação', row => row.active ? 'Ativa' : 'Desativada'],
    ], 'Nenhum funcionário cadastrado.');
    for (const select of target.querySelectorAll('[data-staff-options]')) {
      const selected = select.value;
      select.innerHTML = option('', 'Selecione') + rows.map(row => option(row.username, row.username, row.username === selected)).join('');
    }
  }
  bindInventoryForms(target, async (action, input) => {
    const editor = target.querySelector(`form[data-action="${action}"]`);
    if (action === 'staffSetActive') input.active = input.active === 'yes';
    await deskCall(action, input);
    editor.reset();
    editor.querySelector('.form-message').textContent = {
      staffAdd: 'Usuário cadastrado.',
      staffResetPassword: 'Senha redefinida.',
      staffSetActive: input.active ? 'Conta reativada.' : 'Conta desativada.',
    }[action];
    await paintDirectory();
  });
  try { await paintDirectory(); } catch (error) {
    if (current()) target.querySelector('[data-staff-directory]').textContent = error.message;
  }
}

document.querySelector('#staff-logout').addEventListener('click', async () => {
  staffSession = await deskCall('staffLogout');
  render();
});

document.querySelector('#today').textContent = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'long',
}).format(new Date());

let renderVersion = 0;
let deskFeedback;
let whatsappStatus = 'WhatsApp automático indisponível na prévia.';

let currentStoreBrand = null;

function paintStoreBrand(brand) {
  currentStoreBrand = brand;
  const logo = document.querySelector('#store-logo');
  logo.hidden = !brand?.logo;
  if (brand?.logo) logo.src = `data:image/png;base64,${brand.logo}`;
  else logo.removeAttribute('src');
  document.querySelector('#store-monogram').hidden = !logo.hidden;
  document.querySelector('#store-brand-text').hidden = logo.hidden && !brand?.name;
  document.querySelector('#store-name').textContent = brand?.name || 'Bancada Pro';
  document.querySelector('#store-signature').textContent = brand?.name ? 'Bancada Pro · Silva & CO. Systems' : 'Silva & CO. Systems';
  document.querySelector('#store-heading').textContent = brand?.name || 'Assistência técnica';
}

async function renderStoreBrand(current) {
  const target = content.querySelector('#store-brand-settings');
  function show(feedback = '') {
    if (!current()) return;
    target.innerHTML = `<p class="desk-feedback" role="status">${escapeHtml(feedback)}</p>
      ${form('Identidade da loja', 'saveStoreBrand', `
        <label>Nome da loja<input name="name" maxlength="80" value="${escapeHtml(currentStoreBrand?.name)}"></label>
        <label>Novo logotipo<input name="image" type="file" accept="image/png,image/jpeg">
          <small>PNG ou JPEG de até 2 MB.</small>
        </label>
        ${currentStoreBrand?.logo ? '<label class="consent-choice"><input type="checkbox" name="removeLogo"> Remover logotipo atual</label>' : ''}
        <p class="full-width">Para aplicar a identidade aos links existentes, atualize a publicação das OS.</p>
      `, 'Salvar identidade')}`;
    const editor = target.querySelector('form');
    editor.addEventListener('submit', async event => {
      event.preventDefault();
      const button = editor.querySelector('button');
      button.disabled = true;
      try {
        const image = editor.elements.image.files[0];
        if (image && image.size > 2 * 1024 * 1024) throw new Error('Selecione um PNG ou JPEG de até 2 MB.');
        const brand = await deskCall('saveStoreBrand', {
          name: editor.elements.name.value, removeLogo: editor.elements.removeLogo?.checked,
          ...(image ? { image: await image.arrayBuffer() } : {}),
        });
        paintStoreBrand(brand);
        show('Identidade salva.');
      } catch (error) {
        if (current()) editor.querySelector('.form-message').textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
  }

  try {
    const brand = await deskCall('storeBrand');
    if (!current()) return;
    paintStoreBrand(brand);
    show();
  } catch (error) {
    if (current()) target.textContent = error.message;
  }
}

function render() {
  const version = ++renderVersion;
  const current = () => version === renderVersion;
  releaseDeskPhotos();
  const signedIn = Boolean(staffSession?.user);
  document.body.classList.toggle('staff-signed-out', Boolean(window.bancada && !signedIn));
  document.querySelector('#staff-logout').hidden = !signedIn;
  document.querySelector('#staff-profile').textContent = signedIn ? roleLabel[staffRole()] : '';
  if (window.bancada && !signedIn) {
    navigation.innerHTML = '';
    renderStaffLogin(current);
    return;
  }
  const routes = roleRoutes[staffRole()];
  const available = routes ? routes.map(id => sections.find(section => section.id === id)) : sections;
  navigation.innerHTML = available.filter(section => staffRole() !== 'tecnico' || section.id !== 'ordens')
    .map(({ id, label, icon }) => `<a href="#${id}"><span class="nav-icon" aria-hidden="true">${icon}</span>${label}</a>`).join('');
  const orderDetail = /^#ordens\/([1-9]\d*)$/.exec(location.hash);
  const boardDetail = /^#bancada\/([1-9]\d*)$/.exec(location.hash);
  const warrantyDetail = /^#garantia\/([1-9]\d*)$/.exec(location.hash);
  const route = warrantyDetail ? '#garantia' : orderDetail ? '#ordens' : boardDetail ? '#bancada' : location.hash;
  const active = available.find(({ id }) => route === `#${id}`) ?? available[0];
  const feedback = deskFeedback;
  deskFeedback = undefined;
  for (const link of navigation.querySelectorAll('a')) {
    if (link.hash === `#${active.id}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  document.title = `${active.label} | Bancada Pro`;
  content.classList.toggle('kanban-view', active.id === 'bancada');
  if (active.id === 'funcionarios' && window.bancada) {
    content.innerHTML = '<h1>Funcionários</h1><div id="staff-management"></div>';
    void bindStaffManagement(current);
    return;
  }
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
    if (staffRole() === 'tecnico' && !orderDetail) {
      void renderKanban(null, current, feedback);
      return;
    }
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
    ${active.id === 'configuracoes' && window.bancada ? '<div id="store-brand-settings"></div><div id="station-license"></div><div id="local-backup"></div>' : ''}
  `;
  if (active.id === 'configuracoes' && window.bancada) {
    void renderStoreBrand(current);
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
      const [storage, whatsapp] = await Promise.all([window.bancada.storageStatus(), staffRole() === 'admin' ? deskCall('whatsappStatus') : Promise.resolve({})]);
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
  if (!window.bancada || staffSession?.user) content.focus();
});
async function start() {
  if (window.bancada) {
    try {
      paintStoreBrand(await deskCall('storeBrand'));
      staffSession = await deskCall('staffStatus');
    } catch {
      navigation.innerHTML = '';
      content.innerHTML = '<h1>Banco de dados local indisponível</h1><button class="primary-button" type="button" data-recovery>Restaurar backup</button><p role="status"></p>';
      content.querySelector('[data-recovery]').addEventListener('click', async () => {
        try {
          await deskCall('restoreBackup');
        } catch (error) {
          content.querySelector('[role="status"]').textContent = error.message;
        }
      });
      return;
    }
  }
  render();
  if (!window.bancada || staffSession?.user) void showStorageStatus();
}
void start();
