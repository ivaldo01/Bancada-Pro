const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');
const { createStoreBrand } = require('../store-brand.cjs');
const { createOrderPublication } = require('../order-publication.cjs');
const { projectSnapshot } = require('../portal/public-order.cjs');

test('publica apenas a marca configurada e retorna à identidade padrão ao remover', async t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const logo = 'iVBORw0KGgo=';
  const brand = createStoreBrand(database, () => logo);
  assert.equal(brand.get(), null);
  assert.throws(() => brand.save({ name: 'X'.repeat(81) }), /80 caracteres/);
  assert.throws(() => brand.save({ name: 'Loja', image: 'data:image/svg+xml,<svg>' }), /PNG ou JPEG/);
  assert.deepEqual(brand.save({ name: ' Loja Centro ', image: new ArrayBuffer(10), privateField: 'ignored' }), {
    name: 'Loja Centro', logo,
  });
  assert.deepEqual(brand.save({ name: 'Loja Centro' }), { name: 'Loja Centro', logo });
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente' });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Teste' });
  const id = desk.addOrder({ deviceId, reportedIssue: 'Tela', checklist: [], photos: [] });
  let publicOrder;
  const hub = { origin: 'https://hub.example', submit: async (_token, snapshot) => { publicOrder = projectSnapshot(snapshot); } };
  const publication = createOrderPublication(database, desk.getOrder, hub, null, brand.get);
  await publication.change(id, { photoIds: [] });
  assert.deepEqual(publicOrder.brand, { name: 'Loja Centro', logo });
  assert.equal(brand.save({ name: '', removeLogo: true }), null);
  assert.deepEqual(publicOrder.brand, { name: 'Loja Centro', logo });
  await publication.change(id, { photoIds: [] });
  assert.equal(publicOrder.brand, undefined);
});
