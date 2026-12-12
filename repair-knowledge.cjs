function normalizeRepairText(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function migrateRepairKnowledge(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS repair_knowledge (
      order_id INTEGER PRIMARY KEY REFERENCES service_orders(id),
      model_key TEXT NOT NULL,
      symptom TEXT NOT NULL,
      symptom_key TEXT NOT NULL,
      diagnosis TEXT NOT NULL,
      solution TEXT NOT NULL,
      repair_key TEXT NOT NULL,
      minutes INTEGER NOT NULL CHECK (minutes BETWEEN 1 AND 100000),
      parts TEXT NOT NULL CHECK (json_valid(parts))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS repair_knowledge_model_symptom ON repair_knowledge(model_key, symptom_key, order_id);
  `);
}

function createRepairKnowledge(database, { field, identifier, transaction }) {
  const currentOrder = database.prepare(`
    SELECT orders.status, orders.reported_issue, devices.model
    FROM service_orders AS orders JOIN devices ON devices.id = orders.device_id
    WHERE orders.id = ?
  `);
  const usedParts = database.prepare(`
    SELECT parts.sku, parts.name, sum(-movement.delta) AS units
    FROM stock_movements AS movement
    JOIN stock_parts AS parts ON parts.id = movement.part_id
    LEFT JOIN stock_movements AS reversal ON reversal.reversal_of = movement.id
    WHERE movement.order_id = ? AND movement.kind = 'consumption' AND reversal.id IS NULL
    GROUP BY parts.id ORDER BY parts.sku, parts.id
  `);
  const saved = database.prepare('SELECT symptom, diagnosis, solution, minutes FROM repair_knowledge WHERE order_id = ?');
  const suggestions = database.prepare(`
    WITH matches AS (
      SELECT source.*, payment.gross_cents,
             row_number() OVER (PARTITION BY source.repair_key ORDER BY source.order_id DESC) AS recent_rank,
             count(*) OVER (PARTITION BY source.repair_key) AS occurrences,
             avg(source.minutes) OVER (PARTITION BY source.repair_key) AS average_minutes,
             avg(payment.gross_cents) OVER (PARTITION BY source.repair_key) AS average_price,
             count(payment.id) OVER (PARTITION BY source.repair_key) AS priced
      FROM repair_knowledge AS source
      JOIN service_orders AS orders ON orders.id = source.order_id
      LEFT JOIN card_payments AS payment ON payment.order_id = source.order_id AND payment.voided_at IS NULL
      WHERE source.model_key = ? AND source.symptom_key = ? AND source.order_id <> ?
        AND orders.status IN ('Pronta', 'Entregue')
    )
    SELECT diagnosis, solution, parts, occurrences, average_minutes, average_price, priced
    FROM matches WHERE recent_rank = 1 ORDER BY occurrences DESC, order_id DESC LIMIT 8
  `);

  function getOrder(id) {
    const order = currentOrder.get(identifier(id));
    if (!order) throw new Error('Ordem de serviço não encontrada.');
    return order;
  }

  return {
    repairKnowledge(id, search) {
      const order = getOrder(id);
      const record = saved.get(id);
      const symptom = search === undefined ? record?.symptom ?? order.reported_issue
        : field(search, 'o sintoma', 2000);
      return {
        model: order.model, status: order.status, symptom, record,
        parts: usedParts.all(id),
        suggestions: suggestions.all(normalizeRepairText(order.model), normalizeRepairText(symptom), id)
          .map(row => ({ ...row, parts: JSON.parse(row.parts) })),
      };
    },

    saveRepairKnowledge(id, input) {
      const symptom = field(input.symptom, 'o sintoma', 2000, true);
      const diagnosis = field(input.diagnosis, 'o diagnóstico', 500, true);
      const solution = field(input.solution, 'a solução aplicada', 1000, true);
      const symptomKey = normalizeRepairText(symptom);
      if (!symptomKey) throw new Error('Informe um sintoma pesquisável.');
      const { minutes } = input;
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 100000) {
        throw new Error('Informe o tempo de bancada em minutos inteiros.');
      }

      transaction(database, () => {
        const order = getOrder(id);
        if (!['Pronta', 'Entregue'].includes(order.status)) {
          throw new Error('Registre o reparo após concluir a OS.');
        }
        const parts = usedParts.all(id);
        const repairKey = JSON.stringify([
          normalizeRepairText(diagnosis), normalizeRepairText(solution),
          parts.map(({ sku, units }) => [sku, units]),
        ]);
        database.prepare(`
          INSERT INTO repair_knowledge (order_id, model_key, symptom, symptom_key, diagnosis, solution, repair_key, minutes, parts)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(order_id) DO UPDATE SET symptom = excluded.symptom, symptom_key = excluded.symptom_key,
            diagnosis = excluded.diagnosis, solution = excluded.solution, repair_key = excluded.repair_key,
            minutes = excluded.minutes, parts = excluded.parts
        `).run(id, normalizeRepairText(order.model), symptom, symptomKey, diagnosis, solution, repairKey, minutes, JSON.stringify(parts));
      });
    },
  };
}

module.exports = { migrateRepairKnowledge, createRepairKnowledge };
