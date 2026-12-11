const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');

test('preserva a taxa aplicada e calcula líquido e lucro em centavos', t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente' });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Aparelho' });
  const order = () => desk.addOrder({ deviceId, reportedIssue: 'Carga', checklist: [], photos: [] });
  const id = order();
  const second = order();
  desk.saveCardRate({ terminal: 'Balcão', installments: 1, feeBps: 125 });
  desk.saveCardRate({ terminal: 'Balcão', installments: 3, feeBps: 349 });
  const rateId = desk.cardFinance().rates[1].id;
  const input = { rateId, expectedFeeBps: 349, grossCents: 19990, costCents: 7000 };
  const paymentId = desk.registerCardPayment(id, input);
  assert.throws(() => desk.registerCardPayment(id, input), /pagamento ativo/);
  desk.saveCardRate({ terminal: 'Balcão', installments: 3, feeBps: 500 });
  assert.throws(() => desk.registerCardPayment(second, input), /taxa mudou/);
  assert.equal(desk.cardFinance().rates[0].fee_bps, 125);
  const [saved] = desk.orderCardPayments(id).payments;
  assert.deepEqual([saved.fee_bps, saved.fee_cents, saved.net_cents, saved.profit_cents], [349, 698, 19292, 12292]);
  assert.throws(() => desk.voidCardPayment(second, paymentId, 'Correção'), /não encontrado/);
  desk.voidCardPayment(id, paymentId, 'Correção de valor');
  assert.throws(() => desk.voidCardPayment(id, paymentId, 'Correção'), /não encontrado/);
  desk.registerCardPayment(id, { ...input, expectedFeeBps: 500, grossCents: 10, costCents: 20 });
  const [active, voided] = desk.cardFinance().payments;
  assert.equal(active.fee_cents, 1);
  assert.equal(active.profit_cents, -11);
  assert.equal(voided.void_reason, 'Correção de valor');

  desk.setStatus(second, 'Cancelada');
  assert.throws(() => desk.registerCardPayment(second, { ...input, expectedFeeBps: 500 }), /cancelada/);
});
