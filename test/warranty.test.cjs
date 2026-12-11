const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');

test('registra a garantia pela entrega e mantém o histórico separado por aparelho', t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente' });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Modelo A', serial: 'ABC-123' });
  const otherDeviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Modelo A', serial: 'ABC-456' });
  const order = (device, reportedIssue) => desk.addOrder({ deviceId: device, reportedIssue, checklist: [], photos: [] });
  const id = order(deviceId, 'Tela quebrada');
  const followup = order(deviceId, 'Falha no toque');
  order(otherDeviceId, 'Outro reparo');
  assert.deepEqual(desk.findWarrantyDevices('abc-123').map(row => row.id), [deviceId]);
  assert.throws(() => desk.registerWarranty(id, { days: 30, coverage: 'Tela' }), /depois de marcar/);

  const answers = Object.fromEntries(desk.getOrder(id).exitItems.map(([key]) => [key, 'ok']));
  desk.setStatus(id, 'Pronta', answers);
  desk.setStatus(id, 'Entregue');
  database.prepare("UPDATE order_status_history SET created_at = '2020-02-28T12:00:00Z' WHERE order_id = ? AND status = 'Entregue'").run(id);
  assert.throws(() => desk.registerWarranty(id, { days: 0, coverage: 'Tela' }), /prazo/);
  desk.registerWarranty(id, { days: 30, coverage: 'Tela substituída' });
  assert.throws(() => desk.registerWarranty(id, { days: 60, coverage: 'Outra condição' }), /já tem/);
  assert.deepEqual(desk.orderWarranty(followup).orders.map(row => row.id), [followup, id]);
  const [, warranty] = desk.deviceHistory(deviceId).orders;
  const start = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date('2020-02-28T12:00:00Z'));
  assert.equal(warranty.starts_on, start);
  assert.equal(Date.parse(warranty.ends_on) - Date.parse(start), 30 * 86400000);
  assert.equal(warranty.coverage, 'Tela substituída');
  assert.equal(warranty.warrantyStatus, 'Encerrada');
  desk.setStatus(id, 'Em reparo');
  assert.equal(desk.deviceHistory(deviceId).orders[1].ends_on, warranty.ends_on);
});
