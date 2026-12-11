const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk, migrateServiceDesk } = require('../service-desk.cjs');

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

test('rastreia recebimentos por lote, permite seleção e restaura as origens no estorno', t => {
  const { desk, order } = fixture(t);
  const supplierId = desk.saveSupplier({ name: 'Distribuidora' });
  const partId = desk.savePart({ sku: 'T1', name: 'Tela', minimum: 5, supplierId });
  const purchaseId = desk.createPurchaseOrder({ supplierId, items: [{ partId, quantity: 5, expectedSuggested: 5 }] });
  const itemId = desk.purchaseOrders()[0].items[0].id;
  desk.receivePurchaseItem(itemId, { quantity: 2, expectedReceived: 0, lotCode: 'A1' });
  desk.receivePurchaseItem(itemId, { quantity: 3, expectedReceived: 2, lotCode: 'B1' });
  const [first, second] = desk.inventory().lots;
  const os = order();
  assert.throws(() => desk.consumePart(os, { partId, lotId: first.id, quantity: 3 }), /Saldo insuficiente no lote/);
  assert.equal(desk.inventory().parts[0].balance, 5);
  assert.deepEqual(desk.orderInventory(os).usage, []);

  const selected = desk.consumePart(os, { partId, lotId: second.id, quantity: 1 });
  assert.equal(desk.orderInventory(os).usage[0].code, 'B1');
  desk.reverseConsumption(os, selected);
  const fifo = desk.consumePart(os, { partId, quantity: 3 });
  const usage = desk.orderInventory(os).usage.filter(row => row.movement_id === fifo);
  assert.deepEqual(usage.map(row => [row.code, row.quantity, row.supplier, row.purchase_id]), [
    ['A1', 2, 'Distribuidora', purchaseId], ['B1', 1, 'Distribuidora', purchaseId],
  ]);
  assert.equal(usage[0].purchase_date, desk.purchaseOrders()[0].created_at);
  assert.deepEqual(desk.inventory().lots.map(row => [row.code, row.available]), [['B1', 2]]);
  desk.reverseConsumption(os, fifo);
  assert.deepEqual(desk.inventory().lots.map(row => [row.code, row.available]), [['A1', 2], ['B1', 3]]);
});

test('vincula o RMA à baixa da OS e preserva protocolo, histórico e saldo', t => {
  const { desk, order } = fixture(t);
  const supplierId = desk.saveSupplier({ name: 'Distribuidora' });
  const partId = desk.savePart({ sku: 'T1', name: 'Tela', minimum: 2, supplierId });
  desk.createPurchaseOrder({ supplierId, items: [{ partId, quantity: 2, expectedSuggested: 2 }] });
  desk.receivePurchaseItem(desk.purchaseOrders()[0].items[0].id, { quantity: 2, expectedReceived: 0 });
  const os = order();
  const other = order();
  const movement = desk.consumePart(os, { partId, quantity: 2 });
  const usageId = desk.orderInventory(os).usage[0].id;
  const request = { usageId, quantity: 2, reason: 'Falha no touch', protocol: 'R-101' };
  assert.throws(() => desk.openRMA(other, request), /baixa ativa/);
  const canceled = desk.openRMA(os, request);
  assert.throws(() => desk.openRMA(os, request), /excede/);
  assert.throws(() => desk.reverseConsumption(os, movement), /RMA/);
  desk.updateRMA(os, canceled, { status: 'Cancelado', protocol: 'R-101', resolution: 'Chamado duplicado' });
  const rma = desk.openRMA(os, request);
  assert.throws(() => desk.updateRMA(other, rma, { status: 'Em análise' }), /não encontrado/);
  desk.updateRMA(os, rma, { status: 'Em análise', protocol: 'R-102' });
  assert.throws(() => desk.updateRMA(os, rma, { status: 'Resolvido' }), /resolução/);
  desk.updateRMA(os, rma, { status: 'Resolvido', protocol: 'R-102', resolution: 'Crédito confirmado' });
  const [resolved] = desk.orderInventory(os).rmas;
  assert.equal(resolved.supplier, 'Distribuidora');
  assert.deepEqual(resolved.history.map(row => [row.status, row.protocol]), [
    ['Resolvido', 'R-102'], ['Em análise', 'R-102'], ['Aberto', 'R-101'],
  ]);
  assert.throws(() => desk.updateRMA(os, rma, { status: 'Aberto' }), /encerrado/);
  assert.equal(desk.inventory().parts[0].balance, 0);
});

test('migra saldos antigos sem atribuir fornecedor e permite estornar baixas anteriores', t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const old = createServiceDesk(database);
  const customerId = old.addCustomer({ name: 'Cliente' });
  const deviceId = old.addDevice({ customerId, category: 'Celular', model: 'Aparelho' });
  const os = old.addOrder({ deviceId, reportedIssue: 'Carga', checklist: [], photos: [] });
  const partId = old.savePart({ sku: 'T1', name: 'Tela', minimum: 0 });
  old.adjustStock({ partId, kind: 'entry', quantity: 4 });
  const movement = old.consumePart(os, { partId, quantity: 1 });
  database.exec('DROP TABLE stock_rma_history; DROP TABLE stock_rmas; DROP TABLE stock_lot_usage; DROP TABLE stock_lots;');
  database.exec("UPDATE app_settings SET value = '15' WHERE key = 'schema_version'");
  migrateServiceDesk(database);
  const desk = createServiceDesk(database);
  assert.deepEqual(createServiceDesk(database).inventory().lots.map(row => [row.available, row.entry_id, row.supplier]), [[3, null, null]]);
  assert.deepEqual(desk.orderInventory(os).usage, []);
  desk.reverseConsumption(os, movement);
  assert.equal(desk.inventory().lots.reduce((sum, row) => sum + row.available, 0), 4);
});
