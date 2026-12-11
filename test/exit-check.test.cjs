const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');

function fixture(t, filename = ':memory:') {
  const database = openStorage(filename);
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente de teste' });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Modelo de teste' });
  const id = desk.addOrder({ deviceId, reportedIssue: 'Falha na carga', checklist: [], photos: [] });
  const answers = Object.fromEntries(desk.getOrder(id).exitItems.map(([key]) => [key, 'ok']));
  answers.screenProtector = 'na';
  return { database, desk, id, answers };
}

test('bloqueia retirada e entrega sem a conferência de saída', t => {
  const { desk, id, answers } = fixture(t);
  assert.throws(() => desk.setStatus(id, 'Pronta'), /checklist de saída/);
  assert.throws(() => desk.setStatus(id, 'Pronta', { ...answers, charge: 'pendente' }), /checklist de saída/);
  assert.throws(() => desk.setStatus(id, 'Entregue', answers), /pronta para retirada/);
  assert.equal(desk.getOrder(id).status, 'Recebida');
  assert.equal(desk.getOrder(id).history.length, 1);
});

test('registra a conferência, permite a entrega e exige nova conferência após reabertura', t => {
  const { desk, id, answers } = fixture(t);
  desk.setStatus(id, 'Pronta', answers);
  assert.deepEqual(desk.getOrder(id).exitCheck.answers, answers);
  desk.setStatus(id, 'Pronta');
  desk.setStatus(id, 'Entregue');
  assert.deepEqual(desk.getOrder(id).exitCheck.answers, answers);
  assert.equal(desk.getOrder(id).history.length, 3);

  desk.setStatus(id, 'Em reparo');
  assert.equal(desk.getOrder(id).exitCheck, null);
  assert.throws(() => desk.setStatus(id, 'Pronta'), /checklist de saída/);
  desk.setStatus(id, 'Pronta', answers);
  assert.equal(desk.getOrder(id).status, 'Pronta');
});

test('migra uma base anterior e pede conferência para entregar uma ordem já pronta', t => {
  const directory = mkdtempSync(join(tmpdir(), 'bancada-exit-'));
  const filename = join(directory, 'bancada.sqlite');
  const { database, id, answers } = fixture(t, filename);
  database.exec(`
    DROP TABLE order_exit_checks;
    UPDATE app_settings SET value = '2' WHERE key = 'schema_version';
    UPDATE service_orders SET status = 'Pronta';
    INSERT INTO order_status_history (order_id, status) SELECT id, 'Pronta' FROM service_orders;
  `);

  const upgraded = openStorage(filename);
  t.after(() => {
    upgraded.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const desk = createServiceDesk(upgraded);
  assert.equal(desk.getOrder(id).status, 'Pronta');
  assert.equal(desk.getOrder(id).history.length, 2);
  assert.throws(() => desk.setStatus(id, 'Entregue'), /checklist de saída/);
  desk.setStatus(id, 'Entregue', answers);
  assert.deepEqual(desk.getOrder(id).exitCheck.answers, answers);
});
