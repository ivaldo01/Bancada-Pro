const maxQuantity = 2_147_483_647;

function migrateInventory(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS stock_parts (
      id INTEGER PRIMARY KEY,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      minimum INTEGER NOT NULL CHECK (minimum BETWEEN 0 AND 2147483647),
      balance INTEGER NOT NULL DEFAULT 0 CHECK (balance BETWEEN 0 AND 2147483647)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY,
      part_id INTEGER NOT NULL REFERENCES stock_parts(id),
      order_id INTEGER REFERENCES service_orders(id),
      kind TEXT NOT NULL CHECK (kind IN ('entry', 'exit', 'consumption', 'reversal')),
      delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
      note TEXT NOT NULL,
      reversal_of INTEGER UNIQUE REFERENCES stock_movements(id),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      CHECK ((kind = 'entry' AND delta > 0 AND order_id IS NULL AND reversal_of IS NULL)
          OR (kind = 'exit' AND delta < 0 AND order_id IS NULL AND reversal_of IS NULL)
          OR (kind = 'consumption' AND delta < 0 AND order_id IS NOT NULL AND reversal_of IS NULL)
          OR (kind = 'reversal' AND delta > 0 AND order_id IS NOT NULL AND reversal_of IS NOT NULL))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS stock_movements_order ON stock_movements(order_id, id);
  `);
}

function quantity(value, min, label) {
  if (!Number.isSafeInteger(value) || value < min || value > maxQuantity) {
    throw new Error(`Informe ${label} com um número inteiro válido.`);
  }
  return value;
}

function createInventory(database, { field, identifier, transaction }) {
  const parts = database.prepare('SELECT id, sku, name, minimum, balance FROM stock_parts ORDER BY name COLLATE NOCASE, id');
  const orderStatus = database.prepare('SELECT status FROM service_orders WHERE id = ?');
  const adjust = database.prepare(`
    UPDATE stock_parts SET balance = balance + ?
    WHERE id = ? AND balance + ? BETWEEN 0 AND ?
    RETURNING balance
  `);
  const append = database.prepare(`
    INSERT INTO stock_movements (part_id, order_id, kind, delta, balance_after, note, reversal_of)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const movementView = `
    SELECT movements.id, movements.order_id, movements.kind, movements.delta, movements.balance_after,
           movements.note, movements.created_at, parts.sku, parts.name,
           reversal.id AS reversed_by
    FROM stock_movements AS movements
    JOIN stock_parts AS parts ON parts.id = movements.part_id
    LEFT JOIN stock_movements AS reversal ON reversal.reversal_of = movements.id
  `;

  function movement({ partId, orderId = null, kind, delta, note, reversalOf = null }) {
    const part = adjust.get(delta, partId, delta, maxQuantity);
    if (!part) {
      if (!database.prepare('SELECT 1 FROM stock_parts WHERE id = ?').get(partId)) {
        throw new Error('A peça selecionada não existe.');
      }
      throw new Error(delta < 0 ? 'Saldo insuficiente para a baixa.' : 'A entrada excede o limite de saldo da peça.');
    }
    return append.run(partId, orderId, kind, delta, part.balance, note, reversalOf).lastInsertRowid;
  }

  return {
    inventory() {
      return {
        parts: parts.all(),
        movements: database.prepare(`${movementView} ORDER BY movements.id DESC LIMIT 50`).all(),
      };
    },

    savePart(input) {
      const sku = field(typeof input.sku === 'string' ? input.sku.toUpperCase() : input.sku, 'o código da peça', 50, true);
      const name = field(input.name, 'o nome da peça', 120, true);
      const minimum = quantity(input.minimum, 0, 'o estoque mínimo');
      return transaction(database, () => {
        if (database.prepare('SELECT id FROM stock_parts WHERE sku = ? AND id <> ?').get(sku, input.id ?? 0)) {
          throw new Error('Já existe uma peça com esse código.');
        }
        if (input.id == null) {
          return database.prepare('INSERT INTO stock_parts (sku, name, minimum) VALUES (?, ?, ?)')
            .run(sku, name, minimum).lastInsertRowid;
        }
        const id = identifier(input.id);
        if (!database.prepare('UPDATE stock_parts SET sku = ?, name = ?, minimum = ? WHERE id = ?').run(sku, name, minimum, id).changes) {
          throw new Error('A peça selecionada não existe.');
        }
        return id;
      });
    },

    adjustStock(input) {
      const partId = identifier(input.partId);
      if (!['entry', 'exit'].includes(input.kind)) throw new Error('Selecione entrada ou saída.');
      const units = quantity(input.quantity, 1, 'a quantidade');
      const note = field(input.note, 'a observação', 500);
      return transaction(database, () => movement({
        partId, kind: input.kind, delta: input.kind === 'entry' ? units : -units, note,
      }));
    },

    orderInventory(orderId) {
      if (!orderStatus.get(identifier(orderId))) throw new Error('Ordem de serviço não encontrada.');
      return {
        parts: parts.all(),
        movements: database.prepare(`${movementView} WHERE movements.order_id = ? ORDER BY movements.id DESC`).all(orderId),
      };
    },

    consumePart(orderId, input) {
      const partId = identifier(input.partId);
      const units = quantity(input.quantity, 1, 'a quantidade');
      const note = field(input.note, 'a observação', 500);
      return transaction(database, () => {
        const order = orderStatus.get(identifier(orderId));
        if (!order) throw new Error('Ordem de serviço não encontrada.');
        if (order.status === 'Entregue' || order.status === 'Cancelada') {
          throw new Error('Reabra a OS para dar baixa em uma peça.');
        }
        return movement({ partId, orderId, kind: 'consumption', delta: -units, note });
      });
    },

    reverseConsumption(orderId, movementId) {
      identifier(orderId);
      identifier(movementId);
      return transaction(database, () => {
        const original = database.prepare(`
          SELECT part_id, delta FROM stock_movements
          WHERE id = ? AND order_id = ? AND kind = 'consumption'
        `).get(movementId, orderId);
        if (!original) throw new Error('Baixa não encontrada nesta OS.');
        const reversal = database.prepare('SELECT id FROM stock_movements WHERE reversal_of = ?').get(movementId);
        if (reversal) return reversal.id;
        return movement({
          partId: original.part_id, orderId, kind: 'reversal', delta: -original.delta,
          note: 'Estorno de baixa da OS', reversalOf: movementId,
        });
      });
    },
  };
}

module.exports = { createInventory, migrateInventory };
