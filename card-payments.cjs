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
  `);
}

function createCardPayments(database, { field, identifier, transaction }) {
  const rates = database.prepare('SELECT * FROM card_rates ORDER BY terminal, installments');
  const projection = `SELECT *, gross_cents - fee_cents AS net_cents,
    gross_cents - fee_cents - cost_cents AS profit_cents FROM card_payments`;
  const order = database.prepare('SELECT status FROM service_orders WHERE id = ?');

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
      return { rates: rates.all(), payments: database.prepare(`${projection} ORDER BY id DESC LIMIT 100`).all() };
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

    registerCardPayment(id, input) {
      const gross = integer(input.grossCents, 1, 9999999999, 'o valor recebido');
      const cost = integer(input.costCents, 0, 9999999999, 'os custos do reparo');
      const rateId = identifier(input.rateId);
      return transaction(database, () => {
        if (checkOrder(id).status === 'Cancelada') throw new Error('A OS está cancelada.');
        const rate = database.prepare('SELECT * FROM card_rates WHERE id = ?').get(rateId);
        if (!rate || rate.fee_bps !== input.expectedFeeBps) {
          throw new Error('A taxa mudou. Reabra o painel da OS para conferir a taxa atual.');
        }
        const existing = database.prepare('SELECT 1 FROM card_payments WHERE order_id = ? AND voided_at IS NULL').get(id);
        if (existing) throw new Error('Esta OS já tem um pagamento ativo.');
        const fee = Math.floor((gross * rate.fee_bps + 5000) / 10000);
        return database.prepare(`
          INSERT INTO card_payments (order_id, terminal, installments, fee_bps, gross_cents, fee_cents, cost_cents)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(id, rate.terminal, rate.installments, rate.fee_bps, gross, fee, cost).lastInsertRowid;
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

module.exports = { migrateCardPayments, createCardPayments };
