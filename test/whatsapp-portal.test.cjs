const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');
const { createOrderPublication } = require('../order-publication.cjs');
const { createWhatsAppQueue, metaSender } = require('../whatsapp.cjs');

function register(desk) {
  const customerId = desk.addCustomer({ name: 'Cliente', phone: '11999998888', whatsappConsent: true });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Teste' });
  return desk.addOrder({ deviceId, reportedIssue: 'Carga', checklist: [], photos: [] });
}

test('envia o link uma vez por publicação ativa, sem bloquear avisos de status', async t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const queue = createWhatsAppQueue(database);
  const id = register(desk);
  const origin = 'https://fixture.example';
  const publication = createOrderPublication(database, desk.getOrder, { origin, submit: async () => {} });
  const first = await publication.change(id, { photoIds: [] });
  await publication.change(id, { note: 'Atualização pública', photoIds: [] });
  desk.setStatus(id, 'Em diagnóstico');

  const observed = [];
  const statusOnly = async event => {
    observed.push(event.status);
    return { state: 'accepted', providerId: 'wamid.status' };
  };
  await queue.deliverOne(statusOnly);
  await queue.deliverOne(statusOnly);
  assert.deepEqual(observed, ['Recebida', 'Em diagnóstico']);
  assert.equal(await queue.deliverOne(statusOnly), false);
  assert.equal(queue.history(id).filter(row => row.status === 'Link de acompanhamento').length, 1);

  let sent = 0;
  let expectedUrl = first.url;
  const sender = metaSender({
    WHATSAPP_PHONE_NUMBER_ID: '123',
    WHATSAPP_ACCESS_TOKEN: 'fixture',
    WHATSAPP_GRAPH_VERSION: 'v25.0',
    WHATSAPP_STATUS_TEMPLATE: 'status_os',
    WHATSAPP_PORTAL_TEMPLATE: 'portal_os',
    WHATSAPP_PORTAL_LINK_PREFIX: `${origin}/os/`,
  }, async (_url, request) => {
    sent++;
    const { template, to } = JSON.parse(request.body);
    assert.equal(to, '5511999998888');
    assert.equal(template.name, 'portal_os');
    const [body, button] = template.components;
    assert.deepEqual(body.parameters, [{ type: 'text', text: 'OS-000001' }]);
    assert.equal(button.sub_type, 'url');
    assert.equal(button.index, '0');
    assert.equal(`${origin}/os/${button.parameters[0].text}`, expectedUrl);
    return new Response(JSON.stringify({ messages: [{id: 'wamid.portal'}] }));
  });

  await publication.change(id, null);
  assert.equal(await queue.deliverOne(sender), false);
  assert.equal(queue.history(id).find(row => row.status === 'Link de acompanhamento').state, 'canceled');

  expectedUrl = (await publication.change(id, { photoIds: [] })).url;
  assert.notEqual(expectedUrl, first.url);
  assert.equal(await queue.deliverOne(sender), true);
  assert.equal(await queue.deliverOne(sender), false);
  assert.equal(sent, 1);
  assert.equal(queue.history(id)[0].state, 'accepted');
});

test('migra envios da versão anterior sem perder as confirmações', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bancada-link-os-'));
  const filename = join(directory, 'bancada.sqlite');
  let database;
  try {
    database = openStorage(filename);
    const id = register(createServiceDesk(database));
    database.exec(`
      DROP TABLE whatsapp_pickup_attempts;
      DROP TABLE whatsapp_outbox;
      CREATE TABLE whatsapp_outbox (
        history_id INTEGER PRIMARY KEY REFERENCES order_status_history(id),
        recipient TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'queued',
        attempts INTEGER NOT NULL DEFAULT 0,
        available_at INTEGER NOT NULL DEFAULT 0,
        provider_id TEXT
      ) STRICT;
      CREATE INDEX whatsapp_outbox_pending ON whatsapp_outbox(state, available_at);
      INSERT INTO whatsapp_outbox (history_id, recipient, state, attempts, provider_id)
      SELECT id, '5511999998888', 'delivered', 1, 'wamid.previous' FROM order_status_history;
      UPDATE app_settings SET value = '6' WHERE key = 'schema_version';
    `);
    database.close();
    database = undefined;
    database = openStorage(filename);
    const queue = createWhatsAppQueue(database);
    assert.equal(queue.history(id)[0].state, 'delivered');
    await queue.synchronizeReceipts(async ids => {
      assert.deepEqual(ids, ['wamid.previous']);
      return ['read'];
    });
    assert.equal(queue.history(id)[0].state, 'read');
  } finally {
    database?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
