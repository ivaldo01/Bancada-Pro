const { createHash, createPublicKey, randomUUID, verify } = require('node:crypto');
const { readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { leaseDuration, stationShape, credentialShape, versionShape } = require('./portal/license.cjs');

function newerVersion(latest, current) {
  if (!latest || !versionShape.test(current)) return false;
  const existing = current.split('.').map(Number);
  const incoming = latest.split('.').map(Number);
  const difference = incoming.findIndex((part, index) => part !== existing[index]);
  return difference >= 0 && incoming[difference] > existing[difference];
}

function createStationLicense(cachePath, version, env = process.env, request = fetch, clock = Date.now) {
  const required = env.BANCADA_LICENSE_REQUIRED === '1';
  const credential = env.BANCADA_LICENSE_KEY;
  const station = env.BANCADA_LICENSE_STATION;
  let endpoint;
  let key;
  let digest;
  if (required) {
    try {
      const url = new URL(env.BANCADA_LICENSE_URL ?? env.BANCADA_PORTAL_URL);
      if (url.protocol !== 'https:' || url.username || url.password || !credentialShape.test(credential ?? '')
          || !stationShape.test(station ?? '')) throw new Error('Invalid setup');
      key = createPublicKey(env.BANCADA_LICENSE_PUBLIC_KEY ?? '');
      if (key.asymmetricKeyType !== 'ed25519') throw new Error('Invalid verification key');
      endpoint = new URL('/api/license', url.origin);
      digest = createHash('sha256').update(credential).digest('hex');
    } catch {
      endpoint = null;
    }
  }

  function readLease(envelope) {
    if (typeof envelope?.payload !== 'string' || envelope.payload.length > 2048
        || typeof envelope.signature !== 'string' || envelope.signature.length !== 86) return null;
    const bytes = Buffer.from(envelope.payload, 'base64url');
    if (!verify(null, bytes, key, Buffer.from(envelope.signature, 'base64url'))) return null;
    const lease = JSON.parse(bytes.toString('utf8'));
    if (lease.kind !== 'bancada-pro-license-v1' || lease.station !== station || lease.digest !== digest
        || !Number.isSafeInteger(lease.issuedAt) || !Number.isSafeInteger(lease.validUntil)
        || lease.validUntil <= lease.issuedAt || lease.validUntil > lease.issuedAt + leaseDuration
        || (lease.latestVersion !== null && !versionShape.test(lease.latestVersion))) return null;
    return lease;
  }

  let lease;
  let online = false;
  let denied = false;
  let refreshing;
  if (endpoint) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
      denied = cached.deniedStation === station && cached.deniedDigest === digest;
      lease = denied ? null : readLease(cached);
    } catch {
      lease = null;
    }
  }

  function status() {
    const now = clock();
    const valid = Boolean(lease && lease.validUntil > now && lease.issuedAt <= now + 300_000);
    const state = !required ? 'optional' : !endpoint ? 'unconfigured' : denied ? 'denied'
      : valid ? online ? 'active' : 'offline' : lease ? 'expired' : 'pending';
    return {
      state, allowed: !required || valid, validUntil: lease?.validUntil ?? null, version,
      latestVersion: newerVersion(lease?.latestVersion, version) ? lease.latestVersion : null,
    };
  }

  function saveCache(value) {
    const temporary = cachePath + '.' + randomUUID();
    try {
      writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
      renameSync(temporary, cachePath);
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  async function refreshFromHub() {
    try {
      const response = await request(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ station, version }),
      });
      if (response.status === 403) {
        denied = true;
        online = false;
        lease = null;
        saveCache({ deniedStation: station, deniedDigest: digest });
        return;
      }
      if (!response.ok) throw new Error('Unavailable');
      const envelope = await response.json();
      const incoming = readLease(envelope);
      if (!incoming || incoming.issuedAt > clock() + 300_000 || incoming.validUntil <= clock()) throw new Error('Invalid lease');
      saveCache(envelope);
      lease = incoming;
      online = true;
      denied = false;
    } catch {
      online = false;
    }
  }

  async function refresh() {
    if (!endpoint) return status();
    refreshing ??= refreshFromHub().finally(() => { refreshing = undefined; });
    await refreshing;
    return status();
  }

  return { status, refresh };
}

module.exports = { createStationLicense };
