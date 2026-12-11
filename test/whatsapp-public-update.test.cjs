const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');
const { createOrderPublication } = require('../order-publication.cjs');
const { createWhatsAppQueue, metaSender } = require('../whatsapp.cjs');

test('notifica somente alterações públicas confirmadas e cancela os resumos substituídos', async t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente', phone: '11999998888', whatsappConsent: true });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Teste' });
  const photo = { type: 'image/jpeg', bytes: Uint8Array.of(255, 216, 255, 217).buffer };
  const id = desk.addOrder({ deviceId, reportedIssue: 'Carga', intakeNotes: 'Informação interna', checklist: [], photos: [photo, photo] });
  const [one, two] = desk.getOrder(id).photos.map(item => item.id);

  const origin = 'https://fixture.example';
  let latest, reject;
  const publication = createOrderPublication(database, desk.getOrder, {
    origin,
    submit: async (_token, snapshot) => {
      if (reject) throw new Error('Hub indisponível');
      latest = snapshot;
      return { published: Boolean(snapshot) };
    },
  }, () => '/9j/2Q==');
  const events = () => desk.whatsappHistory(id).filter(row => row.status === 'Atualização pública da OS');

  await publication.change(id, { photoIds: [] });
  assert.equal(events().length, 0);
  reject = true;
  await assert.rejects(() => publication.change(id, { note: 'Falha de publicação', photoIds: [] }), /Hub indisponível/);
  assert.equal(events().length, 0);
  reject = false;

  const { url } = await publication.change(id, { note: 'Nota anterior', photoIds: [one] });
  await publication.change(id, { note: '  Testes\n concluídos  ', photoIds: [one, two] });
  const firstPublicAt = latest.publicUpdate.at;
  await publication.change(id, { note: 'Testes\n concluídos', photoIds: [two, one], includeName: true });
  assert.equal(latest.publicUpdate.at, firstPublicAt);
  assert.deepEqual(events().map(row => row.state), ['queued', 'canceled']);

  const requests = [];
  const sender = metaSender({
    WHATSAPP_ACCESS_TOKEN: 'fixture',
    WHATSAPP_PHONE_NUMBER_ID: '123',
    WHATSAPP_GRAPH_VERSION: 'v25.0',
    WHATSAPP_STATUS_TEMPLATE: 'estado_os',
    WHATSAPP_PORTAL_LINK_PREFIX: `${origin}/os/`,
    WHATSAPP_PUBLIC_UPDATE_TEMPLATE: 'atualizacao_os',
  }, async (_url, options) => {
    requests.push(JSON.parse(options.body).template);
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.fixture' }] }));
  });

  const queue = createWhatsAppQueue(database);
  await queue.deliverOne(sender);
  await queue.deliverOne(sender);
  assert.equal(await queue.deliverOne(sender), false);
  assert.deepEqual(requests.map(template => template.name), ['estado_os', 'atualizacao_os']);
  assert.deepEqual(requests[1].components[0].parameters.map(item => item.text), [
    'OS-000001', 'Testes concluídos. Há 2 fotos no acompanhamento.',
  ]);
  assert.equal(`${origin}/os/${requests[1].components[1].parameters[0].text}`, url);
  assert.equal(JSON.stringify(requests).includes('Informação interna'), false);
  assert.equal(database.prepare('SELECT count(*) AS count FROM whatsapp_outbox WHERE public_summary IS NOT NULL').get().count, 0);

  await publication.change(id, { note: 'Aviso a remover', photoIds: [one] });
  await publication.change(id, { photoIds: [] });
  assert.equal(await queue.deliverOne(sender), false);
  assert.equal(events()[0].state, 'canceled');

  await publication.change(id, { photoIds: [two] });
  assert.equal(await queue.deliverOne(sender), true);
  assert.equal(requests.at(-1).components[0].parameters[1].text, 'Há 1 foto no acompanhamento.');
  await publication.change(id, { note: 'Aviso antes de revogar', photoIds: [] });
  await publication.change(id, null);
  assert.equal(await queue.deliverOne(sender), false);
  assert.equal(events()[0].state, 'canceled');
});
