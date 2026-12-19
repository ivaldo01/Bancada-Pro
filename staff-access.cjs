const { randomBytes, scryptSync, timingSafeEqual } = require('node:crypto');

const frontDesk = new Set(['list', 'getOrder', 'addCustomer', 'setWhatsAppConsent', 'addDevice', 'addOrder',
  'updateSchedule', 'saveBudget', 'refreshBudget', 'registerCardPayment', 'orderCardPayments',
  'orderWarranty', 'findWarrantyDevices', 'deviceHistory', 'registerWarranty', 'findLabelOrder', 'outputOrderLabel', 'saveReceipt', 'outputPickupReceipt', 'patternAvailability',
  'portalDetails', 'changePortal', 'portalQr', 'orderQuestions', 'whatsappHistory']);
const technician = new Set(['revealDevicePattern', 'list', 'getOrder', 'setStatus', 'orderInventory', 'setPartNeed', 'consumePart',
  'repairKnowledge', 'saveRepairKnowledge', 'portalDetails', 'orderQuestions']);

function migrateStaffAccess(database) {
  database.exec(`CREATE TABLE IF NOT EXISTS staff_accounts (
    username TEXT PRIMARY KEY COLLATE NOCASE, role TEXT NOT NULL CHECK (role IN ('admin','balcao','tecnico')),
    salt TEXT NOT NULL, password_hash TEXT NOT NULL
  ) STRICT`);
  if (!database.prepare('PRAGMA table_info(staff_accounts)').all().some(column => column.name === 'active')) {
    database.exec('ALTER TABLE staff_accounts ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))');
  }
  database.exec(`
    CREATE TABLE IF NOT EXISTS staff_order_notes (
      id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES service_orders(id),
      author TEXT NOT NULL, note TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS staff_notes_order ON staff_order_notes(order_id, id);
  `);
}

