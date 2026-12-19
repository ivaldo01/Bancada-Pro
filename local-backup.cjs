const { DatabaseSync, backup } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { chmodSync, closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readdirSync, renameSync, rmSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { stripDevicePatterns } = require('./device-pattern.cjs');
const { openStorage } = require('./storage.cjs');
const { createServiceDesk, migrateServiceDesk, schemaVersion } = require('./service-desk.cjs');

const applicationId = 0x4250524f;
const automaticName = /^automatico-\d{4}-\d{2}-\d{2}\.sqlite$/;
const timestamp = () => new Date().toISOString().replace(/[:.]/g, '-');

function checkIntegrity(database) {
  const results = database.prepare('PRAGMA integrity_check').all();
  if (results.length !== 1 || results[0].integrity_check !== 'ok' || database.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('A cópia está inconsistente e não pode ser restaurada.');
  }
}

function checkVersion(database) {
  const row = database.prepare("SELECT value FROM app_settings WHERE key = 'schema_version'").get();
  const version = Number(row?.value);
  if (!Number.isSafeInteger(version) || version < 1 || version > schemaVersion) {
    throw new Error('A cópia exige outra versão do Bancada Pro.');
  }
}

function checkBackup(database) {
  if (database.prepare('PRAGMA application_id').get().application_id !== applicationId) {
    throw new Error('Selecione um backup gerado pelo Bancada Pro.');
  }
  checkVersion(database);
  checkIntegrity(database);
}

async function writeSnapshot(source, destination, prepareCopy) {
  const temporary = mkdtempSync(join(dirname(destination), '.bancada-backup-'));
  const staged = join(temporary, 'snapshot.sqlite');
  try {
    await backup(source, staged);
    chmodSync(staged, 0o600);
    const copy = new DatabaseSync(staged);
    try {
      copy.exec(`PRAGMA trusted_schema = OFF; PRAGMA journal_mode = DELETE; PRAGMA application_id = ${applicationId}`);
      stripDevicePatterns(copy);
      prepareCopy?.(copy);
      checkBackup(copy);
    } finally {
      copy.close();
    }
    const file = openSync(staged, 'r+');
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(staged, destination);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function localBackups(filename) {
  const directory = join(dirname(filename), 'backups');
  const pending = join(dirname(filename), 'restauracao-pendente.sqlite');
  const sidecarsExist = () => ['-wal', '-shm', '-journal'].some(suffix => existsSync(filename + suffix));
  const automaticCopies = () => existsSync(directory) ? readdirSync(directory).filter(name => automaticName.test(name)).sort() : [];
  let busy = false;

  async function exclusively(work) {
    if (busy) throw new Error('Aguarde a operação de backup em andamento.');
    busy = true;
    try {
      return await work();
    } finally {
      busy = false;
    }
  }

  return {
    directory,
    latestAutomatic: () => automaticCopies().at(-1)?.slice(11, 21) ?? null,

    async automatic(database) {
      if (busy) return;
      const name = `automatico-${new Date().toISOString().slice(0, 10)}.sqlite`;
      if (existsSync(join(directory, name))) return;
      return exclusively(async () => {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        await writeSnapshot(database, join(directory, name));
        for (const old of automaticCopies().slice(0, -7)) rmSync(join(directory, old));
      });
    },

    async export(database, folder) {
      return exclusively(async () => {
        const name = `Bancada-Pro-${timestamp()}-${randomUUID().slice(0, 8)}.sqlite`;
        await writeSnapshot(database, join(folder, name));
        return name;
      });
    },

    async stage(sourceFile) {
      return exclusively(async () => {
        if (existsSync(pending)) throw new Error('Já existe uma restauração aguardando reinício.');
        const source = new DatabaseSync(sourceFile, { readOnly: true });
        try {
          source.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON;');
          checkBackup(source);
          await writeSnapshot(source, pending, copy => {
            copy.exec('PRAGMA foreign_keys = ON;');
            migrateServiceDesk(copy);
            createServiceDesk(copy);
            copy.exec(`
              DELETE FROM order_portal_pending;
              UPDATE whatsapp_outbox SET state = 'canceled', public_summary = NULL WHERE state = 'queued';
              UPDATE whatsapp_outbox SET state = 'uncertain', public_summary = NULL WHERE state = 'sending';
              INSERT OR REPLACE INTO app_settings (key, value) VALUES ('integrations_paused_after_restore', '1');
            `);
          });
        } finally {
          source.close();
        }
      });
    },

    async applyPending() {
      if (!existsSync(pending)) return false;
      try {
        const candidate = new DatabaseSync(pending, { readOnly: true });
        try {
          checkBackup(candidate);
        } finally {
          candidate.close();
        }
        if (existsSync(filename)) {
          const recoveryName = `antes-da-restauracao-${timestamp()}-${randomUUID().slice(0, 8)}`;
          mkdirSync(directory, { recursive: true, mode: 0o700 });
          let current;
          try {
            current = openStorage(filename);
          } catch (error) {
            if (error.code !== 'ERR_SQLITE_ERROR' || ![11, 26].includes(error.errcode) || sidecarsExist()) throw error;
            const preserved = join(directory, recoveryName + '.corrompido');
            copyFileSync(filename, preserved);
            chmodSync(preserved, 0o600);
          }
          if (current) {
            try {
              await writeSnapshot(current, join(directory, recoveryName + '.sqlite'));
              const checkpoint = current.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
              if (checkpoint.busy) throw new Error('O banco atual está em uso.');
            } finally {
              current.close();
            }
          }
        }
        if (sidecarsExist()) {
          throw new Error('Feche as outras conexões com o banco antes de restaurar.');
        }
        renameSync(pending, filename);
        return true;
      } catch (error) {
        renameSync(pending, join(dirname(filename), `restauracao-falhou-${randomUUID()}.sqlite`));
        throw error;
      }
    },
  };
}

module.exports = { localBackups };
