import { pool, withTransaction } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { scanAndSyncAlerts } from './alertService.js';

export interface CreatePurchaseRequestInput {
  warehouseId: string;
  preferredSupplierId?: string | null;
  requestedBy: string;
  priority?: 'URGENT' | 'NORMAL';
  notes?: string;
  items: Array<{
    productId: string;
    requestedQty: number;
    reason?: string;
  }>;
}

export interface UpsertManualPolicyInput {
  productId: string;
  warehouseId: string;
  preferredSupplierId?: string | null;
  safetyStock: number;
  reorderPoint: number;
  suggestedOrderQty: number;
  actor?: string;
  notes?: string;
}

export async function createPurchaseRequest(input: CreatePurchaseRequestInput) {
  if (input.items.length === 0) {
    throw new ValidationError('Replenishment request must have at least one item');
  }

  return withTransaction(async (client) => {
    const reqNum = `REQ-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
    const { rows: reqRows } = await client.query(
      `INSERT INTO purchase_requests (
         request_number, warehouse_id, preferred_supplier_id,
         requested_by, priority, status, notes
       ) VALUES ($1, $2, $3, $4, $5, 'PENDING', $6)
       RETURNING *`,
      [
        reqNum,
        input.warehouseId,
        input.preferredSupplierId ?? null,
        input.requestedBy.trim(),
        input.priority ?? 'NORMAL',
        input.notes?.trim() || null,
      ],
    );
    const requestRow = reqRows[0];

    const insertedItems = [];
    for (const item of input.items) {
      const { rows: itRows } = await client.query(
        `INSERT INTO purchase_request_items (
           request_id, product_id, requested_qty, reason
         ) VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [requestRow.id, item.productId, item.requestedQty, item.reason?.trim() || null],
      );
      insertedItems.push(itRows[0]);
    }

    return { ...requestRow, items: insertedItems };
  });
}

export async function listPurchaseRequests(status?: string) {
  const params: unknown[] = [];
  const whereSql = status ? 'WHERE pr.status = $1' : '';
  if (status) params.push(status);

  const { rows: requests } = await pool.query(
    `SELECT
       pr.*,
       w.code AS warehouse_code,
       w.name AS warehouse_name,
       s.code AS supplier_code,
       s.name AS supplier_name,
       po.po_number AS converted_po_number
     FROM purchase_requests pr
     JOIN warehouses w ON w.id = pr.warehouse_id
     LEFT JOIN suppliers s ON s.id = pr.preferred_supplier_id
     LEFT JOIN purchase_orders po ON po.id = pr.converted_po_id
     ${whereSql}
     ORDER BY
       CASE pr.status WHEN 'PENDING' THEN 1 WHEN 'CONVERTED_TO_PO' THEN 2 ELSE 3 END,
       pr.created_at DESC`,
    params,
  );

  if (requests.length === 0) return [];

  const reqIds = requests.map((r) => r.id);
  const { rows: items } = await pool.query(
    `SELECT
       pri.*,
       p.sku,
       p.name AS product_name,
       p.unit_cost::float8
     FROM purchase_request_items pri
     JOIN products p ON p.id = pri.product_id
     WHERE pri.request_id = ANY($1::uuid[])
     ORDER BY p.sku ASC`,
    [reqIds],
  );

  const byReq = new Map<string, unknown[]>();
  for (const it of items) {
    const arr = byReq.get(it.request_id) ?? [];
    arr.push(it);
    byReq.set(it.request_id, arr);
  }

  return requests.map((r) => ({
    ...r,
    items: byReq.get(r.id) ?? [],
  }));
}

/**
 * Convert a human-submitted Purchase Request into a real Purchase Order (auto_generated = FALSE).
 */
