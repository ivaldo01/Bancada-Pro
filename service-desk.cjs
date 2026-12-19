const { devicePatterns, migrateDevicePatterns } = require('./device-pattern.cjs');
const { migrateStaffAccess } = require('./staff-access.cjs');
const { migrateRepairKnowledge, createRepairKnowledge } = require('./repair-knowledge.cjs');
const { migrateWarranty, createWarranty } = require('./warranty.cjs');
const { migrateCardPayments, createCardPayments } = require('./card-payments.cjs');
const { randomBytes } = require('node:crypto');
const { createWhatsAppQueue, migrateWhatsApp } = require('./whatsapp.cjs');
const { createInventory, migrateInventory } = require('./inventory.cjs');
const { orderBudget } = require('./order-budget.cjs');
const { readDashboard } = require('./dashboard.cjs');
const { intakeGroups } = require('./ui/intake-checklist.js');

const schemaVersion = 29;
const statuses = ['Recebida', 'Em diagnóstico', 'Aguardando aprovação', 'Aguardando peça', 'Em reparo', 'Pronta', 'Entregue', 'Cancelada'];
const checklist = intakeGroups.flatMap(group => group.items.map(item => item.value));
const exitItems = [
  ['microphone', 'Microfone testado'],
  ['cameras', 'Câmeras testadas'],
  ['charge', 'Carga testada'],
  ['screws', 'Parafusos conferidos'],
  ['screenProtector', 'Película aplicada'],
];
const releaseStatuses = ['Pronta', 'Entregue'];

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
    CREATE TABLE IF NOT EXISTS order_exit_checks (
      history_id INTEGER PRIMARY KEY REFERENCES order_status_history(id),
      checks TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS order_schedule (
      order_id INTEGER PRIMARY KEY REFERENCES service_orders(id),
      technician TEXT NOT NULL,
      due_date TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS order_portal_publication (
      order_id INTEGER PRIMARY KEY REFERENCES service_orders(id),
      origin TEXT NOT NULL,
      busy_until INTEGER NOT NULL DEFAULT 0,
      published_at TEXT,
      selection TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS order_portal_pending (
      order_id INTEGER PRIMARY KEY REFERENCES service_orders(id),
      origin TEXT NOT NULL,
      payload TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      failure TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS order_portal_pending_due ON order_portal_pending(origin, next_attempt_at, order_id)
      WHERE failure IS NULL;
    CREATE TABLE IF NOT EXISTS order_budgets (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES service_orders(id),
      revision TEXT NOT NULL UNIQUE,
      items TEXT NOT NULL,
      approved_at TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS order_budgets_by_order ON order_budgets(order_id, id);
  `);
  if (!database.prepare('PRAGMA table_info(order_portal_publication)').all().some(column => column.name === 'budget_check_after')) {
    database.exec('ALTER TABLE order_portal_publication ADD COLUMN budget_check_after INTEGER NOT NULL DEFAULT 0');
  }
  if (!database.prepare('PRAGMA table_info(order_budgets)').all().some(column => column.name === 'accepted_addons')) {
    database.exec('ALTER TABLE order_budgets ADD COLUMN accepted_addons TEXT');
  }
  if (!database.prepare('PRAGMA table_info(service_orders)').all().some(column => column.name === 'intake_mode')) {
    database.exec("ALTER TABLE service_orders ADD COLUMN intake_mode TEXT CHECK (intake_mode IN ('service', 'quote'))");
  }
  if (!database.prepare('PRAGMA table_info(order_budgets)').all().some(column => column.name === 'supersedes')) {
    database.exec('ALTER TABLE order_budgets ADD COLUMN supersedes TEXT');
  }
  migrateWhatsApp(database);
  migrateInventory(database);
  migrateCardPayments(database);
  migrateWarranty(database);
  migrateStaffAccess(database);
  migrateDevicePatterns(database);
  migrateRepairKnowledge(database);
  database.exec(`
    UPDATE app_settings SET value = '${schemaVersion}' WHERE key = 'schema_version'
      AND CAST(value AS INTEGER) BETWEEN 1 AND ${schemaVersion};
    COMMIT;
  `);
}

function field(value, label, max, required = false) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (required && !result) throw new Error(`Preencha ${label}.`);
  if (result.length > max) throw new Error(`Limite de ${max} caracteres para ${label}.`);
  return result;
}

function scheduleFields(input) {
  const technician = field(input.technician, 'o nome do técnico', 120).replace(/\s+/g, ' ');
  const dueDate = field(input.dueDate, 'a previsão de entrega', 10);
  if (dueDate) {
    const validShape = /^[1-9]\d{3}-\d{2}-\d{2}$/.test(dueDate);
    const time = Date.parse(`${dueDate}T00:00:00Z`);
    if (!validShape || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== dueDate) {
      throw new Error('Informe uma previsão de entrega válida.');
    }
  }
  return [technician, dueDate];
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

function createServiceDesk(database, patternProtection) {
  const patterns = devicePatterns(database, patternProtection);
  const whatsapp = createWhatsAppQueue(database);
  const budgets = orderBudget(database);
  const statusInsert = database.prepare('INSERT INTO order_status_history (order_id, status) VALUES (?, ?)');
  const latestExitCheck = database.prepare(`
    SELECT checks, history.created_at FROM order_status_history AS history
    LEFT JOIN order_exit_checks ON history.id = order_exit_checks.history_id
    WHERE history.order_id = ? ORDER BY history.id DESC LIMIT 1
  `);
  const exitInsert = database.prepare('INSERT INTO order_exit_checks (history_id, checks) VALUES (?, ?)');
  const photoInsert = database.prepare('INSERT INTO order_photos (order_id, mime_type, bytes) VALUES (?, ?, ?)');
  const saveSchedule = database.prepare(`
    INSERT INTO order_schedule (order_id, technician, due_date) VALUES (?, ?, ?)
    ON CONFLICT (order_id) DO UPDATE SET technician = excluded.technician, due_date = excluded.due_date
  `);
  const orderDetails = `
    SELECT orders.id, orders.reported_issue, orders.intake_notes, orders.checklist,
           orders.status, orders.created_at, orders.intake_mode, customers.name AS customer,
           devices.category, devices.model, devices.imei, devices.serial,
           COALESCE(schedule.technician, '') AS technician, COALESCE(schedule.due_date, '') AS due_date
    FROM service_orders AS orders
    JOIN customers ON customers.id = orders.customer_id
    JOIN devices ON devices.id = orders.device_id
    LEFT JOIN order_schedule AS schedule ON schedule.order_id = orders.id
  `;

  function insertCustomer(input) {
    const { lastInsertRowid: id } = database.prepare('INSERT INTO customers (name, phone) VALUES (?, ?)').run(
      field(input.name, 'o nome', 120, true), field(input.phone, 'o telefone', 40),
    );
    if (input.whatsappConsent === true) whatsapp.setConsent(id, true);
    return id;
  }

  function insertDevice(input) {
    const customerId = identifier(input.customerId);
    if (!database.prepare('SELECT 1 FROM customers WHERE id = ?').get(customerId)) {
      throw new Error('Selecione um cliente cadastrado.');
    }
    return database.prepare(`
      INSERT INTO devices (customer_id, category, model, imei, serial) VALUES (?, ?, ?, ?, ?)
    `).run(customerId, field(input.category, 'o tipo', 80, true), field(input.model, 'a marca e o modelo', 120, true),
      field(input.imei, 'o IMEI', 40), field(input.serial, 'o número de série', 100)).lastInsertRowid;
  }

  return {
    ...createInventory(database, { field, identifier, transaction }),
    ...createCardPayments(database, { field, identifier, transaction }),
    ...createWarranty(database, { field, identifier, transaction }),
    ...createRepairKnowledge(database, { field, identifier, transaction }),
    dashboard: () => readDashboard(database),

    saveBudget(id, items, revision) {
      const order = database.prepare('SELECT status, intake_mode FROM service_orders WHERE id = ?').get(identifier(id));
      if (!order) throw new Error('Ordem de serviço não encontrada.');
      const requiresApproval = Boolean(order.intake_mode || revision === true || budgets.get(id)?.supersedes);
      if (requiresApproval && ['Entregue', 'Cancelada'].includes(order.status)) throw new Error('Reabra a OS antes de alterar o orçamento.');
      return budgets.save(id, items, revision === true, () => {
        if (requiresApproval && order.status !== 'Aguardando aprovação') {
          database.prepare("UPDATE service_orders SET status = 'Aguardando aprovação' WHERE id = ?").run(id);
          statusInsert.run(id, 'Aguardando aprovação');
          if (order.status === 'Pronta') whatsapp.cancelPickupReminders(id);
        }
      });
    },
    whatsappHistory: id => whatsapp.history(identifier(id)),

    list() {
      return {
        customers: database.prepare(`
          SELECT customers.*, consent.customer_id IS NOT NULL AS whatsapp_enabled
          FROM customers LEFT JOIN whatsapp_consent AS consent ON consent.customer_id = customers.id
          ORDER BY name, id
        `).all(),
        devices: database.prepare(`
          SELECT devices.*, customers.name AS customer FROM devices
          JOIN customers ON customers.id = devices.customer_id ORDER BY devices.model, devices.id
        `).all(),
        orders: database.prepare(`${orderDetails} ORDER BY orders.id DESC`).all(),
        statuses, checklist, maxPhotos, maxPhotoSize,
      };
    },

    addCustomer(input) {
      return transaction(database, () => insertCustomer(input));
    },

    setWhatsAppConsent(id, enabled) {
      if (typeof enabled !== 'boolean') throw new Error('Selecione a preferência do WhatsApp.');
      transaction(database, () => whatsapp.setConsent(identifier(id), enabled));
    },

    addDevice: insertDevice,

    addOrder(input) {
      const mode = input.intakeMode ?? null;
      if (mode !== null && !['service', 'quote'].includes(mode)) throw new Error('Selecione o tipo de atendimento.');
      if (mode === 'service' && input.customerAuthorized !== true) throw new Error('Confirme a autorização do cliente.');
      const reportedIssue = field(input.reportedIssue, 'o defeito relatado', 2000, true);
      const intakeNotes = field(input.intakeNotes, 'as observações de entrada', 2000);
      if (!Array.isArray(input.checklist) || input.checklist.some(item => !checklist.includes(item))) {
        throw new Error('Revise os itens do checklist.');
      }
      if (!Array.isArray(input.photos) || input.photos.length > maxPhotos) {
        throw new Error(`Anexe até ${maxPhotos} fotos.`);
      }
      const schedule = scheduleFields(input);
      const photos = input.photos.map(photo => {
        const bytes = photoBytes(photo);
        return { type: photo.type, bytes };
      });
      return transaction(database, () => {
        const customerId = input.newCustomer ? insertCustomer(input.newCustomer) : input.customerId;
        const deviceId = input.newDevice ? insertDevice({ ...input.newDevice, customerId }) : identifier(input.deviceId);
        const device = database.prepare('SELECT customer_id FROM devices WHERE id = ?').get(deviceId);
        if (!device || (customerId !== undefined && device.customer_id !== customerId)) {
          throw new Error('Selecione um equipamento deste cliente.');
        }
        const status = mode === 'quote' ? 'Em diagnóstico' : 'Recebida';
        const { lastInsertRowid: id } = database.prepare(`
          INSERT INTO service_orders (customer_id, device_id, reported_issue, intake_notes, checklist, status, tracking_token, intake_mode)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(device.customer_id, deviceId, reportedIssue, intakeNotes,
          JSON.stringify([...new Set(input.checklist)]), status, randomBytes(24).toString('base64url'), mode);
        const received = statusInsert.run(id, 'Recebida').lastInsertRowid;
        whatsapp.enqueue(received);
        if (status !== 'Recebida') whatsapp.enqueue(statusInsert.run(id, status).lastInsertRowid);
        if (schedule.some(Boolean)) saveSchedule.run(id, ...schedule);
        patterns.save(id, input.devicePattern, input.patternAuthorized);
        for (const photo of photos) photoInsert.run(id, photo.type, photo.bytes);
        return id;
      });
    },

    revealDevicePattern(id, technician) {
      return transaction(database, () => patterns.reveal(identifier(id), technician));
    },

    getOrder(id) {
      const order = database.prepare(`${orderDetails} WHERE orders.id = ?`).get(identifier(id));
      if (!order) throw new Error('Ordem de serviço não encontrada.');
      const history = database.prepare('SELECT status, created_at FROM order_status_history WHERE order_id = ? ORDER BY id DESC').all(id);
      const photos = database.prepare('SELECT id, mime_type, bytes FROM order_photos WHERE order_id = ? ORDER BY id').all(id);
      const exit = latestExitCheck.get(id);
      return {
        ...order, checklist: JSON.parse(order.checklist), history, photos, statuses, budget: budgets.get(id),
        exitItems, releaseStatuses, whatsappHistory: whatsapp.history(id),
        exitCheck: exit?.checks ? { answers: JSON.parse(exit.checks), createdAt: exit.created_at } : null,
      };
    },

    updateSchedule(id, input) {
      const schedule = scheduleFields(input);
      return transaction(database, () => {
        if (!database.prepare('SELECT 1 FROM service_orders WHERE id = ?').get(identifier(id))) {
          throw new Error('Ordem de serviço não encontrada.');
        }
        saveSchedule.run(id, ...schedule);
      });
    },

    setStatus(id, status, answers = {}) {
      if (!statuses.includes(status)) throw new Error('Selecione um status válido.');
      return transaction(database, () => {
        const current = database.prepare('SELECT status, intake_mode FROM service_orders WHERE id = ?').get(identifier(id));
        if (!current) throw new Error('Ordem de serviço não encontrada.');
        const budget = budgets.get(id);
        if ((current.intake_mode === 'quote' || budget?.supersedes || (current.intake_mode === 'service' && budget))
            && !budget?.approvedAt && ['Em reparo', 'Pronta', 'Entregue'].includes(status)) {
          throw new Error('Aguarde a aprovação do orçamento pelo cliente.');
        }
        const previousCheck = latestExitCheck.get(id)?.checks;
        const requiresCheck = releaseStatuses.includes(status);
        if (current.status === status && (!requiresCheck || previousCheck || status === 'Entregue')) return;
        if (status === 'Entregue' && current.status !== 'Pronta') {
          throw new Error('Marque a ordem como pronta para retirada antes de registrar a entrega.');
        }

        let completedCheck;
        if (requiresCheck) {
          if (status === 'Entregue' && previousCheck) {
            completedCheck = previousCheck;
          } else {
            const entries = exitItems.map(([key]) => [key, answers?.[key]]);
            if (entries.some(([, answer]) => answer !== 'ok' && answer !== 'na')) {
              throw new Error('Preencha todos os itens do checklist de saída.');
            }
            completedCheck = JSON.stringify(Object.fromEntries(entries));
          }
        }

        database.prepare('UPDATE service_orders SET status = ? WHERE id = ?').run(status, id);
        const { lastInsertRowid } = statusInsert.run(id, status);
        if (completedCheck) exitInsert.run(lastInsertRowid, completedCheck);
        if (['Pronta', 'Entregue', 'Cancelada'].includes(status)) patterns.remove(id);
        if (current.status !== status) {
          if (current.status === 'Pronta') whatsapp.cancelPickupReminders(id);
          whatsapp.enqueue(lastInsertRowid);
        }
      });
    },
  };
}

module.exports = { migrateServiceDesk, createServiceDesk, schemaVersion };
