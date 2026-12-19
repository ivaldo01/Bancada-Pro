const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openStorage } = require('../storage.cjs');
const { createServiceDesk } = require('../service-desk.cjs');
const { createStaffAccess } = require('../staff-access.cjs');

test('exige login, separa operações administrativas e limita o técnico à OS atribuída', t => {
  const db = openStorage(':memory:');
  t.after(() => db.close());
  const staff = createStaffAccess(db);
  const desk = createServiceDesk(db);
  const password = 'senha-exclusiva-de-teste';
  assert.equal(staff.can(1, 'dashboard', []), false);
  assert.throws(() => staff.setup(1, { username: 'gestora', password: 'abc' }), /4 a 128/);
  staff.setup(1, { username: 'gestora', password: 'Ab12' });
  assert.throws(() => staff.setup(2, { username: 'intruso', password }), /configurada/);
  staff.add(1, { username: 'ana', password, role: 'tecnico' });
  assert.throws(() => staff.add(1, { username: 'balcao', password: 'abc', role: 'balcao' }), /4 a 128/);
  staff.add(1, { username: 'balcao', password: '4321', role: 'balcao' });
  assert.equal(staff.login(4, { username: 'gestora', password: 'Ab12' }).user.role, 'admin');
  assert.throws(() => staff.login(2, { username: 'ana', password: 'incorreta' }), /inválidos/);
  staff.login(2, { username: 'ana', password });
  staff.login(3, { username: 'balcao', password: '4321' });
  assert.throws(() => staff.add(2, { username: 'outro', password, role: 'admin' }), /administração/);
  assert.equal(staff.can(3, 'registerCardPayment', [1, {}]), true);
  assert.equal(staff.can(3, 'registerCardPayment', [1, { commissionCents: 1 }]), false);
  assert.equal(staff.can(3, 'voidCardPayment', [1]), false);
  assert.equal(staff.can(3, 'exportBackup', []), false);
  const customerId = desk.addCustomer({ name: 'Cliente' });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Teste' });
  const createOrder = technician => desk.addOrder({ deviceId, technician, reportedIssue: 'Tela', checklist: [], photos: [] });
  const own = createOrder('ana');
  const other = createOrder('outra');
  assert.equal(staff.can(2, 'getOrder', [own]), true);
  assert.equal(staff.can(2, 'getOrder', [other]), false);
  assert.equal(staff.can(2, 'orderQuestions', [own, undefined, 'backup']), true);
  assert.equal(staff.can(2, 'orderQuestions', [other, undefined, 'backup']), false);
  assert.equal(staff.can(2, 'orderQuestions', [own, 'Pergunta avulsa']), false);
  assert.equal(staff.can(2, 'setStatus', [own, 'Entregue']), false);
  assert.equal(staff.can(2, 'setStatus', [own, 'Pronta']), true);
  assert.equal(staff.can(2, 'updateSchedule', [own]), false);
  assert.deepEqual(staff.limitList(2, desk.list()).orders.map(row => row.id), [own]);
  assert.deepEqual(staff.limitList(2, desk.list()).customers, []);
  staff.logout(2);
  assert.equal(staff.can(2, 'getOrder', [own]), false);
});

