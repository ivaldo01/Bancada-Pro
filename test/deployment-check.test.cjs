const assert = require('node:assert/strict');
const { test } = require('node:test');
const { checkDeployment } = require('../scripts/check-deployment.cjs');

test('diagnostica ambiente e consulta serviços sem publicar OS ou enviar mensagens', async () => {
  const env = {
    BANCADA_PORTAL_PUBLICATION_TOKEN: 'p'.repeat(32),
    BANCADA_PORTAL_URL: 'https://hub.example',
    WHATSAPP_RECEIPTS_TOKEN: 'r'.repeat(32),
    WHATSAPP_RECEIPTS_URL: 'https://hub.example',
    WHATSAPP_PHONE_NUMBER_ID: '123',
    WHATSAPP_ACCESS_TOKEN: 'demo-token',
    WHATSAPP_GRAPH_VERSION: 'v24.0',
    WHATSAPP_PORTAL_LINK_PREFIX: 'https://hub.example/os/',
    WHATSAPP_PICKUP_REMINDER_DAYS: '15,30,60',
  };
  for (const name of ['STATUS', 'PORTAL', 'PUBLIC_UPDATE', 'BUDGET', 'BUDGET_APPROVED', 'RECEIPT', 'PICKUP', 'PICKUP_REMINDER']) {
    env[`WHATSAPP_${name}_TEMPLATE`] = 'modelo_teste';
  }
  const calls = [];
  const request = async (input, options) => {
    const url = new URL(input);
    calls.push([url.hostname, url.pathname, options.method ?? 'GET']);
    if (url.pathname === '/api/publish-order') {
      assert.equal(Object.hasOwn(JSON.parse(options.body), 'snapshot'), false);
      return Response.json({ budget: null });
    }
    if (url.pathname === '/api/whatsapp-receipts') return Response.json({ states: [null] });
    return Response.json({ id: '123' });
  };
  assert.ok((await checkDeployment('desktop', env, { request })).every(item => item.ok));
  assert.equal(calls.length, 0);
  assert.ok((await checkDeployment('desktop', env, { request, online: true })).every(item => item.ok));
  assert.deepEqual(calls, [
    ['hub.example', '/api/publish-order', 'POST'],
    ['hub.example', '/api/whatsapp-receipts', 'POST'],
    ['graph.facebook.com', '/v24.0/123', 'GET'],
  ]);
  const incomplete = await checkDeployment('desktop', { ...env, WHATSAPP_PORTAL_LINK_PREFIX: 'https://outro.example/os/' });
  assert.deepEqual(incomplete.filter(item => !item.ok).map(item => item.name),
    ['WHATSAPP_PORTAL_LINK_PREFIX corresponde à URL pública da OS']);
  const failing = await checkDeployment('desktop', env, { online: true, request: async () => { throw Error(env.WHATSAPP_ACCESS_TOKEN); } });
  assert.equal(failing.filter(item => !item.ok).length, 3);
  assert.doesNotMatch(JSON.stringify(failing), /demo-token/);
});

test('a checagem do hub usa apenas leitura Redis', async () => {
  const env = {
    BANCADA_PORTAL_PUBLICATION_TOKEN: 'p'.repeat(32),
    WHATSAPP_RECEIPTS_TOKEN: 'r'.repeat(32), WHATSAPP_PHONE_NUMBER_ID: '123',
    WHATSAPP_META_APP_SECRET: 'meta', WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'webhook',
    UPSTASH_REDIS_REST_URL: 'https://redis.example', UPSTASH_REDIS_REST_TOKEN: 'read',
    UPSTASH_REDIS_PUBLICATION_TOKEN: 'publication',
    UPSTASH_REDIS_RECEIPTS_REST_URL: 'https://receipts.example', UPSTASH_REDIS_RECEIPTS_REST_TOKEN: 'receipts',
  };
  const tokens = [];
  const redis = async (_url, token, [verb, key]) => {
    assert.equal(verb, 'GET');
    assert.match(key, /^bancada:public-order:[a-f0-9]{64}$/);
    tokens.push(token);
    return null;
  };
  assert.ok((await checkDeployment('hub', env, { online: true, redis })).every(item => item.ok));
  assert.deepEqual(tokens, ['read', 'publication', 'receipts']);
});
