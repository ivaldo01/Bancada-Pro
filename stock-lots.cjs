function migrateStockLots(database) {
  const exists = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'stock_lots'").get();
  database.exec(`
    CREATE TABLE IF NOT EXISTS stock_lots (
      id INTEGER PRIMARY KEY,
      part_id INTEGER NOT NULL REFERENCES stock_parts(id),
      entry_id INTEGER UNIQUE REFERENCES stock_movements(id),
      code TEXT NOT NULL,
      available INTEGER NOT NULL CHECK (available BETWEEN 0 AND 2147483647),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS stock_lots_available ON stock_lots(part_id, id) WHERE available > 0;
    CREATE TABLE IF NOT EXISTS stock_lot_usage (
      id INTEGER PRIMARY KEY,
      movement_id INTEGER NOT NULL REFERENCES stock_movements(id),
      lot_id INTEGER NOT NULL REFERENCES stock_lots(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      UNIQUE (movement_id, lot_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS stock_rmas (
      id INTEGER PRIMARY KEY,
      usage_id INTEGER NOT NULL REFERENCES stock_lot_usage(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Aberto' CHECK (status IN ('Aberto', 'Em análise', 'Resolvido', 'Cancelado')),
      protocol TEXT NOT NULL DEFAULT '',
      resolution TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS stock_rmas_usage ON stock_rmas(usage_id);
    CREATE TABLE IF NOT EXISTS stock_rma_history (
      id INTEGER PRIMARY KEY,
      rma_id INTEGER NOT NULL REFERENCES stock_rmas(id),
      status TEXT NOT NULL,
      protocol TEXT NOT NULL,
      resolution TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS stock_rma_history_case ON stock_rma_history(rma_id, id);
  `);
  if (!exists) database.exec("INSERT INTO stock_lots (part_id, code, available) SELECT id, '', balance FROM stock_parts WHERE balance > 0");
}

