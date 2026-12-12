const { pickupReminderSchedule, schedulePickupReminders } = require('./pickup-reminders.cjs');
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
      provider_id TEXT,
      pickup_episode INTEGER REFERENCES order_status_history(id),
      reminder_days INTEGER,
      payload_kind TEXT,
      question_id TEXT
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
  } else if (columns.length) {
    if (!columns.some(column => column.name === 'publication_revision')) {
      database.exec(`
        ALTER TABLE whatsapp_outbox ADD COLUMN publication_revision TEXT;
        ALTER TABLE whatsapp_outbox ADD COLUMN public_summary TEXT;
      `);
    }
    if (!columns.some(column => column.name === 'pickup_episode')) {
      database.exec(`
        ALTER TABLE whatsapp_outbox ADD COLUMN pickup_episode INTEGER REFERENCES order_status_history(id);
        ALTER TABLE whatsapp_outbox ADD COLUMN reminder_days INTEGER;
      `);
    }
    if (!columns.some(column => column.name === 'payload_kind')) {
      database.exec('ALTER TABLE whatsapp_outbox ADD COLUMN payload_kind TEXT');
    }
    if (!columns.some(column => column.name === 'question_id')) {
      database.exec('ALTER TABLE whatsapp_outbox ADD COLUMN question_id TEXT');
    }
  }
  database.exec(`
    CREATE INDEX IF NOT EXISTS whatsapp_outbox_pending ON whatsapp_outbox(state, available_at);
    CREATE INDEX IF NOT EXISTS whatsapp_outbox_order ON whatsapp_outbox(order_id, id);
    CREATE INDEX IF NOT EXISTS whatsapp_outbox_pickup ON whatsapp_outbox(pickup_episode, reminder_days)
      WHERE pickup_episode IS NOT NULL;
    CREATE TABLE IF NOT EXISTS whatsapp_pickup_attempts (
      outbox_id INTEGER NOT NULL REFERENCES whatsapp_outbox(id),
      attempt INTEGER NOT NULL,
      attempted_at TEXT NOT NULL,
      outcome TEXT NOT NULL,
      PRIMARY KEY (outbox_id, attempt)
    ) STRICT;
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

    schedulePickupReminders: (schedule, now = Date.now()) => schedulePickupReminders(database, schedule, now),

    cancelPickupReminders(orderId) {
      database.prepare(`
        UPDATE whatsapp_outbox SET state = 'canceled'
        WHERE order_id = ? AND pickup_episode IS NOT NULL AND state = 'queued'
      `).run(orderId);
    },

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
        WHERE order_id = ? AND publication_revision IS NOT NULL AND question_id IS NULL AND state = 'queued'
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

    enqueueQuestionNotice(orderId, token, origin, question) {
      database.prepare(`
        INSERT INTO whatsapp_outbox
          (order_id, kind, event_key, link_token, portal_origin, publication_revision, public_summary, recipient, created_at, question_id)
        SELECT orders.id, 'portal', ?, ?, ?, ?, 'A assistência tem uma pergunta para você no acompanhamento da OS.', consent.phone, ?, ?
        FROM service_orders AS orders
        JOIN whatsapp_consent AS consent ON consent.customer_id = orders.customer_id
        JOIN order_portal_publication AS publication ON publication.order_id = orders.id
        WHERE orders.id = ? AND orders.tracking_token = ? AND publication.origin = ?
          AND publication.published_at IS NOT NULL AND orders.status NOT IN ('Entregue', 'Cancelada')
          AND NOT EXISTS (SELECT 1 FROM order_portal_pending WHERE order_id = orders.id AND payload IS NULL)
        ON CONFLICT(event_key) DO NOTHING
      `).run(`question:${token}:${question.id}`, token, origin, question.id, question.askedAt, question.id, orderId, token, origin);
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
      const attempts = database.prepare(`
        SELECT attempt.outbox_id, attempt.attempted_at,
               CASE WHEN attempt.outcome = 'sending' AND messages.state = 'uncertain' THEN 'uncertain'
                    ELSE attempt.outcome END AS outcome
        FROM whatsapp_pickup_attempts AS attempt
        JOIN whatsapp_outbox AS messages ON messages.id = attempt.outbox_id
        WHERE messages.order_id = ? ORDER BY attempt.attempt
      `).all(orderId);
      const byMessage = new Map();
      for (const { outbox_id, ...attempt } of attempts) {
        if (!byMessage.has(outbox_id)) byMessage.set(outbox_id, []);
        byMessage.get(outbox_id).push(attempt);
      }

      return database.prepare(`
        SELECT messages.id, messages.created_at, CASE
          WHEN messages.reminder_days IS NOT NULL THEN 'Lembrete de retirada · ' || messages.reminder_days || ' dias'
          WHEN messages.payload_kind = 'receipt' THEN 'Comprovante de entrada'
          WHEN messages.payload_kind = 'pickup' THEN 'Aviso de retirada'
          WHEN messages.question_id IS NOT NULL THEN 'Nova pergunta da assistência'
          WHEN messages.kind = 'portal' AND messages.publication_revision IS NOT NULL THEN 'Atualização pública da OS'
          WHEN messages.kind = 'portal' THEN 'Link de acompanhamento'
          WHEN messages.kind = 'budget_available' THEN 'Orçamento disponível'
          WHEN messages.kind = 'budget_approved' THEN 'Orçamento aprovado'
          ELSE history.status END AS status, messages.state
        FROM whatsapp_outbox AS messages
        LEFT JOIN order_status_history AS history ON history.id = messages.history_id
        WHERE messages.order_id = ? ORDER BY messages.id DESC
      `).all(orderId).map(({ id, ...message }) => ({ ...message, reminderAttempts: byMessage.get(id) ?? [] }));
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

    async deliverOne(send, now = Date.now(), confirmQuestion) {
      // A previous process might have stopped after Meta accepted the message.
      database.prepare("UPDATE whatsapp_outbox SET state = 'uncertain', public_summary = NULL WHERE state = 'sending' AND available_at <= ?").run(now);
      const eligible = alias => `(
        (${alias}.kind = 'status' AND (${alias}.reminder_days IS NULL OR $reminders = 1))
        OR (${alias}.kind = 'portal' AND ${alias}.publication_revision IS NULL AND ${alias}.portal_origin = $portal)
        OR (${alias}.kind = 'portal' AND ${alias}.publication_revision IS NOT NULL AND ${alias}.portal_origin = $update
          AND (${alias}.question_id IS NULL OR $questions = 1))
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
        reminders: send.reminderSchedule?.length ? 1 : 0, questions: confirmQuestion ? 1 : 0,
      });
      if (!job) return false;

      const event = database.prepare(`
        SELECT orders.id AS orderId, history.status, orders.status AS currentStatus, consent.phone AS authorizedPhone,
               orders.created_at AS receivedAt, devices.category, devices.model,
               history.id = (SELECT min(entry.id) FROM order_status_history AS entry WHERE entry.order_id = orders.id) AS intake,
               (SELECT max(entry.id) FROM order_status_history AS entry WHERE entry.order_id = orders.id) AS latestHistoryId,
               history.id AS statusHistoryId, messages.pickup_episode AS pickupEpisode, messages.reminder_days AS reminderDays,
               messages.link_token AS portalToken, messages.portal_origin AS portalOrigin,
               messages.kind, messages.budget_revision AS budgetRevision, messages.total_cents AS totalCents,
               json_extract(publication.selection, '$.budgetRevision') AS publishedRevision,
               messages.publication_revision AS updateRevision, messages.public_summary AS publicSummary, messages.question_id AS questionId,
               json_extract(publication.selection, '$.publicRevision') AS currentUpdateRevision,
               orders.tracking_token AS currentToken, publication.published_at AS publishedAt
        FROM whatsapp_outbox AS messages
        JOIN service_orders AS orders ON orders.id = messages.order_id
        JOIN devices ON devices.id = orders.device_id
        LEFT JOIN order_status_history AS history ON history.id = messages.history_id
        LEFT JOIN whatsapp_consent AS consent ON consent.customer_id = orders.customer_id
        LEFT JOIN order_portal_publication AS publication ON publication.order_id = orders.id
        WHERE messages.id = ?
      `).get(job.id);

      const validLink = !event.portalToken || (event.portalToken === event.currentToken && event.publishedAt);
      const validBudget = event.kind !== 'budget_available' || event.budgetRevision === event.publishedRevision;
      const validUpdate = event.questionId || !event.updateRevision || (event.updateRevision === event.currentUpdateRevision && event.publicSummary);
      const currentPickup = event.status !== 'Pronta' || (event.statusHistoryId === event.latestHistoryId && event.currentStatus === 'Pronta');
      const currentReminder = !event.pickupEpisode || (event.currentStatus === 'Pronta' && event.pickupEpisode === event.latestHistoryId);
      const stillAuthorized = () => database.prepare(`
        SELECT consent.phone FROM service_orders AS orders
        JOIN whatsapp_consent AS consent ON consent.customer_id = orders.customer_id
        WHERE orders.id = ?
      `).get(event.orderId)?.phone === job.recipient;
      const stillPendingQuestion = () => database.prepare(`
        SELECT 1 FROM service_orders AS orders
        JOIN order_portal_publication AS publication ON publication.order_id = orders.id
        WHERE orders.id = ? AND orders.tracking_token = ? AND publication.origin = ?
          AND publication.published_at IS NOT NULL AND orders.status NOT IN ('Entregue', 'Cancelada')
          AND NOT EXISTS (SELECT 1 FROM order_portal_pending WHERE order_id = orders.id AND payload IS NULL)
      `).get(event.orderId, event.portalToken, event.portalOrigin);
      const canSendQuestion = !event.questionId || stillPendingQuestion();
      const valid = canSendQuestion && validLink && validBudget && validUpdate && currentPickup && currentReminder && event.authorizedPhone === job.recipient;
      const logReminder = valid && Boolean(event.reminderDays);
      if (logReminder) {
        database.prepare(`
          INSERT INTO whatsapp_pickup_attempts (outbox_id, attempt, attempted_at, outcome)
          VALUES (?, ?, ?, 'sending')
        `).run(job.id, job.attempts, new Date(now).toISOString());
      }
      let questionStillOpen = true;
      let questionCheckFailed = false;
      if (valid && event.questionId) {
        try {
          questionStillOpen = await confirmQuestion(event.portalOrigin, event.portalToken, event.questionId);
        } catch {
          questionCheckFailed = true;
        }
      }
      const authorizedAtSend = () => stillAuthorized() && (!event.questionId || Boolean(stillPendingQuestion()));
      const result = questionCheckFailed ? { state: 'retry' } : valid && questionStillOpen && authorizedAtSend()
        ? await send({
          orderId: event.orderId, status: event.status, recipient: job.recipient,
          portalToken: event.portalToken, portalOrigin: event.portalOrigin, kind: event.kind, totalCents: event.totalCents,
          publicSummary: event.publicSummary, reminderDays: event.reminderDays, stillAuthorized: authorizedAtSend,
          intakeReceipt: event.intake && event.status === 'Recebida'
            ? { category: event.category, model: event.model, receivedAt: event.receivedAt }
            : null,
        }).catch(() => ({ state: 'uncertain' }))
        : { state: 'canceled' };
      let state = result.state;
      const nextAttempt = now + Math.min(60 * 60_000, 30_000 * 2 ** job.attempts);
      if (state === 'retry') state = job.attempts < 8 ? 'queued' : 'failed';
      if (logReminder) database.exec('BEGIN IMMEDIATE');
      try {
        database.prepare(`
          UPDATE whatsapp_outbox SET state = $state, provider_id = $provider, available_at = $available, payload_kind = $payload,
            public_summary = CASE WHEN $state = 'queued' THEN public_summary ELSE NULL END
          WHERE id = $id AND state = 'sending'
        `).run({
          state, provider: result.providerId ?? null, available: state === 'queued' ? nextAttempt : now,
          payload: result.payloadKind ?? null, id: job.id,
        });
        if (logReminder) {
          database.prepare('UPDATE whatsapp_pickup_attempts SET outcome = ? WHERE outbox_id = ? AND attempt = ?')
            .run(result.state, job.id, job.attempts);
        }
        if (logReminder) database.exec('COMMIT');
      } catch (error) {
        if (logReminder) database.exec('ROLLBACK');
        throw error;
      }
      return true;
    },
  };
}

