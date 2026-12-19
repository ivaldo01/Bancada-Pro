const deskRoutes = ['clientes', 'equipamentos', 'ordens'];
const deskTitles = { clientes: 'Clientes', equipamentos: 'Equipamentos', ordens: 'Ordens de serviço' };
const orderCode = id => `OS-${String(id).padStart(6, '0')}`;
const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const photoUrls = [];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

async function deskCall(action, ...args) {
  const result = await window.bancada[action](...args);
  if (result.error) throw new Error(result.error);
  return result.value;
}

function option(value, label, selected = false) {
  return `<option value="${escapeHtml(value)}"${selected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
}

function textInput(label, name, max, { required = false, type = 'text' } = {}) {
  return `<label>${label}<input name="${name}" type="${type}" maxlength="${max}"${required ? ' required' : ''}></label>`;
}

function form(title, action, fields, button) {
  return `<section class="card desk-card">
    <h2>${title}</h2>
    <form data-action="${action}">
      <div class="form-grid">${fields}</div>
      <button class="primary-button" type="submit">${button}</button>
      <p class="form-message" role="alert"></p>
    </form>
  </section>`;
}

function table(title, items, columns, empty) {
  return `<section class="card desk-card"><h2>${title}</h2>${items.length ? `
    <div class="table-scroll"><table><thead><tr>${columns.map(([label]) => `<th scope="col">${label}</th>`).join('')}</tr></thead>
    <tbody>${items.map(item => `<tr>${columns.map(([, cell]) => `<td>${cell(item)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
  ` : `<p>${empty}</p>`}</section>`;
}

function customerPage({ customers }) {
  const register = form('Novo cliente', 'addCustomer', [
    textInput('Nome', 'name', 120, { required: true }),
    textInput('Telefone', 'phone', 40, { type: 'tel' }),
    '<label class="full-width consent-choice"><input type="checkbox" name="whatsappConsent"> Cliente autorizou notificações da OS pelo WhatsApp</label>',
  ].join(''), 'Cadastrar cliente');

  const preferences = customers.length ? form('Preferências de WhatsApp', 'setWhatsAppConsent', `
    <label>Cliente<select name="customerId" required>${option('', 'Selecione o cliente')}
    ${customers.map(customer => option(customer.id, `${customer.name} · ${customer.phone || 'Sem telefone'}`)).join('')}</select></label>
    <label>Autorização<select name="enabled" required>
      ${option('', 'Selecione')}${option('yes', 'Autorizado pelo cliente')}${option('no', 'Revogar autorização')}
    </select></label>
  `, 'Salvar preferência') : '';

  return register + table('Clientes cadastrados', customers, [
    ['Nome', row => escapeHtml(row.name)], ['Telefone', row => escapeHtml(row.phone || '—')],
    ['WhatsApp', row => row.whatsapp_enabled ? 'Autorizado' : 'Sem autorização'],
  ], 'Nenhum cliente cadastrado.') + preferences;
}

function devicePage({ customers, devices }) {
  const registration = customers.length ? form('Novo equipamento', 'addDevice', `
    <label>Cliente<select name="customerId" required>${option('', 'Selecione o cliente')}
    ${customers.map(customer => option(customer.id, customer.name)).join('')}</select></label>
    ${textInput('Tipo de equipamento', 'category', 80, { required: true })}
    ${textInput('Marca e modelo', 'model', 120, { required: true })}
    ${textInput('IMEI', 'imei', 40)}
    ${textInput('Número de série', 'serial', 100)}
  `, 'Cadastrar equipamento') : '<p>Cadastre um <a class="text-link" href="#clientes">cliente</a> para incluir um equipamento.</p>';

  return registration + table('Equipamentos cadastrados', devices, [
    ['Equipamento', row => `<a class="text-link" href="#garantia/${row.id}">${escapeHtml(row.model)}</a>`], ['Tipo', row => escapeHtml(row.category)],
    ['Cliente', row => escapeHtml(row.customer)], ['IMEI', row => escapeHtml(row.imei || '—')],
    ['Número de série', row => escapeHtml(row.serial || '—')],
  ], 'Nenhum equipamento cadastrado.');
}

function orderScheduleFields(order = {}) {
  return `<label>Técnico responsável<select name="technician" data-order-technician="${escapeHtml(order.technician)}"
    ${staffRole() === 'balcao' && order.technician ? 'disabled' : ''}>
    ${option('', 'Sem técnico')}${order.technician ? option(order.technician, order.technician, true) : ''}
  </select></label>
    <label>Previsão de entrega<input name="dueDate" type="date" min="1000-01-01" max="9999-12-31" value="${escapeHtml(order.due_date)}"></label>`;
}

function displayDueDate(date) {
  return date ? date.split('-').reverse().join('/') : 'Sem previsão';
}

function intakeFields() {
  return `<fieldset class="full-width intake-checklist">
    <legend>Checklist de entrada</legend>
    <p>Marque os itens conferidos e descreva avarias nas observações.</p>
    ${intakeGroups.map(group => `
      <fieldset class="intake-group">
        <legend>${escapeHtml(group.label)}</legend>
        <div class="intake-grid">
          ${group.items.map(({ value, label }) => `
            <label class="intake-item">
              <span>${escapeHtml(label)}</span>
              <input type="checkbox" name="checklist" value="${escapeHtml(value)}">
            </label>`).join('')}
        </div>
      </fieldset>`).join('')}
    </fieldset>`;
}

function intakeSummary(savedItems) {
  const selected = new Set(savedItems);
  const known = new Set(intakeGroups.flatMap(group => group.items.map(item => item.value)));
  const extra = savedItems.filter(value => !known.has(value));
  return `<details class="card desk-card intake-checklist intake-review">
    <summary>Checklist de entrada <span>${savedItems.length} itens marcados</span></summary>
    ${intakeGroups.map(group => `
      <h3>${escapeHtml(group.label)}</h3>
      <ul class="intake-grid">
        ${group.items.map(({ value, label }) => {
          const checked = selected.has(value);
          return `<li class="intake-item${checked ? ' intake-checked' : ''}">
            <span>${escapeHtml(label)}</span>
            <span class="intake-state">
              <span aria-hidden="true" class="intake-mark">${checked ? '✓' : '—'}</span>
              ${checked ? 'Marcado' : 'Sem marcação'}
            </span>
          </li>`;
        }).join('')}
      </ul>`).join('')}
    ${extra.length ? `<p>Outros registros: ${escapeHtml(extra.join(' · '))}</p>` : ''}
  </details>`;
}

function patternGrid(sequence = '') {
  return `<div class="device-pattern-grid" aria-label="Grade de padrão">
    ${Array.from({ length: 9 }, (_, index) => {
      const point = String(index + 1);
      const step = sequence.indexOf(point) + 1;
      return sequence
        ? `<span class="device-pattern-point" data-step="${step || ''}">${step || '•'}</span>`
        : `<button type="button" class="device-pattern-point" data-pattern-point="${point}" aria-label="Ponto ${point}" aria-pressed="false">•</button>`;
    }).join('')}
  </div>`;
}

function patternIntakeFields() {
  return `<details class="full-width" data-pattern-intake hidden>
    <summary>Padrão Android (opcional)</summary>
    <label class="consent-choice"><input type="checkbox" name="patternAuthorized"> O cliente autorizou guardar o padrão para este atendimento.</label>
    <fieldset data-pattern-drawing disabled>
      <legend>Padrão de desbloqueio</legend>
      <p>Arraste pelos pontos ou selecione-os em sequência.</p>
      ${patternGrid()}
      <button type="button" class="stock-edit" data-pattern-clear>Limpar padrão</button>
      <p aria-live="polite" data-pattern-feedback></p>
    </fieldset>
  </details>`;
}

function orderPage({ customers, orders, maxPhotos, maxPhotoSize }) {
  const registration = form('Nova ordem de serviço', 'addOrder', `
    <label class="full-width">Cliente<select name="intakeCustomer" required>
      ${customers.length ? option('', 'Selecione o cliente') : ''}
      ${option('new', '+ Novo cliente', !customers.length)}
      ${customers.map(customer => option(customer.id, customer.name)).join('')}
    </select></label>
    <fieldset class="full-width" data-intake-customer hidden disabled>
      <legend>Novo cliente</legend>
      <div class="form-grid">
        <label>Nome<input name="customerName" maxlength="120" required></label>
        <label>Telefone<input name="customerPhone" type="tel" maxlength="40"></label>
        <label class="consent-choice"><input type="checkbox" name="whatsappConsent"> Cliente autorizou receber avisos pelo WhatsApp</label>
      </div>
    </fieldset>
    <label class="full-width" data-saved-device>Equipamento do cliente<select name="deviceId"></select></label>
    <fieldset class="full-width" data-intake-device>
      <legend>Novo equipamento</legend>
      <div class="form-grid">
        <label>Tipo de aparelho<input name="category" maxlength="80" placeholder="Ex.: celular, notebook, console" required></label>
        <label>Marca e modelo<input name="model" maxlength="120" required></label>
        <label>IMEI (opcional)<input name="imei" maxlength="40"></label>
        <label>Número de série (opcional)<input name="serial" maxlength="100"></label>
      </div>
    </fieldset>
    <label class="full-width">Tipo de atendimento<select name="intakeMode" required>
      ${option('', 'Selecione')}
      ${option('service', 'Execução de serviço já autorizado')}
      ${option('quote', 'Diagnóstico e orçamento')}
    </select><small data-intake-help></small></label>
    <fieldset class="full-width" data-intake-authorization hidden disabled>
      <legend>Autorização</legend>
      <label class="consent-choice"><input type="checkbox" name="customerAuthorized" required> O cliente já autorizou a execução do serviço descrito nesta OS.</label>
    </fieldset>
    ${orderScheduleFields()}
    <label>Defeito relatado<textarea name="reportedIssue" required maxlength="2000" rows="3"></textarea></label>
    <label>Observações de entrada<textarea name="intakeNotes" maxlength="2000" rows="3"></textarea></label>
    ${intakeFields()}
    ${patternIntakeFields()}
    <label class="full-width">Fotos de entrada<input type="file" name="photos" accept="image/jpeg,image/png,image/webp" multiple>
      <small>Até ${maxPhotos} fotos em JPEG, PNG ou WebP, com ${maxPhotoSize / 1024 / 1024} MB por foto.</small>
    </label>
  `, 'Abrir ordem de serviço');

  return registration + form('Abrir OS pela etiqueta', 'findLabelOrder', `
    <label>QR da bancada ou número da OS<input name="labelCode" maxlength="32" autocomplete="off"
      placeholder="OS-000123" required><small>Selecione o campo e leia o QR com o leitor configurado para enviar Enter.</small></label>
  `, 'Abrir OS') + table('Ordens registradas', orders, [
    ['Código', row => `<a class="text-link code" href="#ordens/${row.id}">${orderCode(row.id)}</a>`],
    ['Cliente', row => escapeHtml(row.customer)], ['Equipamento', row => escapeHtml(row.model)],
    ['Status', row => escapeHtml(row.status)], ['Técnico', row => escapeHtml(row.technician || 'Sem técnico')],
    ['Previsão', row => escapeHtml(displayDueDate(row.due_date))], ['Entrada', row => dateTime.format(new Date(row.created_at))],
  ], 'Nenhuma ordem de serviço registrada.');
}

function exitFields(order) {
  return `<fieldset class="full-width exit-fields" hidden disabled>
    <legend>Checklist de saída obrigatório</legend>
    <div class="form-grid">${order.exitItems.map(([id, label]) => `
      <label>${escapeHtml(label)}
        <select name="exit-${id}" required>
          ${option('', 'Selecione')}${option('ok', 'Conferido')}${option('na', 'Não se aplica')}
        </select>
      </label>`).join('')}</div>
  </fieldset>`;
}

function recordedExitCheck(order) {
  if (!order.exitCheck) return '';
  return `<section class="card desk-card">
    <h2>Checklist de saída</h2>
    <p>${dateTime.format(new Date(order.exitCheck.createdAt))}</p>
    <dl class="receipt-fields">${order.exitItems.map(([id, label]) => `
      <div><dt>${escapeHtml(label)}</dt><dd>${order.exitCheck.answers[id] === 'ok' ? 'Conferido' : 'Não se aplica'}</dd></div>
    `).join('')}</dl>
  </section>`;
}

const whatsappStates = {
  queued: 'Na fila', sending: 'Enviando', accepted: 'Aceita pela Meta',
  sent: 'Enviada pela Meta', delivered: 'Entregue ao destinatário', read: 'Lida pelo destinatário',
  failed: 'Falha no envio', uncertain: 'Envio não confirmado', canceled: 'Cancelada',
};

function pickupAttempts(row) {
  const attempts = row.reminderAttempts ?? [];
  return attempts.map(({ attempted_at, outcome }) => {
    const label = outcome === 'retry' ? 'Nova tentativa agendada' : whatsappStates[outcome];
    return `${dateTime.format(new Date(attempted_at))} · ${label}`;
  }).join(' | ') || '—';
}

function pickupSection(order) {
  const delivery = order.status === 'Entregue' && order.history.find(event => event.status === 'Entregue');
  return `<section class="card desk-card">
    <h2>Retirada do equipamento</h2>
    <p>${delivery
      ? `Entregue em ${dateTime.format(new Date(delivery.created_at))}.`
      : 'Imprima o termo para colher a assinatura de quem retirar o equipamento.'}</p>
    <div class="publication-actions">
      <button class="primary-button" type="button" data-pickup-receipt="print">Imprimir termo de retirada</button>
      <button class="stock-edit" type="button" data-pickup-receipt="pdf">Salvar termo em PDF</button>
    </div>
    <p class="form-message" data-pickup-message role="status"></p>
    ${order.status === 'Pronta' ? `<form data-action="setStatus">
      <input type="hidden" name="status" value="Entregue">
      ${!order.exitCheck ? exitFields(order) : ''}
      <label class="consent-choice"><input type="checkbox" required> Confirmo que o equipamento foi entregue.</label>
      <button class="primary-button" type="submit">Registrar retirada</button>
      <p class="form-message" role="alert"></p>
    </form>` : ''}
  </section>`;
}

function orderOverview(order, inBoard) {
  const sla = slaLabel(order, localDateKey(new Date()));
  const status = kanbanLabels[order.status] ?? order.status;
  return `<section class="order-overview${inBoard ? ' order-overview-compact' : ''}" aria-label="Resumo da ordem">
    <div class="order-overview-heading">
      ${inBoard ? '' : `<div><p class="order-reference">Ordem de serviço <span class="code">${orderCode(order.id)}</span></p>
        <h1>${escapeHtml(order.model)}</h1><p>${escapeHtml(order.category)}</p></div>`}
      <span class="order-status order-status-${kanbanTones[order.status] ?? 'received'}">${escapeHtml(status)}</span>
    </div>
    <dl class="order-overview-facts">
      <div><dt>Cliente</dt><dd>${escapeHtml(order.customer)}</dd></div>
      <div><dt>Técnico responsável</dt><dd>${escapeHtml(order.technician || 'Sem técnico atribuído')}</dd></div>
      <div><dt>Previsão de entrega</dt><dd>${order.due_date ? escapeHtml(displayDueDate(order.due_date)) : 'Sem previsão'}
        ${order.due_date && !['complete', 'neutral'].includes(sla.tone) ? `<span class="sla-badge sla-${sla.tone}">${escapeHtml(sla.text)}</span>` : ''}</dd></div>
    </dl>
  </section>`;
}

function detailPage(order, { inBoard = false, readOnly = false } = {}) {
  const photos = order.photos.map(({ id, mime_type: type, bytes }, index) => {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    photoUrls.push(url);
    return `<img src="${url}" alt="Foto de entrada ${index + 1}" data-order-photo="${id}">`;
  }).join('');

  return `
    ${orderOverview(order, inBoard)}
    ${readOnly || staffRole() === 'tecnico' ? '' : `<div class="desk-actions">${inBoard
      ? `<a class="text-link" href="#ordens/${order.id}">Abrir ficha da OS</a>`
      : '<a class="text-link" href="#ordens">← Ordens de serviço</a>'}
      <label class="receipt-format">Formato da guia
        <select data-receipt-format>
          <option value="compact">Compacta · bobina de 80 mm</option>
          <option value="a4">Completa · A4</option>
        </select>
      </label>
      <button class="primary-button" type="button" data-receipt="print">Imprimir guia de entrada</button>
      <button class="stock-edit" type="button" data-receipt="pdf">Salvar guia em PDF</button>
      <button class="stock-edit" type="button" data-order-label="print">Imprimir etiqueta</button>
      <button class="stock-edit" type="button" data-order-label="pdf">Salvar etiqueta em PDF</button></div>`}
    <p class="form-message" id="receipt-message" role="status"></p>
    ${!readOnly && staffRole() !== 'tecnico' && ['Pronta', 'Entregue'].includes(order.status) ? pickupSection(order) : ''}
    <article class="card desk-card" id="receipt" aria-labelledby="receipt-title">
      <header class="receipt-header">
        <div class="receipt-brand">
          ${currentStoreBrand?.logo ? `<img src="data:image/png;base64,${escapeHtml(currentStoreBrand.logo)}" alt="">` : ''}
          <div><strong>${escapeHtml(currentStoreBrand?.name || 'Bancada Pro')}</strong>
            <small>${currentStoreBrand?.name ? 'Bancada Pro · ' : ''}Silva &amp; CO. Systems</small></div>
        </div>
        <div class="receipt-heading"><h2 id="receipt-title">Guia de entrada da OS</h2><span class="code">${orderCode(order.id)}</span></div>
      </header>
      <div class="receipt-groups">
        <section><h3>Dados do atendimento</h3>
          <dl class="receipt-fields">
            <div><dt>Cliente</dt><dd>${escapeHtml(order.customer)}</dd></div>
            <div><dt>Entrada</dt><dd>${dateTime.format(new Date(order.created_at))}</dd></div>
            ${order.intake_mode ? `<div><dt>Tipo de atendimento</dt><dd>${order.intake_mode === 'service' ? 'Serviço autorizado na abertura' : 'Diagnóstico e orçamento'}</dd></div>` : ''}
            <div><dt>Previsão de entrega</dt><dd>${escapeHtml(displayDueDate(order.due_date))}</dd></div>
          </dl>
        </section>
        <section><h3>Identificação do equipamento</h3>
          <dl class="receipt-fields">
            <div><dt>Tipo</dt><dd>${escapeHtml(order.category)}</dd></div>
            <div><dt>Marca e modelo</dt><dd>${escapeHtml(order.model)}</dd></div>
            ${order.imei ? `<div><dt>IMEI</dt><dd class="code">${escapeHtml(order.imei)}</dd></div>` : ''}
            ${order.serial ? `<div><dt>Número de série</dt><dd class="code">${escapeHtml(order.serial)}</dd></div>` : ''}
          </dl>
        </section>
      </div>
      <section class="receipt-entry"><h3>Condição na entrada</h3>
        <dl class="receipt-fields">
          <div><dt>Defeito relatado</dt><dd>${escapeHtml(order.reported_issue)}</dd></div>
          <div><dt>Observações de entrada</dt><dd>${escapeHtml(order.intake_notes || 'Nenhuma observação registrada.')}</dd></div>
        </dl>
        <h4>Itens marcados no checklist</h4>
        ${order.checklist.length ? `<ul class="receipt-checks">${order.checklist.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : '<p>Nenhum item marcado.</p>'}
      </section>
      <section class="receipt-signature">
        <p>Confirmo a entrega do equipamento à assistência nas condições registradas nesta guia.</p>
        <p class="receipt-signature-line">Assinatura do cliente ou responsável pela entrega</p>
        <p><strong>Guarde esta guia e apresente-a no balcão ao retirar o equipamento.</strong></p>
      </section>
    </article>
    ${intakeSummary(order.checklist)}
    ${readOnly || staffRole() === 'tecnico' ? '' : form('Técnico e prazo', 'updateSchedule', orderScheduleFields(order), 'Salvar técnico e prazo')}
    ${readOnly || staffRole() === 'balcao' ? '' : form('Status da ordem', 'setStatus', `
      <label class="full-width">Status atual<select name="status" required>
      ${order.statuses.filter(status => {
        if (staffRole() === 'tecnico' && ['Recebida', 'Entregue', 'Cancelada'].includes(status)) return false;
        return status !== 'Entregue' || order.status === 'Entregue';
      })
        .map(status => option(status, status === 'Pronta' ? 'Pronta para retirada' : status, status === order.status)).join('')}</select></label>
      ${exitFields(order)}
    `, 'Atualizar status')}
    ${readOnly || staffRole() === 'balcao' ? '' : orderStockSection()}
    ${readOnly || staffRole() === 'tecnico' ? '' : budgetSection(order.budget)}
    ${readOnly || staffRole() === 'tecnico' ? '' : cardPaymentSection()}
    ${readOnly || staffRole() === 'tecnico' ? '' : warrantySection()}
    ${readOnly || staffRole() === 'balcao' ? '' : repairKnowledgeSection()}
    ${!readOnly && staffRole() === 'tecnico' ? questionPanel({ canAsk: !['Entregue', 'Cancelada'].includes(order.status) }) : ''}
    ${!readOnly && staffRole() !== 'tecnico' ? `<details class="card desk-card portal-publication"><summary>Publicar no portal da OS</summary>
      <div data-publication-settings><p>Consultando publicação…</p></div>
    </details>` : ''}
    ${readOnly ? '' : '<section class="card desk-card" data-staff-notes></section>'}
    ${!readOnly && staffRole() === 'tecnico' && !['Pronta', 'Entregue', 'Cancelada'].includes(order.status) ? `<section class="card desk-card">
      <h2>Padrão do aparelho</h2>
      <button type="button" class="stock-edit" data-reveal-pattern>Consultar padrão</button>
      <div aria-live="polite" data-pattern-result></div>
    </section>` : ''}
    ${!readOnly && staffRole() === 'tecnico' && !['Entregue', 'Cancelada'].includes(order.status) ? '<div data-handoff></div>' : ''}
    ${recordedExitCheck(order)}
    ${table('Histórico de status', order.history, [
      ['Status', row => escapeHtml(row.status)], ['Data', row => dateTime.format(new Date(row.created_at))],
    ], 'Sem alterações registradas.')}
    ${!readOnly && order.whatsappHistory.length ? `<div data-whatsapp-history>
      ${table('Notificações pelo WhatsApp', order.whatsappHistory, [
        ['Evento', row => escapeHtml(row.status)],
        ['Situação', row => `<span data-whatsapp-state>${escapeHtml(whatsappStates[row.state])}</span>`],
        ['Data do aviso', row => dateTime.format(new Date(row.created_at))],
        ['Tentativas da régua', row => `<span data-whatsapp-attempts>${escapeHtml(pickupAttempts(row))}</span>`],
      ], '')}
      <button class="primary-button" type="button" data-whatsapp-refresh>Atualizar histórico</button>
      <p class="form-message" role="status" data-whatsapp-feedback></p>
    </div>` : ''}
    <section class="card desk-card"><h2>Fotos de entrada</h2>
    ${photos ? `<div class="intake-photos">${photos}</div>` : '<p>Nenhuma foto anexada.</p>'}</section>
  `;
}

function releaseDeskPhotos() {
  for (const url of photoUrls.splice(0)) URL.revokeObjectURL(url);
}

async function renderDesk(route, id, current, feedback) {
  const url = location.hash;
  const routeIsCurrent = () => current() && location.hash === url;
  content.innerHTML = `<h1>${deskTitles[route]}</h1><p role="status">Carregando registros…</p>`;

  if (!window.bancada) {
    content.innerHTML = `<h1>${deskTitles[route]}</h1><section class="card module">
      <h2>Disponível no aplicativo desktop</h2><p>Abra o Bancada Pro no computador da assistência para acessar os registros locais.</p>
    </section>`;
    return;
  }

  try {
    const data = id ? await deskCall('getOrder', id) : await deskCall('list');
    if (!routeIsCurrent()) return;
    const pages = { clientes: customerPage, equipamentos: devicePage, ordens: orderPage };
    content.innerHTML = `${id ? '' : `<h1>${deskTitles[route]}</h1>`}
      <p class="desk-feedback" role="status">${escapeHtml(feedback || '')}</p>
      ${id ? detailPage(data) : pages[route](data)}`;

    bindDeskActions(content, data, id, routeIsCurrent);
  } catch (error) {
    if (routeIsCurrent()) content.innerHTML = `<h1>${deskTitles[route]}</h1><p role="alert">${escapeHtml(error.message)}</p>`;
  }
}

function questionPanel({ canAsk, custom = false }) {
  return `<section class="card desk-card" data-order-questions><h2>Perguntas ao cliente</h2>
    <div class="publication-actions">
      <button type="button" class="stock-edit" data-load-questions>Consultar respostas</button>
      ${canAsk ? '<button type="button" class="primary-button" data-ask-backup>Solicitar confirmação de backup</button>' : ''}
    </div>
    ${canAsk && custom ? `<form data-ask-question>
      <label>Pergunta de sim ou não<textarea name="text" maxlength="280" required></textarea></label>
      <button class="stock-edit" type="submit">Publicar pergunta</button>
    </form>` : ''}
    <p class="form-message" role="status" data-question-feedback></p>
    <div data-question-history></div>
  </section>`;
}

function bindOrderQuestions(container, id, current) {
  const section = container.querySelector('[data-order-questions]');
  if (!section) return;
  const status = section.querySelector('[data-question-feedback]');
  const read = section.querySelector('[data-load-questions]');
  const askBackup = section.querySelector('[data-ask-backup]');
  const custom = section.querySelector('[data-ask-question]');
  const controls = [...section.querySelectorAll('button')];
  const generic = { yes: 'Sim', no: 'Não', unsure: 'Não sei' };
  const backup = { yes: 'Backup feito', no: 'Backup ainda não feito', unsure: 'Cliente não soube confirmar' };
  async function showQuestions(text, kind) {
    if (read.disabled) return;
    controls.forEach(button => { button.disabled = true; });
    status.textContent = '';
    try {
      const rows = await deskCall('orderQuestions', id, text, kind);
      if (!current() || !status.isConnected) return;
      section.querySelector('[data-question-history]').innerHTML = table('Histórico de perguntas', rows, [
        ['Pergunta', row => escapeHtml(row.text)],
        ['Resposta', row => (row.kind === 'backup' ? backup : generic)[row.answer] ?? 'Aguardando resposta'],
        ['Respondida em', row => row.answeredAt ? dateTime.format(new Date(row.answeredAt)) : '—'],
      ], 'Nenhuma pergunta publicada.');
      status.textContent = kind === 'backup' ? 'Pedido de confirmação publicado no portal.'
        : text !== undefined ? 'Pergunta publicada no portal.' : 'Perguntas atualizadas.';
      if (text !== undefined) custom.reset();
    } catch (error) {
      if (current()) status.textContent = error.message;
    } finally {
      controls.forEach(button => { button.disabled = false; });
    }
  }
  read.addEventListener('click', () => { void showQuestions(); });
  askBackup?.addEventListener('click', () => { void showQuestions(undefined, 'backup'); });
  custom?.addEventListener('submit', event => {
    event.preventDefault();
    void showQuestions(custom.elements.text.value);
  });
}

function bindOrderPublication(container, id, current) {
  const section = container.querySelector('[data-publication-settings]');
  if (!section) return;

  function paint(details, feedback = '') {
    const selection = details.pendingSelection ?? details.selection ?? { note: '', includeName: false, photoIds: [] };
    const photos = [...container.querySelectorAll('[data-order-photo]')];
    section.innerHTML = `
      <p>${details.publishedAt ? `Última publicação confirmada em ${dateTime.format(new Date(details.publishedAt))}.` : 'Nenhuma publicação confirmada.'}</p>
      ${details.pending ? `<p data-portal-pending>${details.pending.failure
        ? `Sincronização interrompida. ${escapeHtml(details.pending.failure)}`
        : details.pending.revocation
          ? 'Revogação pendente. O link pode continuar acessível até a confirmação.'
          : 'Publicação salva neste computador. O envio será tentado automaticamente.'}</p>` : ''}
      <button class="publication-revoke" type="button" data-reload-portal>Atualizar situação</button>
      ${details.url ? `<label class="publication-url">Link do cliente
        <input type="url" readonly value="${escapeHtml(details.url)}" data-publication-url>
      </label><div class="publication-actions">
        <button class="primary-button" type="button" data-copy-portal>Copiar link</button>
        <button class="primary-button" type="button" data-portal-qr>Mostrar QR Code</button>
      </div><img class="publication-qr" width="192" height="192" alt="QR Code do link público da OS" hidden>` : ''}
      ${details.configured ? `<form data-publication-form>
        <p>O portal mostra aparelho, código da OS, status, previsão e linha do tempo. Escolha o que mais deseja publicar.</p>
        <label>Nota pública<textarea name="note" maxlength="2000" rows="3">${escapeHtml(selection.note)}</textarea></label>
        <label class="consent-choice"><input type="checkbox" name="includeName"${selection.includeName ? ' checked' : ''}> Mostrar primeiro nome do cliente</label>
        ${photos.length ? `<fieldset><legend>Fotos públicas</legend><div class="publication-photos">
          ${photos.map(photo => `<label><img src="${escapeHtml(photo.src)}" alt="">
            <span><input type="checkbox" name="photos" value="${escapeHtml(photo.dataset.orderPhoto)}"
              ${selection.photoIds.includes(Number(photo.dataset.orderPhoto)) ? 'checked' : ''}> ${escapeHtml(photo.alt)}</span>
          </label>`).join('')}
        </div></fieldset>` : ''}
        <div class="publication-actions">
          ${details.pending?.revocation ? '' : `<button class="primary-button" type="submit">${details.publishedAt ? 'Atualizar publicação' : 'Publicar no portal'}</button>`}
          ${details.canRevoke ? '<button class="publication-revoke" type="button" data-revoke-portal>Revogar link atual</button>' : ''}
        </div>
      </form>` : `<p>${details.differentHub
        ? 'Configure o hub original da OS para atualizar ou revogar o link.'
        : 'Configure o endereço e a credencial do portal para publicar.'}</p>`}
      ${details.configured && details.url ? questionPanel({ canAsk: !details.pending?.revocation, custom: true }) : ''}
      <p class="form-message" role="status" data-publication-feedback>${escapeHtml(feedback)}</p>`;

    const status = section.querySelector('[data-publication-feedback]');
    section.querySelector('[data-reload-portal]').addEventListener('click', async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const updated = await deskCall('portalDetails', id);
        if (current()) paint(updated);
      } catch (error) {
        if (current()) status.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
    bindOrderQuestions(section, id, current);
    section.querySelector('[data-copy-portal]')?.addEventListener('click', async () => {
      const input = section.querySelector('[data-publication-url]');
      try {
        await navigator.clipboard.writeText(input.value);
        status.textContent = 'Link copiado.';
      } catch {
        input.select();
        status.textContent = 'Link selecionado. Use Ctrl+C para copiar.';
      }
    });

    const qrButton = section.querySelector('[data-portal-qr]');
    qrButton?.addEventListener('click', async () => {
      qrButton.disabled = true;
      const image = section.querySelector('.publication-qr');
      try {
        const source = await deskCall('portalQr', id);
        if (!qrButton.isConnected) return;
        if (!source) throw new Error('Esta OS não tem um link público ativo.');
        image.src = source;
        image.hidden = false;
        qrButton.hidden = true;
      } catch (error) {
        if (qrButton.isConnected) status.textContent = error.message;
      } finally {
        qrButton.disabled = false;
      }
    });

    const form = section.querySelector('[data-publication-form]');
    if (!form) return;

    async function submit(input) {
      const buttons = form.querySelectorAll('button');
      for (const button of buttons) button.disabled = true;
      status.textContent = 'Salvando operação na fila…';
      try {
        const updated = await deskCall('changePortal', id, input);
        if (current()) paint(updated);
      } catch (error) {
        if (current()) status.textContent = error.message;
      } finally {
        for (const button of buttons) button.disabled = false;
      }
    }

    function confirmRevocation() {
      if (window.confirm('Revogar o link atual? O cliente precisará de um novo link para voltar a acompanhar a OS.')) {
        void submit(null);
      }
    }

    form.querySelector('[data-revoke-portal]')?.addEventListener('click', confirmRevocation);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const data = new FormData(form);
      void submit({
        note: data.get('note'), includeName: data.has('includeName'), photoIds: data.getAll('photos').map(Number),
      });
    });
  }

  const details = section.closest('details');
  details.addEventListener('toggle', async () => {
    if (!details.open) return;
    try {
      const data = await deskCall('portalDetails', id);
      if (current() && details.open) paint(data);
    } catch (error) {
      if (current()) section.textContent = error.message;
    }
  });
}

function bindWhatsAppHistory(container, id, current) {
  const button = container.querySelector('[data-whatsapp-refresh]');
  if (!button) return;
  const feedback = container.querySelector('[data-whatsapp-feedback]');

  button.addEventListener('click', async () => {
    button.disabled = true;
    feedback.textContent = '';
    try {
      const history = await deskCall('whatsappHistory', id);
      if (!current()) return;
      const states = container.querySelectorAll('[data-whatsapp-state]');
      if (states.length !== history.length) {
        render();
        return;
      }
      const attempts = container.querySelectorAll('[data-whatsapp-attempts]');
      states.forEach((cell, index) => {
        cell.textContent = whatsappStates[history[index].state];
        if (attempts[index]) attempts[index].textContent = pickupAttempts(history[index]);
      });
      feedback.textContent = 'Histórico atualizado.';
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}

function bindDeskActions(container, data, id, current) {
  const selects = [...container.querySelectorAll('[data-order-technician]:not([disabled])')];
  const handoff = container.querySelector('[data-handoff]');
  if (selects.length || handoff) {
    void deskCall('staffTechnicians').then(rows => {
      if (!current()) return;
      for (const select of selects) {
        const saved = select.dataset.orderTechnician;
        select.innerHTML = option('', 'Sem técnico')
          + rows.map(({ username }) => option(username, username, saved.toLowerCase() === username)).join('')
          + (saved && !rows.some(row => row.username === saved.toLowerCase()) ? option(saved, saved, true) : '');
      }
      if (handoff) {
        const others = rows.filter(({ username }) => username !== staffSession.user.username);
        if (!others.length) return;
        handoff.innerHTML = form('Repassar serviço', 'staffHandoff', `
          <label>Novo técnico<select name="destination" required>${option('', 'Selecione')}
            ${others.map(({ username }) => option(username, username)).join('')}</select></label>
        `, 'Repassar OS');
        bindInventoryForms(handoff, async (_, values) => {
          await deskCall('staffHandoff', id, values.destination);
          if (current()) { deskFeedback = 'OS repassada.'; location.hash = '#bancada'; }
        });
      }
    }).catch(error => {
      if (current() && handoff) handoff.textContent = error.message;
    });
  }
  const notes = container.querySelector('[data-staff-notes]');
  if (notes) {
    notes.innerHTML = form('Observações internas da OS', 'staffNotes',
      '<label class="full-width">Observação<textarea name="text" maxlength="2000" required></textarea></label>', 'Adicionar observação')
      + '<div data-staff-note-history></div>';
    const history = notes.querySelector('[data-staff-note-history]');
    const paint = rows => {
      if (current()) history.innerHTML = table('Histórico de observações', rows, [
        ['Data', row => dateTime.format(new Date(row.created_at))],
        ['Funcionário', row => escapeHtml(row.author)], ['Observação', row => escapeHtml(row.note)],
      ], 'Nenhuma observação registrada.');
    };
    bindInventoryForms(notes, async (_, values) => {
      paint(await deskCall('staffNotes', id, values.text));
      notes.querySelector('form').reset();
    });
    void deskCall('staffNotes', id).then(paint).catch(error => { if (current()) history.textContent = error.message; });
  }
  if (id) bindOrderStock(container, data, id, current);
  bindOrderCardPayments(container, data, id, current);
  bindOrderWarranty(container, id, current);
  bindRepairKnowledge(container, id, current);
  const revealPattern = container.querySelector('[data-reveal-pattern]');
  if (revealPattern) {
    const result = container.querySelector('[data-pattern-result]');
    let hideAfter;
    revealPattern.addEventListener('click', async () => {
      clearTimeout(hideAfter);
      result.textContent = '';
      revealPattern.disabled = true;
      try {
        const sequence = await deskCall('revealDevicePattern', id);
        if (!current()) return;
        if (typeof sequence === 'string' && /^[1-9]{4,9}$/.test(sequence)) {
          result.innerHTML = patternGrid(sequence);
          hideAfter = setTimeout(() => result.replaceChildren(), 30_000);
        } else {
          result.textContent = 'Sem padrão disponível para esta OS.';
        }
      } catch (error) {
        if (current()) result.textContent = error.message;
      } finally {
        revealPattern.disabled = false;
      }
    });
  }
  bindBudget(container, id, current, data.budget);
  bindWhatsAppHistory(container, id, current);
  if (staffRole() === 'tecnico') bindOrderQuestions(container, id, current);
  bindOrderPublication(container, id, current);
  for (const editor of container.querySelectorAll('form[data-action]')) {
    if (['staffHandoff', 'staffNotes'].includes(editor.dataset.action)) continue;
    if (editor.dataset.action === 'addOrder') {
      bindOrderIntake(editor, data.devices);
      bindPatternIntake(editor, current);
    }
    const exit = editor.querySelector('.exit-fields');
    if (exit) {
      const status = editor.elements.namedItem('status');
      const updateExit = () => {
        const completingReady = status.value === 'Pronta' && (data.status !== 'Pronta' || !data.exitCheck);
        const completingLegacyDelivery = status.value === 'Entregue' && data.status === 'Pronta' && !data.exitCheck;
        const visible = completingReady || completingLegacyDelivery;
        exit.hidden = !visible;
        exit.disabled = !visible;
      };
      status.addEventListener('change', updateExit);
      updateExit();
    }
    editor.addEventListener('submit', event => submitDesk(event, editor, data, id, current));
  }
  const labelButtons = [...container.querySelectorAll('[data-order-label]')];
  for (const button of labelButtons) {
    button.addEventListener('click', async () => {
      const message = container.querySelector('#receipt-message');
      labelButtons.forEach(control => { control.disabled = true; });
      message.textContent = '';
      try {
        const action = button.dataset.orderLabel;
        const completed = await deskCall('outputOrderLabel', id, action);
        if (current() && completed) message.textContent = action === 'pdf' ? 'Etiqueta salva.' : 'Etiqueta enviada à impressora.';
      } catch (error) {
        if (current()) message.textContent = error.message;
      } finally {
        labelButtons.forEach(control => { control.disabled = false; });
      }
    });
  }
  const pickupButtons = [...container.querySelectorAll('[data-pickup-receipt]')];
  for (const button of pickupButtons) {
    button.addEventListener('click', async () => {
      const message = container.querySelector('[data-pickup-message]');
      const action = button.dataset.pickupReceipt;
      pickupButtons.forEach(control => { control.disabled = true; });
      message.textContent = '';
      try {
        if (await deskCall('outputPickupReceipt', id, action) && current()) {
          message.textContent = action === 'print' ? 'Termo enviado à impressora.' : 'Termo salvo.';
        }
      } catch (error) {
        if (current()) message.textContent = error.message;
      } finally {
        pickupButtons.forEach(control => { control.disabled = false; });
      }
    });
  }
  const receiptButtons = [...container.querySelectorAll('[data-receipt]')];
  for (const button of receiptButtons) {
    button.addEventListener('click', async () => {
      const message = container.querySelector('#receipt-message');
      const action = button.dataset.receipt;
      receiptButtons.forEach(control => { control.disabled = true; });
      message.textContent = '';
      try {
        if (await deskCall('saveReceipt', id, action, container.querySelector('[data-receipt-format]').value) && current()) {
          message.textContent = action === 'print' ? 'Guia enviada à impressora.' : 'Guia salva.';
        }
      } catch (error) {
        if (current()) message.textContent = error.message;
      } finally {
        receiptButtons.forEach(control => { control.disabled = false; });
      }
    });
  }
}

function bindOrderIntake(editor, devices) {
  const { intakeCustomer, intakeMode, deviceId } = editor.elements;
  function show(selector, visible) {
    const fieldset = editor.querySelector(selector);
    fieldset.hidden = !visible;
    fieldset.disabled = !visible;
  }
  function updateDevice() {
    show('[data-intake-device]', deviceId.value === 'new');
  }
  function updateCustomer() {
    const matches = devices.filter(device => device.customer_id === Number(intakeCustomer.value));
    deviceId.innerHTML = option('new', '+ Digitar novo equipamento') + matches.map(device =>
      option(device.id, [device.model, device.serial || device.imei].filter(Boolean).join(' · '))).join('');
    editor.querySelector('[data-saved-device]').hidden = !matches.length;
    show('[data-intake-customer]', intakeCustomer.value === 'new');
    updateDevice();
  }
  function updateMode() {
    show('[data-intake-authorization]', intakeMode.value === 'service');
    editor.querySelector('[data-intake-help]').textContent = {
      service: 'A OS entra na bancada com a autorização registrada.',
      quote: 'A OS começa em diagnóstico. O orçamento será enviado ao cliente para aprovação.',
    }[intakeMode.value] ?? '';
  }
  intakeCustomer.addEventListener('change', updateCustomer);
  deviceId.addEventListener('change', updateDevice);
  intakeMode.addEventListener('change', updateMode);
  updateCustomer();
  updateMode();
}

function bindPatternIntake(editor, current) {
  const details = editor.querySelector('[data-pattern-intake]');
  const consent = editor.elements.patternAuthorized;
  const drawing = details.querySelector('[data-pattern-drawing]');
  const grid = drawing.querySelector('.device-pattern-grid');
  const points = [...grid.querySelectorAll('[data-pattern-point]')];
  const feedback = drawing.querySelector('[data-pattern-feedback]');
  let sequence = '';
  let pointer = null;

  function paint() {
    for (const point of points) {
      const step = sequence.indexOf(point.dataset.patternPoint) + 1;
      point.setAttribute('aria-pressed', String(Boolean(step)));
      point.textContent = step || '•';
    }
    feedback.textContent = sequence.length ? `${sequence.length} pontos selecionados` : '';
    drawing.dataset.pattern = sequence;
  }

  function select(point) {
    if (!point || sequence.includes(point)) return;
    if (sequence) {
      const from = Number(sequence.at(-1)) - 1;
      const to = Number(point) - 1;
      const column = (from % 3 + to % 3) / 2;
      const row = (Math.floor(from / 3) + Math.floor(to / 3)) / 2;
      if (Number.isInteger(column) && Number.isInteger(row)) {
        const middle = String(row * 3 + column + 1);
        if (!sequence.includes(middle)) sequence += middle;
      }
    }
    sequence += point;
    paint();
  }

  consent.addEventListener('change', () => {
    drawing.disabled = !consent.checked;
    sequence = '';
    paint();
  });
  drawing.querySelector('[data-pattern-clear]').addEventListener('click', () => {
    sequence = '';
    paint();
  });
  grid.addEventListener('click', event => {
    if (event.detail === 0 && !drawing.disabled) select(event.target.closest('[data-pattern-point]')?.dataset.patternPoint);
  });
  grid.addEventListener('pointerdown', event => {
    if (drawing.disabled || pointer !== null || event.button !== 0) return;
    const point = event.target.closest('[data-pattern-point]')?.dataset.patternPoint;
    if (!point) return;
    sequence = '';
    pointer = event.pointerId;
    grid.setPointerCapture(pointer);
    select(point);
  });
  grid.addEventListener('pointermove', event => {
    if (event.pointerId !== pointer || drawing.disabled) return;
    const point = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-pattern-point]');
    if (grid.contains(point)) select(point.dataset.patternPoint);
  });
  grid.addEventListener('lostpointercapture', () => { pointer = null; });
  grid.addEventListener('pointercancel', () => {
    sequence = '';
    paint();
  });
  void deskCall('patternAvailability').then(available => {
    if (current()) details.hidden = !available;
  }).catch(() => {});
}

async function submitDesk(event, editor, data, id, current) {
  event.preventDefault();
  const button = editor.querySelector('button');
  const message = editor.querySelector('.form-message');
  if (button.disabled) return;
  button.disabled = true;
  message.textContent = '';
  const formData = new FormData(editor);
  const values = Object.fromEntries(formData);
  const action = editor.dataset.action;

  try {
    let result;
    if (action === 'findLabelOrder') {
      const match = await deskCall(action, values.labelCode);
      if (current()) location.hash = `#ordens/${match}`;
      return;
    }
    if (action === 'addOrder') {
      const files = formData.getAll('photos').filter(file => file.name);
      if (files.length > data.maxPhotos || files.some(file => file.size > data.maxPhotoSize)) {
        throw new Error('Confira o número e o tamanho das fotos.');
      }
      const photos = await Promise.all(files.map(async file => ({ type: file.type, bytes: await file.arrayBuffer() })));
      const { intakeCustomer, customerName, customerPhone, deviceId, category, model, imei, serial } = values;
      const devicePattern = values.patternAuthorized ? editor.querySelector('[data-pattern-drawing]').dataset.pattern ?? '' : undefined;
      if (devicePattern !== undefined && devicePattern.length < 4) {
        throw new Error('Desenhe pelo menos quatro pontos ou desmarque a autorização do padrão.');
      }
      result = await deskCall(action, {
        devicePattern, patternAuthorized: values.patternAuthorized !== undefined,
        ...(intakeCustomer === 'new'
          ? { newCustomer: { name: customerName, phone: customerPhone, whatsappConsent: formData.has('whatsappConsent') } }
          : { customerId: Number(intakeCustomer) }),
        ...(deviceId === 'new' ? { newDevice: { category, model, imei, serial } } : { deviceId: Number(deviceId) }),
        intakeMode: values.intakeMode, customerAuthorized: formData.has('customerAuthorized'),
        reportedIssue: values.reportedIssue, intakeNotes: values.intakeNotes,
        technician: values.technician, dueDate: values.dueDate,
        checklist: formData.getAll('checklist'), photos,
      });
    } else if (action === 'setStatus') {
      const answers = Object.fromEntries(data.exitItems.map(([key]) => [key, formData.get(`exit-${key}`)]));
      await deskCall(action, id, values.status, answers);
    } else if (action === 'updateSchedule') {
      await deskCall(action, id, values);
    } else if (action === 'addCustomer') {
      await deskCall(action, { ...values, whatsappConsent: formData.has('whatsappConsent') });
    } else if (action === 'setWhatsAppConsent') {
      await deskCall(action, Number(values.customerId), values.enabled === 'yes');
    } else if (action === 'addDevice') {
      await deskCall(action, { ...values, customerId: Number(values.customerId) });
    } else {
      await deskCall(action, values);
    }

    if (!current()) return;
    if (action === 'findLabelOrder') {
      const match = await deskCall(action, values.labelCode);
      if (current()) location.hash = `#ordens/${match}`;
      return;
    }
    if (action === 'addOrder') {
      deskFeedback = 'Ordem de serviço aberta. A guia de entrada está disponível para impressão.';
      location.hash = `ordens/${result}`;
    } else {
      deskFeedback = { addCustomer: 'Cliente cadastrado.', addDevice: 'Equipamento cadastrado.', setStatus: values.status === 'Entregue' ? 'Retirada registrada. A OS foi marcada como entregue.' : 'Status atualizado.', updateSchedule: 'Técnico e prazo atualizados.', setWhatsAppConsent: 'Preferência de WhatsApp salva.' }[action];
      render();
    }
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}
