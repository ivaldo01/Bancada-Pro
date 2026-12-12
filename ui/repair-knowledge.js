const repairPartsLabel = parts => parts.length
  ? parts.map(({ units, sku, name }) => `${units} × ${name} (${sku})`).join(' · ')
  : 'Sem baixa de peças';

function repairKnowledgeSection() {
  return `<details class="card desk-card portal-publication"><summary>Base de conhecimento da bancada</summary>
    <div data-repair-knowledge></div></details>`;
}

function bindRepairKnowledge(container, id, current) {
  const target = container.querySelector('[data-repair-knowledge]');
  if (!target) return;

  function showSuggestions(target, data) {
    target.innerHTML = table('Reparos semelhantes', data.suggestions, [
      ['Diagnóstico', row => escapeHtml(row.diagnosis)],
      ['Solução aplicada', row => escapeHtml(row.solution)],
      ['Peças usadas', row => escapeHtml(repairPartsLabel(row.parts))],
      ['Ocorrências', row => row.occurrences],
      ['Tempo médio', row => `${Math.round(row.average_minutes)} min`],
      ['Valor médio recebido', row => row.priced
        ? `${financeMoney(Math.round(row.average_price))} · ${row.priced} com pagamento`
        : 'Sem pagamento registrado'],
    ], 'Nenhum reparo cadastrado para este modelo e sintoma.');
  }

  const details = target.closest('details');

  async function load(feedback = '', revealMatches = false) {
    const data = await deskCall('repairKnowledge', id);
    if (!current()) return;
    if (revealMatches) {
      if (!data.suggestions.length || ['Pronta', 'Entregue', 'Cancelada'].includes(data.status) || details.open) return;
      details.open = true;
      return;
    }
    const record = data.record;
    target.innerHTML = `<p>Modelo <strong>${escapeHtml(data.model)}</strong></p>
      <p class="desk-feedback" role="status">${escapeHtml(feedback)}</p>
      ${form('Consultar por sintoma', 'findRepairKnowledge', `
        <label class="full-width">Sintoma pesquisado<input name="search" maxlength="2000" value="${escapeHtml(data.symptom)}" required></label>
        <p class="full-width">Use a descrição técnica cadastrada pela equipe. A busca ignora acentos, maiúsculas e pontuação.</p>
      `, 'Consultar')}
      <div data-repair-suggestions aria-live="polite"></div>
      ${['Pronta', 'Entregue'].includes(data.status) ? form('Registrar solução desta OS', 'saveRepairKnowledge', `
        <label class="full-width">Sintoma recorrente<input name="symptom" maxlength="2000" value="${escapeHtml(data.symptom)}" required></label>
        <label class="full-width">Diagnóstico<textarea name="diagnosis" maxlength="500" required>${escapeHtml(record?.diagnosis)}</textarea></label>
        <label class="full-width">Solução aplicada<textarea name="solution" maxlength="1000" required>${escapeHtml(record?.solution)}</textarea></label>
        <label>Tempo efetivo em bancada (min)<input name="minutes" type="number" min="1" max="100000" step="1"
          value="${record?.minutes ?? ''}" required></label>
        <p class="full-width">Peças baixadas nesta OS: ${escapeHtml(repairPartsLabel(data.parts))}. Registre apenas informações técnicas.</p>
      `, 'Salvar na base') : '<p>Conclua a OS para registrar o diagnóstico e a solução aplicada.</p>'}`;
    const results = target.querySelector('[data-repair-suggestions]');
    showSuggestions(results, data);
    bindInventoryForms(target, async (action, values) => {
      if (action === 'findRepairKnowledge') {
        const matches = await deskCall('repairKnowledge', id, values.search);
        if (current()) showSuggestions(results, matches);
        return;
      }
      await deskCall(action, id, { ...values, minutes: Number(values.minutes) });
      if (current()) await load('Solução registrada na base da bancada.');
    });
  }

  details.addEventListener('toggle', async () => {
    if (!details.open) return;
    try {
      await load();
    } catch (error) {
      if (current()) target.textContent = error.message;
    }
  });
  void load('', true).catch(() => { /* The section reports errors when opened. */ });
}
