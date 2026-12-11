const { rawBody, reply, secureEqual } = require('./http.cjs');
const { redisCommand } = require('./redis.cjs');
const { projectSnapshot, tokenKey } = require('./public-order.cjs');
const { maxPublicPhotos, validPublicPhoto } = require('./photo-policy.cjs');

const publishUnlessRevoked = `
  if redis.call('GET', KEYS[1]) == 'revoked' then return 0 end
  redis.call('SET', KEYS[1], ARGV[1])
  return 1
`;

function publicationStorage(env) {
  const command = args => redisCommand(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_PUBLICATION_TOKEN, args);
  return {
    publish: (key, snapshot) => command(['EVAL', publishUnlessRevoked, 1, key, JSON.stringify(snapshot)]),
    revoke: key => command(['SET', key, 'revoked']),
  };
}

function createPublicationHandler(env = process.env, storage = publicationStorage(env)) {
  return async (request, response) => {
    if (!['PUT', 'DELETE'].includes(request.method)) {
      response.setHeader('Allow', 'PUT, DELETE');
      return reply(response, 405, { error: 'method_not_allowed' });
    }
    const secret = env.BANCADA_PORTAL_PUBLICATION_TOKEN;
    if (!secret || secret.length < 32 || !secureEqual(request.headers.authorization, `Bearer ${secret}`)) {
      return reply(response, 403, { error: 'unauthorized' });
    }

    let data;
    try {
      const body = await rawBody(request, 1200 * 1024);
      if (!body) return reply(response, 413, { error: 'body_too_large' });
      data = JSON.parse(body);
    } catch {
      return reply(response, 400, { error: 'invalid_body' });
    }
    const key = tokenKey(data?.token);
    if (!key) return reply(response, 400, { error: 'invalid_token' });

    try {
      if (request.method === 'DELETE') {
        await storage.revoke(key);
        return reply(response, 200, { published: false });
      }

      const snapshot = projectSnapshot(data.snapshot);
      const photos = data.snapshot?.photos;
      if (!snapshot || (photos !== undefined && (!Array.isArray(photos) || photos.length > maxPublicPhotos || !photos.every(validPublicPhoto)))) {
        return reply(response, 400, { error: 'invalid_publication' });
      }
      if (!await storage.publish(key, { ...snapshot, published: true })) {
        return reply(response, 409, { error: 'revoked_link' });
      }
      return reply(response, 200, { published: true });
    } catch {
      return reply(response, 503, { error: 'temporarily_unavailable' });
    }
  };
}

module.exports = { createPublicationHandler };
