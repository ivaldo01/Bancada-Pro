const receiptStates = ['accepted', 'sent', 'failed', 'delivered', 'read'];
const receiptBatchSize = 50;
const receiptRetentionSeconds = 30 * 24 * 60 * 60;

function validMessageId(value) {
  return typeof value === 'string' && /^wamid\.[A-Za-z0-9_+/=-]{1,500}$/.test(value);
}

function receiptsClient(env = process.env, request = fetch) {
  const token = env.WHATSAPP_RECEIPTS_TOKEN;
  if (!env.WHATSAPP_RECEIPTS_URL || typeof token !== 'string' || token.length < 32) return null;
  let endpoint;
  try {
    endpoint = new URL(env.WHATSAPP_RECEIPTS_URL);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) return null;
    endpoint = new URL('/api/whatsapp-receipts', endpoint);
  } catch {
    return null;
  }

  return async ids => {
    const response = await request(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('Confirmações do WhatsApp indisponíveis.');
    const data = await response.json();
    if (!Array.isArray(data.states) || data.states.length !== ids.length
        || data.states.some(state => state !== null && !receiptStates.slice(1).includes(state))) {
      throw new Error('Resposta inválida de confirmações do WhatsApp.');
    }
    return data.states;
  };
}

module.exports = { receiptBatchSize, receiptRetentionSeconds, receiptStates, receiptsClient, validMessageId };
