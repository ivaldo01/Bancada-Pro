function migrateCardPayments(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS card_rates (
      id INTEGER PRIMARY KEY,
      terminal TEXT NOT NULL COLLATE NOCASE,
      installments INTEGER NOT NULL CHECK (installments BETWEEN 1 AND 36),
      fee_bps INTEGER NOT NULL CHECK (fee_bps BETWEEN 0 AND 10000),
      UNIQUE (terminal, installments)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS card_payments (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES service_orders(id),
      terminal TEXT NOT NULL,
      installments INTEGER NOT NULL,
      fee_bps INTEGER NOT NULL,
      gross_cents INTEGER NOT NULL,
      fee_cents INTEGER NOT NULL,
      cost_cents INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      voided_at TEXT,
      void_reason TEXT
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS active_card_payment ON card_payments(order_id) WHERE voided_at IS NULL;
    CREATE TABLE IF NOT EXISTS cash_movements (
      id INTEGER PRIMARY KEY,
      amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
      description TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ) STRICT;
  `);
  const columns = database.prepare('PRAGMA table_info(card_payments)').all();
  if (!columns.some(column => column.name === 'method')) {
    database.exec(`
      ALTER TABLE card_payments ADD COLUMN method TEXT NOT NULL DEFAULT 'card' CHECK (method IN ('card', 'pix', 'cash'));
      ALTER TABLE card_payments ADD COLUMN commission_cents INTEGER NOT NULL DEFAULT 0 CHECK (commission_cents >= 0);
      ALTER TABLE card_payments ADD COLUMN technician TEXT NOT NULL DEFAULT '';
    `);
  }
  if (!columns.some(column => column.name === 'parts_cents')) {
    database.exec('ALTER TABLE card_payments ADD COLUMN parts_cents INTEGER CHECK (parts_cents BETWEEN 0 AND gross_cents)');
  }
}

function paymentMonthTotals(database, today) {
  return database.prepare(`
    SELECT strftime('%Y-%m', created_at, 'localtime') AS month,
           count(*) AS count,
           sum(gross_cents) AS gross,
           sum(fee_cents) AS fees,
           sum(gross_cents - fee_cents) AS net,
           sum(gross_cents - fee_cents - cost_cents - commission_cents) AS profit,
           sum(coalesce(parts_cents, 0)) AS parts,
           sum(CASE WHEN parts_cents IS NOT NULL THEN gross_cents - parts_cents ELSE 0 END) AS services,
           sum(CASE WHEN parts_cents IS NULL THEN gross_cents ELSE 0 END) AS unclassified
    FROM card_payments
    WHERE voided_at IS NULL
      AND date(created_at, 'localtime') BETWEEN date(?, 'start of month', '-11 months') AND ?
    GROUP BY month ORDER BY month DESC
  `).all(today, today);
}

function createCardPayments(database, { field, identifier, transaction }) {
  const rates = database.prepare('SELECT * FROM card_rates ORDER BY terminal, installments');
  const projection = `SELECT *, gross_cents - fee_cents AS net_cents,
    gross_cents - fee_cents - cost_cents - commission_cents AS profit_cents FROM card_payments`;
  const order = database.prepare(`
    SELECT orders.status, coalesce(schedule.technician, '') AS technician
    FROM service_orders AS orders LEFT JOIN order_schedule AS schedule ON schedule.order_id = orders.id
    WHERE orders.id = ?
  `);
  const cashLedger = `
    SELECT id, NULL AS order_id, created_at, amount_cents, description, 'manual' AS source FROM cash_movements
    UNION ALL
    SELECT id, order_id, created_at, gross_cents, 'Recebimento em dinheiro', 'payment'
    FROM card_payments WHERE method = 'cash'
    UNION ALL
    SELECT id, order_id, voided_at, -gross_cents, void_reason, 'void'
    FROM card_payments WHERE method = 'cash' AND voided_at IS NOT NULL
  `;

  function checkOrder(id) {
    const row = order.get(identifier(id));
    if (!row) throw new Error('Ordem de serviço não encontrada.');
    return row;
  }

  function integer(value, min, max, label) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new Error(`Confira ${label}.`);
    }
    return value;
  }

  return {
    cardFinance() {
      return {
        rates: rates.all(),
        payments: database.prepare(`${projection} ORDER BY id DESC LIMIT 100`).all(),
        cashBalance: database.prepare(`SELECT coalesce(sum(amount_cents), 0) AS balance FROM (${cashLedger})`).get().balance,
        cashMovements: database.prepare(`SELECT * FROM (${cashLedger}) ORDER BY created_at DESC, id DESC, source DESC LIMIT 100`).all(),
      };
    },

    orderCardPayments(id) {
      checkOrder(id);
      return { rates: rates.all(), payments: database.prepare(`${projection} WHERE order_id = ? ORDER BY id DESC`).all(id) };
    },

    saveCardRate(input) {
      const terminal = field(input.terminal, 'o nome da maquininha', 80, true);
      const installments = integer(input.installments, 1, 36, 'o número de parcelas');
      const fee = integer(input.feeBps, 0, 10000, 'a taxa percentual');
      database.prepare(`
        INSERT INTO card_rates (terminal, installments, fee_bps) VALUES (?, ?, ?)
        ON CONFLICT (terminal, installments) DO UPDATE SET fee_bps = excluded.fee_bps
      `).run(terminal, installments, fee);
    },

    addCashMovement(input) {
      if (!['entry', 'exit'].includes(input.kind)) throw new Error('Selecione entrada ou saída.');
      const amount = integer(input.amountCents, 1, 9999999999, 'o valor da movimentação');
      const description = field(input.description, 'a descrição da movimentação', 300, true);
      database.prepare('INSERT INTO cash_movements (amount_cents, description) VALUES (?, ?)')
        .run(input.kind === 'entry' ? amount : -amount, description);
    },

    registerCardPayment(id, input) {
      const method = input.method ?? 'card';
      if (!['card', 'pix', 'cash'].includes(method)) throw new Error('Selecione uma forma de pagamento.');
      const gross = integer(input.grossCents, 1, 9999999999, 'o valor recebido');
      const cost = integer(input.costCents, 0, 9999999999, 'os custos do reparo');
      const commission = integer(input.commissionCents ?? 0, 0, gross, 'o valor da comissão');
      const parts = input.partsCents == null ? null : integer(input.partsCents, 0, gross, 'a parcela do pagamento referente a peças');
      const rateId = method === 'card' ? identifier(input.rateId) : null;
      return transaction(database, () => {
        const { status, technician } = checkOrder(id);
        if (status === 'Cancelada') throw new Error('A OS está cancelada.');
        if (commission && !technician) throw new Error('Defina o técnico responsável na OS antes de lançar a comissão.');
        const rate = method === 'card' ? database.prepare('SELECT * FROM card_rates WHERE id = ?').get(rateId)
          : { terminal: '', installments: 1, fee_bps: 0 };
        if (method === 'card' && (!rate || rate.fee_bps !== input.expectedFeeBps)) {
          throw new Error('A taxa mudou. Reabra o painel da OS para conferir a taxa atual.');
        }
        const existing = database.prepare('SELECT 1 FROM card_payments WHERE order_id = ? AND voided_at IS NULL').get(id);
        if (existing) throw new Error('Esta OS já tem um pagamento ativo.');
        const fee = Math.floor((gross * rate.fee_bps + 5000) / 10000);
        return database.prepare(`
          INSERT INTO card_payments (order_id, terminal, installments, fee_bps, gross_cents, fee_cents, cost_cents, method, commission_cents, technician, parts_cents)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, rate.terminal, rate.installments, rate.fee_bps, gross, fee, cost, method, commission, technician, parts).lastInsertRowid;
      });
    },

    voidCardPayment(id, paymentId, reason) {
      checkOrder(id);
      const note = field(reason, 'o motivo do estorno do registro', 300, true);
      const result = database.prepare(`
        UPDATE card_payments SET voided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), void_reason = ?
        WHERE order_id = ? AND id = ? AND voided_at IS NULL
      `).run(note, id, identifier(paymentId));
      if (!result.changes) throw new Error('Pagamento ativo não encontrado nesta OS.');
    },
  };
}

module.exports = { migrateCardPayments, createCardPayments, paymentMonthTotals };
