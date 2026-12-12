const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');

test('sugere diagnósticos por modelo e sintoma com médias de reparos concluídos', t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente privado' });
  const device = model => desk.addDevice({ customerId, category: 'Celular', model });
  const firstDevice = device('Modelo Á');
  const otherDevice = device('Modelo B');
  const order = (deviceId, reportedIssue) => desk.addOrder({ deviceId, reportedIssue, checklist: [], photos: [] });
  const first = order(firstDevice, 'Não carrega!');
  const second = order(firstDevice, 'Nao carrega');
  const otherModel = order(otherDevice, 'Não carrega');
  const query = order(firstDevice, 'NAO CARREGA');
  const replacement = desk.savePart({ sku: 'USB', name: 'Conector', minimum: 0 });
  desk.adjustStock({ partId: replacement, kind: 'entry', quantity: 4 });
  const input = { symptom: 'Não carrega', diagnosis: 'Conector solto', solution: 'Troca do conector', minutes: 30 };
  assert.throws(() => desk.saveRepairKnowledge(first, input), /concluir/);
  for (const [id, repair] of [[first, input], [second, { ...input, symptom: 'NAO CARREGA', minutes: 50 }], [otherModel, input]]) {
    desk.consumePart(id, { partId: replacement, quantity: 1 });
    const answers = Object.fromEntries(desk.getOrder(id).exitItems.map(([key]) => [key, 'ok']));
    desk.setStatus(id, 'Pronta', answers);
    desk.saveRepairKnowledge(id, repair);
  }
  const payment = desk.registerCardPayment(first, { method: 'pix', grossCents: 10000, costCents: 0 });
  desk.registerCardPayment(second, { method: 'cash', grossCents: 15000, costCents: 0 });
  let [match] = desk.repairKnowledge(query).suggestions;
  assert.deepEqual([match.occurrences, match.average_minutes, match.average_price, match.priced], [2, 40, 12500, 2]);
  assert.deepEqual(match.parts, [{ sku: 'USB', name: 'Conector', units: 1 }]);
  assert.equal(match.diagnosis, 'Conector solto');
  assert.equal(desk.repairKnowledge(query, 'Tela apagada').suggestions.length, 0);
  assert.equal(desk.repairKnowledge(first).suggestions[0].occurrences, 1);
  desk.voidCardPayment(first, payment, 'Corrigido');
  [match] = desk.repairKnowledge(query).suggestions;
  assert.deepEqual([match.average_price, match.priced], [15000, 1]);
  desk.setStatus(second, 'Em reparo');
  [match] = desk.repairKnowledge(query).suggestions;
  assert.deepEqual([match.occurrences, match.average_price, match.priced], [1, null, 0]);
});
