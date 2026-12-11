const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');
const { createWhatsAppQueue, metaSender } = require('../whatsapp.cjs');
const { pickupReminderSchedule } = require('../pickup-reminders.cjs');

const day = 86_400_000;
const now = Date.parse('2026-12-11T15:00:00.250Z');

function fixture(t) {
  const database = openStorage(':memory:');
  t.after(() => database.close());
  const desk = createServiceDesk(database);
  const queue = createWhatsAppQueue(database);
  const age = (id, days) => {
    const timestamp = new Date(now - day * days).toISOString();
    database.prepare(`
      UPDATE order_status_history SET created_at = ?
      WHERE id = (SELECT max(id) FROM order_status_history WHERE order_id = ? AND status = 'Pronta')
    `).run(timestamp, id);
  };

  function ready(id) {
    const answers = Object.fromEntries(desk.getOrder(id).exitItems.map(([key]) => [key, 'ok']));
    desk.setStatus(id, 'Pronta', answers);
  }

  function order(days, consent = true) {
    const customerId = desk.addCustomer({ name: 'Cliente', phone: '11999998888', whatsappConsent: consent });
    const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Teste' });
    const id = desk.addOrder({ deviceId, reportedIssue: 'Carga', checklist: [], photos: [] });
    ready(id);
    age(id, days);
    return id;
  }

  function reminders(id) {
    return queue.history(id).filter(event => event.status.startsWith('Lembrete de retirada'));
  }

  return { desk, queue, order, ready, age, reminders };
}

test('usa somente o último marco devido e não repete avisos ao reprocessar', t => {
  const { queue, order, reminders } = fixture(t);
  const fresh = order(0);
  const pending = order(29);
  const old = order(70);
  const noConsent = order(75, false);
  queue.schedulePickupReminders([15, 30, 60], now);
  queue.schedulePickupReminders([15, 30, 60], now);
  assert.equal(reminders(fresh).length, 0);
  assert.deepEqual(reminders(old).map(row => row.status), ['Lembrete de retirada · 60 dias']);
  assert.deepEqual(reminders(pending).map(row => row.status), ['Lembrete de retirada · 15 dias']);
  assert.equal(reminders(noConsent).length, 0);
  queue.schedulePickupReminders([15, 30, 60], now + day);
  assert.deepEqual(reminders(pending).map(row => [row.status, row.state]), [
    ['Lembrete de retirada · 30 dias', 'queued'],
    ['Lembrete de retirada · 15 dias', 'canceled'],
  ]);
});

test('cancela lembretes após entrega ou reabertura e começa nova contagem ao liberar novamente', t => {
  const { desk, queue, order, ready, age, reminders } = fixture(t);
  const delivered = order(17);
  const reopened = order(31);
  queue.schedulePickupReminders([15, 30, 60], now);
  desk.setStatus(delivered, 'Entregue');
  desk.setStatus(reopened, 'Em reparo');
  assert.equal(reminders(delivered)[0].state, 'canceled');
  assert.equal(reminders(reopened)[0].state, 'canceled');

  ready(reopened);
  age(reopened, 14);
  queue.schedulePickupReminders([15, 30, 60], now);
  assert.equal(reminders(reopened).length, 1);
  queue.schedulePickupReminders([15, 30, 60], now + day);
  assert.deepEqual(reminders(reopened).map(row => [row.status, row.state]), [
    ['Lembrete de retirada · 15 dias', 'queued'],
    ['Lembrete de retirada · 30 dias', 'canceled'],
  ]);
});

test('envia o código e o marco no modelo aprovado sem duplicar o aviso inicial atrasado', async t => {
  const { queue, order, reminders } = fixture(t);
  const id = order(15);
  queue.schedulePickupReminders([15, 30, 60], now - 1);
  assert.equal(reminders(id).length, 0);
  queue.schedulePickupReminders([15, 30, 60], now);
  const sent = [];
  const send = metaSender({
    WHATSAPP_PHONE_NUMBER_ID: '123',
    WHATSAPP_ACCESS_TOKEN: 'fixture',
    WHATSAPP_GRAPH_VERSION: 'v25.0',
    WHATSAPP_STATUS_TEMPLATE: 'status_os',
    WHATSAPP_PICKUP_TEMPLATE: 'retirada_os',
    WHATSAPP_PICKUP_REMINDER_TEMPLATE: 'lembrete_os',
  }, async (_url, options) => {
    const { template } = JSON.parse(options.body);
    sent.push([template.name, ...template.components[0].parameters.map(parameter => parameter.text)]);
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.fixture' }] }));
  });

  assert.equal(await queue.deliverOne(send, now), true);
  assert.equal(await queue.deliverOne(send, now), true);
  assert.equal(await queue.deliverOne(send, now), false);
  assert.deepEqual(sent, [['status_os', 'OS-000001', 'Recebida'], ['lembrete_os', 'OS-000001', '15']]);
  assert.equal(reminders(id)[0].state, 'accepted');
  assert.deepEqual(reminders(id)[0].reminderAttempts.map(item => item.outcome), ['accepted']);
});

test('registra separadamente falha transitória e nova tentativa', async t => {
  const { queue, order, reminders } = fixture(t);
  const id = order(20);
  queue.schedulePickupReminders([15, 30, 60], now);
  let calls = 0;
  const send = async event => {
    if (!event.reminderDays) return { state: 'accepted' };
    calls++;
    return { state: calls === 1 ? 'retry' : 'accepted' };
  };
  send.reminderSchedule = [15, 30, 60];
  await queue.deliverOne(send, now);
  await queue.deliverOne(send, now);
  assert.equal(await queue.deliverOne(send, now + 59_999), false);
  await queue.deliverOne(send, now + 60_000);
  assert.deepEqual(reminders(id)[0].reminderAttempts.map(item => item.outcome), ['retry', 'accepted']);
});

test('aceita uma régua configurada e desativa entradas inválidas', () => {
  assert.deepEqual(pickupReminderSchedule(), [15, 30, 60]);
  assert.deepEqual(pickupReminderSchedule('60, 15, 30, 15'), [15, 30, 60]);
  assert.deepEqual(pickupReminderSchedule('12,24'), [12, 24]);
  assert.deepEqual(pickupReminderSchedule(''), []);
  assert.deepEqual(pickupReminderSchedule('0,15'), []);
  assert.deepEqual(pickupReminderSchedule('366,15'), []);
});
