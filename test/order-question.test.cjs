const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { createOrderQuestionHandler } = require('../portal/order-question.cjs');
const { projectSnapshot, tokenKey } = require('../portal/public-order.cjs');

test('autoriza perguntas da bancada e recebe somente respostas estruturadas sem expor a escolha', async t => {
  const token = 't'.repeat(32);
  const id = 'a'.repeat(32);
  const secret = 's'.repeat(32);
  const state = {
    published: true, orderCode: 'OS-000001', device: 'Teste', status: 'Em reparo',
    receivedAt: '2026-12-01T10:00:00Z', questions: [],
  };
  const command = async (_url, credential, [verb, script, , key, action, now, payload, answer]) => {
    assert.equal(verb, 'EVAL');
    assert.equal(credential, 'redis-fixture');
    assert.equal(key, tokenKey(token));
    assert.match(script, /if not current or revoked/);
    assert.match(script, /last.answer ~= ARGV\[4\]/);
    if (!state.published) return 'not_found';
    const last = state.questions.at(-1);
    if (action === 'ask') {
      if (last && !last.answer) return 'pending';
      state.questions.push({ ...JSON.parse(payload), id });
    }
    if (action === 'respond') {
      if (last?.id !== payload) return 'changed';
      if (last.answer && last.answer !== answer) return 'answered';
      last.answer = answer;
      last.answeredAt ??= now;
      return 'ok';
    }
    return JSON.stringify(state.questions);
  };
  const server = createServer(createOrderQuestionHandler({
    BANCADA_PORTAL_PUBLICATION_TOKEN: secret, UPSTASH_REDIS_PUBLICATION_TOKEN: 'redis-fixture',
  }, command));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const send = (body, authorized = false) => fetch(url, {
    method: 'POST', body: JSON.stringify({ token, ...body }),
    headers: authorized ? { Authorization: `Bearer ${secret}` } : {},
  });

  assert.equal((await send({ action: 'ask', text: 'Já fez o backup?' })).status, 403);
  assert.equal((await send({ action: 'ask', text: 'Já fez o backup?' }, true)).status, 200);
  assert.equal((await send({ action: 'ask', text: 'Nova pergunta?' }, true)).status, 409);
  assert.equal((await send({ action: 'respond', id, answer: 'Texto livre' })).status, 400);
  assert.equal((await send({ action: 'respond', id: 'b'.repeat(32), answer: 'yes' })).status, 409);
  assert.deepEqual(await (await send({ action: 'respond', id, answer: 'yes' })).json(), { answered: true });
  assert.equal((await send({ action: 'respond', id, answer: 'yes' })).status, 200);
  assert.equal((await send({ action: 'respond', id, answer: 'no' })).status, 409);
  assert.equal((await send({ action: 'read' })).status, 403);
  const { questions } = await (await send({ action: 'read' }, true)).json();
  assert.equal(questions[0].answer, 'yes');
  assert.deepEqual(projectSnapshot(state).question, { id, text: 'Já fez o backup?', answered: true });
  assert.equal((await send({ action: 'ask', kind: 'unsupported' }, true)).status, 400);
  const backupResponse = await send({ action: 'ask', kind: 'backup', text: 'Texto não usado' }, true);
  assert.equal(backupResponse.status, 200);
  const backupQuestion = (await backupResponse.json()).questions.at(-1);
  assert.equal(backupQuestion.kind, 'backup');
  assert.match(backupQuestion.text, /cópia de segurança/);
  assert.deepEqual(projectSnapshot(state).question, { id, text: backupQuestion.text, kind: 'backup', answered: false });
  assert.equal((await send({ action: 'respond', id, answer: 'unsure' })).status, 200);
  const backupHistory = await (await send({ action: 'read' }, true)).json();
  assert.equal(backupHistory.questions.at(-1).answer, 'unsure');
  assert.equal(projectSnapshot(state).question.answered, true);
  assert.equal(projectSnapshot(state).question.answer, undefined);
  state.published = false;
  assert.equal((await send({ action: 'respond', id, answer: 'yes' })).status, 404);
});
