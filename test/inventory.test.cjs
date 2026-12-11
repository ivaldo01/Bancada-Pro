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
  assert.deepEqual({ ...parts[0] }, { id, sku: 'TELA-B', name: 'Tela revisada', minimum: 3, balance: 4, supplier_id: null, supplier: null });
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

test('cruza mínimo, saldo e pendências de OS e agrupa a cotação por fornecedor', t => {
  const { desk, order } = fixture(t);
  const supplierId = desk.saveSupplier({ name: 'Distribuidora', phone: '(11) 99999-0000' });
  assert.throws(() => desk.saveSupplier({ name: 'distribuidora' }), /mesmo nome|esse nome/);
  const first = desk.savePart({ sku: 'C1', name: 'Conector', minimum: 3, supplierId });
  const second = desk.savePart({ sku: 'T1', name: 'Tela', minimum: 2, supplierId });
  desk.savePart({ sku: 'B1', name: 'Bateria', minimum: 1 });
  desk.adjustStock({ partId: first, kind: 'entry', quantity: 4 });
  const waiting = order();
  const another = order();
  const diagnosed = order();
  desk.setStatus(waiting, 'Aguardando peça');
  desk.setStatus(another, 'Aguardando peça');
  desk.setPartNeed(waiting, { partId: first, quantity: 2 });
  desk.setPartNeed(another, { partId: first, quantity: 3 });
  desk.setPartNeed(diagnosed, { partId: first, quantity: 99 });

  const purchases = desk.inventory().purchases;
  assert.deepEqual(purchases.map(group => [group.id, group.items.map(item => [item.sku, item.waiting, item.suggested])]), [
    [supplierId, [['C1', 5, 4], ['T1', 0, 2]]],
    [null, [['B1', 0, 1]]],
  ]);
  const message = desk.purchaseMessage(supplierId);
  assert.equal(message.phone, '5511999990000');
  assert.match(message.text, /4 × Conector \(C1\)/);
  assert.match(message.text, /2 × Tela \(T1\)/);
  assert.doesNotMatch(message.text, /Bateria|Cliente|OS-/);
  desk.adjustStock({ partId: second, kind: 'entry', quantity: 3 });
  assert.doesNotMatch(desk.purchaseMessage(supplierId).text, /Tela/);
});

test('a baixa reduz pendências da OS e o estorno repõe apenas as unidades atendidas', t => {
  const { desk, order } = fixture(t);
  const id = desk.savePart({ sku: 'CON', name: 'Conector', minimum: 0 });
  desk.adjustStock({ partId: id, kind: 'entry', quantity: 6 });
  const service = order();
  desk.setPartNeed(service, { partId: id, quantity: 2 });
  const movement = desk.consumePart(service, { partId: id, quantity: 3 });
  assert.equal(desk.orderInventory(service).needs.length, 0);
  desk.reverseConsumption(service, movement);
  desk.reverseConsumption(service, movement);
  assert.equal(desk.orderInventory(service).needs[0].quantity, 2);
  desk.setPartNeed(service, { partId: id, quantity: 0 });
  assert.equal(desk.orderInventory(service).needs.length, 0);
});

test('desconta pedidos em aberto e transforma recebimentos parciais em entradas rastreáveis', t => {
  const { desk, order } = fixture(t);
  const supplierId = desk.saveSupplier({ name: 'Distribuidora', phone: '11999990000' });
  const partId = desk.savePart({ sku: 'C1', name: 'Conector', minimum: 2, supplierId });
  const os = order();
  desk.setStatus(os, 'Aguardando peça');
  desk.setPartNeed(os, { partId, quantity: 4 });
  desk.adjustStock({ partId, kind: 'entry', quantity: 1 });
  const request = { supplierId, reference: 'Cotação 91', items: [{ partId, quantity: 4, expectedSuggested: 5 }] };
  const id = desk.createPurchaseOrder(request);
  assert.throws(() => desk.createPurchaseOrder(request), /lista de compras mudou/);
  assert.deepEqual(desk.inventory().purchases[0].items.map(item => [item.on_order, item.suggested]), [[4, 1]]);
  const itemId = desk.purchaseOrders()[0].items[0].id;
  assert.throws(() => desk.receivePurchaseItem(itemId, { quantity: 5, expectedReceived: 0 }), /excede/);
  desk.receivePurchaseItem(itemId, { quantity: 2, expectedReceived: 0 });
  assert.throws(() => desk.receivePurchaseItem(itemId, { quantity: 2, expectedReceived: 0 }), /já foi atualizado/);
  const inventory = desk.inventory();
  assert.equal(inventory.parts[0].balance, 3);
  assert.equal(inventory.movements[0].purchase_id, id);
  assert.equal(inventory.movements[0].delta, 2);
  assert.deepEqual(inventory.purchases[0].items.map(item => [item.on_order, item.suggested]), [[2, 1]]);
  assert.match(desk.purchaseOrderMessage(id).text, /2 × Conector/);

  desk.cancelPurchaseOrder(id);
  desk.cancelPurchaseOrder(id);
  assert.equal(desk.inventory().parts[0].balance, 3);
  assert.equal(desk.inventory().purchases[0].items[0].suggested, 3);
  assert.equal(desk.purchaseOrders()[0].received, 2);
  assert.throws(() => desk.receivePurchaseItem(itemId, { quantity: 1, expectedReceived: 2 }), /não está aberto/);
});

test('receber o pedido integralmente zera a pendência e preserva as OS aguardando consumo', t => {
  const { desk, order } = fixture(t);
  const supplierId = desk.saveSupplier({ name: 'Fornecedor' });
  const partId = desk.savePart({ sku: 'C1', name: 'Conector', minimum: 0, supplierId });
  const os = order();
  desk.setStatus(os, 'Aguardando peça');
  desk.setPartNeed(os, { partId, quantity: 2 });
  const id = desk.createPurchaseOrder({ supplierId, items: [{ partId, quantity: 2, expectedSuggested: 2 }] });
  const itemId = desk.purchaseOrders()[0].items[0].id;
  desk.receivePurchaseItem(itemId, { quantity: 2, expectedReceived: 0 });
  assert.equal(desk.purchaseOrders()[0].pending, 0);
  assert.deepEqual(desk.inventory().purchases, []);
  assert.equal(desk.orderInventory(os).needs[0].quantity, 2);
  assert.throws(() => desk.cancelPurchaseOrder(id), /recebido por completo/);
});