function metaSender(env = process.env, request = fetch, renderReceipt) {
  const phoneId = env.WHATSAPP_PHONE_NUMBER_ID;
  const accessToken = env.WHATSAPP_ACCESS_TOKEN;
  const version = env.WHATSAPP_GRAPH_VERSION;
  const template = env.WHATSAPP_STATUS_TEMPLATE;
  if (!/^\d+$/.test(phoneId ?? '') || !accessToken || !/^v\d+\.\d+$/.test(version ?? '')
      || !/^[a-z0-9_]+$/.test(template ?? '')) return null;

  const pickupTemplate = env.WHATSAPP_PICKUP_TEMPLATE;
  const reminderTemplate = env.WHATSAPP_PICKUP_REMINDER_TEMPLATE;
  const receiptTemplate = env.WHATSAPP_RECEIPT_TEMPLATE;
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

  const receiptConfigured = validTemplate(receiptTemplate) && typeof renderReceipt === 'function';
  const pickupConfigured = validTemplate(pickupTemplate);
  const reminderSchedule = validTemplate(reminderTemplate) ? pickupReminderSchedule(env.WHATSAPP_PICKUP_REMINDER_DAYS) : [];
  const endpoint = `https://graph.facebook.com/${version}/${phoneId}`;

  async function uploadReceipt(receipt, code) {
    const pdf = await renderReceipt({ ...receipt, code });
    const filename = `Comprovante-${code}.pdf`;
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', 'application/pdf');
    form.set('file', new Blob([pdf], { type: 'application/pdf' }), filename);
    const response = await request(`${endpoint}/media`, {
      method: 'POST', headers: { Authorization: `Bearer ${accessToken}` },
      body: form, redirect: 'error', signal: AbortSignal.timeout(12_000),
    });
    if (response.status === 429 || response.status === 401 || response.status === 403 || response.status >= 500) {
      return { state: 'retry' };
    }
    if (!response.ok) return { state: 'failed' };
    const { id } = await response.json();
    return typeof id === 'string' && id ? { document: { id, filename } } : { state: 'failed' };
  }

  const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const send = async ({ orderId, status, recipient, portalToken, portalOrigin, kind, totalCents, publicSummary, intakeReceipt, reminderDays, stillAuthorized }) => {
    const code = `OS-${String(orderId).padStart(6, '0')}`;
    const label = status === 'Pronta' ? 'Pronta para retirada' : status;
    const budget = kind === 'budget_available' || kind === 'budget_approved';
    if (budget && (!Number.isSafeInteger(totalCents) || totalCents <= 0)) return { state: 'failed' };

    const receipt = Boolean(receiptConfigured && intakeReceipt && kind === 'status');
    const pickup = pickupConfigured && kind === 'status' && status === 'Pronta';
    const name = kind === 'budget_approved' ? approvalTemplate : kind === 'budget_available'
      ? budgetTemplate : publicSummary ? updateTemplate : portalToken ? portalTemplate
        : reminderDays ? reminderTemplate : receipt ? receiptTemplate : pickup ? pickupTemplate : template;
    if (!validTemplate(name) || (portalToken && (!linkOrigin || linkOrigin !== portalOrigin
        || !/^[A-Za-z0-9_-]{32}$/.test(portalToken)))) return { state: 'failed' };

    const values = reminderDays ? [code, String(reminderDays)] : budget ? [code, money.format(totalCents / 100)] : publicSummary ? [code, publicSummary] : portalToken || receipt || pickup ? [code] : [code, label];
    const components = [{ type: 'body', parameters: values.map(text => ({ type: 'text', text })) }];
    if (portalToken) {
      components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: portalToken }] });
    }
    if (receipt) {
      let uploaded;
      try {
        uploaded = await uploadReceipt(intakeReceipt, code);
      } catch {
        // Media upload cannot deliver a message, so retrying is safe.
        return { state: 'retry' };
      }
      if (!uploaded.document) return { state: uploaded.state };
      components.unshift({ type: 'header', parameters: [{ type: 'document', document: uploaded.document }] });
    }
    if (stillAuthorized && !stillAuthorized()) return { state: 'canceled' };

    let response;
    try {
      response = await request(`${endpoint}/messages`, {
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
    if (typeof providerId !== 'string' || !providerId) return { state: 'uncertain' };
    return { state: 'accepted', providerId, ...(receipt ? { payloadKind: 'receipt' } : pickup ? { payloadKind: 'pickup' } : {}) };
  };
  send.portalOrigin = validTemplate(portalTemplate) ? linkOrigin : null;
  send.updateOrigin = validTemplate(updateTemplate) ? linkOrigin : null;
  send.budgetOrigin = validTemplate(budgetTemplate) ? linkOrigin : null;
  send.approvalConfigured = validTemplate(approvalTemplate);
  send.receiptConfigured = receiptConfigured;
  send.pickupConfigured = pickupConfigured;
  send.reminderSchedule = reminderSchedule;
  return send;
}

module.exports = { createWhatsAppQueue, metaSender, migrateWhatsApp, whatsappNumber };
