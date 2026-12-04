import { pool, withTransaction } from '../db/pool.js';
import { NotFoundError } from '../errors.js';

/**
 * Scan current stock levels, batch expiries, and dead stock, upserting open alerts
 * and auto-resolving alerts whose underlying condition has cleared.
 */
export async function scanAndSyncAlerts(): Promise<{
  createdOrActive: number;
  resolved: number;
}> {
  return withTransaction(async (client) => {
    const activeKeys: string[] = [];
    const upserts: Array<{
      alertType: string;
      severity: string;
      productId: string;
      warehouseId: string;
      batchId: string | null;
      dedupeKey: string;
      title: string;
      message: string;
      metadata: Record<string, unknown>;
    }> = [];

    // 1. Low stock and stockout alerts
    const { rows: stockRows } = await client.query<{
      product_id: string;
      sku: string;
      product_name: string;
      warehouse_id: string;
      warehouse_code: string;
      available_qty: number;
      reorder_point: number | null;
      safety_stock: number | null;
      days_of_cover: number | null;
    }>(`
      WITH avail AS (
        SELECT product_id, warehouse_id,
               COALESCE(SUM(quantity_on_hand - quantity_reserved), 0)::int AS available_qty
        FROM inventory_batches
        GROUP BY product_id, warehouse_id
      )
      SELECT
        p.id AS product_id,
        p.sku,
        p.name AS product_name,
        w.id AS warehouse_id,
        w.code AS warehouse_code,
        COALESCE(a.available_qty, 0) AS available_qty,
        rr.reorder_point,
        rr.safety_stock,
        rr.days_of_cover::float8
      FROM products p
      CROSS JOIN warehouses w
      LEFT JOIN avail a ON a.product_id = p.id AND a.warehouse_id = w.id
      LEFT JOIN reorder_recommendations rr ON rr.product_id = p.id AND rr.warehouse_id = w.id
      WHERE p.is_active = TRUE AND w.is_active = TRUE
    `);

    for (const row of stockRows) {
      if (row.available_qty === 0 && (row.reorder_point ?? 0) > 0) {
        const key = `STOCKOUT:${row.product_id}:${row.warehouse_id}`;
        activeKeys.push(key);
        upserts.push({
          alertType: 'STOCKOUT',
          severity: 'CRITICAL',
          productId: row.product_id,
          warehouseId: row.warehouse_id,
          batchId: null,
          dedupeKey: key,
          title: `Stockout: ${row.sku} at ${row.warehouse_code}`,
          message: `${row.product_name} has 0 available units at ${row.warehouse_code} (ROP ${row.reorder_point}).`,
          metadata: {
            available_qty: row.available_qty,
            reorder_point: row.reorder_point,
          },
        });
      } else if (
        row.reorder_point !== null &&
        row.available_qty > 0 &&
        row.available_qty <= row.reorder_point
      ) {
        const key = `LOW_STOCK:${row.product_id}:${row.warehouse_id}`;
        activeKeys.push(key);
        const isHigh = row.safety_stock !== null && row.available_qty <= row.safety_stock;
        upserts.push({
          alertType: 'LOW_STOCK',
          severity: isHigh ? 'HIGH' : 'MEDIUM',
          productId: row.product_id,
          warehouseId: row.warehouse_id,
          batchId: null,
          dedupeKey: key,
          title: `Low stock: ${row.sku} at ${row.warehouse_code}`,
          message: `${row.product_name} available (${row.available_qty}) is at or below ROP (${row.reorder_point}).`,
          metadata: {
            available_qty: row.available_qty,
            reorder_point: row.reorder_point,
            safety_stock: row.safety_stock,
            days_of_cover: row.days_of_cover,
          },
        });
      }
    }

    // 2. Expiry alerts (Critical <= 7 days, Warning <= 30 days)
    const { rows: expiryRows } = await client.query<{
      batch_id: string;
      batch_number: string;
      product_id: string;
      sku: string;
      product_name: string;
      warehouse_id: string;
      warehouse_code: string;
      quantity_on_hand: number;
      unit_cost: string;
      expiry_date: string;
      days_until_expiry: number;
    }>(`
      SELECT
        ib.id AS batch_id,
        ib.batch_number,
        p.id AS product_id,
        p.sku,
        p.name AS product_name,
        w.id AS warehouse_id,
        w.code AS warehouse_code,
        ib.quantity_on_hand,
        ib.unit_cost::text,
        ib.expiry_date::text,
        (ib.expiry_date - CURRENT_DATE)::int AS days_until_expiry
      FROM inventory_batches ib
      JOIN products p ON p.id = ib.product_id
      JOIN warehouses w ON w.id = ib.warehouse_id
      WHERE ib.quantity_on_hand > 0
        AND ib.expiry_date IS NOT NULL
        AND ib.expiry_date <= CURRENT_DATE + INTERVAL '30 days'
    `);

    for (const row of expiryRows) {
      const isCritical = row.days_until_expiry <= 7;
      const alertType = isCritical ? 'EXPIRY_CRITICAL' : 'EXPIRY_WARNING';
      const key = `${alertType}:${row.batch_id}`;
      activeKeys.push(key);
      const capitalAtRisk = Number((row.quantity_on_hand * Number(row.unit_cost)).toFixed(2));
      upserts.push({
        alertType,
        severity: isCritical ? 'CRITICAL' : 'HIGH',
        productId: row.product_id,
        warehouseId: row.warehouse_id,
        batchId: row.batch_id,
        dedupeKey: key,
        title: `${isCritical ? 'Critical expiry' : 'Expiring soon'}: ${row.sku} (${row.batch_number})`,
        message: `${row.quantity_on_hand} units at ${row.warehouse_code} expire in ${row.days_until_expiry} days (${row.expiry_date}). Capital at risk: ₹${capitalAtRisk}.`,
        metadata: {
          batch_number: row.batch_number,
          expiry_date: row.expiry_date,
          days_until_expiry: row.days_until_expiry,
          quantity_on_hand: row.quantity_on_hand,
          capital_at_risk: capitalAtRisk,
        },
      });
    }

    // 3. Dead-stock alerts (no sales in >= 60 days while on_hand > 0)
    const { rows: deadRows } = await client.query<{
      product_id: string;
      sku: string;
      product_name: string;
      warehouse_id: string;
      warehouse_code: string;
      on_hand_qty: number;
      locked_capital: string;
      days_since_last_sale: number;
    }>(`
      WITH stock AS (
        SELECT product_id, warehouse_id,
               SUM(quantity_on_hand)::int AS on_hand_qty,
               SUM(quantity_on_hand * unit_cost)::numeric(14,2) AS locked_capital
        FROM inventory_batches
        WHERE quantity_on_hand > 0
        GROUP BY product_id, warehouse_id
      ),
      last_sale AS (
        SELECT product_id, warehouse_id,
               MAX(sale_date) FILTER (WHERE quantity_sold > 0) AS last_sale_date
        FROM sales_history_daily
        GROUP BY product_id, warehouse_id
      )
      SELECT
        s.product_id,
        p.sku,
        p.name AS product_name,
        s.warehouse_id,
        w.code AS warehouse_code,
        s.on_hand_qty,
        s.locked_capital::text,
        COALESCE((CURRENT_DATE - ls.last_sale_date)::int, 180) AS days_since_last_sale
      FROM stock s
      JOIN products p ON p.id = s.product_id
      JOIN warehouses w ON w.id = s.warehouse_id
      LEFT JOIN last_sale ls ON ls.product_id = s.product_id AND ls.warehouse_id = s.warehouse_id
      WHERE COALESCE((CURRENT_DATE - ls.last_sale_date)::int, 180) >= 60
    `);

    for (const row of deadRows) {
      const key = `DEAD_STOCK:${row.product_id}:${row.warehouse_id}`;
      activeKeys.push(key);
      upserts.push({
        alertType: 'DEAD_STOCK',
        severity: 'MEDIUM',
        productId: row.product_id,
        warehouseId: row.warehouse_id,
        batchId: null,
        dedupeKey: key,
        title: `Dead stock: ${row.sku} at ${row.warehouse_code}`,
        message: `${row.on_hand_qty} units (${row.days_since_last_sale} days since last sale), locking ₹${row.locked_capital}.`,
        metadata: {
          on_hand_qty: row.on_hand_qty,
          locked_capital: Number(row.locked_capital),
          days_since_last_sale: row.days_since_last_sale,
        },
      });
    }

    for (const a of upserts) {
      await client.query(
        `INSERT INTO alerts (
           alert_type, severity, product_id, warehouse_id, batch_id,
           dedupe_key, title, message, status, metadata
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'OPEN', $9::jsonb)
         ON CONFLICT (dedupe_key) WHERE status IN ('OPEN', 'ACKNOWLEDGED')
         DO UPDATE SET
           severity = EXCLUDED.severity,
           title = EXCLUDED.title,
           message = EXCLUDED.message,
           metadata = EXCLUDED.metadata`,
        [
          a.alertType,
          a.severity,
          a.productId,
          a.warehouseId,
          a.batchId,
          a.dedupeKey,
          a.title,
          a.message,
          JSON.stringify(a.metadata),
        ],
      );
    }

    const resolveRes =
      activeKeys.length > 0
        ? await client.query(
            `UPDATE alerts
             SET status = 'RESOLVED', resolved_at = NOW()
             WHERE status IN ('OPEN', 'ACKNOWLEDGED')
               AND dedupe_key <> ALL($1::text[])`,
            [activeKeys],
          )
        : await client.query(
            `UPDATE alerts
             SET status = 'RESOLVED', resolved_at = NOW()
             WHERE status IN ('OPEN', 'ACKNOWLEDGED')`,
          );

    return {
      createdOrActive: upserts.length,
      resolved: resolveRes.rowCount ?? 0,
    };
  });
}

