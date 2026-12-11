function migrateWarranty(database) {
  database.exec(`
    CREATE INDEX IF NOT EXISTS orders_by_device ON service_orders(device_id, id);
    CREATE TABLE IF NOT EXISTS order_warranties (
      order_id INTEGER PRIMARY KEY REFERENCES service_orders(id),
      delivery_id INTEGER NOT NULL REFERENCES order_status_history(id),
      starts_on TEXT NOT NULL,
      ends_on TEXT NOT NULL,
      days INTEGER NOT NULL CHECK (days BETWEEN 1 AND 3650),
      coverage TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ) STRICT;
  `);
}

function createWarranty(database, { field, identifier, transaction }) {
  const localDate = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' });
  const orders = database.prepare(`
    SELECT orders.id, orders.reported_issue, orders.status, orders.created_at,
           warranty.starts_on, warranty.ends_on, warranty.days, warranty.coverage
    FROM service_orders AS orders
    LEFT JOIN order_warranties AS warranty ON warranty.order_id = orders.id
    WHERE orders.device_id = ? ORDER BY orders.id DESC
  `);
  const devices = `
    SELECT devices.id, devices.model, devices.imei, devices.serial, customers.name AS customer
    FROM devices JOIN customers ON customers.id = devices.customer_id
  `;
  const historyDevice = database.prepare(`${devices} WHERE devices.id = ?`);
  const currentOrder = database.prepare('SELECT device_id, status FROM service_orders WHERE id = ?');

  function deviceHistory(id) {
    const device = historyDevice.get(identifier(id));
    if (!device) throw new Error('Equipamento não encontrado.');
    const today = localDate.format(new Date());
    return {
      device,
      orders: orders.all(id).map(row => ({
        ...row,
        warrantyStatus: !row.starts_on ? null : today > row.ends_on ? 'Encerrada' : 'Vigente',
      })),
    };
  }

  return {
    findWarrantyDevices(query = '') {
      const term = field(query, 'a busca', 120);
      return database.prepare(`
        ${devices}
        WHERE instr(lower(devices.model), lower(?)) > 0
           OR instr(lower(devices.imei), lower(?)) > 0
           OR instr(lower(devices.serial), lower(?)) > 0
           OR instr(lower(customers.name), lower(?)) > 0
        ORDER BY devices.model COLLATE NOCASE, devices.id DESC LIMIT 50
      `).all(term, term, term, term);
    },

    deviceHistory,

    orderWarranty(id) {
      const order = currentOrder.get(identifier(id));
      if (!order) throw new Error('Ordem de serviço não encontrada.');
      return deviceHistory(order.device_id);
    },

    registerWarranty(id, input) {
      identifier(id);
      const { days } = input;
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        throw new Error('Informe um prazo entre 1 e 3650 dias.');
      }
      const coverage = field(input.coverage, 'a cobertura da garantia', 1000, true);

      return transaction(database, () => {
        const order = currentOrder.get(id);
        if (order?.status !== 'Entregue') throw new Error('Registre a garantia depois de marcar a OS como entregue.');
        const delivery = database.prepare(`
          SELECT id, created_at FROM order_status_history
          WHERE order_id = ? AND status = 'Entregue' ORDER BY id DESC LIMIT 1
        `).get(id);
        if (!delivery) throw new Error('A data de entrega desta OS não está registrada.');
        const start = localDate.format(new Date(delivery.created_at));
        const end = new Date(Date.parse(start + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
        const result = database.prepare(`
          INSERT INTO order_warranties (order_id, delivery_id, starts_on, ends_on, days, coverage)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (order_id) DO NOTHING
        `).run(id, delivery.id, start, end, days, coverage);
        if (!result.changes) throw new Error('Esta OS já tem uma garantia registrada.');
      });
    },
  };
}

module.exports = { migrateWarranty, createWarranty };
