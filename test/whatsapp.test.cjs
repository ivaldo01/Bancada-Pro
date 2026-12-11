const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');
const { createWhatsAppQueue, metaSender } = require('../whatsapp.cjs');

function fixture(t) {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const order = (customerId) => desk.addOrder({
    deviceId: desk.addDevice({ customerId, category: 'Celular', model: 'Teste' }),
    reportedIssue: 'Falha no carregamento', checklist: [], photos: [],
  });
  return { database, desk, order, queue: createWhatsAppQueue(database) };
}

test('fila automática exige autorização, ordena o envio e cancela mensagens pendentes ao revogar', async t => {
  const { desk, order, queue } = fixture(t);
  const customerId = desk.addCustomer({ name: 'Cliente', phone: '(11) 99999-8888' });
  const previous = order(customerId);
  assert.deepEqual(queue.history(previous), []);
  desk.setWhatsAppConsent(customerId, true);
  const id = order(customerId);
  desk.setStatus(id, 'Em reparo');
  desk.setStatus(id, 'Em reparo');

  const statuses = [];
  const send = async event => {
    assert.equal(event.recipient, '5511999998888');
    statuses.push(event.status);
    return { state: 'accepted', providerId: 'fixture' };
  };
  await queue.deliverOne(send);
  await queue.deliverOne(send);
  assert.equal(await queue.deliverOne(send), false);
  assert.deepEqual(statuses, ['Recebida', 'Em reparo']);
  desk.setStatus(id, 'Cancelada');
  desk.setWhatsAppConsent(customerId, false);
  desk.setWhatsAppConsent(customerId, true);
  assert.equal(await queue.deliverOne(send), false);
  assert.equal(queue.history(id)[0].state, 'canceled');
});

test('reagenda falha transitória sem repetir um envio que já foi aceito', async t => {
  const { desk, order, queue } = fixture(t);
  const id = order(desk.addCustomer({ name: 'Cliente', phone: '+351 912345678', whatsappConsent: true }));
  assert.equal(await queue.deliverOne(async () => ({ state: 'retry' }), 0), true);
  assert.equal(await queue.deliverOne(async () => { throw Error('Cedo demais'); }, 59_999), false);
  await queue.deliverOne(async () => ({ state: 'accepted', providerId: 'fixture' }), 60_000);
  assert.equal(queue.history(id)[0].state, 'accepted');
  assert.equal(await queue.deliverOne(async () => ({ state: 'accepted' }), 120_000), false);
});

test('Meta recebe somente número, código e status pelo modelo aprovado', async () => {
  const env = { WHATSAPP_PHONE_NUMBER_ID: '123', WHATSAPP_ACCESS_TOKEN: 'fixture',
    WHATSAPP_GRAPH_VERSION: 'v25.0', WHATSAPP_STATUS_TEMPLATE: 'bancada_status_os' };
  const send = metaSender(env, async (url, options) => {
    assert.equal(url, 'https://graph.facebook.com/v25.0/123/messages');
    const { to, type, template } = JSON.parse(options.body);
    assert.equal(to, '5511999998888');
    assert.equal(type, 'template');
    assert.deepEqual(template.components[0].parameters, [
      { type: 'text', text: 'OS-000042' }, { type: 'text', text: 'Pronta para retirada' },
    ]);
    assert.equal(template.language.code, 'pt_BR');
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.fixture' }] }));
  });
  assert.deepEqual(await send({ orderId: 42, status: 'Pronta', recipient: '5511999998888' }),
    { state: 'accepted', providerId: 'wamid.fixture' });
  assert.equal(metaSender({}), null);
});
