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

test('soma pagamentos ativos por mês e mantém receita sem classificação separada', t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente' });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Modelo' });
  const order = () => desk.addOrder({ deviceId, reportedIssue: 'Tela', checklist: [], photos: [] });
  const today = desk.dashboard().metrics.today;
  const grossCents = 10000;
  const costCents = 1000;
  const id = order();
  const base = { method: 'pix', grossCents, costCents };
  assert.throws(() => desk.registerCardPayment(id, { ...base, partsCents: grossCents + 1 }), /peças/);
  desk.registerCardPayment(id, { ...base, partsCents: 3500 });
  desk.registerCardPayment(order(), { ...base, partsCents: 0 });
  const older = desk.registerCardPayment(order(), base);
  const previous = database.prepare("SELECT date(?, 'start of month', '-1 month') AS day").get(today).day;
  database.prepare("UPDATE card_payments SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', ?, 'utc') WHERE id = ?")
    .run(previous + ' 12:00:00', older);
  const canceled = order();
  const voided = desk.registerCardPayment(canceled, base);
  desk.voidCardPayment(canceled, voided, 'Correção');
  desk.addCashMovement({ kind: 'entry', amountCents: 500, description: 'Fundo de troco' });

  assert.deepEqual(desk.dashboard().paymentMonths.map(row => ({ ...row })), [
    { month: today.slice(0, 7), count: 2, gross: 20000, fees: 0, net: 20000,
      profit: 18000, parts: 3500, services: 16500, unclassified: 0 },
    { month: previous.slice(0, 7), count: 1, gross: 10000, fees: 0, net: 10000,
      profit: 9000, parts: 0, services: 0, unclassified: 10000 },
  ]);
});
