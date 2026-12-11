const { receiptBatchSize, receiptRetentionSeconds, receiptStates, validMessageId } = require('./whatsapp-receipts.cjs');

function whatsappNumber(value) {
  const phone = value.trim();
  if (!/^\+?[\d\s().-]+$/.test(phone)) return null;
  const digits = phone.replace(/\D/g, '');
  if (phone.startsWith('+')) return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
  if (/^55[1-9]\d{9,10}$/.test(digits)) return digits;
  return /^[1-9]\d{9,10}$/.test(digits) ? `55${digits}` : null;
}

function migrateWhatsApp(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS whatsapp_consent (
      customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
      phone TEXT NOT NULL,
      granted_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS whatsapp_outbox (
      history_id INTEGER PRIMARY KEY REFERENCES order_status_history(id),
      recipient TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued',
      attempts INTEGER NOT NULL DEFAULT 0,
      available_at INTEGER NOT NULL DEFAULT 0,
      provider_id TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS whatsapp_outbox_pending ON whatsapp_outbox(state, available_at);
  `);
}

function createWhatsAppQueue(database) {
  const enqueue = database.prepare(`
    INSERT INTO whatsapp_outbox (history_id, recipient)
    SELECT history.id, consent.phone FROM order_status_history AS history
    JOIN service_orders AS orders ON orders.id = history.order_id
    JOIN whatsapp_consent AS consent ON consent.customer_id = orders.customer_id
    WHERE history.id = ?
  `);

  return {
    enqueue: id => enqueue.run(id),

    setConsent(customerId, enabled) {
      const customer = database.prepare('SELECT phone FROM customers WHERE id = ?').get(customerId);
      if (!customer) throw new Error('Selecione um cliente cadastrado.');
      if (enabled) {
        const recipient = whatsappNumber(customer.phone);
        if (!recipient) throw new Error('Informe um telefone com DDD ou com código internacional.');
        database.prepare(`
          INSERT INTO whatsapp_consent (customer_id, phone, granted_at) VALUES (?, ?, ?)
          ON CONFLICT (customer_id) DO UPDATE SET phone = excluded.phone, granted_at = excluded.granted_at
        `).run(customerId, recipient, Date.now());
      } else {
        database.prepare('DELETE FROM whatsapp_consent WHERE customer_id = ?').run(customerId);
        database.prepare(`
          UPDATE whatsapp_outbox SET state = 'canceled'
          WHERE state = 'queued' AND history_id IN (
            SELECT history.id FROM order_status_history AS history
            JOIN service_orders AS orders ON orders.id = history.order_id
            WHERE orders.customer_id = ?
          )
        `).run(customerId);
      }
    },

    history(orderId) {
      return database.prepare(`
        SELECT history.created_at, history.status, messages.state
        FROM whatsapp_outbox AS messages
        JOIN order_status_history AS history ON history.id = messages.history_id
        WHERE history.order_id = ? ORDER BY history.id DESC
      `).all(orderId);
    },

    async synchronizeReceipts(read, now = Date.now()) {
      const jobs = database.prepare(`
        UPDATE whatsapp_outbox SET available_at = ?
        WHERE history_id IN (
          SELECT messages.history_id FROM whatsapp_outbox AS messages
          JOIN order_status_history AS history ON history.id = messages.history_id
          WHERE messages.state IN ('accepted', 'sent', 'delivered', 'failed')
            AND messages.provider_id IS NOT NULL AND messages.available_at <= ?
            AND unixepoch(history.created_at) >= ?
          ORDER BY messages.available_at, messages.history_id LIMIT ?
        ) RETURNING history_id, provider_id
      `).all(now + 60_000, now, Math.floor(now / 1000) - receiptRetentionSeconds, receiptBatchSize)
        .filter(job => validMessageId(job.provider_id));
      if (!jobs.length) return;

      const states = await read(jobs.map(job => job.provider_id));
      const find = database.prepare('SELECT state FROM whatsapp_outbox WHERE history_id = ? AND provider_id = ?');
      const update = database.prepare(`
        UPDATE whatsapp_outbox SET state = ? WHERE history_id = ? AND provider_id = ? AND state = ?
      `);
      for (const [index, job] of jobs.entries()) {
        const state = states[index];
        const row = find.get(job.history_id, job.provider_id);
        if (row && receiptStates.indexOf(state) > receiptStates.indexOf(row.state)) {
          update.run(state, job.history_id, job.provider_id, row.state);
        }
      }
    },

    async deliverOne(send, now = Date.now()) {
      // A previous process might have stopped after Meta accepted the message.
      database.prepare("UPDATE whatsapp_outbox SET state = 'uncertain' WHERE state = 'sending' AND available_at <= ?").run(now);
      const job = database.prepare(`
        UPDATE whatsapp_outbox SET state = 'sending', attempts = attempts + 1, available_at = ?
        WHERE history_id = (
          SELECT pending.history_id FROM whatsapp_outbox AS pending
          JOIN order_status_history AS history ON history.id = pending.history_id
          WHERE pending.state = 'queued' AND pending.available_at <= ?
            AND NOT EXISTS (
              SELECT 1 FROM whatsapp_outbox AS previous
              JOIN order_status_history AS earlier ON earlier.id = previous.history_id
              WHERE earlier.order_id = history.order_id AND earlier.id < history.id
                AND previous.state IN ('queued', 'sending')
            )
          ORDER BY pending.history_id LIMIT 1
        ) RETURNING history_id, recipient, attempts
      `).get(now + 60_000, now);
      if (!job) return false;

      const event = database.prepare(`
        SELECT orders.id AS orderId, history.status, consent.phone AS authorizedPhone
        FROM order_status_history AS history
        JOIN service_orders AS orders ON orders.id = history.order_id
        LEFT JOIN whatsapp_consent AS consent ON consent.customer_id = orders.customer_id
        WHERE history.id = ?
      `).get(job.history_id);

      const result = event.authorizedPhone === job.recipient
        ? await send({ ...event, recipient: job.recipient }).catch(() => ({ state: 'uncertain' }))
        : { state: 'canceled' };
      let state = result.state;
      const nextAttempt = now + Math.min(60 * 60_000, 30_000 * 2 ** job.attempts);
      if (state === 'retry') state = job.attempts < 8 ? 'queued' : 'failed';
      database.prepare(`
        UPDATE whatsapp_outbox SET state = ?, provider_id = ?, available_at = ?
        WHERE history_id = ? AND state = 'sending'
      `).run(state, result.providerId ?? null, state === 'queued' ? nextAttempt : now, job.history_id);
      return true;
    },
  };
}

function metaSender(env = process.env, request = fetch) {
  const phoneId = env.WHATSAPP_PHONE_NUMBER_ID;
  const accessToken = env.WHATSAPP_ACCESS_TOKEN;
  const version = env.WHATSAPP_GRAPH_VERSION;
  const template = env.WHATSAPP_STATUS_TEMPLATE;
  if (!/^\d+$/.test(phoneId ?? '') || !accessToken || !/^v\d+\.\d+$/.test(version ?? '')
      || !/^[a-z0-9_]+$/.test(template ?? '')) return null;

  return async ({ orderId, status, recipient }) => {
    const label = status === 'Pronta' ? 'Pronta para retirada' : status;
    let response;
    try {
      response = await request(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: recipient,
          type: 'template',
          template: {
            name: template,
            language: { code: 'pt_BR' },
            components: [{
              type: 'body',
              parameters: [`OS-${String(orderId).padStart(6, '0')}`, label].map(text => ({ type: 'text', text })),
            }],
          },
        }),
      });
    } catch (error) {
      const definitelyUnsent = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'];
      return { state: definitelyUnsent.includes(error.cause?.code) ? 'retry' : 'uncertain' };
    }
    if (response.status === 429 || response.status === 401 || response.status === 403) return { state: 'retry' };
    if (response.status >= 500) return { state: 'uncertain' };
    if (!response.ok) return { state: 'failed' };
    const data = await response.json();
    const providerId = data.messages?.[0]?.id;
    return typeof providerId === 'string' && providerId ? { state: 'accepted', providerId } : { state: 'uncertain' };
  };
}

module.exports = { createWhatsAppQueue, metaSender, migrateWhatsApp };
