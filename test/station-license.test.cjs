const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync } = require('node:crypto');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { createLicenseHandler, leaseDuration } = require('../portal/license.cjs');
const { createStationLicense } = require('../station-license.cjs');

test('valida no hub, usa autorização assinada offline e bloqueia após recusa ou vencimento', async t => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const key = 'chave-sintetica-de-teste-da-estacao-01';
  const station = 'estacao-teste-01';
  const digest = createHash('sha256').update(key).digest('hex');
  let now = Date.now();
  const issuedAt = now;
  const registry = { [digest]: { station, active: true, expiresAt: new Date(now + 10 * 86_400_000).toISOString() } };
  const serverEnv = {
    BANCADA_LICENSE_REGISTRY: JSON.stringify(registry),
    BANCADA_LICENSE_SIGNING_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    BANCADA_LATEST_VERSION: '0.10.0',
  };
  const contacts = [];
  let telemetryAvailable = true;
  const handler = createLicenseHandler(serverEnv, () => now, async contact => {
    if (!telemetryAvailable) throw new Error('Redis de teste indisponível');
    contacts.push(contact);
  });
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const directory = mkdtempSync(join(tmpdir(), 'bancada-license-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const cache = join(directory, 'licenca.json');
  const env = {
    BANCADA_LICENSE_REQUIRED: '1', BANCADA_LICENSE_URL: 'https://hub.example',
    BANCADA_LICENSE_STATION: station, BANCADA_LICENSE_KEY: key,
    BANCADA_LICENSE_PUBLIC_KEY: publicKey.export({ format: 'pem', type: 'spki' }),
  };
  let online = true;
  const request = async (url, options) => {
    if (!online) throw new TypeError('Sem conexão');
    return fetch(base + url.pathname, options);
  };
  const open = (settings = env) => createStationLicense(cache, '0.9.0', settings, request, () => now);

  assert.equal(open({}).status().allowed, true);
  const license = open();
  assert.equal(license.status().state, 'pending');
  const activated = await license.refresh();
  assert.equal(activated.state, 'active');
  assert.equal(activated.validUntil, now + leaseDuration);
  assert.equal(activated.latestVersion, '0.10.0');
  assert.deepEqual(contacts, [{ station, version: '0.9.0', lastSeen: now }]);
  const saved = readFileSync(cache, 'utf8');
  assert.ok(!saved.includes(key));

  online = false;
  assert.equal((await open().refresh()).state, 'offline');
  assert.equal(open({ ...env, BANCADA_LICENSE_STATION: 'estacao-teste-02' }).status().allowed, false);
  const altered = JSON.parse(saved);
  const claims = JSON.parse(Buffer.from(altered.payload, 'base64url'));
  claims.validUntil += 86_400_000;
  altered.payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  writeFileSync(cache, JSON.stringify(altered));
  assert.equal(open().status().allowed, false);
  writeFileSync(cache, saved);
  now = issuedAt + leaseDuration;
  assert.equal(open().status().state, 'expired');
  assert.equal(open().status().allowed, false);

  now = issuedAt + 1000;
  online = true;
  registry[digest].active = false;
  serverEnv.BANCADA_LICENSE_REGISTRY = JSON.stringify(registry);
  assert.equal((await license.refresh()).state, 'denied');
  assert.equal(open().status().state, 'denied');
  assert.equal(open().status().allowed, false);
  assert.equal(contacts.length, 1);
  telemetryAvailable = false;
  registry[digest].active = true;
  serverEnv.BANCADA_LICENSE_REGISTRY = JSON.stringify(registry);
  assert.equal((await license.refresh()).state, 'active');
  assert.equal(contacts.length, 1);
});
