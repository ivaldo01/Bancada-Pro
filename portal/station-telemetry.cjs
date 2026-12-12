const { redisCommand } = require('./redis.cjs');

const stationShape = /^[A-Za-z0-9_-]{12,80}$/;
const versionShape = /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/;
const retentionSeconds = 30 * 24 * 60 * 60;
const stationKey = station => `bancada:telemetry:station:${station}`;

const keepNewest = `
  local current = redis.call('GET', KEYS[1])
  if current and cjson.decode(current).lastSeen >= tonumber(ARGV[1]) then return 0 end
  redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
  return 1
`;

function telemetryRecorder(env, command = redisCommand) {
  const url = env.UPSTASH_REDIS_TELEMETRY_URL ?? env.UPSTASH_REDIS_REST_URL;
  const token = env.UPSTASH_REDIS_TELEMETRY_WRITE_TOKEN;
  if (!url || !token) return null;
  return async ({ station, version, lastSeen }) => command(url, token, [
    'EVAL', keepNewest, 1, stationKey(station), lastSeen, JSON.stringify({ version, lastSeen }), retentionSeconds,
  ], { timeoutMs: 1500 });
}

async function readStationTelemetry(stations, env, command = redisCommand) {
  if (stations.length < 1 || stations.length > 50 || stations.some(station => typeof station !== 'string' || !stationShape.test(station))) {
    throw new Error('Informe de 1 a 50 identificadores válidos de estação.');
  }
  const records = await command(env.UPSTASH_REDIS_TELEMETRY_URL ?? env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_TELEMETRY_READ_TOKEN,
    ['MGET', ...stations.map(stationKey)]);
  if (!Array.isArray(records) || records.length !== stations.length) throw new Error('Resposta inválida da telemetria.');
  return stations.map((station, index) => {
    const value = records[index];
    if (value === null) return { station, version: null, lastSeen: null };
    const record = JSON.parse(value);
    if (typeof record?.version !== 'string' || !versionShape.test(record.version)
        || !Number.isSafeInteger(record.lastSeen) || record.lastSeen < 0 || record.lastSeen > 8.64e15) {
      throw new Error('Registro de telemetria inválido.');
    }
    return { station, version: record.version, lastSeen: new Date(record.lastSeen).toISOString() };
  });
}

module.exports = { stationShape, versionShape, telemetryRecorder, readStationTelemetry };