function createStockLots(database, { field, identifier, quantity, transaction }) {
  const source = `
    SELECT lot.id, lot.part_id, lot.code, lot.available, lot.entry_id, lot.created_at,
           supplier.name AS supplier, purchase.id AS purchase_id, purchase.created_at AS purchase_date
    FROM stock_lots AS lot
    LEFT JOIN stock_movements AS entry ON entry.id = lot.entry_id
    LEFT JOIN purchase_order_items AS item ON item.id = entry.purchase_item_id
    LEFT JOIN purchase_orders AS purchase ON purchase.id = item.purchase_id
    LEFT JOIN stock_suppliers AS supplier ON supplier.id = purchase.supplier_id
  `;
  const availability = database.prepare(`${source} WHERE lot.available > 0 ORDER BY lot.id`);
  const adjust = database.prepare('UPDATE stock_lots SET available = available + ? WHERE id = ?');
  const append = database.prepare('INSERT INTO stock_lots (part_id, entry_id, code, available) VALUES (?, ?, ?, ?)');
  const use = database.prepare('INSERT INTO stock_lot_usage (movement_id, lot_id, quantity) VALUES (?, ?, ?)');
  const orderUsage = database.prepare(`
    SELECT usage.id, usage.movement_id, usage.quantity, part.sku, part.name,
           lot.id AS lot_id, lot.code, lot.entry_id, lot.created_at AS received_at,
           lot.supplier, lot.purchase_id, lot.purchase_date, reversal.id AS reversed_by
    FROM stock_lot_usage AS usage
    JOIN stock_movements AS movement ON movement.id = usage.movement_id
    JOIN stock_parts AS part ON part.id = movement.part_id
    JOIN (${source}) AS lot ON lot.id = usage.lot_id
    LEFT JOIN stock_movements AS reversal ON reversal.reversal_of = movement.id
    WHERE movement.order_id = ? AND movement.kind = 'consumption'
    ORDER BY movement.id DESC, usage.id
  `);
  const rmaHistory = database.prepare('SELECT status, protocol, resolution, created_at FROM stock_rma_history WHERE rma_id = ? ORDER BY id DESC');
  const appendHistory = database.prepare('INSERT INTO stock_rma_history (rma_id, status, protocol, resolution) VALUES (?, ?, ?, ?)');

  function applyMovement(id, { partId, kind, delta, reversalOf, lotId, lotCode }) {
    if (kind === 'entry') {
      append.run(partId, id, lotCode ?? '', delta);
      return;
    }
    if (kind === 'reversal') {
      const allocations = database.prepare('SELECT lot_id, quantity FROM stock_lot_usage WHERE movement_id = ?').all(reversalOf);
      if (!allocations.length) append.run(partId, id, '', delta);
      for (const row of allocations) adjust.run(row.quantity, row.lot_id);
      return;
    }

    const candidates = lotId == null
      ? database.prepare('SELECT id, available FROM stock_lots WHERE part_id = ? AND available > 0 ORDER BY id').all(partId)
      : database.prepare('SELECT id, available FROM stock_lots WHERE part_id = ? AND id = ?').all(partId, lotId);
    let remaining = -delta;
    for (const lot of candidates) {
      const units = Math.min(remaining, lot.available);
      if (!units) break;
      adjust.run(-units, lot.id);
      use.run(id, lot.id, units);
      remaining -= units;
    }
    if (remaining) throw new Error(lotId == null ? 'O saldo dos lotes precisa ser conferido.' : 'Saldo insuficiente no lote selecionado.');
  }

  return {
    applyMovement,
    availableLots: () => availability.all(),
    orderUsage: id => orderUsage.all(id),

    assertReversible(movementId) {
      if (database.prepare(`
        SELECT 1 FROM stock_lot_usage AS usage JOIN stock_rmas AS rma ON rma.usage_id = usage.id
        WHERE usage.movement_id = ? AND rma.status <> 'Cancelado' LIMIT 1
      `).get(movementId)) throw new Error('Esta baixa tem uma troca com o fornecedor registrada. Confira o RMA antes de devolver peças ao estoque.');
    },

    orderRMAs(id) {
      const rows = database.prepare(`
        SELECT rma.*, part.name, part.sku, lot.code, lot.supplier
        FROM stock_rmas AS rma
        JOIN stock_lot_usage AS usage ON usage.id = rma.usage_id
        JOIN stock_movements AS movement ON movement.id = usage.movement_id
        JOIN stock_parts AS part ON part.id = movement.part_id
        JOIN (${source}) AS lot ON lot.id = usage.lot_id
        WHERE movement.order_id = ? ORDER BY rma.id DESC
      `).all(id);
      return rows.map(row => ({ ...row, history: rmaHistory.all(row.id) }));
    },

    openRMA(orderId, input) {
      const id = identifier(orderId);
      const usageId = identifier(input.usageId);
      const units = quantity(input.quantity, 1, 'a quantidade da troca');
      const reason = field(input.reason, 'o motivo da troca', 500, true);
      const protocol = field(input.protocol, 'o protocolo', 120);
      return transaction(database, () => {
        const allocation = orderUsage.all(id).find(row => row.id === usageId);
        if (!allocation?.supplier || allocation.reversed_by) {
          throw new Error('Selecione uma baixa ativa de um lote vinculado a fornecedor.');
        }
        const previous = database.prepare("SELECT coalesce(sum(quantity), 0) AS units FROM stock_rmas WHERE usage_id = ? AND status <> 'Cancelado'").get(usageId).units;
        if (units > allocation.quantity - previous) throw new Error('Esta quantidade excede as unidades disponíveis para troca.');
        const { lastInsertRowid: rmaId } = database.prepare(
          'INSERT INTO stock_rmas (usage_id, quantity, reason, protocol) VALUES (?, ?, ?, ?)',
        ).run(usageId, units, reason, protocol);
        appendHistory.run(rmaId, 'Aberto', protocol, '');
        return rmaId;
      });
    },

    updateRMA(orderId, rmaId, input) {
      identifier(orderId);
      identifier(rmaId);
      const { status } = input;
      if (!['Aberto', 'Em análise', 'Resolvido', 'Cancelado'].includes(status)) throw new Error('Selecione uma situação válida.');
      const protocol = field(input.protocol, 'o protocolo', 120);
      const resolution = field(input.resolution, 'a resolução', 500, ['Resolvido', 'Cancelado'].includes(status));
      return transaction(database, () => {
        const existing = database.prepare(`
          SELECT rma.status, rma.protocol, rma.resolution FROM stock_rmas AS rma
          JOIN stock_lot_usage AS usage ON usage.id = rma.usage_id
          JOIN stock_movements AS movement ON movement.id = usage.movement_id
          WHERE rma.id = ? AND movement.order_id = ?
        `).get(rmaId, orderId);
        if (!existing) throw new Error('RMA não encontrado nesta OS.');
        if (existing.status === status && existing.protocol === protocol && existing.resolution === resolution) return;
        if (['Resolvido', 'Cancelado'].includes(existing.status)) throw new Error('Este RMA já foi encerrado.');
        database.prepare('UPDATE stock_rmas SET status = ?, protocol = ?, resolution = ? WHERE id = ?').run(status, protocol, resolution, rmaId);
        appendHistory.run(rmaId, status, protocol, resolution);
      });
    },
  };
}

module.exports = { createStockLots, migrateStockLots };
