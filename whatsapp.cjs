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
  `);
  const columns = database.prepare('PRAGMA table_info(whatsapp_outbox)').all();
  const legacy = columns.length && !columns.some(column => column.name === 'kind');
  if (legacy) database.exec('ALTER TABLE whatsapp_outbox RENAME TO whatsapp_outbox_legacy');
  database.exec(`
    CREATE TABLE IF NOT EXISTS whatsapp_outbox (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES service_orders(id),
      history_id INTEGER UNIQUE REFERENCES order_status_history(id),
      kind TEXT NOT NULL DEFAULT 'status' CHECK (kind IN ('status', 'portal', 'budget_available', 'budget_approved')),
      event_key TEXT UNIQUE,
      link_token TEXT,
      portal_origin TEXT,
      budget_revision TEXT REFERENCES order_budgets(revision),
      total_cents INTEGER,
      publication_revision TEXT,
      public_summary TEXT,
      recipient TEXT NOT NULL,
      created_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued',
      attempts INTEGER NOT NULL DEFAULT 0,
      available_at INTEGER NOT NULL DEFAULT 0,
      provider_id TEXT
    ) STRICT;
  `);
  if (legacy) {
    if (columns.some(column => column.name === 'id')) {
      database.exec(`
        INSERT INTO whatsapp_outbox
          (id, order_id, history_id, kind, event_key, link_token, portal_origin,
           recipient, created_at, state, attempts, available_at, provider_id)
        SELECT id, order_id, history_id,
               CASE WHEN history_id IS NULL THEN 'portal' ELSE 'status' END,
               portal_token, portal_token, portal_origin, recipient, created_at, state, attempts, available_at, provider_id
        FROM whatsapp_outbox_legacy;
      `);
    } else {
      database.exec(`
        INSERT INTO whatsapp_outbox
          (id, order_id, history_id, recipient, created_at, state, attempts, available_at, provider_id)
        SELECT old.history_id, history.order_id, old.history_id, old.recipient, history.created_at,
               old.state, old.attempts, old.available_at, old.provider_id
        FROM whatsapp_outbox_legacy AS old
        JOIN order_status_history AS history ON history.id = old.history_id;
      `);
    }
    database.exec('DROP TABLE whatsapp_outbox_legacy');
  } else if (columns.length && !columns.some(column => column.name === 'publication_revision')) {
    database.exec(`
      ALTER TABLE whatsapp_outbox ADD COLUMN publication_revision TEXT;
      ALTER TABLE whatsapp_outbox ADD COLUMN public_summary TEXT;
    `);
  }
  database.exec(`
    CREATE INDEX IF NOT EXISTS whatsapp_outbox_pending ON whatsapp_outbox(state, available_at);
    CREATE INDEX IF NOT EXISTS whatsapp_outbox_order ON whatsapp_outbox(order_id, id);
  `);
}

function createWhatsAppQueue(database) {
  const enqueue = database.prepare(`
    INSERT INTO whatsapp_outbox (order_id, history_id, recipient, created_at)
    SELECT history.order_id, history.id, consent.phone, history.created_at FROM order_status_history AS history
    JOIN service_orders AS orders ON orders.id = history.order_id
    JOIN whatsapp_consent AS consent ON consent.customer_id = orders.customer_id
    WHERE history.id = ?
  `);

  return {
    enqueue: id => enqueue.run(id),

    enqueuePortal(orderId, token, origin, timestamp) {
      database.prepare(`
        INSERT INTO whatsapp_outbox (order_id, kind, event_key, link_token, portal_origin, recipient, created_at)
        SELECT orders.id, 'portal', ?, ?, ?, consent.phone, ? FROM service_orders AS orders
        JOIN whatsapp_consent AS consent ON consent.customer_id = orders.customer_id
        WHERE orders.id = ? AND NOT EXISTS (
          SELECT 1 FROM whatsapp_outbox WHERE link_token = ? AND kind = 'budget_available'
        ) ON CONFLICT(event_key) DO NOTHING
      `).run(token, token, origin, timestamp, orderId, token);
    },

    enqueueBudget(orderId, token, origin, budget, timestamp) {
      database.prepare(`
        UPDATE whatsapp_outbox SET state = 'canceled'
        WHERE order_id = ? AND state = 'queued'
          AND ((kind = 'portal' AND publication_revision IS NULL) OR (kind = 'budget_available' AND budget_revision <> ?))
      `).run(orderId, budget.revision);
      database.prepare(`
        INSERT INTO whatsapp_outbox
          (order_id, kind, event_key, link_token, portal_origin, budget_revision, total_cents, recipient, created_at)
        SELECT orders.id, 'budget_available', ?, ?, ?, ?, ?, consent.phone, ? FROM service_orders AS orders
        JOIN whatsapp_consent AS consent ON consent.customer_id = orders.customer_id
        WHERE orders.id = ? ON CONFLICT(event_key) DO NOTHING
      `).run(`budget:${token}:${budget.revision}`, token, origin, budget.revision, budget.totalCents, timestamp, orderId);
    },

    enqueueApproval(orderId, budget) {
      database.prepare(`
        UPDATE whatsapp_outbox SET state = 'canceled'
        WHERE order_id = ? AND kind = 'budget_available' AND state = 'queued'
      `).run(orderId);
      database.prepare(`
        INSERT INTO whatsapp_outbox
          (order_id, kind, event_key, budget_revision, total_cents, recipient, created_at)
        SELECT orders.id, 'budget_approved', ?, ?, ?, consent.phone, ? FROM service_orders AS orders
        JOIN whatsapp_consent AS consent ON consent.customer_id = orders.customer_id
        WHERE orders.id = ? ON CONFLICT(event_key) DO NOTHING
      `).run(`approval:${budget.revision}`, budget.revision, budget.totalCents, budget.approvedAt, orderId);
    },

    updatePublicNotice(orderId, token, origin, update, timestamp) {
      database.prepare(`
        UPDATE whatsapp_outbox SET state = 'canceled', public_summary = NULL
        WHERE order_id = ? AND publication_revision IS NOT NULL AND state = 'queued'
      `).run(orderId);
      if (!update.summary) return;
      database.prepare(`
        INSERT INTO whatsapp_outbox
          (order_id, kind, event_key, link_token, portal_origin, publication_revision, public_summary, recipient, created_at)
        SELECT orders.id, 'portal', ?, ?, ?, ?, ?, consent.phone, ? FROM service_orders AS orders
        JOIN whatsapp_consent AS consent ON consent.customer_id = orders.customer_id
        WHERE orders.id = ? ON CONFLICT(event_key) DO NOTHING
      `).run(`update:${token}:${update.revision}`, token, origin, update.revision, update.summary, timestamp, orderId);
    },

    cancelPortal(orderId, token) {
      database.prepare(`
        UPDATE whatsapp_outbox SET state = 'canceled', public_summary = NULL
        WHERE order_id = ? AND link_token = ? AND state = 'queued'
      `).run(orderId, token);
    },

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
          UPDATE whatsapp_outbox SET state = 'canceled', public_summary = NULL
          WHERE state = 'queued' AND order_id IN (SELECT id FROM service_orders WHERE customer_id = ?)
        `).run(customerId);
      }
    },

    history(orderId) {
      return database.prepare(`
        SELECT messages.created_at, CASE messages.kind
          WHEN 'portal' THEN CASE WHEN messages.publication_revision IS NOT NULL
            THEN 'Atualização pública da OS' ELSE 'Link de acompanhamento' END
          WHEN 'budget_available' THEN 'Orçamento disponível'
          WHEN 'budget_approved' THEN 'Orçamento aprovado'
          ELSE history.status END AS status, messages.state
        FROM whatsapp_outbox AS messages
        LEFT JOIN order_status_history AS history ON history.id = messages.history_id
        WHERE messages.order_id = ? ORDER BY messages.id DESC
      `).all(orderId);
    },

    async synchronizeReceipts(read, now = Date.now()) {
      const jobs = database.prepare(`
        UPDATE whatsapp_outbox SET available_at = ?
        WHERE id IN (
          SELECT messages.id FROM whatsapp_outbox AS messages
          WHERE messages.state IN ('accepted', 'sent', 'delivered', 'failed')
            AND messages.provider_id IS NOT NULL AND messages.available_at <= ?
            AND unixepoch(messages.created_at) >= ?
          ORDER BY messages.available_at, messages.id LIMIT ?
        ) RETURNING id, provider_id
      `).all(now + 60_000, now, Math.floor(now / 1000) - receiptRetentionSeconds, receiptBatchSize)
        .filter(job => validMessageId(job.provider_id));
      if (!jobs.length) return;

      const states = await read(jobs.map(job => job.provider_id));
      const find = database.prepare('SELECT state FROM whatsapp_outbox WHERE id = ? AND provider_id = ?');
      const update = database.prepare(`
        UPDATE whatsapp_outbox SET state = ? WHERE id = ? AND provider_id = ? AND state = ?
      `);
      for (const [index, job] of jobs.entries()) {
        const state = states[index];
        const row = find.get(job.id, job.provider_id);
        if (row && receiptStates.indexOf(state) > receiptStates.indexOf(row.state)) {
          update.run(state, job.id, job.provider_id, row.state);
        }
      }
    },

    async deliverOne(send, now = Date.now()) {
      // A previous process might have stopped after Meta accepted the message.
      database.prepare("UPDATE whatsapp_outbox SET state = 'uncertain', public_summary = NULL WHERE state = 'sending' AND available_at <= ?").run(now);
      const eligible = alias => `(
        ${alias}.kind = 'status'
        OR (${alias}.kind = 'portal' AND ${alias}.publication_revision IS NULL AND ${alias}.portal_origin = $portal)
        OR (${alias}.kind = 'portal' AND ${alias}.publication_revision IS NOT NULL AND ${alias}.portal_origin = $update)
        OR (${alias}.kind = 'budget_available' AND ${alias}.portal_origin = $budget)
        OR (${alias}.kind = 'budget_approved' AND $approval = 1)
      )`;
      const job = database.prepare(`
        UPDATE whatsapp_outbox SET state = 'sending', attempts = attempts + 1, available_at = $lease
        WHERE id = (
          SELECT pending.id FROM whatsapp_outbox AS pending
          WHERE pending.state = 'queued' AND pending.available_at <= $now
            AND ${eligible('pending')}
            AND (pending.link_token IS NULL OR NOT EXISTS (
              SELECT 1 FROM order_portal_publication AS changing
              WHERE changing.order_id = pending.order_id AND changing.busy_until > $now
            ))
            AND NOT EXISTS (
              SELECT 1 FROM whatsapp_outbox AS previous
              WHERE previous.order_id = pending.order_id AND previous.id < pending.id
                AND previous.state IN ('queued', 'sending') AND ${eligible('previous')}
            )
          ORDER BY pending.id LIMIT 1
        ) RETURNING id, recipient, attempts
      `).get({
        lease: now + 60_000, now, portal: send.portalOrigin ?? '',
        budget: send.budgetOrigin ?? '', update: send.updateOrigin ?? '', approval: send.approvalConfigured ? 1 : 0,
      });
      if (!job) return false;

      const event = database.prepare(`
        SELECT orders.id AS orderId, history.status, consent.phone AS authorizedPhone,
               messages.link_token AS portalToken, messages.portal_origin AS portalOrigin,
               messages.kind, messages.budget_revision AS budgetRevision, messages.total_cents AS totalCents,
               json_extract(publication.selection, '$.budgetRevision') AS publishedRevision,
               messages.publication_revision AS updateRevision, messages.public_summary AS publicSummary,
               json_extract(publication.selection, '$.publicRevision') AS currentUpdateRevision,
               orders.tracking_token AS currentToken, publication.published_at AS publishedAt
        FROM whatsapp_outbox AS messages
        JOIN service_orders AS orders ON orders.id = messages.order_id
        LEFT JOIN order_status_history AS history ON history.id = messages.history_id
        LEFT JOIN whatsapp_consent AS consent ON consent.customer_id = orders.customer_id
        LEFT JOIN order_portal_publication AS publication ON publication.order_id = orders.id
        WHERE messages.id = ?
      `).get(job.id);

      const validLink = !event.portalToken || (event.portalToken === event.currentToken && event.publishedAt);
      const validBudget = event.kind !== 'budget_available' || event.budgetRevision === event.publishedRevision;
      const validUpdate = !event.updateRevision || (event.updateRevision === event.currentUpdateRevision && event.publicSummary);
      const result = validLink && validBudget && validUpdate && event.authorizedPhone === job.recipient
        ? await send({
          orderId: event.orderId, status: event.status, recipient: job.recipient,
          portalToken: event.portalToken, portalOrigin: event.portalOrigin, kind: event.kind, totalCents: event.totalCents,
          publicSummary: event.publicSummary,
        }).catch(() => ({ state: 'uncertain' }))
        : { state: 'canceled' };
      let state = result.state;
      const nextAttempt = now + Math.min(60 * 60_000, 30_000 * 2 ** job.attempts);
      if (state === 'retry') state = job.attempts < 8 ? 'queued' : 'failed';
      database.prepare(`
        UPDATE whatsapp_outbox SET state = $state, provider_id = $provider, available_at = $available,
          public_summary = CASE WHEN $state = 'queued' THEN public_summary ELSE NULL END
        WHERE id = $id AND state = 'sending'
      `).run({ state, provider: result.providerId ?? null, available: state === 'queued' ? nextAttempt : now, id: job.id });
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

  const portalTemplate = env.WHATSAPP_PORTAL_TEMPLATE;
  const updateTemplate = env.WHATSAPP_PUBLIC_UPDATE_TEMPLATE;
  const budgetTemplate = env.WHATSAPP_BUDGET_TEMPLATE;
  const approvalTemplate = env.WHATSAPP_BUDGET_APPROVED_TEMPLATE;
  const validTemplate = value => /^[a-z0-9_]+$/.test(value ?? '');
  let linkOrigin = null;
  try {
    const prefix = new URL(env.WHATSAPP_PORTAL_LINK_PREFIX);
    if (prefix.protocol === 'https:' && prefix.href === `${prefix.origin}/os/`) linkOrigin = prefix.origin;
  } catch {
    // Non-link templates can still be sent.
  }

  const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const send = async ({ orderId, status, recipient, portalToken, portalOrigin, kind, totalCents, publicSummary }) => {
    const code = `OS-${String(orderId).padStart(6, '0')}`;
    const label = status === 'Pronta' ? 'Pronta para retirada' : status;
    const budget = kind === 'budget_available' || kind === 'budget_approved';
    if (budget && (!Number.isSafeInteger(totalCents) || totalCents <= 0)) return { state: 'failed' };

    const name = kind === 'budget_approved' ? approvalTemplate : kind === 'budget_available'
      ? budgetTemplate : publicSummary ? updateTemplate : portalToken ? portalTemplate : template;
    if (!validTemplate(name) || (portalToken && (!linkOrigin || linkOrigin !== portalOrigin
        || !/^[A-Za-z0-9_-]{32}$/.test(portalToken)))) return { state: 'failed' };

    const values = budget ? [code, money.format(totalCents / 100)] : publicSummary ? [code, publicSummary] : portalToken ? [code] : [code, label];
    const components = [{ type: 'body', parameters: values.map(text => ({ type: 'text', text })) }];
    if (portalToken) {
      components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: portalToken }] });
    }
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
            name,
            language: { code: 'pt_BR' },
            components,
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
  send.portalOrigin = validTemplate(portalTemplate) ? linkOrigin : null;
  send.updateOrigin = validTemplate(updateTemplate) ? linkOrigin : null;
  send.budgetOrigin = validTemplate(budgetTemplate) ? linkOrigin : null;
  send.approvalConfigured = validTemplate(approvalTemplate);
  return send;
}

module.exports = { createWhatsAppQueue, metaSender, migrateWhatsApp };
