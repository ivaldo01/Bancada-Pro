const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomBytes } = require('node:crypto');
const { createServer } = require('node:http');
const { createPublicOrderHandler, projectSnapshot, tokenKey } = require('../portal/public-order.cjs');

const published = {
  published: true,
  orderCode: 'OS-001042',
  device: 'Aparelho de teste',
  customerLabel: 'Carlos',
  status: 'Em reparo',
  receivedAt: '2026-12-09T14:32:00Z',
  dueDate: '2026-12-14',
  timeline: [
    { status: 'Em reparo', at: '2026-12-11T13:10:00Z', notes: 'nota interna' },
    { status: 'Recebida', at: '2026-12-09T14:32:00Z' },
  ],
  publicUpdate: { text: 'Testes em andamento.', technician: 'Lucas', hidden: 'anotação interna' },
  intakeNotes: 'anotação privada',
  imei: 'identificador privado',
  phone: 'telefone privado',
};

test('projeta somente campos públicos e ordena as movimentações', () => {
  const order = projectSnapshot(published);
  assert.deepEqual(Object.keys(order).sort(), [
    'customerLabel', 'device', 'dueDate', 'orderCode', 'publicUpdate', 'receivedAt', 'status', 'timeline',
  ].sort());
  assert.deepEqual(order.timeline.map(event => Object.keys(event)), [['status', 'at'], ['status', 'at']]);
  assert.equal(order.timeline[0].status, 'Recebida');
  assert.deepEqual(order.publicUpdate, { text: 'Testes em andamento.', technician: 'Lucas', at: null });
  assert.equal(projectSnapshot({ ...published, dueDate: '2026-02-30' }).dueDate, null);
});

test('distingue publicação disponível, link inválido e falha temporária', async t => {
  const live = randomBytes(24).toString('base64url');
  const draft = randomBytes(24).toString('base64url');
  const expired = randomBytes(24).toString('base64url');
  const broken = randomBytes(24).toString('base64url');
  const stored = new Map([
    [tokenKey(live), published],
    [tokenKey(draft), { ...published, published: false }],
    [tokenKey(expired), { ...published, expiresAt: '2000-01-01T00:00:00Z' }],
  ]);

  let reads = 0;
  const server = createServer(createPublicOrderHandler(async key => {
    reads++;
    assert.match(key, /^bancada:public-order:[0-9a-f]{64}$/);
    if (key === tokenKey(broken)) throw new Error('erro do armazenamento');
    return stored.get(key);
  }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/public-order?token=`;

  const invalid = await fetch(url + 'demo');
  assert.equal(invalid.status, 404);
  assert.equal(reads, 0);
  const ready = await fetch(url + live);
  assert.equal(ready.status, 200);
  assert.match(ready.headers.get('cache-control'), /no-store/);
  assert.equal(ready.headers.get('referrer-policy'), 'no-referrer');
  assert.equal((await ready.json()).order.orderCode, 'OS-001042');

  for (const token of [draft, expired, randomBytes(24).toString('base64url')]) {
    const unavailable = await fetch(url + token);
    assert.equal(unavailable.status, 404);
    assert.deepEqual(await unavailable.json(), { error: 'not_found' });
  }
  assert.equal((await fetch(url + broken)).status, 503);
  assert.equal((await fetch(url + live, { method: 'POST' })).status, 405);
});
