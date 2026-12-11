function purchaseCode(id) {
  return `PC-${String(id).padStart(6, '0')}`;
}

function migratePurchaseOrders(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS purchase_orders (
      id INTEGER PRIMARY KEY,
      supplier_id INTEGER NOT NULL REFERENCES stock_suppliers(id),
      reference TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      canceled_at TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS purchase_order_items (
      id INTEGER PRIMARY KEY,
      purchase_id INTEGER NOT NULL REFERENCES purchase_orders(id),
      part_id INTEGER NOT NULL REFERENCES stock_parts(id),
      ordered INTEGER NOT NULL CHECK (ordered BETWEEN 1 AND 2147483647),
      received INTEGER NOT NULL DEFAULT 0 CHECK (received BETWEEN 0 AND ordered),
      UNIQUE (purchase_id, part_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS purchase_order_items_part ON purchase_order_items(part_id, purchase_id);
  `);
}

function createPurchaseOrders(database, { field, identifier, transaction, quantity, purchaseList, movement }) {
  const ordersView = `
    SELECT orders.id, orders.supplier_id, suppliers.name AS supplier, suppliers.phone,
           orders.reference, orders.created_at, orders.canceled_at,
           SUM(items.ordered - items.received) AS pending, SUM(items.received) AS received
    FROM purchase_orders AS orders
    JOIN stock_suppliers AS suppliers ON suppliers.id = orders.supplier_id
    JOIN purchase_order_items AS items ON items.purchase_id = orders.id
  `;
  const orders = database.prepare(`${ordersView} GROUP BY orders.id
    HAVING (orders.canceled_at IS NULL AND pending > 0)
       OR orders.id IN (SELECT id FROM purchase_orders ORDER BY id DESC LIMIT 30)
    ORDER BY orders.id DESC`);
  const findOrder = database.prepare(`${ordersView} WHERE orders.id = ? GROUP BY orders.id`);
  const itemsFor = database.prepare(`
    SELECT items.id, items.part_id, parts.sku, parts.name, items.ordered, items.received,
           items.ordered - items.received AS pending
    FROM purchase_order_items AS items JOIN stock_parts AS parts ON parts.id = items.part_id
    WHERE items.purchase_id = ? ORDER BY parts.name COLLATE NOCASE, items.id
  `);

  return {
    purchaseOrders() {
      return orders.all().map(order => ({ ...order, items: itemsFor.all(order.id) }));
    },

    createPurchaseOrder(input) {
      const supplierId = identifier(input.supplierId);
      const reference = field(input.reference, 'a referência do fornecedor', 120);
      if (!Array.isArray(input.items) || !input.items.length) throw new Error('Selecione as peças que foram pedidas.');
      const items = new Map();
      for (const item of input.items) {
        const partId = identifier(item.partId);
        if (items.has(partId)) throw new Error('Informe cada peça uma única vez.');
        if (!Number.isSafeInteger(item.expectedSuggested) || item.expectedSuggested < 1) {
          throw new Error('Atualize as sugestões antes de registrar o pedido.');
        }
        items.set(partId, { units: quantity(item.quantity, 1, 'a quantidade pedida'), expected: item.expectedSuggested });
      }

      return transaction(database, () => {
        const group = purchaseList().find(item => item.id === supplierId);
        const limits = new Map((group?.items ?? []).map(item => [item.id, item.suggested]));
        if ([...items].some(([id, { units, expected }]) => limits.get(id) !== expected || units > expected)) {
          throw new Error('A lista de compras mudou. Atualize as sugestões para registrar o pedido.');
        }

        const { lastInsertRowid: orderId } = database.prepare(
          'INSERT INTO purchase_orders (supplier_id, reference) VALUES (?, ?)',
        ).run(supplierId, reference);
        const add = database.prepare('INSERT INTO purchase_order_items (purchase_id, part_id, ordered) VALUES (?, ?, ?)');
        for (const [partId, { units }] of items) add.run(orderId, partId, units);
        return orderId;
      });
    },

    receivePurchaseItem(itemId, input) {
      identifier(itemId);
      const units = quantity(input.quantity, 1, 'a quantidade recebida');
      const expected = quantity(input.expectedReceived, 0, 'o saldo já recebido');
      const lotCode = field(input.lotCode, 'o lote informado pelo fornecedor', 120);
      return transaction(database, () => {
        const item = database.prepare(`
          SELECT items.*, orders.canceled_at FROM purchase_order_items AS items
          JOIN purchase_orders AS orders ON orders.id = items.purchase_id WHERE items.id = ?
        `).get(itemId);
        if (!item || item.canceled_at) throw new Error('Este pedido não está aberto para recebimento.');
        if (expected !== item.received) throw new Error('Este item já foi atualizado. Consulte o pedido antes de registrar outra entrada.');
        if (units > item.ordered - item.received) throw new Error('A quantidade excede as unidades pendentes neste pedido.');

        movement({
          partId: item.part_id, kind: 'entry', delta: units,
          note: `Recebimento do pedido ${purchaseCode(item.purchase_id)}`, purchaseItemId: item.id, lotCode,
        });
        database.prepare('UPDATE purchase_order_items SET received = received + ? WHERE id = ?').run(units, itemId);
        return item.purchase_id;
      });
    },

    cancelPurchaseOrder(id) {
      identifier(id);
      return transaction(database, () => {
        const order = findOrder.get(id);
        if (!order) throw new Error('Pedido não encontrado.');
        if (order.canceled_at) return id;
        if (!order.pending) throw new Error('O pedido já foi recebido por completo.');
        database.prepare("UPDATE purchase_orders SET canceled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(id);
        return id;
      });
    },

    purchaseOrderMessage(id) {
      const order = findOrder.get(identifier(id));
      if (!order || order.canceled_at || !order.pending) throw new Error('Nenhum item pendente neste pedido.');
      const lines = itemsFor.all(id).filter(item => item.pending).map(item => `- ${item.pending} × ${item.name} (${item.sku})`);
      return { phone: order.phone, text: [`Olá! Segue o saldo do pedido ${purchaseCode(id)}:`, ...lines].join('\n') };
    },
  };
}

module.exports = { createPurchaseOrders, migratePurchaseOrders };
