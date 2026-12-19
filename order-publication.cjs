const { randomBytes } = require('node:crypto');
const { orderBudget } = require('./order-budget.cjs');
const { createWhatsAppQueue } = require('./whatsapp.cjs');
const { maxPublicPhotos, validPublicPhoto } = require('./portal/photo-policy.cjs');

function retryablePortalError(message) {
  return Object.assign(new Error(message), { retryable: true });
}

function portalClient(env = process.env, request = fetch) {
  const credential = env.BANCADA_PORTAL_PUBLICATION_TOKEN;
  if (!env.BANCADA_PORTAL_URL || typeof credential !== 'string' || credential.length < 32) return null;
  let origin;
  try {
    const url = new URL(env.BANCADA_PORTAL_URL);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    origin = url.origin;
  } catch {
    return null;
  }

  async function call(method, token, snapshot) {
    let response;
    try {
      response = await request(new URL('/api/publish-order', origin), {
        method,
        headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, snapshot }),
        redirect: 'error',
        signal: AbortSignal.timeout(12_000),
      });
    } catch {
      throw retryablePortalError('Sem conexão com o portal.');
    }
    if (response.status === 408 || response.status === 429 || response.status >= 500) {
      throw retryablePortalError('Portal temporariamente indisponível.');
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error('Confira a credencial de publicação do portal.');
    }
    const result = await response.json().catch(() => null);
    if (!result && response.ok) throw retryablePortalError('O portal enviou uma resposta incompleta.');
    if (!result) throw new Error('O hub recusou a alteração.');
    if (result.error === 'budget_already_approved') {
      throw new Error('O cliente aprovou a versão publicada. Consulte a aprovação antes de atualizar o portal.');
    }
    if (!response.ok) throw new Error('O hub não confirmou a alteração.');
    return result;
  }

  return {
    origin,
    async submit(token, snapshot) {
      const result = await call(snapshot ? 'PUT' : 'DELETE', token, snapshot);
      if (result.published !== Boolean(snapshot)) throw retryablePortalError('O hub não confirmou a alteração.');
      return result;
    },
    async questions(token, text, kind) {
      const response = await request(new URL('/api/order-question', origin), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
        headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, action: text === undefined && kind === undefined ? 'read' : 'ask', text, kind }),
      });
      const result = await response.json();
      const messages = {
        pending: 'Aguarde a resposta à pergunta anterior.',
        closed: 'Esta publicação está encerrada.',
        not_found: 'O link da OS não está ativo.',
        limit: 'Este link atingiu o limite de dez perguntas.',
      };
      if (response.status === 404 && text === undefined && kind === undefined) return [];
      if (!response.ok || !Array.isArray(result.questions)) {
        throw new Error(messages[result.error] ?? 'Não foi possível consultar ou publicar a pergunta.');
      }
      return result.questions;
    },
    async fetchBudget(token) {
      return (await call('POST', token)).budget;
    },
  };
}

function publicRevision(selection, previous) {
  const noteChanged = selection.note !== (previous?.note ?? '');
  const before = new Set(previous?.photoIds ?? []);
  const after = new Set(selection.photoIds);
  const photoAdded = selection.photoIds.some(id => !before.has(id));
  const photoRemoved = [...before].some(id => !after.has(id));
  if (!noteChanged && !photoAdded && !photoRemoved) return null;

  const revision = randomBytes(16).toString('hex');
  if ((!noteChanged || !selection.note) && !photoAdded) return { revision, summary: null };

  const note = [...selection.note.replace(/[\s\p{Cc}]+/gu, ' ').trim()];
  const excerpt = note.length > 350 ? `${note.slice(0, 350).join('')}…` : note.join('');
  const count = after.size;
  const photos = count === 1 ? 'Há 1 foto no acompanhamento.' : count > 1 ? `Há ${count} fotos no acompanhamento.` : '';
  const message = excerpt && photos && !/[.!?…:]$/.test(excerpt) ? `${excerpt}.` : excerpt;
  return { revision, summary: [message, photos].filter(Boolean).join(' ') };
}

