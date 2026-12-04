import { pool, withTransaction } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { enqueueDomainEvent } from '../events/outbox.js';
import { addBatchStock } from './inventoryService.js';
import { recalculateSupplierMetrics } from './supplierService.js';

export interface CreatePoInput {
  supplierId: string;
  warehouseId: string;
  expectedDeliveryDate?: string;
  notes?: string;
  createdBy?: string;
  items: Array<{
    productId: string;
    orderedQty: number;
    unitPrice?: number;
  }>;
}

export interface ReceivePoInput {
  receivedBy?: string;
  notes?: string;
  items: Array<{
    productId: string;
    acceptedQty: number;
    rejectedQty?: number;
    batchNumber?: string;
    expiryDate?: string | null;
  }>;
}

function makePoNumber(): string {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `PO-${stamp}-${rand}`;
}

export async function listPurchaseOrders(filters?: { status?: string; warehouseId?: string; supplierId?: string }) {
  const params: unknown[] = [];
  const clauses: string[] = [];

  if (filters?.status) {
    params.push(filters.status);
    clauses.push(`po.status = $${params.length}`);
  }
  if (filters?.warehouseId) {
    params.push(filters.warehouseId);
    clauses.push(`po.warehouse_id = $${params.length}`);
  }
  if (filters?.supplierId) {
    params.push(filters.supplierId);
    clauses.push(`po.supplier_id = $${params.length}`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const { rows: orders } = await pool.query(
    `SELECT
       po.*,
       s.name AS supplier_name,
       s.code AS supplier_code,
       w.name AS warehouse_name,
       w.code AS warehouse_code
     FROM purchase_orders po
     JOIN suppliers s ON s.id = po.supplier_id
     JOIN warehouses w ON w.id = po.warehouse_id
     ${whereSql}
     ORDER BY po.created_at DESC`,
    params,
  );

  if (orders.length === 0) return [];

  const poIds = orders.map((o) => o.id);
  const { rows: items } = await pool.query(
    `SELECT
       poi.*,
       p.sku,
       p.name AS product_name,
       p.shelf_life_days
     FROM purchase_order_items poi
     JOIN products p ON p.id = poi.product_id
     WHERE poi.purchase_order_id = ANY($1::uuid[])
     ORDER BY p.sku ASC`,
    [poIds],
  );

  const itemsByPo = new Map<string, unknown[]>();
  for (const it of items) {
    const arr = itemsByPo.get(it.purchase_order_id) ?? [];
    arr.push(it);
    itemsByPo.set(it.purchase_order_id, arr);
  }

  return orders.map((o) => ({
    ...o,
    total_amount: Number(o.total_amount),
    items: itemsByPo.get(o.id) ?? [],
  }));
}

export async function createPurchaseOrder(input: CreatePoInput) {
  if (input.items.length === 0) {
    throw new ValidationError('Purchase order must contain at least one line item');
  }

  return withTransaction(async (client) => {
    const productIds = input.items.map((i) => i.productId);
    const { rows: spRows } = await client.query<{
      product_id: string;
      unit_price: string;
      promised_lead_time_days: number;
    }>(
      `SELECT product_id, unit_price::text, promised_lead_time_days
       FROM supplier_products
       WHERE supplier_id = $1 AND product_id = ANY($2::uuid[])`,
      [input.supplierId, productIds],
    );
    const spMap = new Map(spRows.map((r) => [r.product_id, r]));

    const { rows: prodRows } = await client.query<{ id: string; unit_cost: string }>(
      'SELECT id, unit_cost::text FROM products WHERE id = ANY($1::uuid[])',
      [productIds],
    );
    const prodMap = new Map(prodRows.map((r) => [r.id, r]));

    let totalAmount = 0;
    let maxLeadDays = 5;
    const resolvedItems = input.items.map((item) => {
      const sp = spMap.get(item.productId);
      const prod = prodMap.get(item.productId);
      if (!prod) {
        throw new NotFoundError(`Product ${item.productId} not found`);
      }
      if (sp) {
        maxLeadDays = Math.max(maxLeadDays, sp.promised_lead_time_days);
      }
      const price = item.unitPrice ?? (sp ? Number(sp.unit_price) : Number(prod.unit_cost));
      totalAmount += price * item.orderedQty;
      return { ...item, unitPrice: price };
    });

    const expectedDate =
      input.expectedDeliveryDate ??
      new Date(Date.now() + maxLeadDays * 86_400_000).toISOString().slice(0, 10);

    const { rows: poRows } = await client.query(
      `INSERT INTO purchase_orders (
         po_number, supplier_id, warehouse_id, status, auto_generated,
         total_amount, expected_delivery_date, notes, created_by
       ) VALUES ($1, $2, $3, 'DRAFT', FALSE, $4, $5, $6, $7)
       RETURNING *`,
      [
        makePoNumber(),
        input.supplierId,
        input.warehouseId,
        Number(totalAmount.toFixed(2)),
        expectedDate,
        input.notes ?? null,
        input.createdBy ?? 'procurement',
      ],
    );
    const po = poRows[0];

    const insertedItems = [];
    for (const item of resolvedItems) {
      const { rows: itemRows } = await client.query(
        `INSERT INTO purchase_order_items (
           purchase_order_id, product_id, ordered_qty, unit_price
         ) VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [po.id, item.productId, item.orderedQty, item.unitPrice],
      );
      insertedItems.push(itemRows[0]);
    }

    return { ...po, total_amount: Number(po.total_amount), items: insertedItems };
  });
}

/**
 * Automatically draft Purchase Orders grouped by (supplier_id, warehouse_id) for every
 * SKU-warehouse where inventory_position <= reorder_point and no DRAFT PO already covers it.
 */
export async function autoDraftPurchaseOrders(options?: {
  warehouseId?: string;
  actor?: string;
}) {
  return withTransaction(async (client) => {
    const params: unknown[] = [];
    let whClause = '';
    if (options?.warehouseId) {
      params.push(options.warehouseId);
      whClause = `AND rr.warehouse_id = $1`;
    }

    const { rows: candidates } = await client.query<{
      product_id: string;
      warehouse_id: string;
      supplier_id: string;
      suggested_order_qty: number;
      unit_price: string;
      promised_lead_time_days: number;
    }>(
      `SELECT
         rr.product_id,
         rr.warehouse_id,
         COALESCE(rr.preferred_supplier_id, sp.supplier_id) AS supplier_id,
         rr.suggested_order_qty,
         COALESCE(sp.unit_price, p.unit_cost)::text AS unit_price,
         COALESCE(sp.promised_lead_time_days, 5) AS promised_lead_time_days
       FROM reorder_recommendations rr
       JOIN products p ON p.id = rr.product_id
       LEFT JOIN LATERAL (
         SELECT supplier_id, unit_price, promised_lead_time_days
         FROM supplier_products
         WHERE product_id = rr.product_id
         ORDER BY is_preferred DESC, composite_score DESC
         LIMIT 1
       ) sp ON TRUE
       WHERE rr.needs_reorder = TRUE
         AND rr.suggested_order_qty > 0
         AND COALESCE(rr.preferred_supplier_id, sp.supplier_id) IS NOT NULL
         ${whClause}
         AND NOT EXISTS (
           SELECT 1
           FROM purchase_orders po
           JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
           WHERE po.warehouse_id = rr.warehouse_id
             AND poi.product_id = rr.product_id
             AND po.status IN ('DRAFT', 'APPROVED', 'SENT', 'PARTIALLY_RECEIVED')
         )`,
      params,
    );

    if (candidates.length === 0) {
      return { createdOrders: [], itemsCount: 0 };
    }

    const groups = new Map<string, typeof candidates>();
    for (const c of candidates) {
      const key = `${c.supplier_id}:${c.warehouse_id}`;
      const arr = groups.get(key) ?? [];
      arr.push(c);
      groups.set(key, arr);
    }

    const createdOrders = [];
    for (const [, groupItems] of groups.entries()) {
      const first = groupItems[0];
      const maxLead = Math.max(...groupItems.map((i) => i.promised_lead_time_days));
      const expectedDate = new Date(Date.now() + maxLead * 86_400_000).toISOString().slice(0, 10);
      const totalAmount = groupItems.reduce(
        (acc, i) => acc + Number(i.unit_price) * i.suggested_order_qty,
        0,
      );

      const { rows: poRows } = await client.query(
        `INSERT INTO purchase_orders (
           po_number, supplier_id, warehouse_id, status, auto_generated,
           total_amount, expected_delivery_date, notes, created_by
         ) VALUES ($1, $2, $3, 'DRAFT', TRUE, $4, $5, $6, $7)
         RETURNING *`,
        [
          makePoNumber(),
          first.supplier_id,
          first.warehouse_id,
          Number(totalAmount.toFixed(2)),
          expectedDate,
          'Auto-generated from ML reorder recommendations',
          options?.actor ?? 'auto-replenisher',
        ],
      );
      const po = poRows[0];

      const items = [];
      for (const item of groupItems) {
        const { rows: itemRows } = await client.query(
          `INSERT INTO purchase_order_items (
             purchase_order_id, product_id, ordered_qty, unit_price
           ) VALUES ($1, $2, $3, $4)
           RETURNING *`,
          [po.id, item.product_id, item.suggested_order_qty, Number(item.unit_price)],
        );
        items.push(itemRows[0]);
      }

      createdOrders.push({ ...po, total_amount: Number(po.total_amount), items });
    }

    return { createdOrders, itemsCount: candidates.length };
  });
}

const VALID_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['APPROVED', 'CANCELLED'],
  APPROVED: ['SENT', 'CANCELLED'],
  SENT: ['CANCELLED'],
  PARTIALLY_RECEIVED: [],
  RECEIVED: [],
  CANCELLED: [],
};

export async function transitionPurchaseOrder(
  poId: string,
  targetStatus: 'APPROVED' | 'SENT' | 'CANCELLED',
) {
  return withTransaction(async (client) => {
    const { rows } = await client.query<{ id: string; status: string }>(
      'SELECT id, status FROM purchase_orders WHERE id = $1 FOR UPDATE',
      [poId],
    );
    if (rows.length === 0) {
      throw new NotFoundError(`Purchase order ${poId} not found`);
    }

    const current = rows[0].status;
    if (!VALID_TRANSITIONS[current]?.includes(targetStatus)) {
      throw new ConflictError(`Cannot transition PO from ${current} to ${targetStatus}`);
    }

    const { rows: updated } = await client.query(
      `UPDATE purchase_orders
       SET status = $2::text,
           sent_at = CASE WHEN $2::text = 'SENT' THEN COALESCE(sent_at, NOW()) ELSE sent_at END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [poId, targetStatus],
    );
    return updated[0];
  });
}

/**
 * Record Goods Receipt Note (GRN) against a SENT / APPROVED / PARTIALLY_RECEIVED PO:
 * - Creates/updates FEFO batches in warehouse
 * - Appends RECEIPT stock movements
 * - Calculates actual supplier lead time & OTIF
 * - Recalculates supplier empirical scorecard
 */
export async function receivePurchaseOrder(poId: string, input: ReceivePoInput) {
  if (input.items.length === 0) {
    throw new ValidationError('Receipt must include at least one item');
  }

  return withTransaction(async (client) => {
    const { rows: poRows } = await client.query<{
      id: string;
      po_number: string;
      supplier_id: string;
      warehouse_id: string;
      status: string;
      expected_delivery_date: string | null;
      sent_at: string | null;
      created_at: string;
    }>(
      `SELECT id, po_number, supplier_id, warehouse_id, status,
              expected_delivery_date::text, sent_at::text, created_at::text
       FROM purchase_orders
       WHERE id = $1
       FOR UPDATE`,
      [poId],
    );
    if (poRows.length === 0) {
      throw new NotFoundError(`Purchase order ${poId} not found`);
    }
    const po = poRows[0];

    if (!['APPROVED', 'SENT', 'PARTIALLY_RECEIVED'].includes(po.status)) {
      throw new ConflictError(`PO ${po.po_number} in status ${po.status} cannot be received`);
    }

    const { rows: poItems } = await client.query<{
      id: string;
      product_id: string;
      ordered_qty: number;
      received_qty: number;
      unit_price: string;
      shelf_life_days: number | null;
    }>(
      `SELECT poi.id, poi.product_id, poi.ordered_qty, poi.received_qty, poi.unit_price::text, p.shelf_life_days
       FROM purchase_order_items poi
       JOIN products p ON p.id = poi.product_id
       WHERE poi.purchase_order_id = $1
       FOR UPDATE OF poi`,
      [poId],
    );
    const poItemMap = new Map(poItems.map((i) => [i.product_id, i]));

    const sentBaseline = new Date(po.sent_at ?? po.created_at).getTime();
    const actualLeadTimeDays = Math.max(
      0.5,
      Number(((Date.now() - sentBaseline) / 86_400_000).toFixed(2)),
    );
    const onTime = po.expected_delivery_date
      ? new Date().toISOString().slice(0, 10) <= po.expected_delivery_date
      : true;

    let allInFull = true;
    for (const item of input.items) {
      const poItem = poItemMap.get(item.productId);
      if (!poItem) {
        throw new ValidationError(`Product ${item.productId} is not on PO ${po.po_number}`);
      }
      if (poItem.received_qty + item.acceptedQty < poItem.ordered_qty || (item.rejectedQty ?? 0) > 0) {
        allInFull = false;
      }
    }

    const grnNumber = `GRN-${Date.now()}`;
    const { rows: grnRows } = await client.query<{ id: string }>(
      `INSERT INTO goods_receipts (
         grn_number, purchase_order_id, warehouse_id, supplier_id,
         received_by, actual_lead_time_days, on_time, in_full, notes
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        grnNumber,
        po.id,
        po.warehouse_id,
        po.supplier_id,
        input.receivedBy ?? 'warehouse-operator',
        actualLeadTimeDays,
        onTime,
        allInFull,
        input.notes ?? null,
      ],
    );
    const grnId = grnRows[0].id;
    const receivedProductIds: string[] = [];

    for (const item of input.items) {
      const poItem = poItemMap.get(item.productId)!;
      const batchNumber =
        item.batchNumber ??
        `B-${po.po_number.slice(-4)}-${Math.floor(100 + Math.random() * 900)}`;

      const expiryDate =
        item.expiryDate !== undefined
          ? item.expiryDate
          : poItem.shelf_life_days
            ? new Date(Date.now() + poItem.shelf_life_days * 86_400_000).toISOString().slice(0, 10)
            : null;

      await client.query(
        `INSERT INTO goods_receipt_items (
           goods_receipt_id, purchase_order_item_id, product_id,
           batch_number, expiry_date, accepted_qty, rejected_qty, unit_cost
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          grnId,
          poItem.id,
          item.productId,
          batchNumber,
          expiryDate,
          item.acceptedQty,
          item.rejectedQty ?? 0,
          Number(poItem.unit_price),
        ],
      );

      if (item.acceptedQty > 0) {
        await client.query(
          `UPDATE purchase_order_items
           SET received_qty = received_qty + $1
           WHERE id = $2`,
          [item.acceptedQty, poItem.id],
        );

        await addBatchStock(client, {
          productId: item.productId,
          warehouseId: po.warehouse_id,
          quantity: item.acceptedQty,
          batchNumber,
          expiryDate,
          unitCost: Number(poItem.unit_price),
          movementType: 'RECEIPT',
          referenceType: 'GRN',
          referenceId: grnNumber,
          actor: input.receivedBy ?? 'warehouse-operator',
          notes: `Received against ${po.po_number}`,
        });
      }

      receivedProductIds.push(item.productId);
    }

    const { rows: refreshedItems } = await client.query<{ ordered_qty: number; received_qty: number }>(
      'SELECT ordered_qty, received_qty FROM purchase_order_items WHERE purchase_order_id = $1',
      [po.id],
    );
    const fullyReceived = refreshedItems.every((r) => r.received_qty >= r.ordered_qty);
    const nextStatus = fullyReceived ? 'RECEIVED' : 'PARTIALLY_RECEIVED';

    await client.query(
      `UPDATE purchase_orders
       SET status = $2::text,
           received_at = CASE WHEN $2::text = 'RECEIVED' THEN NOW() ELSE received_at END,
           updated_at = NOW()
       WHERE id = $1`,
      [po.id, nextStatus],
    );

    await recalculateSupplierMetrics(client, po.supplier_id, receivedProductIds);

    await enqueueDomainEvent(client, {
      eventType: 'PO_RECEIVED',
      aggregateType: 'purchase_order',
      aggregateId: po.id,
      payload: {
        poNumber: po.po_number,
        grnNumber,
        status: nextStatus,
        supplierId: po.supplier_id,
        warehouseId: po.warehouse_id,
      },
    });

    return {
      grnNumber,
      purchaseOrderId: po.id,
      poStatus: nextStatus,
      actualLeadTimeDays,
      onTime,
      inFull: allInFull,
    };
  });
}
