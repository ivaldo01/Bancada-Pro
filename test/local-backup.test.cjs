const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtempSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { localBackups } = require('../local-backup.cjs');
const { createServiceDesk } = require('../service-desk.cjs');
const { openStorage } = require('../storage.cjs');

test('restaura OS, fotos e pagamentos gravados em WAL e preserva a base substituída', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'bancada-backup-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'bancada.sqlite');
  const backups = localBackups(filename);
  const database = openStorage(filename);
  const desk = createServiceDesk(database);
  const customerId = desk.addCustomer({ name: 'Cliente', phone: '85999990000', whatsappConsent: true });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Modelo' });
  const photo = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 42]);
  const id = desk.addOrder({ deviceId, reportedIssue: 'Tela', checklist: [], photos: [{ type: 'image/png', bytes: photo.buffer }] });
  desk.registerCardPayment(id, { method: 'pix', grossCents: 28000, costCents: 10000 });
  await backups.automatic(database);
  const first = backups.latestAutomatic();
  assert.ok(first);
  await backups.automatic(database);
  assert.equal(readdirSync(backups.directory).length, 1);
  const name = await backups.export(database, directory);
  desk.addCustomer({ name: 'Depois da cópia' });
  const invalid = join(directory, 'invalido.sqlite');
  writeFileSync(invalid, 'não é SQLite');
  await assert.rejects(backups.stage(invalid));
  const foreign = new DatabaseSync(join(directory, 'outro.sqlite'));
  foreign.exec('CREATE TABLE dados (id INTEGER)');
  foreign.close();
  await assert.rejects(backups.stage(join(directory, 'outro.sqlite')), /gerado pelo Bancada Pro/);
  await backups.stage(join(directory, name));
  assert.equal(desk.list().customers.length, 2);
  database.close();

  assert.equal(await backups.applyPending(), true);
  assert.equal(await backups.applyPending(), false);
  const restored = openStorage(filename);
  try {
    const recovered = createServiceDesk(restored);
    assert.equal(recovered.list().customers.length, 1);
    assert.deepEqual(recovered.getOrder(id).photos[0].bytes, photo);
    assert.equal(recovered.orderCardPayments(id).payments[0].gross_cents, 28000);
    assert.equal(restored.prepare("SELECT value FROM app_settings WHERE key = 'integrations_paused_after_restore'").get().value, '1');
    assert.equal(restored.prepare('SELECT state FROM whatsapp_outbox WHERE order_id = ?').get(id).state, 'canceled');
  } finally {
    restored.close();
  }
  const beforeName = readdirSync(backups.directory).find(file => file.startsWith('antes-da-restauracao-'));
  const before = new DatabaseSync(join(backups.directory, beforeName), { readOnly: true });
  try {
    assert.equal(before.prepare('SELECT count(*) AS count FROM customers').get().count, 2);
  } finally {
    before.close();
  }

  writeFileSync(filename, 'base corrompida');
  await backups.stage(join(directory, name));
  assert.equal(await backups.applyPending(), true);
  assert.ok(readdirSync(backups.directory).some(file => file.endsWith('.corrompido')));
});
