const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');

test('agrega ordens e conta cada conclusão apenas na primeira liberação', t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const empty = desk.dashboard();
  assert.equal(empty.metrics.inProgress, 0);
  assert.equal(empty.metrics.scheduled, 0);
  assert.deepEqual(empty.activity, []);
  assert.deepEqual(empty.recent, []);

  const customerId = desk.addCustomer({ name: 'Cliente' });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Modelo' });
  const order = { deviceId, reportedIssue: 'Não liga', checklist: [], photos: [] };
  const today = empty.metrics.today;
  const overdue = database.prepare("SELECT date(?, '-1 day') AS day").get(today).day;
  const awaiting = desk.addOrder({ ...order, dueDate: today });
  desk.setStatus(awaiting, 'Aguardando aprovação');
  desk.addOrder({ ...order, dueDate: overdue });
  desk.addOrder(order);
  const completed = desk.addOrder(order);
  const answers = Object.fromEntries(desk.getOrder(completed).exitItems.map(([key]) => [key, 'ok']));
  desk.setStatus(completed, 'Pronta', answers);
  desk.setStatus(completed, 'Entregue');
  desk.setStatus(completed, 'Em reparo');
  desk.setStatus(completed, 'Pronta', answers);
  const canceled = desk.addOrder({ ...order, dueDate: today });
  desk.setStatus(canceled, 'Cancelada');

  const snapshot = desk.dashboard();
  assert.deepEqual({ ...snapshot.metrics }, { today, inProgress: 3, awaitingApproval: 1, ready: 1, scheduled: 2, onTime: 1 });
  assert.deepEqual(snapshot.activity.map(row => ({...row})), [{ day: today, opened: 5, completed: 1 }]);
  assert.equal(snapshot.recent[0].id, canceled);
  assert.equal(snapshot.recent[1].status, 'Pronta');

  database.prepare("UPDATE order_status_history SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-100 days') WHERE order_id = ? AND id = (SELECT min(id) FROM order_status_history WHERE order_id = ? AND status = 'Pronta')").run(completed, completed);
  assert.equal(desk.dashboard().activity.find(row => row.day === today).completed, 0);
});
