const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { createPublicationHandler } = require('../portal/publish.cjs');
const { createPublicOrderHandler } = require('../portal/public-order.cjs');
const { openStorage } = require('../storage.cjs');
const { createOrderPublication, portalClient } = require('../order-publication.cjs');
const { createServiceDesk } = require('../service-desk.cjs');

test('publica somente os campos selecionados e invalida o link ao revogar', async t => {
  const env = { BANCADA_PORTAL_URL: 'https://fixture.example', BANCADA_PORTAL_PUBLICATION_TOKEN: 'f'.repeat(32) };
  const stored = new Map();
  const put = createPublicationHandler(env, {
    publish: async (key, value) => {
      if (stored.get(key) === 'revoked') return 0;
      stored.set(key, value);
      return 1;
    },
    revoke: async key => stored.set(key, 'revoked'),
  });
  const get = createPublicOrderHandler(async key => stored.get(key));
  const server = createServer((request, response) => {
    const handler = request.url.startsWith('/api/publish-order') ? put : get;
    void handler(request, response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = portalClient(env, (url, options) => fetch(base + url.pathname, options));

  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Maria da Silva', phone: '11999998888' });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Teste', imei: 'privado' });
  const input = {
    deviceId, reportedIssue: 'Diagnóstico interno', intakeNotes: 'Nota privada', checklist: ['Liga'],
    photos: [{ type: 'image/jpeg', bytes: Uint8Array.of(255, 216, 255, 217).buffer }],
  };
  const id = desk.addOrder(input);
  const unrelatedPhoto = desk.getOrder(desk.addOrder(input)).photos[0].id;
  const photoId = desk.getOrder(id).photos[0].id;
  const publication = createOrderPublication(database, desk.getOrder, client, () => '/9j/2Q==');
  await assert.rejects(() => publication.change(id, { photoIds: [unrelatedPhoto] }), /fotos selecionadas/);

  const first = await publication.change(id, { note: 'Testes em andamento.', includeName: true, photoIds: [photoId] });
  const firstToken = new URL(first.url).pathname.split('/').pop();
  const publicUrl = token => `${base}/api/public-order?token=${token}`;
  const { order } = await (await fetch(publicUrl(firstToken))).json();
  assert.equal(order.customerLabel, 'Maria');
  assert.equal(order.publicUpdate.text, 'Testes em andamento.');
  assert.deepEqual(order.photos, ['/9j/2Q==']);
  assert.equal(Object.hasOwn(order, 'intakeNotes'), false);
  assert.equal(Object.hasOwn(order, 'imei'), false);
  assert.equal(Object.hasOwn(order, 'phone'), false);
  assert.equal(JSON.stringify(order).includes('Diagnóstico interno'), false);

  const second = await publication.change(id, { photoIds: [] });
  assert.equal(second.url, first.url);
  const updated = (await (await fetch(publicUrl(firstToken))).json()).order;
  assert.equal(updated.customerLabel, '');
  assert.equal(updated.publicUpdate, null);
  assert.equal(Object.hasOwn(updated, 'photos'), false);

  await publication.change(id, null);
  assert.equal((await fetch(publicUrl(firstToken))).status, 404);
  assert.equal((await fetch(base + '/api/publish-order', { method: 'PUT' })).status, 403);
  const third = await publication.change(id, { photoIds: [] });
  assert.notEqual(third.url, first.url);
  await assert.rejects(() => client.submit(firstToken, { ...order, published: true }), /não confirmou/);
  assert.equal((await fetch(publicUrl(firstToken))).status, 404);
});

test('mantém a última confirmação quando o hub não responde e bloqueia operações concorrentes', async t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente' });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Teste' });
  const id = desk.addOrder({ deviceId, reportedIssue: 'Carga', checklist: [], photos: [] });
  const client = { origin: 'https://fixture.example' };
  let finish;
  client.submit = () => new Promise(resolve => { finish = resolve; });
  const publication = createOrderPublication(database, desk.getOrder, client);
  const waiting = publication.change(id, { photoIds: [] });
  await assert.rejects(() => publication.change(id, null), /atualização em andamento/);
  finish();
  const confirmed = await waiting;
  client.submit = async () => { throw new Error('Hub indisponível'); };
  await assert.rejects(() => publication.change(id, null), /Hub indisponível/);
  assert.equal(publication.details(id).url, confirmed.url);
});
