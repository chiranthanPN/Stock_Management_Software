import type pg from 'pg';
import { pool, withTransaction } from '../db/pool.js';
import { scanAndSyncAlerts } from '../services/alertService.js';
import { autoDraftPurchaseOrders } from '../services/purchaseOrderService.js';

export interface DomainEventInput {
  eventType: 'STOCK_CHANGED' | 'PO_RECEIVED' | 'FORECAST_REFRESHED';
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}

/**
 * Enqueue a domain event inside the caller's ACID database transaction (Transactional Outbox).
 */
export async function enqueueDomainEvent(
  client: pg.PoolClient,
  event: DomainEventInput,
): Promise<void> {
  await client.query(
    `INSERT INTO domain_events (event_type, aggregate_type, aggregate_id, payload)
     VALUES ($1, $2, $3, $4::jsonb)`,
    [event.eventType, event.aggregateType, event.aggregateId, JSON.stringify(event.payload)],
  );
}

/**
 * Poll and process pending outbox events idempotently.
 */
export async function processPendingOutboxEvents(limit = 25): Promise<number> {
  const events = await withTransaction(async (client) => {
    const { rows } = await client.query<{
      id: string;
      event_type: string;
      aggregate_type: string;
      aggregate_id: string;
      payload: Record<string, unknown>;
    }>(
      `SELECT id, event_type, aggregate_type, aggregate_id, payload
       FROM domain_events
       WHERE status = 'PENDING'
       ORDER BY created_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [limit],
    );

    if (rows.length === 0) return [];

    // Mark claimed rows inside transaction or process inline; we process safely below.
    return rows;
  });

  if (events.length === 0) return 0;

  let processed = 0;
  let shouldScanAlerts = false;
  let shouldEvaluateAutoPo = false;

  for (const ev of events) {
    try {
      if (
        ev.event_type === 'STOCK_CHANGED' ||
        ev.event_type === 'PO_RECEIVED' ||
        ev.event_type === 'FORECAST_REFRESHED'
      ) {
        shouldScanAlerts = true;
      }
      if (ev.event_type === 'FORECAST_REFRESHED') {
        shouldEvaluateAutoPo = true;
      }

      await pool.query(
        `UPDATE domain_events
         SET status = 'PROCESSED', processed_at = NOW(), attempts = attempts + 1
         WHERE id = $1`,
        [ev.id],
      );
      processed += 1;
    } catch (err) {
      await pool.query(
        `UPDATE domain_events
         SET attempts = attempts + 1,
             last_error = $2,
             status = CASE WHEN attempts + 1 >= 5 THEN 'FAILED' ELSE 'PENDING' END
         WHERE id = $1`,
        [ev.id, err instanceof Error ? err.message : String(err)],
      );
    }
  }

  if (shouldScanAlerts) {
    await scanAndSyncAlerts();
  }
  if (shouldEvaluateAutoPo) {
    await autoDraftPurchaseOrders({ actor: 'event-outbox' });
  }

  return processed;
}
