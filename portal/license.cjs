const { createHash, createPrivateKey, sign } = require('node:crypto');
const { rawBody, reply } = require('./http.cjs');

const leaseDuration = 72 * 60 * 60 * 1000;
const stationShape = /^[A-Za-z0-9_-]{12,80}$/;
const credentialShape = /^[A-Za-z0-9_-]{32,160}$/;
const versionShape = /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/;

function createLicenseHandler(env, clock = Date.now) {
  return async (request, response) => {
    if (request.method !== 'POST') return reply(response, 405, { error: 'method_not_allowed' });
    const credential = /^Bearer ([A-Za-z0-9_-]{32,160})$/.exec(request.headers.authorization ?? '')?.[1];
    if (!credential) return reply(response, 403, { error: 'license_denied' });
    let input;
    try {
      const body = await rawBody(request, 2048);
      input = body && JSON.parse(body);
    } catch {
      return reply(response, 400, { error: 'invalid_request' });
    }
    if (typeof input?.station !== 'string' || !stationShape.test(input.station)
        || typeof input.version !== 'string' || !versionShape.test(input.version)) {
      return reply(response, 400, { error: 'invalid_request' });
    }

    try {
      const registry = JSON.parse(env.BANCADA_LICENSE_REGISTRY ?? '');
      if (!registry || typeof registry !== 'object' || Array.isArray(registry)) throw new Error('Invalid registry');
      const digest = createHash('sha256').update(credential).digest('hex');
      const license = Object.hasOwn(registry, digest) ? registry[digest] : null;
      const now = clock();
      const expiresAt = Date.parse(license?.expiresAt);
      if (!license || license.station !== input.station || license.active !== true || !(expiresAt > now)) {
        return reply(response, 403, { error: 'license_denied' });
      }
      const key = createPrivateKey(env.BANCADA_LICENSE_SIGNING_KEY ?? '');
      if (key.asymmetricKeyType !== 'ed25519') throw new Error('Invalid signing key');
      const lease = {
        kind: 'bancada-pro-license-v1', station: input.station, digest,
        issuedAt: now, validUntil: Math.min(now + leaseDuration, expiresAt),
        latestVersion: versionShape.test(env.BANCADA_LATEST_VERSION ?? '') ? env.BANCADA_LATEST_VERSION : null,
      };
      const payload = Buffer.from(JSON.stringify(lease));
      return reply(response, 200, { payload: payload.toString('base64url'), signature: sign(null, payload, key).toString('base64url') });
    } catch {
      return reply(response, 503, { error: 'temporarily_unavailable' });
    }
  };
}

module.exports = { createLicenseHandler, leaseDuration, stationShape, credentialShape, versionShape };
