function migrateDevicePatterns(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS device_patterns (
      order_id INTEGER PRIMARY KEY REFERENCES service_orders(id) ON DELETE CASCADE,
      encrypted BLOB NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS device_pattern_access (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES service_orders(id) ON DELETE CASCADE,
      technician TEXT NOT NULL,
      accessed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ) STRICT;
  `);
}

function devicePatterns(database, protection) {
  return {
    save(id, pattern, authorized) {
      if (pattern === undefined) return;
      if (authorized !== true) throw new Error('Confirme a autorização do cliente para guardar o padrão.');
      if (typeof pattern !== 'string' || !/^[1-9]{4,9}$/.test(pattern) || new Set(pattern).size !== pattern.length) {
        throw new Error('Desenhe um padrão com pelo menos quatro pontos distintos.');
      }
      if (!protection?.available()) throw new Error('O armazenamento protegido da estação está indisponível.');
      database.prepare('INSERT INTO device_patterns (order_id, encrypted) VALUES (?, ?)').run(id, protection.encrypt(pattern));
    },
    reveal(id, technician) {
      const row = database.prepare(`
        SELECT pattern.encrypted FROM device_patterns AS pattern
        JOIN order_schedule AS schedule ON schedule.order_id = pattern.order_id
        JOIN service_orders AS orders ON orders.id = pattern.order_id
        WHERE pattern.order_id = ? AND lower(trim(schedule.technician)) = ?
          AND orders.status NOT IN ('Pronta', 'Entregue', 'Cancelada')
      `).get(id, technician);
      if (!row) return null;
      if (!protection?.available()) throw new Error('O armazenamento protegido da estação está indisponível.');
      const pattern = protection.decrypt(Buffer.from(row.encrypted));
      database.prepare('INSERT INTO device_pattern_access (order_id, technician) VALUES (?, ?)').run(id, technician);
      return pattern;
    },
    remove(id) {
      database.prepare('DELETE FROM device_patterns WHERE order_id = ?').run(id);
    },
  };
}

function stripDevicePatterns(database) {
  if (database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'device_patterns'").get()) {
    database.exec('PRAGMA secure_delete = ON; DELETE FROM device_patterns;');
  }
}

module.exports = { migrateDevicePatterns, devicePatterns, stripDevicePatterns };
