const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');
const { createWhatsAppQueue, metaSender } = require('../whatsapp.cjs');

test('envia comprovante na abertura e aviso somente para a retirada que segue atual', async t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const queue = createWhatsAppQueue(database);
  const customerId = desk.addCustomer({ name: 'Cliente', phone: '11999998888', whatsappConsent: true });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Aparelho', imei: 'Registro interno' });
  const id = desk.addOrder({ deviceId, reportedIssue: 'Carga', intakeNotes: 'Nota privada', checklist: [], photos: [] });
  const answers = Object.fromEntries(desk.getOrder(id).exitItems.map(([key]) => [key, 'ok']));
  desk.setStatus(id, 'Pronta', answers);
  desk.setStatus(id, 'Em reparo');
  desk.setStatus(id, 'Pronta', answers);

  const names = [];
  const render = async data => {
    assert.deepEqual(Object.keys(data).sort(), ['category', 'code', 'model', 'receivedAt']);
    assert.equal(data.code, 'OS-000001');
    assert.equal(data.model, 'Aparelho');
    return Buffer.from('%PDF-1.7 teste');
  };
  const send = metaSender({
    WHATSAPP_ACCESS_TOKEN: 'fixture',
    WHATSAPP_PHONE_NUMBER_ID: '123',
    WHATSAPP_GRAPH_VERSION: 'v25.0',
    WHATSAPP_STATUS_TEMPLATE: 'estado_os',
    WHATSAPP_RECEIPT_TEMPLATE: 'comprovante_os',
    WHATSAPP_PICKUP_TEMPLATE: 'retirada_os',
  }, async (url, options) => {
    if (url.endsWith('/media')) {
      assert.equal(options.body.get('file').type, 'application/pdf');
      assert.equal(options.body.get('file').name, 'Comprovante-OS-000001.pdf');
      assert.match(await options.body.get('file').text(), /^%PDF/);
      return new Response(JSON.stringify({ id: 'documento.fixture' }));
    }
    const { template } = JSON.parse(options.body);
    names.push(template.name);
    if (template.name === 'comprovante_os') {
      const [header, body] = template.components;
      assert.deepEqual(header.parameters, [{ type: 'document', document: { id: 'documento.fixture', filename: 'Comprovante-OS-000001.pdf' } }]);
      assert.deepEqual(body.parameters, [{ type: 'text', text: 'OS-000001' }]);
    }
    if (template.name === 'retirada_os') assert.deepEqual(template.components[0].parameters, [{ type: 'text', text: 'OS-000001' }]);
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${template.name}` }] }));
  }, render);
  for (let index = 0; index < 4; index++) assert.equal(await queue.deliverOne(send), true);
  assert.equal(await queue.deliverOne(send), false);
  assert.deepEqual(names, ['comprovante_os', 'estado_os', 'retirada_os']);
  assert.deepEqual(queue.history(id).map(event => [event.status, event.state]), [
    ['Aviso de retirada', 'accepted'],
    ['Em reparo', 'accepted'],
    ['Pronta', 'canceled'],
    ['Comprovante de entrada', 'accepted'],
  ]);
});

test('não entrega o documento se o cliente revoga a autorização durante o upload', async t => {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente', phone: '11999998888', whatsappConsent: true });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Aparelho' });
  const id = desk.addOrder({ deviceId, reportedIssue: 'Carga', checklist: [], photos: [] });
  const sender = metaSender({
    WHATSAPP_ACCESS_TOKEN: 'fixture',
    WHATSAPP_PHONE_NUMBER_ID: '123',
    WHATSAPP_GRAPH_VERSION: 'v25.0',
    WHATSAPP_STATUS_TEMPLATE: 'estado_os',
    WHATSAPP_RECEIPT_TEMPLATE: 'comprovante_os',
  }, async url => {
    assert.match(url, /\/media$/);
    desk.setWhatsAppConsent(customerId, false);
    return new Response(JSON.stringify({ id: 'documento.fixture' }));
  }, async () => Buffer.from('%PDF-1.7 teste'));
  assert.equal(await createWhatsAppQueue(database).deliverOne(sender), true);
  assert.equal(desk.whatsappHistory(id)[0].state, 'canceled');
});
