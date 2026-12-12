const assert = require('node:assert/strict');
const { test } = require('node:test');
const { telemetryRecorder, readStationTelemetry } = require('../portal/station-telemetry.cjs');

test('guarda o último contato com expiração e consulta apenas os campos previstos', async () => {
  const env = {
    UPSTASH_REDIS_TELEMETRY_URL: 'https://telemetry.example',
    UPSTASH_REDIS_TELEMETRY_WRITE_TOKEN: 'fixture-write',
    UPSTASH_REDIS_TELEMETRY_READ_TOKEN: 'fixture-read',
  };
  const saved = new Map();
  const command = async (url, token, args, options) => {
    assert.equal(url, env.UPSTASH_REDIS_TELEMETRY_URL);
    if (args[0] === 'MGET') {
      assert.equal(token, env.UPSTASH_REDIS_TELEMETRY_READ_TOKEN);
      return args.slice(1).map(key => saved.get(key) ?? null);
    }
    assert.equal(token, env.UPSTASH_REDIS_TELEMETRY_WRITE_TOKEN);
    const [method, script, keyCount, key, at, json, retention] = args;
    assert.equal(method, 'EVAL');
    assert.match(script, /lastSeen >= tonumber/);
    assert.match(script, /'EX', ARGV\[3\]/);
    assert.equal(keyCount, 1);
    assert.equal(key, 'bancada:telemetry:station:estacao-teste-01');
    assert.equal(retention, 2592000);
    assert.equal(options.timeoutMs, 1500);
    const previous = saved.get(key);
    if (!previous || JSON.parse(previous).lastSeen < at) saved.set(key, json);
  };
  assert.equal(telemetryRecorder({}), null);
  const record = telemetryRecorder(env, command);
  await record({ station: 'estacao-teste-01', version: '1.2.0', lastSeen: 1500, ignored: 'Não armazenar' });
  await record({ station: 'estacao-teste-01', version: '1.1.0', lastSeen: 1000 });
  assert.deepEqual(JSON.parse([...saved.values()][0]), { version: '1.2.0', lastSeen: 1500 });
  assert.deepEqual(await readStationTelemetry(['estacao-teste-01', 'estacao-teste-02'], env, command), [
    { station: 'estacao-teste-01', version: '1.2.0', lastSeen: '1970-01-01T00:00:01.500Z' },
    { station: 'estacao-teste-02', version: null, lastSeen: null },
  ]);
  await assert.rejects(readStationTelemetry(['*'], env, command), /identificadores/);
});
