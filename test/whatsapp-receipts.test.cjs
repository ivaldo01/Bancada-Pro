const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { createReceiptsHandler, createWebhookHandler } = require('../portal/whatsapp-webhook.cjs');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');
const { createWhatsAppQueue } = require('../whatsapp.cjs');
const { receiptStates, receiptsClient } = require('../whatsapp-receipts.cjs');

test('confirma webhook, filtra número e assinatura, e sincroniza entrega e leitura no SQLite', async t => {
  const env = {
    WHATSAPP_META_APP_SECRET: 'fixture-secret',
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'fixture-verify',
    WHATSAPP_PHONE_NUMBER_ID: '123',
    WHATSAPP_RECEIPTS_TOKEN: 'f'.repeat(32),
    WHATSAPP_RECEIPTS_URL: 'https://fixture.example',
  };
  const stored = new Map();
  const storage = {
    store: async (id, state) => stored.set(id, state),
    get: async ids => ids.map(id => stored.get(id) ?? null),
  };
  const webhook = createWebhookHandler(env, storage);
  const receipts = createReceiptsHandler(env, storage);
  const server = createServer((request, response) => {
    const handler = request.url.startsWith('/api/whatsapp-receipts') ? receipts : webhook;
    void handler(request, response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const query = '?hub.mode=subscribe&hub.challenge=987&hub.verify_token=';
  const verify = await fetch(base + query + env.WHATSAPP_WEBHOOK_VERIFY_TOKEN);
  assert.equal(verify.status, 200);
  assert.equal(await verify.text(), '987');
  assert.equal((await fetch(base + query + 'wrong')).status, 403);

  const providerId = 'wamid.fixture-abc=';
  function post(statuses, phoneId = env.WHATSAPP_PHONE_NUMBER_ID, secret = env.WHATSAPP_META_APP_SECRET) {
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: phoneId },
        statuses: statuses.map(status => ({ id: providerId, status, recipient_id: 'private-data' })),
      } }] }],
    });
    const signature = createHmac('sha256', secret).update(body).digest('hex');
    return fetch(base + '/api/whatsapp-webhook', {
      method: 'POST',
      headers: { 'x-hub-signature-256': `sha256=${signature}` },
      body,
    });
  }

  assert.equal((await post(['read'], '123', 'wrong')).status, 403);
  assert.equal((await post(['read'], '999')).status, 200);
  assert.equal(stored.size, 0);
  assert.equal((await post(['delivered', 'sent'])).status, 200);
  assert.deepEqual([...stored.entries()], [[providerId, 'delivered']]);

  assert.equal((await fetch(base + '/api/whatsapp-receipts', { method: 'POST' })).status, 403);
  const client = receiptsClient(env, (endpoint, options) => fetch(base + endpoint.pathname, options));
  assert.deepEqual(await client([providerId, 'wamid.unknown']), ['delivered', null]);

  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente', phone: '11999998888', whatsappConsent: true });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Teste' });
  const id = desk.addOrder({ deviceId, reportedIssue: 'Carga', checklist: [], photos: [] });
  const queue = createWhatsAppQueue(database);
  const now = Date.now();
  await queue.deliverOne(async () => ({ state: 'accepted', providerId }), now);
  await queue.synchronizeReceipts(client, now);
  assert.equal(desk.whatsappHistory(id)[0].state, 'delivered');

  // Simulate a delayed response with an earlier state from the provider.
  await queue.synchronizeReceipts(async () => ['failed'], now + 60_000);
  assert.equal(desk.whatsappHistory(id)[0].state, 'delivered');
  assert.equal((await post(['read'])).status, 200);
  await queue.synchronizeReceipts(client, now + 120_000);
  assert.equal(desk.whatsappHistory(id)[0].state, 'read');
  await queue.synchronizeReceipts(async () => assert.fail('Uma leitura confirmada não precisa de nova consulta.'), now + 180_000);
  assert.equal(receiptStates.at(-1), 'read');
});
