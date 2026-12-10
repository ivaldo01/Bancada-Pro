const { randomBytes } = require('node:crypto');

const statuses = ['Recebida', 'Em diagnóstico', 'Aguardando aprovação', 'Em reparo', 'Pronta', 'Entregue', 'Cancelada'];
const checklist = ['Liga', 'Tela íntegra', 'Carregador recebido', 'Chip/cartão removido'];
const imageTypes = {
  'image/png': bytes => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/jpeg': bytes => bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])),
  'image/webp': bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP',
};
const maxPhotoSize = 5 * 1024 * 1024;
const maxPhotos = 5;

function migrateServiceDesk(database) {
  database.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS devices (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      category TEXT NOT NULL,
      model TEXT NOT NULL,
      imei TEXT NOT NULL,
      serial TEXT NOT NULL,
      UNIQUE (id, customer_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS service_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      device_id INTEGER NOT NULL,
      reported_issue TEXT NOT NULL,
      intake_notes TEXT NOT NULL,
      checklist TEXT NOT NULL,
      status TEXT NOT NULL,
      tracking_token TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      FOREIGN KEY (device_id, customer_id) REFERENCES devices(id, customer_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS order_status_history (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES service_orders(id),
      status TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS order_status_by_order ON order_status_history(order_id);
    CREATE TABLE IF NOT EXISTS order_photos (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES service_orders(id),
      mime_type TEXT NOT NULL,
      bytes BLOB NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS order_photos_by_order ON order_photos(order_id);
    UPDATE app_settings SET value = '2' WHERE key = 'schema_version' AND value = '1';
    COMMIT;
  `);
}

function field(value, label, max, required = false) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (required && !result) throw new Error(`Preencha ${label}.`);
  if (result.length > max) throw new Error(`Limite de ${max} caracteres para ${label}.`);
  return result;
}

function identifier(value) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Selecione um registro válido.');
  return value;
}

function photoBytes(photo) {
  if (!photo || !Object.hasOwn(imageTypes, photo.type) || !(photo.bytes instanceof ArrayBuffer)) {
    throw new Error('Use imagens JPEG, PNG ou WebP.');
  }
  const bytes = Buffer.from(photo.bytes);
  if (bytes.length > maxPhotoSize) throw new Error('Cada foto deve ter até 5 MB.');
  if (!imageTypes[photo.type](bytes)) throw new Error('O conteúdo da foto não corresponde ao formato informado.');
  return bytes;
}

function transaction(database, work) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function createServiceDesk(database) {
  const statusInsert = database.prepare('INSERT INTO order_status_history (order_id, status) VALUES (?, ?)');
  const photoInsert = database.prepare('INSERT INTO order_photos (order_id, mime_type, bytes) VALUES (?, ?, ?)');
  const orderDetails = `
    SELECT orders.id, orders.reported_issue, orders.intake_notes, orders.checklist,
           orders.status, orders.created_at, customers.name AS customer,
           devices.category, devices.model, devices.imei, devices.serial
    FROM service_orders AS orders
    JOIN customers ON customers.id = orders.customer_id
    JOIN devices ON devices.id = orders.device_id
  `;

  return {
    list() {
      return {
        customers: database.prepare('SELECT * FROM customers ORDER BY name, id').all(),
        devices: database.prepare(`
          SELECT devices.*, customers.name AS customer FROM devices
          JOIN customers ON customers.id = devices.customer_id ORDER BY devices.model, devices.id
        `).all(),
        orders: database.prepare(`${orderDetails} ORDER BY orders.id DESC`).all(),
        statuses, checklist, maxPhotos, maxPhotoSize,
      };
    },

    addCustomer(input) {
      return database.prepare('INSERT INTO customers (name, phone) VALUES (?, ?)').run(
        field(input.name, 'o nome', 120, true), field(input.phone, 'o telefone', 40),
      ).lastInsertRowid;
    },

    addDevice(input) {
      const customerId = identifier(input.customerId);
      if (!database.prepare('SELECT 1 FROM customers WHERE id = ?').get(customerId)) {
        throw new Error('Selecione um cliente cadastrado.');
      }
      return database.prepare(`
        INSERT INTO devices (customer_id, category, model, imei, serial) VALUES (?, ?, ?, ?, ?)
      `).run(customerId, field(input.category, 'o tipo', 80, true), field(input.model, 'a marca e o modelo', 120, true),
        field(input.imei, 'o IMEI', 40), field(input.serial, 'o número de série', 100)).lastInsertRowid;
    },

    addOrder(input) {
      const device = database.prepare('SELECT customer_id FROM devices WHERE id = ?').get(identifier(input.deviceId));
      if (!device) throw new Error('Selecione um equipamento cadastrado.');
      const reportedIssue = field(input.reportedIssue, 'o defeito relatado', 2000, true);
      const intakeNotes = field(input.intakeNotes, 'as observações de entrada', 2000);
      if (!Array.isArray(input.checklist) || input.checklist.some(item => !checklist.includes(item))) {
        throw new Error('Revise os itens do checklist.');
      }
      if (!Array.isArray(input.photos) || input.photos.length > maxPhotos) {
        throw new Error(`Anexe até ${maxPhotos} fotos.`);
      }
      const photos = input.photos.map(photo => {
        const bytes = photoBytes(photo);
        return { type: photo.type, bytes };
      });
      return transaction(database, () => {
        const { lastInsertRowid: id } = database.prepare(`
          INSERT INTO service_orders (customer_id, device_id, reported_issue, intake_notes, checklist, status, tracking_token)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(device.customer_id, input.deviceId, reportedIssue, intakeNotes,
          JSON.stringify([...new Set(input.checklist)]), statuses[0], randomBytes(24).toString('base64url'));
        statusInsert.run(id, statuses[0]);
        for (const photo of photos) photoInsert.run(id, photo.type, photo.bytes);
        return id;
      });
    },

    getOrder(id) {
      const order = database.prepare(`${orderDetails} WHERE orders.id = ?`).get(identifier(id));
      if (!order) throw new Error('Ordem de serviço não encontrada.');
      const history = database.prepare('SELECT status, created_at FROM order_status_history WHERE order_id = ? ORDER BY id DESC').all(id);
      const photos = database.prepare('SELECT mime_type, bytes FROM order_photos WHERE order_id = ? ORDER BY id').all(id);
      return { ...order, checklist: JSON.parse(order.checklist), history, photos, statuses };
    },

    setStatus(id, status) {
      if (!statuses.includes(status)) throw new Error('Selecione um status válido.');
      return transaction(database, () => {
        const current = database.prepare('SELECT status FROM service_orders WHERE id = ?').get(identifier(id));
        if (!current) throw new Error('Ordem de serviço não encontrada.');
        if (current.status !== status) {
          database.prepare('UPDATE service_orders SET status = ? WHERE id = ?').run(status, id);
          statusInsert.run(id, status);
        }
      });
    },
  };
}

module.exports = { migrateServiceDesk, createServiceDesk };
