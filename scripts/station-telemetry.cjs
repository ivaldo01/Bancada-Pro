const { readStationTelemetry } = require('../portal/station-telemetry.cjs');

async function main(stations) {
  const rows = await readStationTelemetry(stations, process.env);
  console.table(rows.map(({ station, version, lastSeen }) => ({
    Estação: station, Versão: version ?? '—', 'Último contato (UTC)': lastSeen ?? 'Sem registro',
  })));
}

main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof SyntaxError || error instanceof TypeError
    ? 'Não foi possível consultar a telemetria.' : error.message);
  process.exitCode = 1;
});
