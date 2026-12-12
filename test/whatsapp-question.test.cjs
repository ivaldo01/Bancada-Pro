const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');
const { createOrderPublication } = require('../order-publication.cjs');
const { createWhatsAppQueue } = require('../whatsapp.cjs');

test('avisa uma vez por pergunta publicada e consulta o hub antes do envio', async t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const queue = createWhatsAppQueue(database);
  const customerId = desk.addCustomer({ name: 'Cliente', phone: '85999990000', whatsappConsent: true });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Modelo' });
  const id = desk.addOrder({ deviceId, reportedIssue: 'Tela', checklist: [], photos: [] });
  const question = { id: 'a'.repeat(32), text: 'Já confirmou o backup?', askedAt: new Date().toISOString() };
  const client = {
    origin: 'https://hub.example',
    submit: async () => {},
    questions: async () => [question],
  };
  const publication = createOrderPublication(database, desk.getOrder, client);
  await assert.rejects(publication.questions(id, question.text), /Publique a OS/);
  await publication.change(id, { photoIds: [] });
  await publication.questions(id, question.text);
  await publication.questions(id);
  await publication.change(id, { photoIds: [] });
  const notices = () => database.prepare('SELECT * FROM whatsapp_outbox WHERE question_id IS NOT NULL ORDER BY id').all();
  assert.equal(notices().length, 1);
  assert.equal(notices()[0].state, 'queued');
  assert.doesNotMatch(notices()[0].public_summary, /backup/);

  const delivered = [];
  const send = async payload => {
    delivered.push(payload);
    return { state: 'sent' };
  };
  send.updateOrigin = client.origin;
  const now = Date.now();
  await queue.deliverOne(send, now);
  assert.equal(delivered.length, 1); // aviso normal de abertura
  await queue.deliverOne(send, now, async () => { throw new Error('Hub indisponível'); });
  assert.equal(notices()[0].state, 'queued');
  await queue.deliverOne(send, now + 120_000, async (origin, token, questionId) => {
    assert.equal(origin, client.origin);
    assert.equal(token, notices()[0].link_token);
    assert.equal(questionId, question.id);
    return true;
  });
  assert.equal(notices()[0].state, 'sent');
  assert.match(delivered[1].publicSummary, /uma pergunta/);

  question.id = 'b'.repeat(32);
  await publication.questions(id, question.text);
  await queue.deliverOne(send, now + 120_000, async () => false);
  assert.equal(notices()[1].state, 'canceled');
  assert.equal(delivered.length, 2);

  question.id = 'c'.repeat(32);
  await publication.questions(id, question.text);
  publication.requestChange(id, null);
  await queue.deliverOne(send, now + 120_000, async () => assert.fail('Uma revogação pendente deve impedir a consulta'));
  assert.equal(notices()[2].state, 'canceled');
});