function createStaffAccess(database) {
  const count = database.prepare('SELECT count(*) AS total FROM staff_accounts');
  const accounts = database.prepare('SELECT * FROM staff_accounts WHERE username = ?');
  const assigned = database.prepare('SELECT technician FROM order_schedule WHERE order_id = ?');
  const sessions = new Map();
  const status = sender => ({ setup: count.get().total === 0, user: sessions.get(sender) ?? null });

  function passwordCredentials(password) {
    if (typeof password !== 'string' || password.length < 4 || password.length > 128) {
      throw new Error('Use uma senha de 4 a 128 caracteres.');
    }
    const salt = randomBytes(16).toString('hex');
    return [salt, scryptSync(password, salt, 64).toString('hex')];
  }

  function adminAccount(sender, username) {
    if (sessions.get(sender)?.role !== 'admin') throw new Error('Acesso restrito à administração.');
    const account = typeof username === 'string' && accounts.get(username.trim());
    if (!account) throw new Error('Selecione um usuário cadastrado.');
    return account;
  }

  function endSessions(username, exceptSender) {
    for (const [sender, user] of sessions) {
      if (user.username === username && sender !== exceptSender) sessions.delete(sender);
    }
  }

  function create(input, role) {
    const username = typeof input?.username === 'string' ? input.username.trim().toLowerCase() : '';
    if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw new Error('Use um usuário de 3 a 40 caracteres, com letras, números, ponto, hífen ou sublinhado.');
    if (!['admin', 'balcao', 'tecnico'].includes(role)) throw new Error('Selecione um perfil válido.');
    if (accounts.get(username)) throw new Error('Este usuário já existe.');
    database.prepare('INSERT INTO staff_accounts (username, role, salt, password_hash) VALUES (?, ?, ?, ?)')
      .run(username, role, ...passwordCredentials(input.password));
    return { username, role };
  }

  const owner = id => assigned.get(id)?.technician.trim().toLowerCase() ?? '';
  const findOrder = database.prepare('SELECT status FROM service_orders WHERE id = ?');
  const closed = new Set(['Entregue', 'Cancelada']);

  function validateTechnician(value) {
    if (typeof value !== 'string') throw new Error('Selecione um técnico cadastrado.');
    const name = value.trim();
    if (!name) return '';
    const account = accounts.get(name);
    if (account?.role !== 'tecnico' || !account.active) throw new Error('Selecione um técnico cadastrado.');
    return account.username;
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
      if (!account?.active || !timingSafeEqual(candidate, Buffer.from(account.password_hash, 'hex'))) {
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
    directory(sender) {
      if (sessions.get(sender)?.role !== 'admin') throw new Error('Acesso restrito à administração.');
      return database.prepare('SELECT username, role, active FROM staff_accounts ORDER BY username').all();
    },
    resetPassword(sender, input) {
      const account = adminAccount(sender, input?.username);
      database.prepare('UPDATE staff_accounts SET salt = ?, password_hash = ? WHERE username = ?')
        .run(...passwordCredentials(input?.password), account.username);
      endSessions(account.username, sender);
    },
    setActive(sender, input) {
      const account = adminAccount(sender, input?.username);
      if (typeof input?.active !== 'boolean') throw new Error('Selecione a situação da conta.');
      if (!input.active && account.username === sessions.get(sender).username) {
        throw new Error('Você não pode desativar a conta que está usando.');
      }
      database.prepare('UPDATE staff_accounts SET active = ? WHERE username = ?').run(Number(input.active), account.username);
      if (!input.active) endSessions(account.username);
    },
    technicians(sender) {
      if (!sessions.has(sender)) throw new Error('Entre para consultar a equipe.');
      return database.prepare("SELECT username FROM staff_accounts WHERE role = 'tecnico' AND active = 1 ORDER BY username").all();
    },
    assignmentInput(sender, id, input) {
      if (sessions.get(sender)?.role === 'admin') {
        return { ...input, technician: id && input?.technician?.trim().toLowerCase() === owner(id)
          ? assigned.get(id)?.technician ?? '' : validateTechnician(input?.technician ?? '') };
      }
      const current = id ? owner(id) : '';
      if (current && typeof input?.technician === 'string' && input.technician.trim().toLowerCase() !== current) {
        throw new Error('A OS já tem responsável. O técnico pode repassá-la ou a administração pode reatribuir.');
      }
      return { ...input, technician: current ? assigned.get(id).technician : validateTechnician(input?.technician ?? '') };
    },
    handoff(sender, id, destination) {
      const user = sessions.get(sender);
      if (user?.role !== 'tecnico' || !Number.isSafeInteger(id) || id < 1) throw new Error('Esta ação exige um técnico.');
      database.exec('BEGIN IMMEDIATE');
      try {
        const order = findOrder.get(id);
        if (!order || closed.has(order.status)) throw new Error('A ordem não está disponível para atribuição.');
        const current = owner(id);
        if (destination === undefined ? Boolean(current) : current !== user.username) {
          throw new Error('A responsabilidade desta OS mudou. Atualize a bancada.');
        }
        const next = destination === undefined ? user.username : validateTechnician(destination);
        if (!next || (destination !== undefined && next === user.username)) throw new Error('Escolha outro técnico para o repasse.');
        database.prepare(`
          INSERT INTO order_schedule (order_id, technician, due_date) VALUES (?, ?, '')
          ON CONFLICT(order_id) DO UPDATE SET technician = excluded.technician
        `).run(id, next);
        database.exec('COMMIT');
        return next;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
    notes(sender, id, text) {
      const user = sessions.get(sender);
      if (!user || !Number.isSafeInteger(id) || (user.role === 'tecnico' && owner(id) !== user.username) || !findOrder.get(id)) {
        throw new Error('Você não tem acesso às observações desta OS.');
      }
      if (text !== undefined) {
        const note = typeof text === 'string' ? text.trim() : '';
        if (!note || note.length > 2000) throw new Error('Informe uma observação de até 2.000 caracteres.');
        database.prepare('INSERT INTO staff_order_notes (order_id, author, note) VALUES (?, ?, ?)').run(id, user.username, note);
      }
      return database.prepare('SELECT author, note, created_at FROM staff_order_notes WHERE order_id = ? ORDER BY id DESC').all(id);
    },
    can(sender, action, args) {
      const user = sessions.get(sender);
      if (!user) return false;
      if (user.role === 'admin') return true;
      if (user.role === 'balcao' && action === 'setStatus') return args[1] === 'Entregue';
      if (user.role === 'balcao') return frontDesk.has(action)
        && (action !== 'registerCardPayment' || !args[1]?.commissionCents);
      if (!technician.has(action)) return false;
      if (action === 'list') return true;
      if (!Number.isSafeInteger(args[0]) || assigned.get(args[0])?.technician.trim().toLowerCase() !== user.username) return false;
      if (action === 'orderQuestions') return args[1] === undefined && (args[2] === undefined || args[2] === 'backup');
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
      const orders = data.orders.flatMap(order => {
        if (order.technician.trim().toLowerCase() === user.username) return [order];
        if (order.technician.trim() || closed.has(order.status)) return [];
        const { id, model, status, technician, due_date, created_at } = order;
        return [{ id, model, status, technician, due_date, created_at, customer: '', available: true }];
      });
      return { ...data, customers: [], devices: [], orders };
    },
  };
}

module.exports = { createStaffAccess, migrateStaffAccess };
