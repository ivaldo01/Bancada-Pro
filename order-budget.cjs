const { randomBytes } = require('node:crypto');
const { budgetItems, projectBudget } = require('./portal/budget.cjs');

function orderBudget(database) {
  const select = database.prepare(`
    SELECT revision, items, approved_at, accepted_addons
    FROM order_budgets WHERE order_id = ?
    ORDER BY approved_at IS NOT NULL DESC, id DESC LIMIT 1
  `);

  function get(id) {
    const row = select.get(id);
    return row ? projectBudget({ revision: row.revision, items: JSON.parse(row.items), approvedAt: row.approved_at, accepted: row.accepted_addons ? JSON.parse(row.accepted_addons) : [] }) : null;
  }

  function save(id, data) {
    const items = budgetItems(data);
    if (!items) throw new Error('Confira os itens, as quantidades e os valores do orçamento.');
    database.exec('BEGIN IMMEDIATE');
    try {
      const previous = get(id);
      if (previous?.approvedAt) throw new Error('O orçamento aprovado está registrado nesta OS.');
      if (JSON.stringify(previous?.items) !== JSON.stringify(items)) {
        database.prepare('INSERT INTO order_budgets (order_id, revision, items) VALUES (?, ?, ?)')
          .run(id, randomBytes(16).toString('hex'), JSON.stringify(items));
      }
      database.exec('COMMIT');
      return get(id);
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  function recordApproval(id, summary) {
    const budget = projectBudget(summary);
    if (!budget?.approvedAt) return;
    const saved = database.prepare('SELECT items FROM order_budgets WHERE order_id = ? AND revision = ?').get(id, budget.revision);
    if (!saved || saved.items !== JSON.stringify(budget.items)) {
      throw new Error('A versão aprovada não corresponde ao orçamento registrado nesta estação.');
    }
    const result = database.prepare('UPDATE order_budgets SET approved_at = ?, accepted_addons = ? WHERE order_id = ? AND revision = ? AND approved_at IS NULL')
      .run(budget.approvedAt, budget.accepted ? JSON.stringify(budget.accepted) : null, id, budget.revision);
    return result.changes ? budget : null;
  }

  return { get, save, recordApproval };
}

module.exports = { orderBudget };
