const { rawBody, reply } = require('./http.cjs');
const { tokenKey } = require('./public-order.cjs');
const { projectBudget, validRevision, validAccepted } = require('./budget.cjs');
const { publicationStorage } = require('./publish.cjs');

function createBudgetApprovalHandler(env = process.env, storage = publicationStorage(env)) {
  return async (request, response) => {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      return reply(response, 405, { error: 'method_not_allowed' });
    }
    let data;
    try {
      const body = await rawBody(request, 2048);
      if (!body) return reply(response, 413, { error: 'body_too_large' });
      data = JSON.parse(body);
    } catch {
      return reply(response, 400, { error: 'invalid_body' });
    }
    const key = tokenKey(data?.token);
    if (!key) return reply(response, 404, { error: 'not_found' });
    if (!validRevision(data?.revision)) return reply(response, 400, { error: 'invalid_revision' });

    const accepted = data.accepted === undefined ? [] : data.accepted;
    if (!validAccepted(accepted)) return reply(response, 400, { error: 'invalid_addons' });

    try {
      const result = await storage.approve(key, data.revision, new Date().toISOString(), accepted);
      if (result === 'not_found') return reply(response, 404, { error: 'not_found' });
      if (result === 'changed') return reply(response, 409, { error: 'budget_changed' });
      const budget = projectBudget(result);
      if (!budget?.approvedAt) throw new Error('Aprovação sem confirmação.');
      return reply(response, 200, { budget });
    } catch {
      return reply(response, 503, { error: 'temporarily_unavailable' });
    }
  };
}

module.exports = { createBudgetApprovalHandler };
