import type pg from 'pg';
import { pool, withTransaction } from '../db/pool.js';
import { ConflictError, InsufficientStockError, NotFoundError, ValidationError } from '../errors.js';
import { enqueueDomainEvent } from '../events/outbox.js';

export type MovementType =
  | 'RECEIPT'
  | 'SALE'
  | 'TRANSFER_OUT'
  | 'TRANSFER_IN'
  | 'ADJUSTMENT'
  | 'EXPIRED_WRITE_OFF';

export interface RecordMovementInput {
  productId: string;
  warehouseId: string;
  movementType: MovementType;
  quantity: number; // Positive magnitude; direction inferred from movementType (or signed for ADJUSTMENT)
  batchNumber?: string;
  expiryDate?: string | null;
  unitCost?: number;
  referenceType?: string;
  referenceId?: string;
  idempotencyKey?: string;
  actor?: string;
  notes?: string;
}

export interface TransferStockInput {
  productId: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  quantity: number;
  idempotencyKey?: string;
  actor?: string;
  notes?: string;
}

interface BatchRow {
  id: string;
  batch_number: string;
  expiry_date: string | null;
  quantity_on_hand: number;
  quantity_reserved: number;
  unit_cost: string;
}

/**
 * Lock all batches for a (productId, warehouseId) pair in FEFO order.
 * Acquiring a transaction-scoped advisory lock on (productId, warehouseId) prevents phantom
 * inserts/races even when no batch rows exist yet.
 */
async function lockProductWarehouse(
  client: pg.PoolClient,
  productId: string,
  warehouseId: string,
): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [
    productId,
    warehouseId,
  ]);
}

async function getTotalOnHand(
  client: pg.PoolClient,
  productId: string,
  warehouseId: string,
): Promise<number> {
  const { rows } = await client.query<{ total: string }>(
    `SELECT COALESCE(SUM(quantity_on_hand), 0)::text AS total
     FROM inventory_batches
     WHERE product_id = $1 AND warehouse_id = $2`,
    [productId, warehouseId],
  );
  return Number(rows[0]?.total ?? 0);
}

/**
 * Deduct stock across batches using FEFO (First-Expired, First-Out) within an active transaction.
 */
