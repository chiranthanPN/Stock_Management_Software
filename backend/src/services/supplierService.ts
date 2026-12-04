import type pg from 'pg';
import { pool } from '../db/pool.js';
import { NotFoundError } from '../errors.js';

/**
 * Recalculate empirical supplier lead-time mean/std, OTIF rate, defect rate,
 * and composite score (0-100) from actual Goods Receipt history.
 */
export async function recalculateSupplierMetrics(
  client: pg.PoolClient,
  supplierId: string,
  productIds?: string[],
): Promise<void> {
  const { rows: receipts } = await client.query<{
    actual_lead_time_days: string | null;
    on_time: boolean;
    in_full: boolean;
    product_id: string;
    accepted_qty: number;
    rejected_qty: number;
  }>(
    `SELECT
       gr.actual_lead_time_days::text,
       gr.on_time,
       gr.in_full,
       gri.product_id,
       gri.accepted_qty,
       gri.rejected_qty
     FROM goods_receipts gr
     JOIN goods_receipt_items gri ON gri.goods_receipt_id = gr.id
     WHERE gr.supplier_id = $1
       AND ($2::uuid[] IS NULL OR gri.product_id = ANY($2::uuid[]))`,
    [supplierId, productIds && productIds.length > 0 ? productIds : null],
  );

  if (receipts.length === 0) return;

  const byProduct = new Map<string, typeof receipts>();
  for (const r of receipts) {
    const arr = byProduct.get(r.product_id) ?? [];
    arr.push(r);
    byProduct.set(r.product_id, arr);
  }

  for (const [productId, items] of byProduct.entries()) {
    const leadTimes = items
      .map((i) => (i.actual_lead_time_days !== null ? Number(i.actual_lead_time_days) : null))
      .filter((v): v is number => v !== null && !Number.isNaN(v));

    const meanLead =
      leadTimes.length > 0
        ? leadTimes.reduce((a, b) => a + b, 0) / leadTimes.length
        : 5.0;

    const variance =
      leadTimes.length > 1
        ? leadTimes.reduce((acc, v) => acc + (v - meanLead) ** 2, 0) / (leadTimes.length - 1)
        : 0.5;
    const stdLead = Math.max(0.25, Math.sqrt(variance));

    const otifCount = items.filter((i) => i.on_time && i.in_full).length;
    const otifRate = otifCount / items.length;

    const totalAccepted = items.reduce((a, i) => a + i.accepted_qty, 0);
    const totalRejected = items.reduce((a, i) => a + i.rejected_qty, 0);
    const totalUnits = totalAccepted + totalRejected;
    const defectRate = totalUnits > 0 ? totalRejected / totalUnits : 0;

    // Composite score (0-100): 55% OTIF + 30% Quality (1 - defect) + 15% Lead-time consistency
    const consistency = Math.max(0, 1 - stdLead / Math.max(meanLead, 1));
    const compositeScore = Number(
      Math.min(100, Math.max(0, (0.55 * otifRate + 0.30 * (1 - defectRate) + 0.15 * consistency) * 100)).toFixed(2),
    );

    await client.query(
      `UPDATE supplier_products
       SET effective_lead_time_mean = $3,
           effective_lead_time_std = $4,
           otif_rate = $5,
           defect_rate = $6,
           composite_score = $7,
           updated_at = NOW()
       WHERE supplier_id = $1 AND product_id = $2`,
      [
        supplierId,
        productId,
        Number(meanLead.toFixed(2)),
        Number(stdLead.toFixed(2)),
        Number(otifRate.toFixed(4)),
        Number(defectRate.toFixed(4)),
        compositeScore,
      ],
    );
  }
}

export async function listSuppliersWithScorecards() {
  const { rows } = await pool.query(`
    WITH po_stats AS (
      SELECT
        po.supplier_id,
        COUNT(DISTINCT po.id)::int AS total_pos,
        COUNT(DISTINCT gr.id)::int AS total_grns,
        AVG(gr.actual_lead_time_days)::numeric(8,2) AS avg_actual_lead_time,
        AVG(CASE WHEN gr.on_time AND gr.in_full THEN 1.0 ELSE 0.0 END)::numeric(5,4) AS avg_otif_rate
      FROM purchase_orders po
      LEFT JOIN goods_receipts gr ON gr.purchase_order_id = po.id
      GROUP BY po.supplier_id
    ),
    sku_stats AS (
      SELECT
        supplier_id,
        COUNT(*)::int AS supplied_skus,
        AVG(promised_lead_time_days)::numeric(8,2) AS avg_promised_lead_time,
        AVG(effective_lead_time_mean)::numeric(8,2) AS avg_effective_lead_time,
        AVG(effective_lead_time_std)::numeric(8,2) AS avg_lead_time_std,
        AVG(defect_rate)::numeric(5,4) AS avg_defect_rate,
        AVG(composite_score)::numeric(5,2) AS composite_score
      FROM supplier_products
      GROUP BY supplier_id
    )
    SELECT
      s.*,
      COALESCE(ss.supplied_skus, 0) AS supplied_skus,
      COALESCE(ps.total_pos, 0) AS total_pos,
      COALESCE(ps.total_grns, 0) AS total_grns,
      COALESCE(ss.avg_promised_lead_time, 0)::float8 AS avg_promised_lead_time,
      COALESCE(ps.avg_actual_lead_time, ss.avg_effective_lead_time, 0)::float8 AS avg_actual_lead_time,
      COALESCE(ss.avg_lead_time_std, 0)::float8 AS avg_lead_time_std,
      COALESCE(ps.avg_otif_rate, 0.95)::float8 AS otif_rate,
      COALESCE(ss.avg_defect_rate, 0)::float8 AS defect_rate,
      COALESCE(ss.composite_score, 90)::float8 AS composite_score
    FROM suppliers s
    LEFT JOIN po_stats ps ON ps.supplier_id = s.id
    LEFT JOIN sku_stats ss ON ss.supplier_id = s.id
    ORDER BY COALESCE(ss.composite_score, 90) DESC, s.name ASC
  `);
  return rows;
}

export async function getSupplierPerformanceDetail(supplierId: string) {
  const { rows: supRows } = await pool.query('SELECT * FROM suppliers WHERE id = $1', [supplierId]);
  if (supRows.length === 0) {
    throw new NotFoundError(`Supplier ${supplierId} not found`);
  }

  const { rows: products } = await pool.query(
    `SELECT
       sp.*,
       p.sku,
       p.name AS product_name,
       p.category
     FROM supplier_products sp
     JOIN products p ON p.id = sp.product_id
     WHERE sp.supplier_id = $1
     ORDER BY sp.is_preferred DESC, sp.composite_score DESC`,
    [supplierId],
  );

  const { rows: recentGrns } = await pool.query(
    `SELECT
       gr.*,
       po.po_number,
       w.code AS warehouse_code
     FROM goods_receipts gr
     JOIN purchase_orders po ON po.id = gr.purchase_order_id
     JOIN warehouses w ON w.id = gr.warehouse_id
     WHERE gr.supplier_id = $1
     ORDER BY gr.received_at DESC
     LIMIT 20`,
    [supplierId],
  );

  return {
    supplier: supRows[0],
    products,
    recentGrns,
  };
}
