const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');

function fixture(t) {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente' });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Aparelho' });
  const order = () => desk.addOrder({ deviceId, reportedIssue: 'Carga', checklist: [], photos: [] });
  return { desk, order };
}

test('normaliza o código, preserva o saldo ao editar e rejeita saídas abaixo de zero', t => {
  const { desk } = fixture(t);
  const id = desk.savePart({ sku: ' tela-a ', name: 'Tela', minimum: 2 });
  assert.throws(() => desk.savePart({ sku: 'TELA-A', name: 'Duplicada', minimum: 0 }), /com esse código/);
  assert.throws(() => desk.adjustStock({ partId: id, kind: 'entry', quantity: 1.5 }), /número inteiro/);
  desk.adjustStock({ partId: id, kind: 'entry', quantity: 6 });
  desk.adjustStock({ partId: id, kind: 'exit', quantity: 2, note: 'Ajuste físico' });
  desk.savePart({ id, sku: 'tela-b', name: 'Tela revisada', minimum: 3 });
  assert.throws(() => desk.adjustStock({ partId: id, kind: 'exit', quantity: 5 }), /Saldo insuficiente/);
  const { parts, movements } = desk.inventory();
  assert.deepEqual({ ...parts[0] }, { id, sku: 'TELA-B', name: 'Tela revisada', minimum: 3, balance: 4 });
  assert.deepEqual(movements.map(item => [item.delta, item.balance_after]), [[-2, 4], [6, 6]]);
});

test('vincula o consumo à OS e estorna a mesma baixa apenas uma vez', t => {
  const { desk, order } = fixture(t);
  const id = desk.savePart({ sku: 'CONECTOR', name: 'Conector', minimum: 1 });
  const first = order();
  const second = order();
  desk.adjustStock({ partId: id, kind: 'entry', quantity: 4 });
  const movement = desk.consumePart(first, { partId: id, quantity: 3 });
  assert.equal(desk.inventory().parts[0].balance, 1);
  assert.throws(() => desk.consumePart(second, { partId: id, quantity: 2 }), /Saldo insuficiente/);
  assert.throws(() => desk.reverseConsumption(second, movement), /Baixa não encontrada/);
  const reversal = desk.reverseConsumption(first, movement);
  assert.equal(desk.reverseConsumption(first, movement), reversal);
  const history = desk.orderInventory(first).movements;
  assert.deepEqual(history.map(item => [item.kind, item.order_id, item.delta]), [
    ['reversal', first, 3], ['consumption', first, -3],
  ]);
  assert.equal(history[1].reversed_by, reversal);
  assert.equal(desk.inventory().parts[0].balance, 4);
  assert.deepEqual(desk.orderInventory(second).movements, []);
  desk.setStatus(first, 'Cancelada');
  assert.throws(() => desk.consumePart(first, { partId: id, quantity: 1 }), /Reabra a OS/);
});
