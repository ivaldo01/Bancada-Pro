const { rawBody, reply, secureEqual } = require('./http.cjs');
const { redisCommand } = require('./redis.cjs');
const { projectSnapshot, tokenKey } = require('./public-order.cjs');
const { projectBudget } = require('./budget.cjs');
const { maxPublicPhotos, validPublicPhoto } = require('./photo-policy.cjs');

const readCurrent = `
  local raw = redis.call('GET', KEYS[1])
  local current = nil
  if raw and raw ~= 'revoked' then current = cjson.decode(raw) end
  local revoked = raw == 'revoked' or (current and current.revoked == true)
  local budget = current and current.budget
  local approved = type(budget) == 'table' and type(budget.approvedAt) == 'string'
`;

const publishUnlessRevoked = readCurrent + `
  if revoked then return 0 end
  local next = cjson.decode(ARGV[1])
  if approved then
    if type(next.budget) ~= 'table' then return 2 end
    if next.budget.revision == budget.revision then
      next.budget = budget
      if next.approvalWorkflow == true and next.status == 'Aguardando aprovação' and current.status == 'Em reparo' then
        next.status = current.status
        next.timeline = current.timeline
      end
    elseif next.budget.supersedes ~= budget.revision then
      return 2
    end
  end
  if current and current.questions then next.questions = current.questions end
  redis.call('SET', KEYS[1], cjson.encode(next))
  return 1
`;

const revokeAndKeepApproval = readCurrent + `
  local record = { revoked = true }
  if approved then record.budget = budget end
  redis.call('SET', KEYS[1], cjson.encode(record))
  return approved and cjson.encode(budget) or ''
`;

const approveCurrentBudget = readCurrent + `
  if not current or revoked or current.published ~= true then return 'not_found' end
  if type(current.expiresAt) == 'string' and current.expiresAt <= ARGV[2] then return 'not_found' end
  if type(budget) ~= 'table' or budget.revision ~= ARGV[1] then return 'changed' end
  local selected = cjson.decode(ARGV[3])
  for _, index in ipairs(selected) do
    if not budget.items[index] or budget.items[index].optional ~= true then return 'changed' end
  end
  if approved then
    local previous = budget.accepted or {}
    if #previous ~= #selected then return 'changed' end
    for index, item in ipairs(previous) do
      if item ~= selected[index] then return 'changed' end
    end
    return cjson.encode(budget)
  end
  if current.status == 'Cancelada' or current.status == 'Entregue' then return 'changed' end
  budget.approvedAt = ARGV[2]
  if current.approvalWorkflow == true and current.status == 'Aguardando aprovação' then
    current.status = 'Em reparo'
    if type(current.timeline) ~= 'table' then current.timeline = {} end
    table.insert(current.timeline, { status = current.status, at = ARGV[2] })
  end
  if #selected > 0 then budget.accepted = selected end
  redis.call('SET', KEYS[1], cjson.encode(current))
  return cjson.encode(budget)
`;

function publicationStorage(env) {
  const command = args => redisCommand(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_PUBLICATION_TOKEN, args);
  return {
    publish: (key, snapshot) => command(['EVAL', publishUnlessRevoked, 1, key, JSON.stringify(snapshot)]),
    revoke: async key => {
      const value = await command(['EVAL', revokeAndKeepApproval, 1, key]);
      return value ? JSON.parse(value) : null;
    },
    readBudget: async key => {
      const value = await command(['GET', key]);
      return value && value !== 'revoked' ? JSON.parse(value).budget ?? null : null;
    },
    approve: async (key, revision, now, accepted = []) => {
      const value = await command(['EVAL', approveCurrentBudget, 1, key, revision, now, JSON.stringify(accepted)]);
      return value === 'not_found' || value === 'changed' ? value : JSON.parse(value);
    },
  };
}

function createPublicationHandler(env = process.env, storage = publicationStorage(env)) {
  return async (request, response) => {
    if (!['PUT', 'POST', 'DELETE'].includes(request.method)) {
      response.setHeader('Allow', 'PUT, POST, DELETE');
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
        const budget = projectBudget(await storage.revoke(key));
        return reply(response, 200, { published: false, budget });
      }

      if (request.method === 'POST') {
        return reply(response, 200, { budget: projectBudget(await storage.readBudget(key)) });
      }

      const snapshot = projectSnapshot(data.snapshot);
      const photos = data.snapshot?.photos;
      if (!snapshot || (data.snapshot?.budget !== undefined && !snapshot.budget) || (photos !== undefined && (!Array.isArray(photos) || photos.length > maxPublicPhotos || !photos.every(validPublicPhoto)))) {
        return reply(response, 400, { error: 'invalid_publication' });
      }
      const result = await storage.publish(key, { ...snapshot, published: true });
      if (result === 0) return reply(response, 409, { error: 'revoked_link' });
      if (result === 2) return reply(response, 409, { error: 'budget_already_approved' });
      return reply(response, 200, { published: true });
    } catch {
      return reply(response, 503, { error: 'temporarily_unavailable' });
    }
  };
}

module.exports = { createPublicationHandler, publicationStorage, readCurrent };
