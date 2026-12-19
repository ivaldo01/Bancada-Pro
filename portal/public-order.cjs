const { projectStoreBrand } = require('./store-brand.cjs');
const { createHash } = require('node:crypto');
const { maxPublicPhotos, validPublicPhoto } = require('./photo-policy.cjs');
const { projectBudget } = require('./budget.cjs');
const { redisCommand } = require('./redis.cjs');

const statusValues = new Set([
  'Recebida', 'Em diagnóstico', 'Aguardando aprovação', 'Aguardando peça',
  'Em reparo', 'Pronta', 'Entregue', 'Cancelada',
]);

function tokenKey(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
  return `bancada:public-order:${createHash('sha256').update(token).digest('hex')}`;
}

function publicText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function isoTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return null;
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return null;
  const canonical = new Date(milliseconds).toISOString();
  return canonical === (value.includes('.') ? value : value.replace('Z', '.000Z')) ? canonical : null;
}

function publicDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return isoTimestamp(`${value}T00:00:00Z`) ? value : null;
}

function projectSnapshot(snapshot, now = Date.now()) {
  if (!snapshot || snapshot.published !== true) return null;
  if (snapshot.expiresAt !== undefined) {
    const expiration = isoTimestamp(snapshot.expiresAt);
    if (!expiration || Date.parse(expiration) <= now) return null;
  }

  const { status } = snapshot;
  const orderCode = publicText(snapshot.orderCode, 24);
  const device = publicText(snapshot.device, 120);
  const receivedAt = isoTimestamp(snapshot.receivedAt);
  if (!/^OS-\d{1,16}$/.test(orderCode) || !device || !receivedAt || !statusValues.has(status)) return null;

  // Only fields deliberately selected for the public portal are returned.
  const timeline = (Array.isArray(snapshot.timeline) ? snapshot.timeline : [])
    .filter(event => event && statusValues.has(event.status) && isoTimestamp(event.at))
    .map(event => ({ status: event.status, at: isoTimestamp(event.at) }))
    .sort((first, second) => first.at.localeCompare(second.at))
    .slice(-80);

  const photos = (Array.isArray(snapshot.photos) ? snapshot.photos : [])
    .slice(0, maxPublicPhotos).filter(validPublicPhoto);
  const budget = projectBudget(snapshot.budget);
  const brand = projectStoreBrand(snapshot.brand);
  const updateText = publicText(snapshot.publicUpdate?.text, 2000);
  const lastQuestion = Array.isArray(snapshot.questions) ? snapshot.questions.at(-1) : null;
  const question = typeof lastQuestion?.id === 'string' && /^[a-f0-9]{32}$/.test(lastQuestion.id)
    && typeof lastQuestion.text === 'string'
    ? { id: lastQuestion.id, text: publicText(lastQuestion.text, 280), answered: Boolean(lastQuestion.answer), ...(lastQuestion.kind === 'backup' ? { kind: 'backup' } : {}) }
    : null;
  return {
    orderCode, device, status, receivedAt, timeline,
    ...(photos.length ? { photos } : {}),
    ...(budget ? { budget } : {}),
    ...(snapshot.approvalWorkflow === true ? { approvalWorkflow: true } : {}),
    ...(brand ? { brand } : {}),
    ...(question?.text ? { question } : {}),
    customerLabel: publicText(snapshot.customerLabel, 100),
    dueDate: publicDate(snapshot.dueDate),
    publicUpdate: updateText ? {
      text: updateText,
      at: isoTimestamp(snapshot.publicUpdate.at),
      technician: publicText(snapshot.publicUpdate.technician, 100),
    } : null,
  };
}

async function readPublishedOrder(key) {
  const { UPSTASH_REDIS_REST_URL: rawUrl, UPSTASH_REDIS_REST_TOKEN: token } = process.env;
  const result = await redisCommand(rawUrl, token, ['GET', key]);
  if (result !== null && typeof result !== 'string') throw new Error('Resposta inválida do armazenamento.');
  return result === null || result === 'revoked' ? null : JSON.parse(result);
}

function createPublicOrderHandler(read = readPublishedOrder) {
  return async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('X-Content-Type-Options', 'nosniff');

    function send(status, data) {
      response.statusCode = status;
      response.end(JSON.stringify(data));
    }

    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      return send(405, { error: 'method_not_allowed' });
    }

    const token = new URL(request.url, 'http://localhost').searchParams.get('token');
    const key = tokenKey(token);
    if (!key) return send(404, { error: 'not_found' });
    try {
      const order = projectSnapshot(await read(key));
      return order ? send(200, { order }) : send(404, { error: 'not_found' });
    } catch {
      return send(503, { error: 'temporarily_unavailable' });
    }
  };
}

module.exports = { createPublicOrderHandler, projectSnapshot, tokenKey };