export async function convertRequestToPo(requestId: string, supplierIdOverride?: string, actor = 'manager') {
  return withTransaction(async (client) => {
    const { rows: reqRows } = await client.query<{
      id: string;
      request_number: string;
      warehouse_id: string;
      preferred_supplier_id: string | null;
      requested_by: string;
      status: string;
    }>('SELECT * FROM purchase_requests WHERE id = $1 FOR UPDATE', [requestId]);

    if (reqRows.length === 0) {
      throw new NotFoundError(`Purchase request ${requestId} not found`);
    }
    const req = reqRows[0];
    if (req.status !== 'PENDING') {
      throw new ConflictError(`Request ${req.request_number} is already ${req.status}`);
    }

    const { rows: reqItems } = await client.query<{
      product_id: string;
      requested_qty: number;
      unit_cost: string;
    }>(
      `SELECT pri.product_id, pri.requested_qty, p.unit_cost::text
       FROM purchase_request_items pri
       JOIN products p ON p.id = pri.product_id
       WHERE pri.request_id = $1`,
      [requestId],
    );
    if (reqItems.length === 0) {
      throw new ValidationError('Purchase request has no items');
    }

    let supplierId = supplierIdOverride ?? req.preferred_supplier_id;
    if (!supplierId) {
      const { rows: sp } = await client.query<{ supplier_id: string }>(
        `SELECT supplier_id FROM supplier_products
         WHERE product_id = $1
         ORDER BY is_preferred DESC, composite_score DESC
         LIMIT 1`,
        [reqItems[0].product_id],
      );
      supplierId = sp[0]?.supplier_id ?? null;
    }
    if (!supplierId) {
      throw new ValidationError('Select a supplier before converting this request into a Purchase Order.');
    }

    const { rows: spRows } = await client.query<{
      product_id: string;
      unit_price: string;
      promised_lead_time_days: number;
    }>(
      `SELECT product_id, unit_price::text, promised_lead_time_days
       FROM supplier_products
       WHERE supplier_id = $1 AND product_id = ANY($2::uuid[])`,
      [supplierId, reqItems.map((i) => i.product_id)],
    );
    const spMap = new Map(spRows.map((s) => [s.product_id, s]));

    let totalAmount = 0;
    let maxLead = 5;
    const lines = reqItems.map((it) => {
      const sp = spMap.get(it.product_id);
      const price = sp ? Number(sp.unit_price) : Number(it.unit_cost);
      if (sp) maxLead = Math.max(maxLead, sp.promised_lead_time_days);
      totalAmount += price * it.requested_qty;
      return { ...it, unitPrice: price };
    });

    const poNumber = `PO-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
    const expectedDate = new Date(Date.now() + maxLead * 86_400_000).toISOString().slice(0, 10);

    const { rows: poRows } = await client.query(
      `INSERT INTO purchase_orders (
         po_number, supplier_id, warehouse_id, status, auto_generated,
         total_amount, expected_delivery_date, notes, created_by
       ) VALUES ($1, $2, $3, 'DRAFT', FALSE, $4, $5, $6, $7)
       RETURNING *`,
      [
        poNumber,
        supplierId,
        req.warehouse_id,
        Number(totalAmount.toFixed(2)),
        expectedDate,
        `Converted from staff request ${req.request_number} (requested by ${req.requested_by})`,
        actor,
      ],
    );
    const po = poRows[0];

    for (const line of lines) {
      await client.query(
        `INSERT INTO purchase_order_items (
           purchase_order_id, product_id, ordered_qty, unit_price
         ) VALUES ($1, $2, $3, $4)`,
        [po.id, line.product_id, line.requested_qty, line.unitPrice],
      );
    }

    await client.query(
      `UPDATE purchase_requests
       SET status = 'CONVERTED_TO_PO', converted_po_id = $2, updated_at = NOW()
       WHERE id = $1`,
      [requestId, po.id],
    );

    return { purchaseOrder: { ...po, total_amount: Number(po.total_amount) } };
  });
}

export async function rejectPurchaseRequest(requestId: string) {
  const { rows } = await pool.query(
    `UPDATE purchase_requests
     SET status = 'REJECTED', updated_at = NOW()
     WHERE id = $1 AND status = 'PENDING'
     RETURNING *`,
    [requestId],
  );
  if (rows.length === 0) {
    throw new NotFoundError(`Pending purchase request ${requestId} not found`);
  }
  return rows[0];
}

/**
 * Allow Warehouse / Store Staff to manually define Safety Stock, Reorder Point, and Suggested Qty
 * without relying on ML generation (source = 'MANUAL').
 */
export async function upsertManualReorderPolicy(input: UpsertManualPolicyInput) {
  const rec = await withTransaction(async (client) => {
    const { rows: stockRows } = await client.query<{
      available_qty: number;
      on_order_qty: number;
    }>(
      `
      WITH avail AS (
        SELECT COALESCE(SUM(quantity_on_hand - quantity_reserved), 0)::int AS available_qty
        FROM inventory_batches
        WHERE product_id = $1 AND warehouse_id = $2
      ),
      oo AS (
        SELECT COALESCE(SUM(poi.ordered_qty - poi.received_qty), 0)::int AS on_order_qty
        FROM purchase_orders po
        JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
        WHERE po.warehouse_id = $2 AND poi.product_id = $1
          AND po.status IN ('DRAFT', 'APPROVED', 'SENT', 'PARTIALLY_RECEIVED')
      )
      SELECT avail.available_qty, oo.on_order_qty FROM avail, oo
      `,
      [input.productId, input.warehouseId],
    );

    const availableQty = stockRows[0]?.available_qty ?? 0;
    const onOrderQty = stockRows[0]?.on_order_qty ?? 0;
    const invPos = availableQty + onOrderQty;
    const needsReorder = invPos <= input.reorderPoint && input.suggestedOrderQty > 0;

    const { rows } = await client.query(
      `INSERT INTO reorder_recommendations (
         product_id, warehouse_id, preferred_supplier_id,
         safety_stock, reorder_point, eoq, suggested_order_qty,
         available_qty, on_order_qty, inventory_position,
         days_of_cover, needs_reorder, source, rationale, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, NULL, $10, 'MANUAL', $11::jsonb, NOW())
       ON CONFLICT (product_id, warehouse_id)
       DO UPDATE SET
         preferred_supplier_id = COALESCE(EXCLUDED.preferred_supplier_id, reorder_recommendations.preferred_supplier_id),
         safety_stock = EXCLUDED.safety_stock,
         reorder_point = EXCLUDED.reorder_point,
         suggested_order_qty = EXCLUDED.suggested_order_qty,
         available_qty = EXCLUDED.available_qty,
         on_order_qty = EXCLUDED.on_order_qty,
         inventory_position = EXCLUDED.inventory_position,
         needs_reorder = EXCLUDED.needs_reorder,
         source = 'MANUAL',
         rationale = EXCLUDED.rationale,
         updated_at = NOW()
       RETURNING *`,
      [
        input.productId,
        input.warehouseId,
        input.preferredSupplierId ?? null,
        input.safetyStock,
        input.reorderPoint,
        input.suggestedOrderQty,
        availableQty,
        onOrderQty,
        invPos,
        needsReorder,
        JSON.stringify({
          mode: 'manual_staff_override',
          set_by: input.actor ?? 'warehouse-staff',
          notes: input.notes ?? null,
        }),
      ],
    );
    return rows[0];
  });

  await scanAndSyncAlerts();
  return rec;
}
