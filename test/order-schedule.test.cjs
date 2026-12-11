const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');

test('migra OS existentes e persiste o planejamento sem mudar o status', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bancada-schedule-'));
  const filename = join(directory, 'orders.sqlite');
  let database = openStorage(filename);
  try {
    const desk = createServiceDesk(database);
    const customerId = desk.addCustomer({ name: 'Cliente' });
    const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Modelo' });
    const order = { deviceId, reportedIssue: 'Não liga', checklist: [], photos: [] };
    const previous = desk.addOrder(order);
    database.exec("DROP TABLE order_schedule; UPDATE app_settings SET value = '3' WHERE key = 'schema_version'");
    database.close();
    database = undefined;
    database = openStorage(filename);

    const migrated = createServiceDesk(database);
    assert.equal(migrated.getOrder(previous).due_date, '');
    assert.equal(migrated.getOrder(previous).technician, '');
    assert.throws(() => migrated.updateSchedule(previous, { dueDate: '2027-02-29' }), /previsão/);
    migrated.updateSchedule(previous, { technician: '  Ana   Lima ', dueDate: '2028-02-29' });
    const next = migrated.addOrder({ ...order, technician: 'Carlos', dueDate: '2028-03-01' });
    assert.deepEqual(migrated.list().orders.map(({ technician, due_date }) => [technician, due_date]), [
      ['Carlos', '2028-03-01'], ['Ana Lima', '2028-02-29'],
    ]);
    assert.equal(migrated.getOrder(previous).history.length, 1);

    database.close();
    database = undefined;
    database = openStorage(filename);
    const reopened = createServiceDesk(database);
    assert.equal(reopened.getOrder(next).due_date, '2028-03-01');
    reopened.updateSchedule(next, {});
    assert.equal(reopened.getOrder(next).technician, '');
    assert.equal(reopened.getOrder(next).due_date, '');
  } finally {
    database?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
