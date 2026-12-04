import { pool, withTransaction } from '../db/pool.js';
import { NotFoundError, ValidationError } from '../errors.js';
import { enqueueDomainEvent } from '../events/outbox.js';
import { deductBatchesFefo } from './inventoryService.js';

export interface CreateCustomerOrderInput {
  warehouseId: string;
  customerName: string;
  customerContact?: string;
  channel?: 'POS' | 'B2B' | 'ONLINE';
  createdBy?: string;
  idempotencyKey?: string;
  items: Array<{
    productId: string;
    quantity: number;
    unitPrice?: number;
  }>;
}

/**
 * Create a multi-item Customer / POS Order:
 * - Atomically deducts stock via FEFO across batches
 * - Updates sales_history_daily with real human-generated demand
 * - Emits STOCK_CHANGED outbox event
 */
export async function createCustomerOrder(input: CreateCustomerOrderInput) {
  if (input.items.length === 0) {
    throw new ValidationError('Order must contain at least one item');
  }

  return withTransaction(async (client) => {
    const { rows: whRows } = await client.query('SELECT id, code FROM warehouses WHERE id = $1', [
      input.warehouseId,
    ]);
    if (whRows.length === 0) {
      throw new NotFoundError(`Warehouse ${input.warehouseId} not found`);
    }

    const productIds = input.items.map((i) => i.productId);
    const { rows: prodRows } = await client.query<{
      id: string;
      sku: string;
      selling_price: string;
    }>('SELECT id, sku, selling_price::text FROM products WHERE id = ANY($1::uuid[])', [productIds]);
    const prodMap = new Map(prodRows.map((p) => [p.id, p]));

    const orderNumber = `ORD-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
    const actor = input.createdBy ?? 'sales-counter';

    let totalAmount = 0;
    const resolvedLines = input.items.map((it) => {
      const prod = prodMap.get(it.productId);
      if (!prod) {
        throw new NotFoundError(`Product ${it.productId} not found`);
      }
      const price = it.unitPrice ?? Number(prod.selling_price);
      const lineTotal = Number((price * it.quantity).toFixed(2));
      totalAmount += lineTotal;
      return { ...it, sku: prod.sku, unitPrice: price, lineTotal };
    });

    const { rows: orderRows } = await client.query(
      `INSERT INTO customer_orders (
         order_number, warehouse_id, customer_name, customer_contact,
         channel, status, total_amount, created_by
       ) VALUES ($1, $2, $3, $4, $5, 'COMPLETED', $6, $7)
       RETURNING *`,
      [
        orderNumber,
        input.warehouseId,
        input.customerName.trim(),
        input.customerContact?.trim() || null,
        input.channel ?? 'POS',
        Number(totalAmount.toFixed(2)),
        actor,
      ],
    );
    const order = orderRows[0];

    const insertedItems = [];
    for (let idx = 0; idx < resolvedLines.length; idx++) {
      const line = resolvedLines[idx];
      const ded = await deductBatchesFefo(client, {
        productId: line.productId,
        warehouseId: input.warehouseId,
        quantity: line.quantity,
        movementType: 'SALE',
        referenceType: 'CUSTOMER_ORDER',
        referenceId: orderNumber,
        idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:line:${idx}` : undefined,
        actor,
        notes: `${input.channel ?? 'POS'} order for ${input.customerName}`,
      });

      await client.query(
        `INSERT INTO sales_history_daily (product_id, warehouse_id, sale_date, quantity_sold, revenue, was_stockout)
         VALUES ($1, $2, CURRENT_DATE, $3, $4, $5)
         ON CONFLICT (product_id, warehouse_id, sale_date)
         DO UPDATE SET
           quantity_sold = sales_history_daily.quantity_sold + EXCLUDED.quantity_sold,
           revenue = sales_history_daily.revenue + EXCLUDED.revenue,
           was_stockout = sales_history_daily.was_stockout OR EXCLUDED.was_stockout`,
        [line.productId, input.warehouseId, line.quantity, line.lineTotal, ded.balanceAfter === 0],
      );

      const { rows: itemRows } = await client.query(
        `INSERT INTO customer_order_items (
           order_id, product_id, quantity, unit_price, line_total
         ) VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [order.id, line.productId, line.quantity, line.unitPrice, line.lineTotal],
      );
      insertedItems.push({ ...itemRows[0], sku: line.sku });
    }

    await enqueueDomainEvent(client, {
      eventType: 'STOCK_CHANGED',
      aggregateType: 'customer_order',
      aggregateId: order.id,
      payload: {
        orderNumber,
        warehouseId: input.warehouseId,
        totalAmount: Number(totalAmount.toFixed(2)),
        createdBy: actor,
      },
    });

    return {
      ...order,
      total_amount: Number(order.total_amount),
      items: insertedItems,
    };
  });
}

export async function listCustomerOrders(limit = 40) {
  const { rows: orders } = await pool.query(
    `SELECT
       co.*,
       co.total_amount::float8,
       w.code AS warehouse_code,
       w.name AS warehouse_name
     FROM customer_orders co
     JOIN warehouses w ON w.id = co.warehouse_id
     ORDER BY co.created_at DESC
     LIMIT $1`,
    [limit],
  );

  if (orders.length === 0) return [];

  const orderIds = orders.map((o) => o.id);
  const { rows: items } = await pool.query(
    `SELECT
       coi.*,
       coi.unit_price::float8,
       coi.line_total::float8,
       p.sku,
       p.name AS product_name
     FROM customer_order_items coi
     JOIN products p ON p.id = coi.product_id
     WHERE coi.order_id = ANY($1::uuid[])
     ORDER BY p.sku ASC`,
    [orderIds],
  );

  const byOrder = new Map<string, unknown[]>();
  for (const it of items) {
    const arr = byOrder.get(it.order_id) ?? [];
    arr.push(it);
    byOrder.set(it.order_id, arr);
  }

  return orders.map((o) => ({
    ...o,
    items: byOrder.get(o.id) ?? [],
  }));
}
