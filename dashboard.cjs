const { paymentMonthTotals } = require('./card-payments.cjs');

function readDashboard(database) {
  database.exec('BEGIN');
  try {
    const metrics = database.prepare(`
      WITH snapshot AS (
        SELECT orders.status, schedule.due_date,
               orders.status NOT IN ('Pronta', 'Entregue', 'Cancelada') AS active
        FROM service_orders AS orders
        LEFT JOIN order_schedule AS schedule ON schedule.order_id = orders.id
      )
      SELECT date('now', 'localtime') AS today,
             count(*) FILTER (WHERE active) AS inProgress,
             count(*) FILTER (WHERE status = 'Aguardando aprovação') AS awaitingApproval,
             count(*) FILTER (WHERE status = 'Pronta') AS ready,
             count(*) FILTER (WHERE active AND due_date <> '') AS scheduled,
             count(*) FILTER (WHERE active AND due_date >= date('now', 'localtime')) AS onTime
      FROM snapshot
    `).get();

    const activity = database.prepare(`
      WITH first_completion AS (
        SELECT min(history.created_at) AS completed_at
        FROM order_status_history AS history
        WHERE history.status IN ('Pronta', 'Entregue')
        GROUP BY history.order_id
      ), events AS (
        SELECT date(created_at, 'localtime') AS day, 'opened' AS type
        FROM service_orders
        UNION ALL
        SELECT date(completed_at, 'localtime') AS day, 'completed' AS type
        FROM first_completion
      )
      SELECT day, count(*) FILTER (WHERE type = 'opened') AS opened,
             count(*) FILTER (WHERE type = 'completed') AS completed
      FROM events
      WHERE day BETWEEN date(?, '-89 days') AND ?
      GROUP BY day
      ORDER BY day
    `).all(metrics.today, metrics.today);

    const recent = database.prepare(`
      SELECT orders.id, orders.status, orders.created_at, customers.name AS customer,
             devices.model, coalesce(schedule.technician, '') AS technician
      FROM service_orders AS orders
      JOIN customers ON customers.id = orders.customer_id
      JOIN devices ON devices.id = orders.device_id
      LEFT JOIN order_schedule AS schedule ON schedule.order_id = orders.id
      ORDER BY orders.id DESC LIMIT 12
    `).all();

    const paymentMonths = paymentMonthTotals(database, metrics.today);
    database.exec('COMMIT');
    return { metrics, activity, recent, paymentMonths };
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

module.exports = { readDashboard };
