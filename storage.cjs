const { DatabaseSync } = require('node:sqlite');
const { migrateServiceDesk } = require('./service-desk.cjs');

function openStorage(filename) {
  const database = new DatabaseSync(filename);
  try {
    database.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON;');
    database.exec(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;
      INSERT OR IGNORE INTO app_settings (key, value) VALUES ('schema_version', '1');
    `);
    migrateServiceDesk(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

module.exports = { openStorage };
