import { pool, withTransaction } from '../db/pool.js';
import { scanAndSyncAlerts } from '../services/alertService.js';
import { autoDraftPurchaseOrders } from '../services/purchaseOrderService.js';
/**
 * Enqueue a domain event inside the caller's ACID database transaction (Transactional Outbox).
 */
export async function enqueueDomainEvent(client, event) {
    await client.query(`INSERT INTO domain_events (event_type, aggregate_type, aggregate_id, payload)
     VALUES ($1, $2, $3, $4::jsonb)`, [event.eventType, event.aggregateType, event.aggregateId, JSON.stringify(event.payload)]);
}
let isProcessingOutbox = false;
/**
 * Poll and process pending outbox events reliably:
 * - Guards against overlapping inline + timer runs in the same process.
 * - Executes side effects BEFORE marking events PROCESSED so transient failures are retried.
 */
export async function processPendingOutboxEvents(limit = 25) {
    if (isProcessingOutbox)
        return 0;
    isProcessingOutbox = true;
    try {
        const events = await withTransaction(async (client) => {
            const { rows } = await client.query(`SELECT id, event_type
         FROM domain_events
         WHERE status = 'PENDING'
         ORDER BY created_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED`, [limit]);
            return rows;
        });
        if (events.length === 0)
            return 0;
        const eventIds = events.map((e) => e.id);
        const shouldScanAlerts = events.some((e) => e.event_type === 'STOCK_CHANGED' ||
            e.event_type === 'PO_RECEIVED' ||
            e.event_type === 'FORECAST_REFRESHED');
        const shouldEvaluateAutoPo = events.some((e) => e.event_type === 'FORECAST_REFRESHED');
        try {
            if (shouldScanAlerts) {
                await scanAndSyncAlerts();
            }
            if (shouldEvaluateAutoPo) {
                await autoDraftPurchaseOrders({ actor: 'event-outbox' });
            }
            await pool.query(`UPDATE domain_events
         SET status = 'PROCESSED', processed_at = NOW(), attempts = attempts + 1, last_error = NULL
         WHERE id = ANY($1::uuid[])`, [eventIds]);
            return events.length;
        }
        catch (err) {
            await pool.query(`UPDATE domain_events
         SET attempts = attempts + 1,
             last_error = $2,
             status = CASE WHEN attempts + 1 >= 5 THEN 'FAILED' ELSE 'PENDING' END
         WHERE id = ANY($1::uuid[])`, [eventIds, err instanceof Error ? err.message : String(err)]);
            throw err;
        }
    }
    finally {
        isProcessingOutbox = false;
    }
}