export async function deductBatchesFefo(
  client: pg.PoolClient,
  params: {
    productId: string;
    warehouseId: string;
    quantity: number;
    movementType: 'SALE' | 'TRANSFER_OUT' | 'EXPIRED_WRITE_OFF' | 'ADJUSTMENT';
    referenceType: string;
    referenceId: string;
    idempotencyKey?: string;
    actor: string;
    notes?: string;
  },
): Promise<{
  totalDeducted: number;
  balanceAfter: number;
  allocations: Array<{ batchId: string; batchNumber: string; expiryDate: string | null; qty: number; unitCost: number }>;
  movements: unknown[];
}> {
  if (params.quantity <= 0) {
    throw new ValidationError('Deduction quantity must be positive');
  }

  await lockProductWarehouse(client, params.productId, params.warehouseId);

  const { rows: batches } = await client.query<BatchRow>(
    `SELECT id, batch_number, expiry_date::text, quantity_on_hand, quantity_reserved, unit_cost::text
     FROM inventory_batches
     WHERE product_id = $1
       AND warehouse_id = $2
       AND (quantity_on_hand - quantity_reserved) > 0
     ORDER BY expiry_date ASC NULLS LAST, received_at ASC, id ASC
     FOR UPDATE`,
    [params.productId, params.warehouseId],
  );

  const totalAvailable = batches.reduce(
    (acc, b) => acc + (b.quantity_on_hand - b.quantity_reserved),
    0,
  );
  if (totalAvailable < params.quantity) {
    throw new InsufficientStockError(
      `Insufficient available stock: requested ${params.quantity}, available ${totalAvailable}`,
      { productId: params.productId, warehouseId: params.warehouseId, available: totalAvailable },
    );
  }

  let runningBalance = await getTotalOnHand(client, params.productId, params.warehouseId);
  let remaining = params.quantity;
  const allocations: Array<{
    batchId: string;
    batchNumber: string;
    expiryDate: string | null;
    qty: number;
    unitCost: number;
  }> = [];
  const movements: unknown[] = [];

  for (let i = 0; i < batches.length && remaining > 0; i++) {
    const batch = batches[i];
    const availableInBatch = batch.quantity_on_hand - batch.quantity_reserved;
    const take = Math.min(availableInBatch, remaining);
    if (take <= 0) continue;

    await client.query(
      `UPDATE inventory_batches
       SET quantity_on_hand = quantity_on_hand - $1
       WHERE id = $2`,
      [take, batch.id],
    );

    runningBalance -= take;
    remaining -= take;

    const batchIdemKey = params.idempotencyKey
      ? i === 0
        ? params.idempotencyKey
        : `${params.idempotencyKey}:part:${i}`
      : null;

    const { rows: movRows } = await client.query(
      `INSERT INTO stock_movements (
         product_id, warehouse_id, batch_id, movement_type, quantity_delta,
         balance_after, unit_cost, reference_type, reference_id, idempotency_key, actor, notes
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        params.productId,
        params.warehouseId,
        batch.id,
        params.movementType,
        -take,
        runningBalance,
        Number(batch.unit_cost),
        params.referenceType,
        params.referenceId,
        batchIdemKey,
        params.actor,
        params.notes ?? null,
      ],
    );

    movements.push(movRows[0]);
    allocations.push({
      batchId: batch.id,
      batchNumber: batch.batch_number,
      expiryDate: batch.expiry_date,
      qty: take,
      unitCost: Number(batch.unit_cost),
    });
  }

  return {
    totalDeducted: params.quantity,
    balanceAfter: runningBalance,
    allocations,
    movements,
  };
}

/**
 * Add stock into a specific batch (or create batch if new) inside an active transaction.
 */
export async function addBatchStock(
  client: pg.PoolClient,
  params: {
    productId: string;
    warehouseId: string;
    quantity: number;
    batchNumber: string;
    expiryDate?: string | null;
    unitCost: number;
    movementType: 'RECEIPT' | 'TRANSFER_IN' | 'ADJUSTMENT';
    referenceType: string;
    referenceId: string;
    idempotencyKey?: string;
    actor: string;
    notes?: string;
  },
): Promise<{ batchId: string; balanceAfter: number; movement: unknown }> {
  if (params.quantity <= 0) {
    throw new ValidationError('Addition quantity must be positive');
  }

  await lockProductWarehouse(client, params.productId, params.warehouseId);

  const { rows: batchRows } = await client.query<{ id: string }>(
    `INSERT INTO inventory_batches (
       product_id, warehouse_id, batch_number, expiry_date, quantity_on_hand, unit_cost
     ) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (product_id, warehouse_id, batch_number)
     DO UPDATE SET
       quantity_on_hand = inventory_batches.quantity_on_hand + EXCLUDED.quantity_on_hand,
       unit_cost = EXCLUDED.unit_cost,
       expiry_date = COALESCE(EXCLUDED.expiry_date, inventory_batches.expiry_date)
     RETURNING id`,
    [
      params.productId,
      params.warehouseId,
      params.batchNumber,
      params.expiryDate ?? null,
      params.quantity,
      params.unitCost,
    ],
  );

  const balanceAfter = await getTotalOnHand(client, params.productId, params.warehouseId);

  const { rows: movRows } = await client.query(
    `INSERT INTO stock_movements (
       product_id, warehouse_id, batch_id, movement_type, quantity_delta,
       balance_after, unit_cost, reference_type, reference_id, idempotency_key, actor, notes
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING *`,
    [
      params.productId,
      params.warehouseId,
      batchRows[0].id,
      params.movementType,
      params.quantity,
      balanceAfter,
      params.unitCost,
      params.referenceType,
      params.referenceId,
      params.idempotencyKey ?? null,
      params.actor,
      params.notes ?? null,
    ],
  );

  return { batchId: batchRows[0].id, balanceAfter, movement: movRows[0] };
}

/**
 * Record an ACID inventory movement (sale, receipt, adjustment, expiry write-off) with idempotency.
 */
export async function recordStockMovement(input: RecordMovementInput) {
  return withTransaction(async (client) => {
    if (input.idempotencyKey) {
      const existing = await client.query(
        'SELECT * FROM stock_movements WHERE idempotency_key = $1',
        [input.idempotencyKey],
      );
      if (existing.rows.length > 0) {
        return { deduplicated: true, movement: existing.rows[0] };
      }
    }

    const { rows: prodRows } = await client.query<{
      id: string;
      unit_cost: string;
      selling_price: string;
    }>('SELECT id, unit_cost::text, selling_price::text FROM products WHERE id = $1', [
      input.productId,
    ]);
    if (prodRows.length === 0) {
      throw new NotFoundError(`Product ${input.productId} not found`);
    }

    const { rows: whRows } = await client.query('SELECT id FROM warehouses WHERE id = $1', [
      input.warehouseId,
    ]);
    if (whRows.length === 0) {
      throw new NotFoundError(`Warehouse ${input.warehouseId} not found`);
    }

    const product = prodRows[0];
    const actor = input.actor ?? 'api';
    const refType = input.referenceType ?? input.movementType;
    const refId = input.referenceId ?? `${input.movementType}-${Date.now()}`;
    const unitCost = input.unitCost ?? Number(product.unit_cost);

    const isPositiveAdjustment = input.movementType === 'ADJUSTMENT' && input.quantity > 0;
    const isAddition = input.movementType === 'RECEIPT' || input.movementType === 'TRANSFER_IN' || isPositiveAdjustment;

    let resultPayload: Record<string, unknown>;

    if (isAddition) {
      const batchNumber =
        input.batchNumber ??
        `ADJ-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(Math.random() * 1000)}`;
      const added = await addBatchStock(client, {
        productId: input.productId,
        warehouseId: input.warehouseId,
        quantity: Math.abs(input.quantity),
        batchNumber,
        expiryDate: input.expiryDate,
        unitCost,
        movementType: input.movementType === 'ADJUSTMENT' ? 'ADJUSTMENT' : 'RECEIPT',
        referenceType: refType,
        referenceId: refId,
        idempotencyKey: input.idempotencyKey,
        actor,
        notes: input.notes,
      });
      resultPayload = { deduplicated: false, ...added };
    } else {
      const absQty = Math.abs(input.quantity);
      if (absQty === 0) {
        throw new ValidationError('Quantity cannot be zero');
      }
      const ded = await deductBatchesFefo(client, {
        productId: input.productId,
        warehouseId: input.warehouseId,
        quantity: absQty,
        movementType:
          input.movementType === 'EXPIRED_WRITE_OFF'
            ? 'EXPIRED_WRITE_OFF'
            : input.movementType === 'ADJUSTMENT'
              ? 'ADJUSTMENT'
              : 'SALE',
        referenceType: refType,
        referenceId: refId,
        idempotencyKey: input.idempotencyKey,
        actor,
        notes: input.notes,
      });

      if (input.movementType === 'SALE') {
        const saleRevenue = absQty * Number(product.selling_price);
        await client.query(
          `INSERT INTO sales_history_daily (product_id, warehouse_id, sale_date, quantity_sold, revenue, was_stockout)
           VALUES ($1, $2, CURRENT_DATE, $3, $4, $5)
           ON CONFLICT (product_id, warehouse_id, sale_date)
           DO UPDATE SET
             quantity_sold = sales_history_daily.quantity_sold + EXCLUDED.quantity_sold,
             revenue = sales_history_daily.revenue + EXCLUDED.revenue,
             was_stockout = sales_history_daily.was_stockout OR EXCLUDED.was_stockout`,
          [input.productId, input.warehouseId, absQty, saleRevenue, ded.balanceAfter === 0],
        );
      }

      resultPayload = { deduplicated: false, ...ded };
    }

    await enqueueDomainEvent(client, {
      eventType: 'STOCK_CHANGED',
      aggregateType: 'inventory',
      aggregateId: `${input.productId}:${input.warehouseId}`,
      payload: {
        productId: input.productId,
        warehouseId: input.warehouseId,
        movementType: input.movementType,
      },
    });

    return resultPayload;
  });
}

/**
 * Atomically transfer stock between warehouses using deterministic lock ordering to prevent deadlocks.
 */
export async function transferStock(input: TransferStockInput) {
  if (input.fromWarehouseId === input.toWarehouseId) {
    throw new ValidationError('Source and destination warehouses must be different');
  }
  if (input.quantity <= 0) {
    throw new ValidationError('Transfer quantity must be positive');
  }

  return withTransaction(async (client) => {
    if (input.idempotencyKey) {
      const existing = await client.query(
        'SELECT * FROM stock_movements WHERE idempotency_key = $1',
        [`${input.idempotencyKey}:out`],
      );
      if (existing.rows.length > 0) {
        return { deduplicated: true, referenceId: existing.rows[0].reference_id };
      }
    }

    // Deterministic lock order on warehouse IDs prevents A->B vs B->A deadlocks.
    const [firstWh, secondWh] =
      input.fromWarehouseId < input.toWarehouseId
        ? [input.fromWarehouseId, input.toWarehouseId]
        : [input.toWarehouseId, input.fromWarehouseId];
    await lockProductWarehouse(client, input.productId, firstWh);
    await lockProductWarehouse(client, input.productId, secondWh);

    const transferRef = `TRF-${Date.now()}`;
    const actor = input.actor ?? 'api';

    const deducted = await deductBatchesFefo(client, {
      productId: input.productId,
      warehouseId: input.fromWarehouseId,
      quantity: input.quantity,
      movementType: 'TRANSFER_OUT',
      referenceType: 'TRANSFER',
      referenceId: transferRef,
      idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:out` : undefined,
      actor,
      notes: input.notes ?? `Transfer to ${input.toWarehouseId}`,
    });

    const destinationBatches: unknown[] = [];
    for (let i = 0; i < deducted.allocations.length; i++) {
      const alloc = deducted.allocations[i];
      const added = await addBatchStock(client, {
        productId: input.productId,
        warehouseId: input.toWarehouseId,
        quantity: alloc.qty,
        batchNumber: `${alloc.batchNumber}-T`,
        expiryDate: alloc.expiryDate,
        unitCost: alloc.unitCost,
        movementType: 'TRANSFER_IN',
        referenceType: 'TRANSFER',
        referenceId: transferRef,
        idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:in:${i}` : undefined,
        actor,
        notes: input.notes ?? `Transfer from ${input.fromWarehouseId}`,
      });
      destinationBatches.push(added);
    }

    await enqueueDomainEvent(client, {
      eventType: 'STOCK_CHANGED',
      aggregateType: 'transfer',
      aggregateId: transferRef,
      payload: {
        productId: input.productId,
        fromWarehouseId: input.fromWarehouseId,
        toWarehouseId: input.toWarehouseId,
        quantity: input.quantity,
      },
    });

    return {
      deduplicated: false,
      referenceId: transferRef,
      fromBalanceAfter: deducted.balanceAfter,
      allocations: deducted.allocations,
      destinationBatches,
    };
  });
}

export async function getCentralizedInventory(filters?: {
  warehouseId?: string;
  category?: string;
  search?: string;
  lowStockOnly?: boolean;
}) {
  const params: unknown[] = [];
  const clauses: string[] = ['p.is_active = TRUE', 'w.is_active = TRUE'];

  if (filters?.warehouseId) {
    params.push(filters.warehouseId);
    clauses.push(`w.id = $${params.length}`);
  }
  if (filters?.category) {
    params.push(filters.category);
    clauses.push(`p.category = $${params.length}`);
  }
  if (filters?.search) {
    params.push(`%${filters.search}%`);
    clauses.push(`(p.sku ILIKE $${params.length} OR p.name ILIKE $${params.length})`);
  }
  if (filters?.lowStockOnly) {
    clauses.push(`COALESCE(rr.needs_reorder, FALSE) = TRUE`);
  }

  const sql = `
    WITH batch_agg AS (
      SELECT
        product_id,
        warehouse_id,
        COALESCE(SUM(quantity_on_hand), 0)::int AS on_hand_qty,
        COALESCE(SUM(quantity_reserved), 0)::int AS reserved_qty,
        COALESCE(SUM(quantity_on_hand - quantity_reserved), 0)::int AS available_qty,
        MIN(expiry_date) FILTER (WHERE quantity_on_hand > 0 AND expiry_date IS NOT NULL) AS nearest_expiry_date,
        COALESCE(SUM(quantity_on_hand * unit_cost), 0)::numeric(14,2) AS stock_value
      FROM inventory_batches
      GROUP BY product_id, warehouse_id
    ),
    on_order_agg AS (
      SELECT
        po.warehouse_id,
        poi.product_id,
        COALESCE(SUM(poi.ordered_qty - poi.received_qty), 0)::int AS on_order_qty
      FROM purchase_orders po
      JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
      WHERE po.status IN ('DRAFT', 'APPROVED', 'SENT', 'PARTIALLY_RECEIVED')
      GROUP BY po.warehouse_id, poi.product_id
    )
    SELECT
      p.id AS product_id,
      p.sku,
      p.name AS product_name,
      p.category,
      p.unit_of_measure,
      p.unit_cost::float8,
      p.selling_price::float8,
      p.shelf_life_days,
      p.abc_class,
      p.xyz_class,
      w.id AS warehouse_id,
      w.code AS warehouse_code,
      w.name AS warehouse_name,
      COALESCE(ba.on_hand_qty, 0) AS on_hand_qty,
      COALESCE(ba.reserved_qty, 0) AS reserved_qty,
      COALESCE(ba.available_qty, 0) AS available_qty,
      COALESCE(oo.on_order_qty, 0) AS on_order_qty,
      (COALESCE(ba.available_qty, 0) + COALESCE(oo.on_order_qty, 0))::int AS inventory_position,
      COALESCE(ba.stock_value, 0)::float8 AS stock_value,
      ba.nearest_expiry_date::text,
      rr.safety_stock,
      rr.reorder_point,
      rr.eoq,
      rr.suggested_order_qty,
      rr.days_of_cover::float8,
      COALESCE(rr.needs_reorder, FALSE) AS needs_reorder,
      COALESCE(rr.source, 'NONE') AS policy_source,
      df.predicted_daily_demand::float8,
      df.model_name
    FROM products p
    CROSS JOIN warehouses w
    LEFT JOIN batch_agg ba ON ba.product_id = p.id AND ba.warehouse_id = w.id
    LEFT JOIN on_order_agg oo ON oo.product_id = p.id AND oo.warehouse_id = w.id
    LEFT JOIN reorder_recommendations rr ON rr.product_id = p.id AND rr.warehouse_id = w.id
    LEFT JOIN demand_forecasts df ON df.product_id = p.id AND df.warehouse_id = w.id AND df.horizon_days = 30
    WHERE ${clauses.join(' AND ')}
    ORDER BY COALESCE(rr.needs_reorder, FALSE) DESC, p.sku ASC, w.code ASC
  `;

  const { rows } = await pool.query(sql, params);
  return rows;
}
