const maxBudgetItems = 30;
const maxUnitCents = 99_999_999;
const budgetKinds = new Set(['Peça', 'Mão de obra']);

function validRevision(value) {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
}

function budgetItems(input) {
  if (!Array.isArray(input) || !input.length || input.length > maxBudgetItems) return null;
  const items = [];
  for (const row of input) {
    const description = typeof row?.description === 'string' ? row.description.trim() : '';
    const { kind, quantity, unitCents } = row ?? {};
    if (!description || description.length > 160 || !budgetKinds.has(kind)
        || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999
        || !Number.isSafeInteger(unitCents) || unitCents < 0 || unitCents > maxUnitCents) return null;
    items.push({ description, kind, quantity, unitCents });
  }
  if (!items.some(item => item.unitCents > 0)) return null;
  return items;
}

function projectBudget(input) {
  if (!validRevision(input?.revision)) return null;
  const items = budgetItems(input.items);
  if (!items) return null;
  const approvedAt = typeof input.approvedAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input.approvedAt)
    && Number.isFinite(Date.parse(input.approvedAt)) ? input.approvedAt : null;
  return { revision: input.revision, items, totalCents: items.reduce((total, row) => total + row.quantity * row.unitCents, 0), approvedAt };
}

module.exports = { budgetItems, maxBudgetItems, projectBudget, validRevision };
