const { randomBytes, scryptSync, timingSafeEqual } = require('node:crypto');

const frontDesk = new Set(['list', 'getOrder', 'addCustomer', 'setWhatsAppConsent', 'addDevice', 'addOrder',
  'updateSchedule', 'setStatus', 'saveBudget', 'refreshBudget', 'registerCardPayment', 'orderCardPayments',
  'orderWarranty', 'findWarrantyDevices', 'deviceHistory', 'registerWarranty', 'findLabelOrder', 'outputOrderLabel', 'saveReceipt',
  'portalDetails', 'changePortal', 'portalQr', 'orderQuestions', 'whatsappHistory']);
const technician = new Set(['list', 'getOrder', 'setStatus', 'orderInventory', 'setPartNeed', 'consumePart',
  'repairKnowledge', 'saveRepairKnowledge', 'portalDetails', 'orderQuestions']);

function migrateStaffAccess(database) {
  database.exec(`CREATE TABLE IF NOT EXISTS staff_accounts (
    username TEXT PRIMARY KEY COLLATE NOCASE, role TEXT NOT NULL CHECK (role IN ('admin','balcao','tecnico')),
    salt TEXT NOT NULL, password_hash TEXT NOT NULL
  ) STRICT`);
}

function createStaffAccess(database) {
  const count = database.prepare('SELECT count(*) AS total FROM staff_accounts');
  const accounts = database.prepare('SELECT * FROM staff_accounts WHERE username = ?');
  const assigned = database.prepare('SELECT technician FROM order_schedule WHERE order_id = ?');
  const sessions = new Map();
  const status = sender => ({ setup: count.get().total === 0, user: sessions.get(sender) ?? null });

  function create(input, role) {
    const username = typeof input?.username === 'string' ? input.username.trim().toLowerCase() : '';
    if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw new Error('Use um usuário de 3 a 40 caracteres, com letras, números, ponto, hífen ou sublinhado.');
    if (typeof input.password !== 'string' || input.password.length < 10 || input.password.length > 128) {
      throw new Error('Use uma senha de 10 a 128 caracteres.');
    }
    if (!['admin', 'balcao', 'tecnico'].includes(role)) throw new Error('Selecione um perfil válido.');
    if (accounts.get(username)) throw new Error('Este usuário já existe.');
    const salt = randomBytes(16).toString('hex');
    database.prepare('INSERT INTO staff_accounts VALUES (?, ?, ?, ?)').run(username, role, salt, scryptSync(input.password, salt, 64).toString('hex'));
    return { username, role };
  }

  let attempts = 0;
  let waitUntil = 0;
  return {
    status,
    setup(sender, input) {
      if (!status(sender).setup) throw new Error('A administração já foi configurada.');
      sessions.set(sender, create(input, 'admin'));
      return status(sender);
    },
    login(sender, input) {
      if (Date.now() < waitUntil) throw new Error('Aguarde antes de tentar entrar novamente.');
      const username = typeof input?.username === 'string' ? input.username.trim() : '';
      const password = typeof input?.password === 'string' ? input.password.slice(0, 129) : '';
      const account = accounts.get(username);
      const candidate = scryptSync(password, account?.salt ?? 'bancada-invalid-user', 64);
      if (!account || !timingSafeEqual(candidate, Buffer.from(account.password_hash, 'hex'))) {
        if (++attempts >= 5) { waitUntil = Date.now() + 30_000; attempts = 0; }
        throw new Error('Usuário ou senha inválidos.');
      }
      attempts = 0;
      sessions.set(sender, { username: account.username, role: account.role });
      return status(sender);
    },
    logout: sender => { sessions.delete(sender); return status(sender); },
    add(sender, input) {
      if (sessions.get(sender)?.role !== 'admin') throw new Error('Apenas a administração pode cadastrar usuários.');
      return create(input, input.role);
    },
    can(sender, action, args) {
      const user = sessions.get(sender);
      if (!user) return false;
      if (user.role === 'admin') return true;
      if (user.role === 'balcao') return frontDesk.has(action)
        && (action !== 'setStatus' || ['Entregue', 'Cancelada'].includes(args[1]))
        && (action !== 'registerCardPayment' || !args[1]?.commissionCents);
      if (!technician.has(action)) return false;
      if (action === 'list') return true;
      if (!Number.isSafeInteger(args[0]) || assigned.get(args[0])?.technician.trim().toLowerCase() !== user.username) return false;
      return action !== 'setStatus' || ['Em diagnóstico', 'Aguardando aprovação', 'Aguardando peça', 'Em reparo', 'Pronta'].includes(args[1]);
    },
    visiblePayments(sender, data) {
      if (sessions.get(sender)?.role !== 'balcao') return data;
      return { ...data, payments: data.payments.map(row => ({
        id: row.id, method: row.method, terminal: row.terminal, installments: row.installments,
        gross_cents: row.gross_cents, created_at: row.created_at, voided_at: row.voided_at,
      })) };
    },
    limitList(sender, data) {
      const user = sessions.get(sender);
      if (user?.role !== 'tecnico') return data;
      return { ...data, customers: [], devices: [], orders: data.orders.filter(order =>
        order.technician.trim().toLowerCase() === user.username) };
    },
  };
}

module.exports = { createStaffAccess, migrateStaffAccess };
