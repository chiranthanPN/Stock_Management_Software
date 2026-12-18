import { env } from '../config/env.js';
import { pool, withTransaction } from '../db/pool.js';
import { enqueueDomainEvent } from '../events/outbox.js';
/**
 * Pull historical sales, inventory position, and supplier lead-time stats from PostgreSQL,
 * run Scikit-learn forecasting via Python ML service, and persist forecasts & reorder policy.
 */
export async function refreshForecastsFromMl(filters) {
    const params = [];
    const clauses = ['p.is_active = TRUE', 'w.is_active = TRUE'];
    if (filters?.productId) {
        params.push(filters.productId);
        clauses.push(`p.id = $${params.length}`);
    }
    if (filters?.warehouseId) {
        params.push(filters.warehouseId);
        clauses.push(`w.id = $${params.length}`);
    }
    const { rows: pairs } = await pool.query(`
    WITH avail AS (
      SELECT product_id, warehouse_id,
             COALESCE(SUM(quantity_on_hand - quantity_reserved), 0)::int AS available_qty
      FROM inventory_batches
      GROUP BY product_id, warehouse_id
    ),
    on_order AS (
      SELECT po.warehouse_id, poi.product_id,
             COALESCE(SUM(poi.ordered_qty - poi.received_qty), 0)::int AS on_order_qty
      FROM purchase_orders po
      JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
      WHERE po.status IN ('DRAFT', 'APPROVED', 'SENT', 'PARTIALLY_RECEIVED')
      GROUP BY po.warehouse_id, poi.product_id
    )
    SELECT
      p.id AS product_id,
      p.sku,
      w.id AS warehouse_id,
      w.code AS warehouse_code,
      p.unit_cost::text,
      p.selling_price::text,
      p.order_cost::text,
      p.holding_cost_rate::text,
      p.shelf_life_days,
      p.service_level_z::text,
      COALESCE(a.available_qty, 0) AS available_qty,
      COALESCE(oo.on_order_qty, 0) AS on_order_qty,
      sp.supplier_id AS preferred_supplier_id,
      sp.effective_lead_time_mean::text AS lead_time_mean_days,
      sp.effective_lead_time_std::text AS lead_time_std_days,
      sp.moq,
      sp.pack_size
    FROM products p
    CROSS JOIN warehouses w
    LEFT JOIN avail a ON a.product_id = p.id AND a.warehouse_id = w.id
    LEFT JOIN on_order oo ON oo.product_id = p.id AND oo.warehouse_id = w.id
    LEFT JOIN LATERAL (
      SELECT supplier_id, effective_lead_time_mean, effective_lead_time_std, moq, pack_size
      FROM supplier_products
      WHERE product_id = p.id
      ORDER BY is_preferred DESC, composite_score DESC
      LIMIT 1
    ) sp ON TRUE
    WHERE ${clauses.join(' AND ')}
    `, params);
    if (pairs.length === 0) {
        return { summary: { items_processed: 0 }, persistedCount: 0 };
    }
    const salesClauses = [`sale_date >= CURRENT_DATE - INTERVAL '180 days'`];
    const salesParams = [];
    if (filters?.productId) {
        salesParams.push(filters.productId);
        salesClauses.push(`product_id = $${salesParams.length}`);
    }
    if (filters?.warehouseId) {
        salesParams.push(filters.warehouseId);
        salesClauses.push(`warehouse_id = $${salesParams.length}`);
    }
    const { rows: salesRows } = await pool.query(`SELECT product_id, warehouse_id, sale_date::text, quantity_sold, was_stockout
     FROM sales_history_daily
     WHERE ${salesClauses.join(' AND ')}
     ORDER BY sale_date ASC`, salesParams);
    const salesMap = new Map();
    for (const s of salesRows) {
        const key = `${s.product_id}:${s.warehouse_id}`;
        const arr = salesMap.get(key) ?? [];
        arr.push({
            sale_date: s.sale_date,
            quantity_sold: s.quantity_sold,
            was_stockout: s.was_stockout,
        });
        salesMap.set(key, arr);
    }
    const mlPayload = {
        horizons: [7, 14, 30],
        items: pairs.map((p) => ({
            product_id: p.product_id,
            sku: p.sku,
            warehouse_id: p.warehouse_id,
            warehouse_code: p.warehouse_code,
            unit_cost: Number(p.unit_cost),
            selling_price: Number(p.selling_price),
            order_cost: Number(p.order_cost),
            holding_cost_rate: Number(p.holding_cost_rate),
            shelf_life_days: p.shelf_life_days,
            service_level_z: Number(p.service_level_z),
            available_qty: p.available_qty,
            on_order_qty: p.on_order_qty,
            preferred_supplier_id: p.preferred_supplier_id,
            lead_time_mean_days: p.lead_time_mean_days ? Number(p.lead_time_mean_days) : 5.0,
            lead_time_std_days: p.lead_time_std_days ? Number(p.lead_time_std_days) : 1.0,
            moq: p.moq ?? 1,
            pack_size: p.pack_size ?? 1,
            sales_history: salesMap.get(`${p.product_id}:${p.warehouse_id}`) ?? [],
        })),
    };
    const mlRes = await fetch(`${env.mlServiceUrl}/forecast/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mlPayload),
        signal: AbortSignal.timeout(30_000),
    });
    if (!mlRes.ok) {
        const text = await mlRes.text();
        throw new Error(`ML service /forecast/run failed (${mlRes.status}): ${text}`);
    }
    const mlData = (await mlRes.json());
    await withTransaction(async (client) => {
        for (const res of mlData.results) {
            for (const f of res.forecasts) {
                await client.query(`INSERT INTO demand_forecasts (
             product_id, warehouse_id, horizon_days, predicted_daily_demand,
             demand_std, total_predicted_demand, lower_bound_total, upper_bound_total,
             wape, mae, model_name, generated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())
           ON CONFLICT (product_id, warehouse_id, horizon_days)
           DO UPDATE SET
             predicted_daily_demand = EXCLUDED.predicted_daily_demand,
             demand_std = EXCLUDED.demand_std,
             total_predicted_demand = EXCLUDED.total_predicted_demand,
             lower_bound_total = EXCLUDED.lower_bound_total,
             upper_bound_total = EXCLUDED.upper_bound_total,
             wape = EXCLUDED.wape,
             mae = EXCLUDED.mae,
             model_name = EXCLUDED.model_name,
             generated_at = NOW()`, [
                    res.product_id,
                    res.warehouse_id,
                    f.horizon_days,
                    f.predicted_daily_demand,
                    f.demand_std,
                    f.total_predicted_demand,
                    f.lower_bound_total,
                    f.upper_bound_total,
                    f.wape,
                    f.mae,
                    f.model_name,
                ]);
            }
            const rec = res.recommendation;
            await client.query(`INSERT INTO reorder_recommendations (
           product_id, warehouse_id, preferred_supplier_id, safety_stock,
           reorder_point, eoq, suggested_order_qty, available_qty, on_order_qty,
           inventory_position, days_of_cover, needs_reorder, source, rationale, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'ML', $13::jsonb, NOW())
         ON CONFLICT (product_id, warehouse_id)
         DO UPDATE SET
           preferred_supplier_id = CASE
             WHEN reorder_recommendations.source = 'MANUAL' THEN reorder_recommendations.preferred_supplier_id
             ELSE EXCLUDED.preferred_supplier_id
           END,
           safety_stock = CASE
             WHEN reorder_recommendations.source = 'MANUAL' THEN reorder_recommendations.safety_stock
             ELSE EXCLUDED.safety_stock
           END,
           reorder_point = CASE
             WHEN reorder_recommendations.source = 'MANUAL' THEN reorder_recommendations.reorder_point
             ELSE EXCLUDED.reorder_point
           END,
           eoq = EXCLUDED.eoq,
           suggested_order_qty = CASE
             WHEN reorder_recommendations.source = 'MANUAL' THEN reorder_recommendations.suggested_order_qty
             ELSE EXCLUDED.suggested_order_qty
           END,
           available_qty = EXCLUDED.available_qty,
           on_order_qty = EXCLUDED.on_order_qty,
           inventory_position = EXCLUDED.inventory_position,
           days_of_cover = EXCLUDED.days_of_cover,
           needs_reorder = CASE
             WHEN reorder_recommendations.source = 'MANUAL'
               THEN (EXCLUDED.inventory_position <= reorder_recommendations.reorder_point AND reorder_recommendations.suggested_order_qty > 0)
             ELSE EXCLUDED.needs_reorder
           END,
           source = reorder_recommendations.source,
           rationale = CASE
             WHEN reorder_recommendations.source = 'MANUAL' THEN reorder_recommendations.rationale
             ELSE EXCLUDED.rationale
           END,
           updated_at = NOW()`, [
                rec.product_id,
                rec.warehouse_id,
                rec.preferred_supplier_id,
                rec.safety_stock,
                rec.reorder_point,
                rec.eoq,
                rec.suggested_order_qty,
                rec.available_qty,
                rec.on_order_qty,
                rec.inventory_position,
                rec.days_of_cover,
                rec.needs_reorder,
                JSON.stringify(rec.rationale),
            ]);
            await client.query(`UPDATE products SET xyz_class = $2 WHERE id = $1`, [rec.product_id, rec.xyz_class]);
        }
        await enqueueDomainEvent(client, {
            eventType: 'FORECAST_REFRESHED',
            aggregateType: 'forecast',
            aggregateId: `batch-${Date.now()}`,
            payload: mlData.summary,
        });
    });
    return {
        summary: mlData.summary,
        persistedCount: mlData.results.length,
    };
}
export async function analyzeDeadStockWithMl(options) {
    const { rows } = await pool.query(`
    WITH stock AS (
      SELECT
        product_id,
        warehouse_id,
        COALESCE(SUM(quantity_on_hand), 0)::int AS on_hand_qty,
        COALESCE(SUM(quantity_on_hand - quantity_reserved), 0)::int AS available_qty,
        MIN(received_at) FILTER (WHERE quantity_on_hand > 0)::date AS first_received_date
      FROM inventory_batches
      GROUP BY product_id, warehouse_id
    ),
    last_sale AS (
      SELECT
        product_id,
        warehouse_id,
        MAX(sale_date) FILTER (WHERE quantity_sold > 0) AS last_sale_date
      FROM sales_history_daily
      GROUP BY product_id, warehouse_id
    )
    SELECT
      p.id AS product_id,
      p.sku,
      p.name AS product_name,
      w.id AS warehouse_id,
      w.code AS warehouse_code,
      COALESCE(s.on_hand_qty, 0) AS on_hand_qty,
      COALESCE(s.available_qty, 0) AS available_qty,
      p.unit_cost::text,
      df.predicted_daily_demand::text,
      GREATEST(0, COALESCE((CURRENT_DATE - ls.last_sale_date)::int, (CURRENT_DATE - s.first_received_date)::int, 0)) AS days_since_last_sale
    FROM products p
    CROSS JOIN warehouses w
    LEFT JOIN stock s ON s.product_id = p.id AND s.warehouse_id = w.id
    LEFT JOIN last_sale ls ON ls.product_id = p.id AND ls.warehouse_id = w.id
    LEFT JOIN demand_forecasts df ON df.product_id = p.id AND df.warehouse_id = w.id AND df.horizon_days = 30
    WHERE p.is_active = TRUE AND w.is_active = TRUE
  `);
    const mlRes = await fetch(`${env.mlServiceUrl}/dead-stock/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({
            no_sale_days_threshold: options?.noSaleDaysThreshold ?? 60,
            overstock_doh_threshold: options?.overstockDohThreshold ?? 120,
            items: rows.map((r) => ({
                product_id: r.product_id,
                sku: r.sku,
                product_name: r.product_name,
                warehouse_id: r.warehouse_id,
                warehouse_code: r.warehouse_code,
                on_hand_qty: r.on_hand_qty,
                available_qty: r.available_qty,
                unit_cost: Number(r.unit_cost),
                predicted_daily_demand: r.predicted_daily_demand ? Number(r.predicted_daily_demand) : 0,
                days_since_last_sale: r.days_since_last_sale,
            })),
        }),
    });
    if (!mlRes.ok) {
        const text = await mlRes.text();
        throw new Error(`ML service /dead-stock/analyze failed (${mlRes.status}): ${text}`);
    }
    return mlRes.json();
}
