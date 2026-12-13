const { randomBytes } = require('node:crypto');
const { portalClient } = require('../order-publication.cjs');
const { receiptsClient } = require('../whatsapp-receipts.cjs');
const { metaSender } = require('../whatsapp.cjs');
const { pickupReminderSchedule } = require('../pickup-reminders.cjs');
const { redisCommand } = require('../portal/redis.cjs');
const { tokenKey } = require('../portal/public-order.cjs');

const nonempty = value => typeof value === 'string' && Boolean(value.trim());
const secret = value => typeof value === 'string' && value.length >= 32;
const template = value => /^[a-z0-9_]+$/.test(value ?? '');
const integer = value => /^\d+$/.test(value ?? '');

function httpsOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

async function checkDeployment(role, env, { online = false, request = fetch, redis = redisCommand } = {}) {
  if (!['desktop', 'hub'].includes(role)) throw new Error('Use o perfil desktop ou hub.');
  const checks = [];
  const check = (name, ok) => checks.push({ name, ok: Boolean(ok) });
  const variable = (name, validate) => check(name, validate(env[name]));
  const probe = async (name, operation) => {
    try {
      await operation();
      check(name, true);
    } catch {
      check(name, false);
    }
  };
  const testToken = randomBytes(24).toString('base64url');
  variable('BANCADA_PORTAL_PUBLICATION_TOKEN', secret);
  variable('WHATSAPP_RECEIPTS_TOKEN', secret);
  variable('WHATSAPP_PHONE_NUMBER_ID', integer);

  if (role === 'desktop') {
    variable('BANCADA_PORTAL_URL', httpsOrigin);
    variable('WHATSAPP_RECEIPTS_URL', httpsOrigin);
    variable('WHATSAPP_ACCESS_TOKEN', nonempty);
    variable('WHATSAPP_GRAPH_VERSION', value => /^v\d+\.\d+$/.test(value ?? ''));
    for (const name of [
      'STATUS', 'PORTAL', 'PUBLIC_UPDATE', 'BUDGET', 'BUDGET_APPROVED', 'RECEIPT', 'PICKUP', 'PICKUP_REMINDER',
    ]) variable(`WHATSAPP_${name}_TEMPLATE`, template);
    variable('WHATSAPP_PICKUP_REMINDER_DAYS', value => pickupReminderSchedule(value).length > 0);
    const origin = httpsOrigin(env.BANCADA_PORTAL_URL);
    check('WHATSAPP_PORTAL_LINK_PREFIX corresponde à URL pública da OS', origin && env.WHATSAPP_PORTAL_LINK_PREFIX === `${origin}/os/`);
    if (online) {
      const portal = portalClient(env, request);
      const receipts = receiptsClient(env, request);
      const sender = metaSender(env, request);
      if (portal) await probe('Hub: leitura autenticada de publicação', async () => {
        if (await portal.fetchBudget(testToken) !== null) throw new Error('Resposta inesperada.');
      });
      if (receipts) await probe('Hub: consulta autenticada de confirmações', () => receipts([`wamid.${testToken}`]));
      if (sender) await probe('Meta: leitura do número configurado', async () => {
        const url = new URL(`https://graph.facebook.com/${env.WHATSAPP_GRAPH_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}`);
        url.searchParams.set('fields', 'id');
        const response = await request(url, {
          headers: { Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}` },
          redirect: 'error', signal: AbortSignal.timeout(8000),
        });
        if (!response.ok || (await response.json()).id !== env.WHATSAPP_PHONE_NUMBER_ID) throw new Error('Número indisponível.');
      });
    }
  } else {
    variable('WHATSAPP_META_APP_SECRET', nonempty);
    variable('WHATSAPP_WEBHOOK_VERIFY_TOKEN', nonempty);
    const stores = [
      ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'],
      ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_PUBLICATION_TOKEN'],
      ['UPSTASH_REDIS_RECEIPTS_REST_URL', 'UPSTASH_REDIS_RECEIPTS_REST_TOKEN'],
    ];
    for (const name of new Set(stores.map(([url]) => url))) variable(name, httpsOrigin);
    for (const [url, token] of stores) {
      variable(token, nonempty);
      if (online && httpsOrigin(env[url]) && nonempty(env[token])) {
        await probe(`Redis: leitura com ${token}`, () => redis(env[url], env[token], ['GET', tokenKey(testToken)]));
      }
    }
  }
  return checks;
}

async function main(args) {
  const [role, flag, ...extra] = args;
  if ((flag && flag !== '--online') || extra.length) throw new Error('Uso: npm run check:deployment -- desktop|hub [--online]');
  const checks = await checkDeployment(role, process.env, { online: flag === '--online' });
  for (const item of checks) console.log(`${item.ok ? 'OK' : 'PENDENTE'}  ${item.name}`);
  if (checks.some(item => !item.ok)) process.exitCode = 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = { checkDeployment };