function createOrderPublication(database, getOrder, client, encodePhoto, readBrand = () => null) {
  const whatsapp = createWhatsAppQueue(database);
  const budgets = orderBudget(database);
  const state = database.prepare(`
    SELECT orders.tracking_token, publication.origin, publication.published_at,
           publication.selection, publication.busy_until
    FROM service_orders AS orders LEFT JOIN order_portal_publication AS publication ON orders.id = publication.order_id
    WHERE orders.id = ?
  `);
  const reserve = database.prepare(`
    INSERT INTO order_portal_publication (order_id, origin, busy_until)
    VALUES (?, ?, ?)
    ON CONFLICT(order_id) DO UPDATE SET busy_until = excluded.busy_until
    WHERE order_portal_publication.busy_until <= ? AND order_portal_publication.origin = excluded.origin
    RETURNING order_id
  `);

  const pendingByOrder = database.prepare('SELECT * FROM order_portal_pending WHERE order_id = ?');
  const running = new Set();

  function recordApproval(id, summary) {
    const approved = budgets.recordApproval(id, summary);
    if (!approved) return;
    whatsapp.enqueueApproval(id, approved);
    if (budgets.get(id)?.revision === approved.revision) {
      const updated = database.prepare(`
        UPDATE service_orders SET status = 'Em reparo'
        WHERE id = ? AND status = 'Aguardando aprovação' AND (intake_mode IS NOT NULL OR ? = 1)
      `).run(id, approved.supersedes ? 1 : 0);
      if (updated.changes) {
        database.prepare("INSERT INTO order_status_history (order_id, status) VALUES (?, 'Em reparo')").run(id);
      }
    }
  }

  function recordSyncedApproval(id, summary) {
    database.exec('BEGIN IMMEDIATE');
    try {
      recordApproval(id, summary);
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  function saved(id) {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Ordem inválida.');
    const row = state.get(id);
    if (!row) throw new Error('Ordem de serviço não encontrada.');
    return row;
  }

  function details(id) {
    const row = saved(id);
    const pending = pendingByOrder.get(id);
    const origin = row.origin ?? pending?.origin;
    const compatibleHub = !origin || origin === client?.origin;
    return {
      configured: Boolean(client && compatibleHub),
      differentHub: Boolean(client && !compatibleHub),
      canRevoke: Boolean(origin),
      pending: pending ? { revocation: pending.payload === null, failure: pending.failure } : null,
      pendingSelection: pending?.payload ? JSON.parse(pending.payload).selection : null,
      budget: budgets.get(id),
      publishedAt: row.published_at,
      selection: row.selection ? JSON.parse(row.selection) : null,
      url: row.published_at ? new URL(`/os/${row.tracking_token}`, row.origin).href : null,
    };
  }

  function prepare(id, input) {
    const order = getOrder(id);
    const note = typeof input?.note === 'string' ? input.note.trim() : '';
    const photoIds = input?.photoIds;
    if (note.length > 2000 || !Array.isArray(photoIds) || photoIds.length > maxPublicPhotos
        || new Set(photoIds).size !== photoIds.length
        || photoIds.some(photoId => !Number.isSafeInteger(photoId) || !order.photos.some(photo => photo.id === photoId))) {
      throw new Error('Confira a nota e as fotos selecionadas desta ordem.');
    }
    const selection = {
      note, includeName: input.includeName === true, photoIds,
      ...(order.budget ? { budgetRevision: order.budget.revision } : {}),
    };
    const photos = photoIds.map(photoId => encodePhoto(order.photos.find(photo => photo.id === photoId).bytes));
    if (!photos.every(validPublicPhoto)) throw new Error('Uma foto não pôde ser preparada para o portal.');

    const receivedAt = order.created_at;
    const timestamp = new Date().toISOString();
    const brand = readBrand();
    const snapshot = {
      published: true,
      ...(brand ? { brand } : {}),
      orderCode: `OS-${String(order.id).padStart(6, '0')}`,
      device: order.model,
      status: order.status,
      ...(order.intake_mode || order.budget?.supersedes ? { approvalWorkflow: true } : {}),
      receivedAt,
      dueDate: order.due_date,
      customerLabel: selection.includeName ? order.customer.split(/\s+/)[0] : '',
      timeline: order.history.slice(0, 80).map(({ status, created_at }) => ({ status, at: created_at })),
      publicUpdate: note ? { text: note, at: timestamp } : null,
      photos,
      ...(order.budget ? { budget: order.budget } : {}),
    };
    return { snapshot, selection, timestamp };
  }

  async function change(id, input, prepared) {
    const previous = saved(id);
    if (!client) throw new Error('Configure o endereço e a credencial de publicação do portal.');
    if (previous.origin && previous.origin !== client.origin) {
      throw new Error('Use o hub original da OS para atualizar ou revogar a publicação.');
    }

    const payload = input === null ? null : prepared ?? prepare(id, input);
    const now = Date.now();
    const until = now + 60_000;
    if (!reserve.get(id, client.origin, until, now)) throw new Error('Já existe uma atualização em andamento para esta OS.');
    try {
      // Reload the token after claiming the order in case another window just revoked it.
      const current = saved(id);
      const token = current.tracking_token;
      if (input === null) {
        const confirmation = await client.submit(token);
        database.exec('BEGIN IMMEDIATE');
        try {
          database.prepare('UPDATE service_orders SET tracking_token = ? WHERE id = ?').run(randomBytes(24).toString('base64url'), id);
          database.prepare('DELETE FROM order_portal_publication WHERE order_id = ?').run(id);
          whatsapp.cancelPortal(id, token);
          recordApproval(id, confirmation?.budget);
          if (prepared !== undefined) database.prepare('DELETE FROM order_portal_pending WHERE order_id = ?').run(id);
          database.exec('COMMIT');
        } catch (error) {
          database.exec('ROLLBACK');
          throw error;
        }
      } else {
        const { snapshot, selection, timestamp } = payload;
        const previousSelection = current.selection ? JSON.parse(current.selection) : null;
        const publicUpdate = publicRevision(selection, previousSelection);
        selection.publicRevision = publicUpdate?.revision ?? previousSelection?.publicRevision ?? null;
        if (snapshot.publicUpdate) {
          selection.notePublishedAt = previousSelection?.note === selection.note
            ? previousSelection.notePublishedAt ?? current.published_at ?? timestamp
            : timestamp;
          snapshot.publicUpdate.at = selection.notePublishedAt;
        }
        await client.submit(token, snapshot);
        database.exec('BEGIN IMMEDIATE');
        try {
          const { changes } = database.prepare(`
            UPDATE order_portal_publication SET published_at = ?, selection = ?, budget_check_after = 0
            WHERE order_id = ? AND busy_until = ?
          `).run(new Date().toISOString(), JSON.stringify(selection), id, until);
          if (!changes) throw new Error('A publicação mudou durante a atualização. Confira o link atual.');
          if (snapshot.budget && !snapshot.budget.approvedAt) {
            whatsapp.enqueueBudget(id, token, client.origin, snapshot.budget, timestamp);
          } else {
            whatsapp.enqueuePortal(id, token, client.origin, timestamp);
          }
          if (publicUpdate) whatsapp.updatePublicNotice(id, token, client.origin, publicUpdate, timestamp);
          if (prepared !== undefined) database.prepare('DELETE FROM order_portal_pending WHERE order_id = ?').run(id);
          database.exec('COMMIT');
        } catch (error) {
          database.exec('ROLLBACK');
          throw error;
        }
      }
      return details(id);
    } finally {
      database.prepare('UPDATE order_portal_publication SET busy_until = 0 WHERE order_id = ? AND busy_until = ?').run(id, until);
    }
  }

  function requestChange(id, input) {
    const row = saved(id);
    const pending = pendingByOrder.get(id);
    if (!client) throw new Error('Configure o endereço e a credencial de publicação do portal.');
    const origin = row.origin ?? pending?.origin;
    if (origin && origin !== client.origin) throw new Error('Use o hub original da OS.');
    if (running.has(id)) throw new Error('Esta OS está sendo sincronizada. Aguarde a confirmação.');
    if (input !== null && pending?.payload === null) {
      throw new Error('Aguarde a confirmação da revogação antes de publicar um novo link.');
    }
    const payload = input === null ? null : JSON.stringify(prepare(id, input));
    database.prepare(`
      INSERT INTO order_portal_pending (order_id, origin, payload) VALUES (?, ?, ?)
      ON CONFLICT(order_id) DO UPDATE SET payload = excluded.payload, attempts = 0, next_attempt_at = 0, failure = NULL
    `).run(id, client.origin, payload);
    return details(id);
  }

  async function processPending(now = Date.now(), { revocationsOnly = false } = {}) {
    if (!client || running.size) return false;
    const row = database.prepare(`
      SELECT pending.* FROM order_portal_pending AS pending
      LEFT JOIN order_portal_publication AS published ON published.order_id = pending.order_id
      WHERE pending.origin = ? AND pending.failure IS NULL AND pending.next_attempt_at <= ?
        AND (? = 0 OR pending.payload IS NULL)
        AND coalesce(published.busy_until, 0) <= ?
      ORDER BY pending.next_attempt_at, pending.order_id LIMIT 1
    `).get(client.origin, now, revocationsOnly ? 1 : 0, Date.now());
    if (!row) return false;

    running.add(row.order_id);
    try {
      const payload = row.payload === null ? null : JSON.parse(row.payload);
      await change(row.order_id, payload?.selection ?? null, payload);
    } catch (error) {
      if (error.retryable) {
        const delay = Math.min(300_000, 5_000 * 2 ** Math.min(row.attempts, 6));
        database.prepare(`
          UPDATE order_portal_pending SET attempts = attempts + 1, next_attempt_at = ? WHERE order_id = ?
        `).run(now + delay, row.order_id);
      } else {
        const message = error.code ? 'Confira os dados antes de reenviar a operação.' : error.message;
        database.prepare('UPDATE order_portal_pending SET failure = ? WHERE order_id = ?').run(message, row.order_id);
      }
    } finally {
      running.delete(row.order_id);
    }
    return true;
  }

  async function questions(id, text, kind) {
    const row = saved(id);
    if (!client || row.origin !== client.origin || !row.published_at) {
      throw new Error('Publique a OS no portal para usar as perguntas.');
    }
    if (text !== undefined || kind !== undefined) {
      if (pendingByOrder.get(id)?.payload === null) throw new Error('A revogação do link está pendente.');
      if (['Entregue', 'Cancelada'].includes(getOrder(id).status)) throw new Error('Esta OS está encerrada.');
      if (kind !== undefined && kind !== 'backup') throw new Error('Selecione um tipo de pergunta válido.');
      if (kind === undefined && (typeof text !== 'string' || !text.trim() || text.length > 280)) {
        throw new Error('Informe uma pergunta de até 280 caracteres.');
      }
    }
    const questions = await client.questions(row.tracking_token, text, kind);
    const latest = questions.at(-1);
    if (!latest?.answer && typeof latest?.id === 'string' && /^[a-f0-9]{32}$/.test(latest.id)
        && Number.isFinite(Date.parse(latest.askedAt))) {
      whatsapp.enqueueQuestionNotice(id, row.tracking_token, row.origin, latest);
    }
    return questions;
  }

  async function refreshBudget(id) {
    const row = saved(id);
    if (!client || row.origin !== client.origin || !row.published_at) {
      throw new Error('Publique a ordem no portal antes de consultar a aprovação.');
    }
    const budget = await client.fetchBudget(row.tracking_token);
    recordSyncedApproval(id, budget);
    return { budget: budgets.get(id), publishedBudget: budget };
  }

  async function pollBudget(now = Date.now()) {
    if (!client) return false;
    const scheduled = database.prepare(`
      UPDATE order_portal_publication SET budget_check_after = ?
      WHERE order_id = (
        SELECT publication.order_id FROM order_portal_publication AS publication
        JOIN order_budgets AS budget ON budget.order_id = publication.order_id
          AND budget.revision = json_extract(publication.selection, '$.budgetRevision')
        WHERE publication.origin = ? AND publication.published_at IS NOT NULL
          AND publication.budget_check_after <= ? AND publication.busy_until <= ?
          AND budget.approved_at IS NULL
        ORDER BY publication.budget_check_after, publication.order_id LIMIT 1
      ) RETURNING order_id
    `).get(now + 60_000, client.origin, now, now);
    if (!scheduled) return false;
    await refreshBudget(scheduled.order_id);
    return true;
  }

  return { details, change, requestChange, processPending, refreshBudget, pollBudget, questions };
}

module.exports = { createOrderPublication, portalClient };
