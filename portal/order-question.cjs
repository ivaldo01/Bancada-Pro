const { randomBytes } = require('node:crypto');
const { rawBody, reply, secureEqual } = require('./http.cjs');
const { tokenKey } = require('./public-order.cjs');
const { readCurrent } = require('./publish.cjs');
const { redisCommand } = require('./redis.cjs');

const answers = new Set(['yes', 'no', 'unsure']);
const validId = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);

const questionsScript = readCurrent + `
  if not current or revoked or current.published ~= true then return 'not_found' end
  if type(current.expiresAt) == 'string' and current.expiresAt <= ARGV[2] then return 'not_found' end
  local questions = current.questions or {}
  if ARGV[1] == 'read' then return #questions == 0 and '[]' or cjson.encode(questions) end
  if current.status == 'Cancelada' or current.status == 'Entregue' then return 'closed' end
  local last = questions[#questions]
  if ARGV[1] == 'ask' then
    if last and not last.answer then return 'pending' end
    if #questions >= 10 then return 'limit' end
    questions[#questions+1] = cjson.decode(ARGV[3])
  else
    if not last or last.id ~= ARGV[3] then return 'changed' end
    if last.answer and last.answer ~= ARGV[4] then return 'answered' end
    if not last.answer then
      last.answer = ARGV[4]
      last.answeredAt = ARGV[2]
    end
  end
  current.questions = questions
  redis.call('SET', KEYS[1], cjson.encode(current))
  if ARGV[1] == 'respond' then return 'ok' end
  return cjson.encode(questions)
`;

function createOrderQuestionHandler(env = process.env, command = redisCommand) {
  return async (request, response) => {
    if (request.method !== 'POST') return reply(response, 405, { error: 'method_not_allowed' });
    let input;
    try {
      const body = await rawBody(request, 4096);
      if (!body) return reply(response, 413, { error: 'body_too_large' });
      input = JSON.parse(body);
    } catch {
      return reply(response, 400, { error: 'invalid_body' });
    }
    const key = tokenKey(input?.token);
    if (!key) return reply(response, 404, { error: 'not_found' });
    const { action } = input;
    if (!['ask', 'read', 'respond'].includes(action)) return reply(response, 400, { error: 'invalid_action' });
    if (action !== 'respond') {
      const secret = env.BANCADA_PORTAL_PUBLICATION_TOKEN;
      if (!secret || secret.length < 32 || !secureEqual(request.headers.authorization, `Bearer ${secret}`)) {
        return reply(response, 403, { error: 'unauthorized' });
      }
    }

    const now = new Date().toISOString();
    const args = ['EVAL', questionsScript, 1, key, action, now];
    if (action === 'ask') {
      if (input.kind !== undefined && input.kind !== 'backup') return reply(response, 400, { error: 'invalid_question' });
      const text = input.kind === 'backup' ? 'Você já fez uma cópia de segurança dos dados deste aparelho?'
        : typeof input.text === 'string' ? input.text.trim() : '';
      if (!text || text.length > 280) return reply(response, 400, { error: 'invalid_question' });
      args.push(JSON.stringify({ id: randomBytes(16).toString('hex'), text, askedAt: now, ...(input.kind === 'backup' ? { kind: 'backup' } : {}) }));
    }
    if (action === 'respond') {
      if (!validId(input.id) || !answers.has(input.answer)) return reply(response, 400, { error: 'invalid_answer' });
      args.push(input.id, input.answer);
    }

    try {
      const result = await command(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_PUBLICATION_TOKEN, args);
      if (result === 'not_found') return reply(response, 404, { error: result });
      if (['closed', 'pending', 'changed', 'answered', 'limit'].includes(result)) return reply(response, 409, { error: result });
      if (action === 'respond') {
        if (result !== 'ok') throw new Error('Resposta sem confirmação.');
        return reply(response, 200, { answered: true });
      }
      const questions = JSON.parse(result);
      if (!Array.isArray(questions)) throw new Error('Resposta inválida.');
      return reply(response, 200, { questions });
    } catch {
      return reply(response, 503, { error: 'temporarily_unavailable' });
    }
  };
}

module.exports = { createOrderQuestionHandler };
