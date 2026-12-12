const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { createBudgetApprovalHandler } = require('../portal/approve-budget.cjs');
const { createPublicationHandler } = require('../portal/publish.cjs');
const { createPublicOrderHandler } = require('../portal/public-order.cjs');
const { createOrderPublication, portalClient } = require('../order-publication.cjs');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');

test('aprova a revisão exibida, preserva o valor e registra a decisão após revogar', async t => {
  const stored = new Map();
  const storage = {
    publish: async (key, value) => {
      const previous = stored.get(key);
      if (previous?.revoked) return 0;
      if (previous?.budget?.approvedAt && previous.budget.revision !== value.budget?.revision) return 2;
      stored.set(key, { ...value, budget: previous?.budget?.approvedAt ? previous.budget : value.budget });
      return 1;
    },
    revoke: async key => {
      const saved = stored.get(key)?.budget;
      const budget = saved?.approvedAt ? saved : null;
      stored.set(key, { revoked: true, budget });
      return budget;
    },
    readBudget: async key => stored.get(key)?.budget,
    approve: async (key, revision, now, accepted) => {
      const order = stored.get(key);
      if (!order?.published || order.revoked) return 'not_found';
      if (order.budget?.revision !== revision) return 'changed';
      if (accepted.some(index => !order.budget.items[index - 1]?.optional)) return 'changed';
      if (order.budget.approvedAt && JSON.stringify(order.budget.accepted ?? []) !== JSON.stringify(accepted)) {
        return 'changed';
      }
      order.budget.accepted = accepted;
      order.budget.approvedAt ??= now;
      return order.budget;
    },
  };
  const env = { BANCADA_PORTAL_URL: 'https://fixture.example', BANCADA_PORTAL_PUBLICATION_TOKEN: 'f'.repeat(32) };
  const lookup = createPublicOrderHandler(async key => stored.get(key));
  const publish = createPublicationHandler(env, storage);
  const approve = createBudgetApprovalHandler(env, storage);
  const server = createServer((request, response) => {
    const handler = request.url.startsWith('/api/publish-order') ? publish : request.url.startsWith('/api/approve-budget') ? approve : lookup;
    void handler(request, response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente' });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Teste' });
  const id = desk.addOrder({ deviceId, reportedIssue: 'Carga', checklist: [], photos: [] });
  const parts = [{ description: 'Conector', kind: 'Peça', quantity: 2, unitCents: 12550 }];
  const labor = [{ description: 'Solda', kind: 'Mão de obra', quantity: 1, unitCents: 15000 }];
  const previous = desk.saveBudget(id, parts);
  assert.equal(desk.saveBudget(id, parts).revision, previous.revision);
  assert.throws(() => desk.saveBudget(id, [{ ...parts[0], unitCents: -1 }]), /Confira/);

  const client = portalClient(env, (url, options) => fetch(base + url.pathname, options));
  const publication = createOrderPublication(database, desk.getOrder, client);
  const link = (await publication.change(id, { photoIds: [] })).url;
  const token = new URL(link).pathname.split('/').pop();
  const addons = [
    { description: 'Película', kind: 'Peça', quantity: 1, unitCents: 3500, optional: true },
    { description: 'Limpeza interna', kind: 'Mão de obra', quantity: 1, unitCents: 3000, optional: true },
  ];
  assert.throws(() => desk.saveBudget(id, addons), /Confira/);
  const current = desk.saveBudget(id, [...parts, ...labor, ...addons]);
  assert.equal(current.totalCents, 40100);
  await publication.change(id, { photoIds: [] });

  const approveRevision = (revision, accepted = [3]) => fetch(base + '/api/approve-budget', {
    method: 'POST',
    body: JSON.stringify({ token, revision, totalCents: 1, accepted }),
    headers: { 'Content-Type': 'application/json' },
  });

  assert.equal((await approveRevision(previous.revision)).status, 409);
  assert.equal((await approveRevision(current.revision, [3, 3])).status, 400);
  assert.equal((await approveRevision(current.revision, [2])).status, 409);
  const first = (await (await approveRevision(current.revision)).json()).budget;
  assert.ok(first.approvedAt);
  assert.equal(first.totalCents, 43600);
  assert.deepEqual(first.accepted, [3]);
  assert.equal((await approveRevision(current.revision, [4])).status, 409);
  const repeated = (await (await approveRevision(current.revision)).json()).budget;
  assert.equal(first.approvedAt, repeated.approvedAt);

  desk.saveBudget(id, labor);
  await assert.rejects(() => publication.change(id, { photoIds: [] }), /cliente aprovou/);
  await publication.change(id, null);
  assert.equal((await approveRevision(current.revision)).status, 404);
  assert.equal(desk.getOrder(id).budget.revision, current.revision);
  assert.equal(desk.getOrder(id).budget.approvedAt, first.approvedAt);
  assert.deepEqual(desk.getOrder(id).budget.accepted, [3]);
  assert.equal(desk.getOrder(id).budget.totalCents, 43600);
  assert.throws(() => desk.saveBudget(id, labor), /orçamento aprovado/);
});
