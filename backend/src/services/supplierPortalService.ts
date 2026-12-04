import { pool, withTransaction } from '../db/pool.js';
import { ConflictError, NotFoundError } from '../errors.js';

export interface SubmitDispatchInput {
  purchaseOrderId: string;
  supplierId: string;
  carrierName: string;
  trackingNumber: string;
  estimatedArrivalDate?: string;
  dispatchedBy?: string;
  notes?: string;
}

export async function listSupplierPortalOrders(supplierId: string) {
  const { rows: supRows } = await pool.query('SELECT * FROM suppliers WHERE id = $1', [supplierId]);
  if (supRows.length === 0) {
    throw new NotFoundError(`Supplier ${supplierId} not found`);
  }

  const { rows: orders } = await pool.query(
    `SELECT
       po.*,
       po.total_amount::float8,
       w.code AS warehouse_code,
       w.name AS warehouse_name,
       w.city AS warehouse_city
     FROM purchase_orders po
     JOIN warehouses w ON w.id = po.warehouse_id
     WHERE po.supplier_id = $1
       AND po.status IN ('APPROVED', 'SENT', 'PARTIALLY_RECEIVED', 'RECEIVED')
     ORDER BY po.created_at DESC`,
    [supplierId],
  );

  if (orders.length === 0) {
    return { supplier: supRows[0], orders: [] };
  }

  const poIds = orders.map((o) => o.id);
  const [{ rows: items }, { rows: dispatches }] = await Promise.all([
    pool.query(
      `SELECT poi.*, poi.unit_price::float8, p.sku, p.name AS product_name
       FROM purchase_order_items poi
       JOIN products p ON p.id = poi.product_id
       WHERE poi.purchase_order_id = ANY($1::uuid[])
       ORDER BY p.sku ASC`,
      [poIds],
    ),
    pool.query(
      `SELECT *
       FROM supplier_dispatches
       WHERE purchase_order_id = ANY($1::uuid[])
       ORDER BY dispatched_at DESC`,
      [poIds],
    ),
  ]);

  const itemsByPo = new Map<string, unknown[]>();
  for (const it of items) {
    const arr = itemsByPo.get(it.purchase_order_id) ?? [];
    arr.push(it);
    itemsByPo.set(it.purchase_order_id, arr);
  }

  const dispatchByPo = new Map<string, unknown[]>();
  for (const d of dispatches) {
    const arr = dispatchByPo.get(d.purchase_order_id) ?? [];
    arr.push(d);
    dispatchByPo.set(d.purchase_order_id, arr);
  }

  return {
    supplier: supRows[0],
    orders: orders.map((o) => ({
      ...o,
      items: itemsByPo.get(o.id) ?? [],
      dispatches: dispatchByPo.get(o.id) ?? [],
    })),
  };
}

/**
 * Supplier submits a shipment dispatch confirmation (ASN) for an APPROVED or SENT PO.
 */
export async function submitSupplierDispatch(input: SubmitDispatchInput) {
  return withTransaction(async (client) => {
    const { rows: poRows } = await client.query<{
      id: string;
      po_number: string;
      supplier_id: string;
      status: string;
    }>('SELECT id, po_number, supplier_id, status FROM purchase_orders WHERE id = $1 FOR UPDATE', [
      input.purchaseOrderId,
    ]);

    if (poRows.length === 0) {
      throw new NotFoundError(`Purchase order ${input.purchaseOrderId} not found`);
    }
    const po = poRows[0];
    if (po.supplier_id !== input.supplierId) {
      throw new ConflictError('Purchase order does not belong to the selected supplier');
    }
    if (!['APPROVED', 'SENT', 'PARTIALLY_RECEIVED'].includes(po.status)) {
      throw new ConflictError(`PO ${po.po_number} in status ${po.status} cannot be dispatched`);
    }

    const dispatchNumber = `ASN-${Date.now().toString().slice(-6)}`;
    const { rows: dispatchRows } = await client.query(
      `INSERT INTO supplier_dispatches (
         dispatch_number, purchase_order_id, supplier_id,
         carrier_name, tracking_number, estimated_arrival_date, dispatched_by, notes
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        dispatchNumber,
        po.id,
        input.supplierId,
        input.carrierName.trim(),
        input.trackingNumber.trim(),
        input.estimatedArrivalDate || null,
        input.dispatchedBy?.trim() || 'supplier-portal',
        input.notes?.trim() || null,
      ],
    );

    if (po.status === 'APPROVED' || input.estimatedArrivalDate) {
      await client.query(
        `UPDATE purchase_orders
         SET status = CASE WHEN status = 'APPROVED' THEN 'SENT' ELSE status END,
             sent_at = COALESCE(sent_at, NOW()),
             expected_delivery_date = COALESCE($2::date, expected_delivery_date),
             updated_at = NOW()
         WHERE id = $1`,
        [po.id, input.estimatedArrivalDate || null],
      );
    }

    return dispatchRows[0];
  });
}
