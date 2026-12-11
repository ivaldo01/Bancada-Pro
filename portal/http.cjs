const { timingSafeEqual } = require('node:crypto');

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

module.exports = { rawBody, reply, secureEqual };
