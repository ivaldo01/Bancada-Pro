const dayMilliseconds = 86_400_000;

function pickupReminderSchedule(rawDays) {
  if (rawDays === undefined) return [15, 30, 60];
  if (typeof rawDays !== 'string') return [];
  const parts = rawDays.split(',').map(part => part.trim());
  if (parts.length > 12 || parts.some(part => !/^[1-9]\d{0,2}$/.test(part) || Number(part) > 365)) return [];
  return [...new Set(parts.map(Number))].sort((first, second) => first - second);
}

function schedulePickupReminders(database, schedule, now) {
  if (!schedule.length) return;
  const queued = database.prepare(`
    WITH eligible AS (
      SELECT orders.id AS order_id, ready.id AS episode, consent.phone AS recipient,
             (SELECT max(value) FROM json_each($schedule)
                WHERE value * $day <= $now - round(unixepoch(ready.created_at, 'subsec') * 1000)) AS days
      FROM service_orders AS orders
      JOIN whatsapp_consent AS consent ON consent.customer_id = orders.customer_id
      JOIN order_status_history AS ready ON ready.id = (
        SELECT max(history.id) FROM order_status_history AS history WHERE history.order_id = orders.id
      )
      WHERE orders.status = 'Pronta' AND ready.status = 'Pronta'
    )
    INSERT INTO whatsapp_outbox (order_id, event_key, pickup_episode, reminder_days, recipient, created_at)
    SELECT order_id, 'pickup:' || episode || ':' || days, episode, days, recipient, $timestamp
    FROM eligible WHERE days IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM whatsapp_outbox AS previous
      WHERE previous.pickup_episode = eligible.episode AND previous.reminder_days >= eligible.days
    )
    ON CONFLICT(event_key) DO NOTHING
  `);
  database.exec('BEGIN IMMEDIATE');
  try {
    queued.run({ schedule: JSON.stringify(schedule), day: dayMilliseconds, now, timestamp: new Date(now).toISOString() });
    // After an offline period, keep only the latest due reminder in the queue.
    database.exec(`
      UPDATE whatsapp_outbox AS pending SET state = 'canceled'
      WHERE pending.reminder_days IS NOT NULL AND pending.state = 'queued'
        AND EXISTS (
          SELECT 1 FROM whatsapp_outbox AS newer WHERE newer.pickup_episode = pending.pickup_episode
            AND newer.reminder_days > pending.reminder_days
        );
      UPDATE whatsapp_outbox AS initial SET state = 'canceled'
      WHERE initial.state = 'queued' AND initial.history_id IN (
        SELECT pickup_episode FROM whatsapp_outbox WHERE pickup_episode IS NOT NULL AND state = 'queued'
      );
      COMMIT;
    `);
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

module.exports = { pickupReminderSchedule, schedulePickupReminders };
