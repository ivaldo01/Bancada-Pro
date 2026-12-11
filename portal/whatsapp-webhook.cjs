const { createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { redisCommand } = require('./redis.cjs');
const { receiptBatchSize, receiptRetentionSeconds, receiptStates, validMessageId } = require('../whatsapp-receipts.cjs');

const promotionScript = `
  local previous = tonumber(redis.call('GET', KEYS[1]) or '0')
  local current = tonumber(ARGV[1])
  if current > previous then
    redis.call('SET', KEYS[1], current, 'EX', tonumber(ARGV[2]))
  end
  return math.max(previous, current)
`;

function receiptKey(id) {
  return `bancada:wa-receipt:${createHash('sha256').update(id).digest('hex')}`;
}

function redisReceipts(env) {
  const command = args => redisCommand(env.UPSTASH_REDIS_RECEIPTS_REST_URL, env.UPSTASH_REDIS_RECEIPTS_REST_TOKEN, args);
  return {
    store: (id, state) => command(['EVAL', promotionScript, 1, receiptKey(id), receiptStates.indexOf(state), receiptRetentionSeconds]),
    get: async ids => {
      const values = await command(['MGET', ...ids.map(receiptKey)]);
      if (!Array.isArray(values) || values.length !== ids.length) throw new Error('Resposta inválida do armazenamento.');
      return values.map(value => {
        const rank = Number(value);
        return rank > 0 ? receiptStates[rank] ?? null : null;
      });
    },
  };
}

function secureEqual(value, expected) {
  if (typeof value !== 'string' || typeof expected !== 'string' || !expected) return false;
  const given = Buffer.from(value);
  const secret = Buffer.from(expected);
  return given.length === secret.length && timingSafeEqual(given, secret);
}

async function rawBody(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function reply(response, status, payload, format = 'application/json') {
  response.statusCode = status;
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('Content-Type', `${format}; charset=utf-8`);
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.end(format === 'application/json' ? JSON.stringify(payload) : payload);
}

function receiptEvents(payload, phoneId) {
  const receipts = new Map();
  if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) return receipts;

  for (const entry of payload.entry) {
    if (!Array.isArray(entry?.changes)) continue;
    for (const change of entry.changes) {
      const value = change?.value;
      if (change?.field !== 'messages' || value?.metadata?.phone_number_id !== phoneId || !Array.isArray(value.statuses)) continue;
      for (const event of value.statuses) {
        const rank = receiptStates.indexOf(event?.status);
        if (rank > 0 && validMessageId(event?.id) && rank > (receipts.get(event.id) ?? 0)) {
          receipts.set(event.id, rank);
        }
      }
    }
  }
  return receipts;
}

function createWebhookHandler(env = process.env, storage = redisReceipts(env)) {
  return async (request, response) => {
    if (request.method === 'GET') {
      const query = new URL(request.url, 'http://localhost').searchParams;
      const challenge = query.get('hub.challenge');
      if (query.get('hub.mode') === 'subscribe' && /^\d{1,64}$/.test(challenge ?? '')
          && secureEqual(query.get('hub.verify_token'), env.WHATSAPP_WEBHOOK_VERIFY_TOKEN)) {
        return reply(response, 200, challenge, 'text/plain');
      }
      return reply(response, 403, { error: 'verification_failed' });
    }

    if (request.method !== 'POST') {
      response.setHeader('Allow', 'GET, POST');
      return reply(response, 405, { error: 'method_not_allowed' });
    }

    const { WHATSAPP_META_APP_SECRET: secret, WHATSAPP_PHONE_NUMBER_ID: phoneId } = env;
    if (!secret || !/^\d+$/.test(phoneId ?? '')) return reply(response, 503, { error: 'not_configured' });

    let body;
    try {
      body = await rawBody(request, 512 * 1024);
    } catch {
      return reply(response, 400, { error: 'invalid_body' });
    }
    if (!body) return reply(response, 413, { error: 'body_too_large' });
    const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    if (!secureEqual(request.headers['x-hub-signature-256'], signature)) {
      return reply(response, 403, { error: 'invalid_signature' });
    }

    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      return reply(response, 400, { error: 'invalid_body' });
    }

    const entries = [...receiptEvents(payload, phoneId)];
    try {
      for (let index = 0; index < entries.length; index += 20) {
        await Promise.all(entries.slice(index, index + 20).map(([id, rank]) => storage.store(id, receiptStates[rank])));
      }
      return reply(response, 200, { received: true });
    } catch {
      return reply(response, 503, { error: 'temporarily_unavailable' });
    }
  };
}

function createReceiptsHandler(env = process.env, storage = redisReceipts(env)) {
  return async (request, response) => {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      return reply(response, 405, { error: 'method_not_allowed' });
    }
    const token = env.WHATSAPP_RECEIPTS_TOKEN;
    if (!token || token.length < 32 || !secureEqual(request.headers.authorization, `Bearer ${token}`)) {
      return reply(response, 403, { error: 'unauthorized' });
    }

    let ids;
    try {
      const body = await rawBody(request, 32 * 1024);
      if (!body) return reply(response, 413, { error: 'body_too_large' });
      ({ ids } = JSON.parse(body));
      if (!Array.isArray(ids) || !ids.length || ids.length > receiptBatchSize || !ids.every(validMessageId)) {
        return reply(response, 400, { error: 'invalid_ids' });
      }
    } catch {
      return reply(response, 400, { error: 'invalid_body' });
    }

    try {
      return reply(response, 200, { states: await storage.get(ids) });
    } catch {
      return reply(response, 503, { error: 'temporarily_unavailable' });
    }
  };
}

module.exports = { createReceiptsHandler, createWebhookHandler };
