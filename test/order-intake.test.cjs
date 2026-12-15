const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createOrderPublication } = require('../order-publication.cjs');
const { createServiceDesk } = require('../service-desk.cjs');
const { openStorage } = require('../storage.cjs');

function fixture(t) {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  return { database, desk: createServiceDesk(database) };
}

const intake = { reportedIssue: 'Não carrega', checklist: [], photos: [] };
const newDevice = { category: 'Portátil', model: 'Modelo digitado livremente' };
const item = { description: 'Reparo no conector', kind: 'Mão de obra', quantity: 1, unitCents: 8000 };

test('abre OS no balcão e cadastra ou reaproveita os equipamentos na mesma ficha', t => {
  const { desk } = fixture(t);
  const request = { ...intake, newCustomer: { name: 'Cliente' }, newDevice, intakeMode: 'service' };
  assert.throws(() => desk.addOrder(request), /Confirme a autorização/);
  assert.throws(() => desk.addOrder({
    ...request, customerAuthorized: true, newDevice: { ...newDevice, model: '' },
  }), /marca e o modelo/);
  assert.equal(desk.list().customers.length, 0);

  const first = desk.addOrder({ ...request, customerAuthorized: true });
  assert.equal(desk.getOrder(first).status, 'Recebida');
  assert.equal(desk.getOrder(first).intake_mode, 'service');
  desk.setStatus(first, 'Em reparo');
  const { customers: [customer], devices: [device] } = desk.list();
  const second = desk.addOrder({
    ...intake, customerId: customer.id, newDevice: { ...newDevice, model: 'Segundo aparelho' }, intakeMode: 'quote',
  });
  assert.equal(desk.getOrder(second).model, 'Segundo aparelho');
  const third = desk.addOrder({ ...intake, customerId: customer.id, deviceId: device.id, intakeMode: 'quote' });
  assert.equal(desk.getOrder(third).model, newDevice.model);
  assert.equal(desk.list().devices.length, 2);
  assert.equal(desk.list().customers.length, 1);
  const other = desk.addCustomer({ name: 'Outro cliente' });
  assert.throws(() => desk.addOrder({ ...intake, customerId: other, deviceId: device.id }), /equipamento deste cliente/);
});

test('aguarda aprovação do orçamento e de alterações preservando as versões já aprovadas', async t => {
  const { database, desk } = fixture(t);
  const id = desk.addOrder({ ...intake, newCustomer: { name: 'Cliente' }, newDevice, intakeMode: 'quote' });
  assert.equal(desk.getOrder(id).status, 'Em diagnóstico');
  assert.throws(() => desk.setStatus(id, 'Em reparo'), /Aguarde a aprovação/);

  const estimate = desk.saveBudget(id, [item]);
  assert.equal(desk.getOrder(id).status, 'Aguardando aprovação');
  assert.throws(() => desk.setStatus(id, 'Em reparo'), /Aguarde a aprovação/);

  let published;
  const hub = {
    origin: 'https://fixture.example',
    submit: async (_token, snapshot) => { published = snapshot; },
    fetchBudget: async () => ({ ...published.budget, approvedAt: new Date().toISOString() }),
  };
  const publication = createOrderPublication(database, desk.getOrder, hub);
  await publication.change(id, { photoIds: [] });
  assert.equal(published.approvalWorkflow, true);
  await publication.refreshBudget(id);
  assert.equal(desk.getOrder(id).status, 'Em reparo');
  assert.throws(() => desk.saveBudget(id, [item], true), /Altere os itens/);

  const change = desk.saveBudget(id, [{ ...item, unitCents: 10000 }], true);
  assert.equal(change.supersedes, estimate.revision);
  assert.equal(desk.getOrder(id).status, 'Aguardando aprovação');
  assert.throws(() => desk.setStatus(id, 'Pronta'), /Aguarde a aprovação/);
  await publication.change(id, { photoIds: [] });
  await publication.refreshBudget(id);
  assert.equal(desk.getOrder(id).status, 'Em reparo');
  assert.equal(desk.getOrder(id).budget.totalCents, 10000);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM order_budgets WHERE approved_at IS NOT NULL').get().count, 2);
});