export async function listAlerts(filters?: { status?: string; alertType?: string; warehouseId?: string }) {
  const params: unknown[] = [];
  const clauses: string[] = [];

  if (filters?.status) {
    params.push(filters.status);
    clauses.push(`a.status = $${params.length}`);
  }
  if (filters?.alertType) {
    params.push(filters.alertType);
    clauses.push(`a.alert_type = $${params.length}`);
  }
  if (filters?.warehouseId) {
    params.push(filters.warehouseId);
    clauses.push(`a.warehouse_id = $${params.length}`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const { rows } = await pool.query(
    `SELECT
       a.*,
       p.sku,
       p.name AS product_name,
       w.code AS warehouse_code,
       w.name AS warehouse_name
     FROM alerts a
     JOIN products p ON p.id = a.product_id
     JOIN warehouses w ON w.id = a.warehouse_id
     ${whereSql}
     ORDER BY
       CASE a.severity WHEN 'CRITICAL' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 3 ELSE 4 END,
       a.created_at DESC`,
    params,
  );
  return rows;
}

export async function updateAlertStatus(alertId: string, status: 'ACKNOWLEDGED' | 'RESOLVED') {
  const { rows } = await pool.query(
    `UPDATE alerts
     SET status = $2::text,
         resolved_at = CASE WHEN $2::text = 'RESOLVED' THEN NOW() ELSE NULL END
     WHERE id = $1
     RETURNING *`,
    [alertId, status],
  );
  if (rows.length === 0) {
    throw new NotFoundError(`Alert ${alertId} not found`);
  }
  return rows[0];
}
