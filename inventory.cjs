const { createPurchaseOrders, migratePurchaseOrders } = require('./purchase-orders.cjs');
const { createStockLots, migrateStockLots } = require('./stock-lots.cjs');
const { whatsappNumber } = require('./whatsapp.cjs');

const maxQuantity = 2_147_483_647;

function migrateInventory(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS stock_suppliers (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      phone TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS stock_parts (
      id INTEGER PRIMARY KEY,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      minimum INTEGER NOT NULL CHECK (minimum BETWEEN 0 AND 2147483647),
      balance INTEGER NOT NULL DEFAULT 0 CHECK (balance BETWEEN 0 AND 2147483647),
      supplier_id INTEGER REFERENCES stock_suppliers(id)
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
      satisfied_need INTEGER NOT NULL DEFAULT 0 CHECK (satisfied_need >= 0),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      CHECK ((kind = 'entry' AND delta > 0 AND order_id IS NULL AND reversal_of IS NULL)
          OR (kind = 'exit' AND delta < 0 AND order_id IS NULL AND reversal_of IS NULL)
          OR (kind = 'consumption' AND delta < 0 AND order_id IS NOT NULL AND reversal_of IS NULL)
          OR (kind = 'reversal' AND delta > 0 AND order_id IS NOT NULL AND reversal_of IS NOT NULL))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS stock_movements_order ON stock_movements(order_id, id);
    CREATE TABLE IF NOT EXISTS order_part_needs (
      order_id INTEGER NOT NULL REFERENCES service_orders(id),
      part_id INTEGER NOT NULL REFERENCES stock_parts(id),
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 2147483647),
      PRIMARY KEY (order_id, part_id)
    ) STRICT;
  `);
  migratePurchaseOrders(database);
  if (!database.prepare('PRAGMA table_info(stock_parts)').all().some(column => column.name === 'supplier_id')) {
    database.exec('ALTER TABLE stock_parts ADD COLUMN supplier_id INTEGER REFERENCES stock_suppliers(id)');
  }
  if (!database.prepare('PRAGMA table_info(stock_movements)').all().some(column => column.name === 'satisfied_need')) {
    database.exec('ALTER TABLE stock_movements ADD COLUMN satisfied_need INTEGER NOT NULL DEFAULT 0 CHECK (satisfied_need >= 0)');
  }
  if (!database.prepare('PRAGMA table_info(stock_movements)').all().some(column => column.name === 'purchase_item_id')) {
    database.exec('ALTER TABLE stock_movements ADD COLUMN purchase_item_id INTEGER REFERENCES purchase_order_items(id)');
  }
  migrateStockLots(database);
}

function quantity(value, min, label) {
  if (!Number.isSafeInteger(value) || value < min || value > maxQuantity) {
    throw new Error(`Informe ${label} com um número inteiro válido.`);
  }
  return value;
}

function createInventory(database, { field, identifier, transaction }) {
  const lots = createStockLots(database, { field, identifier, quantity, transaction });
  const parts = database.prepare(`
    SELECT parts.*, suppliers.name AS supplier FROM stock_parts AS parts
    LEFT JOIN stock_suppliers AS suppliers ON suppliers.id = parts.supplier_id
    ORDER BY parts.name COLLATE NOCASE, parts.id
  `);
  const suppliers = database.prepare('SELECT id, name, phone FROM stock_suppliers ORDER BY name, id');
  const supplierById = database.prepare('SELECT id, name, phone FROM stock_suppliers WHERE id = ?');
  const orderStatus = database.prepare('SELECT status FROM service_orders WHERE id = ?');
  const adjust = database.prepare(`
    UPDATE stock_parts SET balance = balance + ?
    WHERE id = ? AND balance + ? BETWEEN 0 AND ?
    RETURNING balance
  `);
  const append = database.prepare(`
    INSERT INTO stock_movements (part_id, order_id, kind, delta, balance_after, note, reversal_of, satisfied_need, purchase_item_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const movementView = `
    SELECT movements.id, movements.order_id, movements.kind, movements.delta, movements.balance_after,
           movements.note, movements.created_at, parts.sku, parts.name,
           reversal.id AS reversed_by, purchased.purchase_id
    FROM stock_movements AS movements
    JOIN stock_parts AS parts ON parts.id = movements.part_id
    LEFT JOIN stock_movements AS reversal ON reversal.reversal_of = movements.id
    LEFT JOIN purchase_order_items AS purchased ON purchased.id = movements.purchase_item_id
  `;

  function movement({ partId, orderId = null, kind, delta, note, reversalOf = null, satisfiedNeed = 0, purchaseItemId = null, lotId = null, lotCode = '' }) {
    const part = adjust.get(delta, partId, delta, maxQuantity);
    if (!part) {
      if (!database.prepare('SELECT 1 FROM stock_parts WHERE id = ?').get(partId)) {
        throw new Error('A peça selecionada não existe.');
      }
      throw new Error(delta < 0 ? 'Saldo insuficiente para a baixa.' : 'A entrada excede o limite de saldo da peça.');
    }
    const id = append.run(partId, orderId, kind, delta, part.balance, note, reversalOf, satisfiedNeed, purchaseItemId).lastInsertRowid;
    lots.applyMovement(id, { partId, kind, delta, reversalOf, lotId, lotCode });
    return id;
  }

  const currentNeed = database.prepare('SELECT quantity FROM order_part_needs WHERE order_id = ? AND part_id = ?');

  function setNeed(orderId, partId, units) {
    if (units) {
      database.prepare(`
        INSERT INTO order_part_needs (order_id, part_id, quantity) VALUES (?, ?, ?)
        ON CONFLICT(order_id, part_id) DO UPDATE SET quantity = excluded.quantity
      `).run(orderId, partId, units);
    } else {
      database.prepare('DELETE FROM order_part_needs WHERE order_id = ? AND part_id = ?').run(orderId, partId);
    }
  }

  function purchaseList() {
    const rows = database.prepare(`
      WITH demand AS (
        SELECT needs.part_id, sum(needs.quantity) AS waiting
        FROM order_part_needs AS needs JOIN service_orders AS orders ON orders.id = needs.order_id
        WHERE orders.status = 'Aguardando peça' GROUP BY needs.part_id
      ), incoming AS (
        SELECT items.part_id, sum(items.ordered - items.received) AS on_order
        FROM purchase_order_items AS items JOIN purchase_orders AS purchase ON purchase.id = items.purchase_id
        WHERE purchase.canceled_at IS NULL AND items.ordered > items.received GROUP BY items.part_id
      ), quantities AS (
        SELECT parts.id, parts.sku, parts.name, parts.balance, parts.minimum, parts.supplier_id,
               suppliers.name AS supplier, suppliers.phone AS supplier_phone,
               coalesce(demand.waiting, 0) AS waiting, coalesce(incoming.on_order, 0) AS on_order
        FROM stock_parts AS parts
        LEFT JOIN demand ON demand.part_id = parts.id
        LEFT JOIN incoming ON incoming.part_id = parts.id
        LEFT JOIN stock_suppliers AS suppliers ON suppliers.id = parts.supplier_id
      )
      SELECT *, minimum + waiting - balance - on_order AS suggested
      FROM quantities WHERE minimum + waiting > balance + on_order
      ORDER BY supplier IS NULL, supplier COLLATE NOCASE, name COLLATE NOCASE, id
    `).all();
    const groups = new Map();
    for (const { supplier_id, supplier, supplier_phone, ...item } of rows) {
      if (!groups.has(supplier_id)) groups.set(supplier_id, {
        id: supplier_id, name: supplier ?? 'Sem fornecedor', phone: supplier_phone, items: [],
      });
      groups.get(supplier_id).items.push(item);
    }
    return [...groups.values()];
  }

  const purchases = createPurchaseOrders(database, { field, identifier, transaction, quantity, purchaseList, movement });
  return {
    ...purchases,
    openRMA: lots.openRMA,
    updateRMA: lots.updateRMA,

    inventory() {
      return {
        parts: parts.all(),
        suppliers: suppliers.all(),
        purchases: purchaseList(),
        purchaseOrders: purchases.purchaseOrders(),
        lots: lots.availableLots(),
        movements: database.prepare(`${movementView} ORDER BY movements.id DESC LIMIT 50`).all(),
      };
    },

    saveSupplier(input) {
      const name = field(input.name, 'o nome do fornecedor', 120, true);
      const typedPhone = field(input.phone, 'o WhatsApp do fornecedor', 40);
      const phone = typedPhone ? whatsappNumber(typedPhone) : '';
      if (phone === null) throw new Error('Informe um WhatsApp com DDD ou código internacional.');
      const id = input.id == null ? null : identifier(input.id);
      return transaction(database, () => {
        if (database.prepare('SELECT 1 FROM stock_suppliers WHERE name = ? AND id <> ?').get(name, id ?? 0)) {
          throw new Error('Já existe um fornecedor com esse nome.');
        }
        if (id === null) return database.prepare('INSERT INTO stock_suppliers (name, phone) VALUES (?, ?)').run(name, phone).lastInsertRowid;
        if (!database.prepare('UPDATE stock_suppliers SET name = ?, phone = ? WHERE id = ?').run(name, phone, id).changes) {
          throw new Error('Fornecedor não encontrado.');
        }
        return id;
      });
    },

    purchaseMessage(supplierId) {
      const id = supplierId == null ? null : identifier(supplierId);
      const group = purchaseList().find(item => item.id === id);
      if (!group?.items.length) throw new Error('Nenhum item pendente para este fornecedor.');
      const lines = group.items.map(item => `- ${item.suggested} × ${item.name} (${item.sku})`);
      return { phone: group.phone, text: ['Olá! Gostaria de cotar estas peças:', ...lines].join('\n') };
    },

    savePart(input) {
      const sku = field(typeof input.sku === 'string' ? input.sku.toUpperCase() : input.sku, 'o código da peça', 50, true);
      const name = field(input.name, 'o nome da peça', 120, true);
      const minimum = quantity(input.minimum, 0, 'o estoque mínimo');
      const supplierId = input.supplierId == null ? null : identifier(input.supplierId);
      return transaction(database, () => {
        if (database.prepare('SELECT id FROM stock_parts WHERE sku = ? AND id <> ?').get(sku, input.id ?? 0)) {
          throw new Error('Já existe uma peça com esse código.');
        }
        if (supplierId !== null && !supplierById.get(supplierId)) throw new Error('Selecione um fornecedor cadastrado.');
        if (input.id == null) {
          return database.prepare('INSERT INTO stock_parts (sku, name, minimum, supplier_id) VALUES (?, ?, ?, ?)')
            .run(sku, name, minimum, supplierId).lastInsertRowid;
        }
        const id = identifier(input.id);
        if (!database.prepare('UPDATE stock_parts SET sku = ?, name = ?, minimum = ?, supplier_id = ? WHERE id = ?').run(sku, name, minimum, supplierId, id).changes) {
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

    setPartNeed(orderId, input) {
      identifier(orderId);
      const partId = identifier(input.partId);
      const units = quantity(input.quantity, 0, 'a quantidade pendente');
      return transaction(database, () => {
        const order = orderStatus.get(orderId);
        if (!order) throw new Error('Ordem de serviço não encontrada.');
        if (['Entregue', 'Cancelada'].includes(order.status)) throw new Error('Reabra a OS para editar as peças pendentes.');
        if (!database.prepare('SELECT 1 FROM stock_parts WHERE id = ?').get(partId)) throw new Error('A peça selecionada não existe.');
        setNeed(orderId, partId, units);
      });
    },

    orderInventory(orderId) {
      if (!orderStatus.get(identifier(orderId))) throw new Error('Ordem de serviço não encontrada.');
      return {
        parts: parts.all(),
        lots: lots.availableLots(),
        usage: lots.orderUsage(orderId),
        rmas: lots.orderRMAs(orderId),
        needs: database.prepare(`
          SELECT needs.part_id, needs.quantity, parts.sku, parts.name FROM order_part_needs AS needs
          JOIN stock_parts AS parts ON parts.id = needs.part_id
          WHERE needs.order_id = ? ORDER BY parts.name COLLATE NOCASE, parts.id
        `).all(orderId),
        movements: database.prepare(`${movementView} WHERE movements.order_id = ? ORDER BY movements.id DESC`).all(orderId),
      };
    },

    consumePart(orderId, input) {
      const partId = identifier(input.partId);
      const units = quantity(input.quantity, 1, 'a quantidade');
      const note = field(input.note, 'a observação', 500);
      const lotId = input.lotId == null ? null : identifier(input.lotId);
      return transaction(database, () => {
        const order = orderStatus.get(identifier(orderId));
        if (!order) throw new Error('Ordem de serviço não encontrada.');
        if (order.status === 'Entregue' || order.status === 'Cancelada') {
          throw new Error('Reabra a OS para dar baixa em uma peça.');
        }
        const pending = currentNeed.get(orderId, partId)?.quantity ?? 0;
        const satisfiedNeed = Math.min(units, pending);
        const id = movement({ partId, orderId, kind: 'consumption', delta: -units, note, satisfiedNeed, lotId });
        if (satisfiedNeed) setNeed(orderId, partId, pending - satisfiedNeed);
        return id;
      });
    },

    reverseConsumption(orderId, movementId) {
      identifier(orderId);
      identifier(movementId);
      return transaction(database, () => {
        const original = database.prepare(`
          SELECT part_id, delta, satisfied_need FROM stock_movements
          WHERE id = ? AND order_id = ? AND kind = 'consumption'
        `).get(movementId, orderId);
        if (!original) throw new Error('Baixa não encontrada nesta OS.');
        const reversal = database.prepare('SELECT id FROM stock_movements WHERE reversal_of = ?').get(movementId);
        if (reversal) return reversal.id;
        lots.assertReversible(movementId);
        const id = movement({
          partId: original.part_id, orderId, kind: 'reversal', delta: -original.delta,
          note: 'Estorno de baixa da OS', reversalOf: movementId,
        });
        if (original.satisfied_need) {
          const pending = currentNeed.get(orderId, original.part_id)?.quantity ?? 0;
          setNeed(orderId, original.part_id, quantity(pending + original.satisfied_need, 1, 'a quantidade pendente'));
        }
        return id;
      });
    },
  };
}

module.exports = { createInventory, migrateInventory };
