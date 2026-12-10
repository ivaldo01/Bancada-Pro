const { DatabaseSync } = require('node:sqlite');

function openStorage(filename) {
  const database = new DatabaseSync(filename);
  try {
    database.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    database.exec(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;
      INSERT OR IGNORE INTO app_settings (key, value) VALUES ('schema_version', '1');
    `);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

module.exports = { openStorage };
