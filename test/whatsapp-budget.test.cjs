const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');
const { createOrderPublication } = require('../order-publication.cjs');
const { createWhatsAppQueue, metaSender } = require('../whatsapp.cjs');

test('envia só o orçamento publicado mais recente e confirma a aprovação uma vez', async t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente', phone: '11999998888', whatsappConsent: true });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Teste' });
  const id = desk.addOrder({ deviceId, reportedIssue: 'Carga', checklist: [], photos: [] });
  const origin = 'https://fixture.example';
  let budget;
  const publication = createOrderPublication(database, desk.getOrder, {
    origin,
    submit: async (_token, snapshot) => {
      if (snapshot) budget = snapshot.budget;
      return { budget };
    },
    fetchBudget: async () => budget,
  });

  const items = [{ description: 'Conector', kind: 'Peça', quantity: 1, unitCents: 19550 }];
  desk.saveBudget(id, items);
  assert.equal(desk.whatsappHistory(id).filter(row => row.status === 'Orçamento disponível').length, 0);
  const { url } = await publication.change(id, { photoIds: [] });
  desk.saveBudget(id, [{ ...items[0], unitCents: 20000 }]);
  await publication.change(id, { photoIds: [] });
  await publication.change(id, { photoIds: [] });

  const observed = [];
  const send = metaSender({
    WHATSAPP_ACCESS_TOKEN: 'fixture',
    WHATSAPP_PHONE_NUMBER_ID: '123',
    WHATSAPP_GRAPH_VERSION: 'v25.0',
    WHATSAPP_STATUS_TEMPLATE: 'status_os',
    WHATSAPP_PORTAL_TEMPLATE: 'portal_os',
    WHATSAPP_PORTAL_LINK_PREFIX: `${origin}/os/`,
    WHATSAPP_BUDGET_TEMPLATE: 'novo_orcamento',
    WHATSAPP_BUDGET_APPROVED_TEMPLATE: 'aprovado',
  }, async (_url, options) => {
    observed.push(JSON.parse(options.body).template);
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.fixture' }] }));
  });

  const queue = createWhatsAppQueue(database);
  await queue.deliverOne(send);
  await queue.deliverOne(send);
  assert.equal(await queue.deliverOne(send), false);
  assert.deepEqual(observed.map(message => message.name), ['status_os', 'novo_orcamento']);
  const link = observed[1].components[1].parameters[0].text;
  assert.equal(`${origin}/os/${link}`, url);
  assert.equal(observed[1].components[0].parameters[1].text.replace(/\s+/g, ' '), 'R$ 200,00');

  budget = { ...budget, approvedAt: new Date().toISOString() };
  assert.equal(await publication.pollBudget(), true);
  assert.equal(await publication.pollBudget(Date.now() + 61_000), false);
  await publication.refreshBudget(id);
  await publication.change(id, { photoIds: [] });
  assert.equal(desk.getOrder(id).budget.approvedAt, budget.approvedAt);
  await queue.deliverOne(send);
  assert.equal(await queue.deliverOne(send), false);
  assert.equal(observed[2].name, 'aprovado');
  assert.equal(observed[2].components.length, 1);
  assert.equal(desk.whatsappHistory(id).filter(row => row.status === 'Orçamento aprovado').length, 1);
});

test('mantém os avisos indisponíveis por falta de modelo sem atrasar status e preserva confirmação na revogação', async t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente', phone: '11999998888', whatsappConsent: true });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Teste' });
  const id = desk.addOrder({ deviceId, reportedIssue: 'Carga', checklist: [], photos: [] });
  const draft = desk.saveBudget(id, [{ description: 'Serviço', kind: 'Mão de obra', quantity: 1, unitCents: 20000 }]);
  const approval = { ...draft, approvedAt: new Date().toISOString() };
  const publication = createOrderPublication(database, desk.getOrder,
    { origin: 'https://fixture.example', submit: async () => ({ budget: approval }) });
  await publication.change(id, { photoIds: [] });
  desk.setStatus(id, 'Em diagnóstico');
  const queue = createWhatsAppQueue(database);
  const observed = [];
  const statusOnly = async ({ status }) => {
    observed.push(status);
    return { state: 'accepted' };
  };
  await queue.deliverOne(statusOnly);
  await queue.deliverOne(statusOnly);
  assert.equal(await queue.deliverOne(statusOnly), false);
  assert.deepEqual(observed, ['Recebida', 'Em diagnóstico']);
  await publication.change(id, null);
  const history = queue.history(id);
  assert.equal(history.find(event => event.status === 'Orçamento disponível').state, 'canceled');
  assert.equal(history.find(event => event.status === 'Orçamento aprovado').state, 'queued');
});
