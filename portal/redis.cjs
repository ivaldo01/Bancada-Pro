async function redisCommand(rawUrl, token, command, { timeoutMs = 5000 } = {}) {
  const url = rawUrl ? new URL(rawUrl) : null;
  if (url?.protocol !== 'https:' || !token) throw new Error('Armazenamento indisponível.');
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error('Falha ao consultar o armazenamento.');
  const { result, error } = await response.json();
  if (error || result === undefined) throw new Error('Resposta inválida do armazenamento.');
  return result;
}

module.exports = { redisCommand };