test('permite assumir OS livre e repassá-la apenas pelo atual responsável', t => {
  const db = openStorage(':memory:');
  t.after(() => db.close());
  const desk = createServiceDesk(db);
  const staff = createStaffAccess(db);
  const password = '1234';
  staff.setup(1, { username: 'gestora', password });
  for (const [id, username, role] of [[2, 'ana', 'tecnico'], [3, 'bia', 'tecnico'], [4, 'balcao', 'balcao']]) {
    staff.add(1, { username, password, role });
    staff.login(id, { username, password });
  }
  assert.deepEqual(staff.directory(1).map(row => row.username), ['ana', 'balcao', 'bia', 'gestora']);
  assert.throws(() => staff.directory(4), /restrito/);
  const customerId = desk.addCustomer({ name: 'Cliente' });
  const deviceId = desk.addDevice({ customerId, category: 'Celular', model: 'Teste' });
  const id = desk.addOrder(staff.assignmentInput(4, null, { deviceId, reportedIssue: 'Tela', checklist: [], photos: [], dueDate: '2026-12-31' }));
  const free = () => staff.limitList(2, desk.list()).orders.find(row => row.id === id);
  assert.equal(free().available, true);
  assert.equal(free().customer, '');
  assert.equal(staff.can(2, 'getOrder', [id]), false);
  assert.equal(staff.handoff(2, id), 'ana');
  assert.throws(() => staff.handoff(3, id), /responsabilidade/);
  assert.throws(() => staff.handoff(3, id, 'bia'), /responsabilidade/);
  assert.throws(() => staff.assignmentInput(4, id, { technician: 'bia' }), /já tem responsável/);
  assert.equal(staff.can(4, 'setStatus', [id, 'Pronta']), false);
  assert.equal(staff.can(4, 'setStatus', [id, 'Entregue']), true);
  assert.equal(staff.can(4, 'setStatus', [id, 'Cancelada']), false);
  assert.equal(staff.can(4, 'outputPickupReceipt', [id, 'print']), true);
  assert.equal(staff.can(2, 'outputPickupReceipt', [id, 'print']), false);
  assert.throws(() => desk.setStatus(id, 'Entregue'), /pronta para retirada/);
  assert.equal(staff.notes(4, id, 'Cliente confirmou o horário.')[0].author, 'balcao');
  assert.equal(staff.notes(2, id)[0].note, 'Cliente confirmou o horário.');
  assert.throws(() => staff.notes(3, id), /não tem acesso/);
  assert.equal(staff.handoff(2, id, 'bia'), 'bia');
  assert.equal(staff.can(2, 'getOrder', [id]), false);
  assert.equal(staff.can(3, 'getOrder', [id]), true);
  assert.equal(desk.getOrder(id).due_date, '2026-12-31');
  assert.equal(staff.assignmentInput(1, id, { technician: 'ana' }).technician, 'ana');
  assert.throws(() => staff.assignmentInput(4, null, { technician: 'gestora' }), /técnico cadastrado/);
});

test('administração redefine senhas, encerra sessões e controla contas ativas', t => {
  const db = openStorage(':memory:');
  t.after(() => db.close());
  const staff = createStaffAccess(db);
  staff.setup(1, { username: 'gestora', password: '1234' });
  staff.add(1, { username: 'ana', password: '4321', role: 'tecnico' });
  staff.login(2, { username: 'ana', password: '4321' });
  assert.throws(() => staff.resetPassword(2, { username: 'gestora', password: '5678' }), /restrito/);
  assert.throws(() => staff.setActive(1, { username: 'gestora', active: false }), /conta que está usando/);

  staff.resetPassword(1, { username: 'ana', password: '9876' });
  assert.equal(staff.status(2).user, null);
  assert.throws(() => staff.login(2, { username: 'ana', password: '4321' }), /inválidos/);
  assert.equal(staff.login(2, { username: 'ana', password: '9876' }).user.username, 'ana');

  staff.setActive(1, { username: 'ana', active: false });
  assert.equal(staff.can(2, 'list', []), false);
  assert.equal(staff.directory(1).find(account => account.username === 'ana').active, 0);
  assert.deepEqual(staff.technicians(1), []);
  assert.throws(() => staff.assignmentInput(1, null, { technician: 'ana' }), /técnico cadastrado/);
  assert.throws(() => staff.login(2, { username: 'ana', password: '9876' }), /inválidos/);

  staff.setActive(1, { username: 'ana', active: true });
  assert.equal(staff.login(2, { username: 'ana', password: '9876' }).user.username, 'ana');
});
