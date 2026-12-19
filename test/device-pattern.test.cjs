const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { localBackups } = require('../local-backup.cjs');
const { createServiceDesk } = require('../service-desk.cjs');
const { openStorage } = require('../storage.cjs');

test('restringe a consulta ao responsável, registra o acesso e descarta o padrão ao liberar o aparelho', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'bp-pattern-'));
  const filename = join(folder, 'desk.sqlite');
  const database = openStorage(filename);
  t.after(() => {
    database.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const pattern = '12369';
  const ciphertext = Buffer.from([17, 29, 5, 103]);
  const protection = {
    available: () => true,
    encrypt: value => {
      assert.equal(value, pattern);
      return ciphertext;
    },
    decrypt: value => {
      assert.deepEqual(value, ciphertext);
      return pattern;
    },
  };
  const desk = createServiceDesk(database, protection);
  const intake = {
    newCustomer: { name: 'Cliente' }, newDevice: { category: 'Celular', model: 'Android' },
    technician: 'ana', devicePattern: pattern, reportedIssue: 'Tela', checklist: [], photos: [],
  };
  assert.throws(() => desk.addOrder(intake), /autorização/);
  assert.equal(desk.list().customers.length, 0);
  const authorized = { ...intake, patternAuthorized: true };
  assert.throws(() => createServiceDesk(database).addOrder(authorized), /armazenamento protegido/);
  const id = desk.addOrder(authorized);
  assert.deepEqual(Buffer.from(database.prepare('SELECT encrypted FROM device_patterns').get().encrypted), ciphertext);
  assert.equal(desk.getOrder(id).devicePattern, undefined);
  assert.equal(desk.revealDevicePattern(id, 'bia'), null);
  assert.equal(desk.revealDevicePattern(id, 'ana'), pattern);
  assert.equal(database.prepare('SELECT technician FROM device_pattern_access').get().technician, 'ana');

  const exported = await localBackups(filename).export(database, folder);
  const backup = new DatabaseSync(join(folder, exported), { readOnly: true });
  try {
    assert.equal(backup.prepare('SELECT COUNT(*) AS count FROM device_patterns').get().count, 0);
  } finally {
    backup.close();
  }

  const exit = Object.fromEntries(desk.getOrder(id).exitItems.map(([key]) => [key, 'ok']));
  desk.setStatus(id, 'Pronta', exit);
  assert.equal(desk.revealDevicePattern(id, 'ana'), null);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM device_patterns').get().count, 0);
});
