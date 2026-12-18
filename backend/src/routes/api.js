import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { NotFoundError, ValidationError } from '../errors.js';
import { processPendingOutboxEvents } from '../events/outbox.js';
import { listAlerts, scanAndSyncAlerts, updateAlertStatus } from '../services/alertService.js';
import { analyzeDeadStockWithMl, refreshForecastsFromMl } from '../services/forecastService.js';
import { getCentralizedInventory, recordStockMovement, transferStock, } from '../services/inventoryService.js';
import { autoDraftPurchaseOrders, createPurchaseOrder, listPurchaseOrders, receivePurchaseOrder, transitionPurchaseOrder, } from '../services/purchaseOrderService.js';
import { getSupplierPerformanceDetail, listSuppliersWithScorecards, } from '../services/supplierService.js';
import { CSV_TEMPLATES, importInitialBundle, parseCsvPayloadToBundle, resetAllOperationalData, } from '../services/importService.js';
import { createCustomerOrder, listCustomerOrders } from '../services/salesOrderService.js';
import { convertRequestToPo, createPurchaseRequest, listPurchaseRequests, rejectPurchaseRequest, upsertManualReorderPolicy, } from '../services/requisitionService.js';
import { listSupplierPortalOrders, submitSupplierDispatch, } from '../services/supplierPortalService.js';
export const apiRouter = Router();
function parseBody(schema, body) {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
        throw new ValidationError('Invalid request payload', parsed.error.flatten());
    }
    return parsed.data;
}
// ---------------------------------------------------------------------------
// Dashboard Summary
// ---------------------------------------------------------------------------
apiRouter.get('/dashboard/summary', async (_req, res, next) => {
    try {
        const [invRes, alertRes, poRes, supRes, salesRes] = await Promise.all([
            pool.query(`
        SELECT
          COUNT(DISTINCT product_id)::int AS active_skus,
          COALESCE(SUM(quantity_on_hand), 0)::int AS total_units_on_hand,
          COALESCE(SUM(quantity_on_hand * unit_cost), 0)::numeric(14,2)::float8 AS total_inventory_value,
          COALESCE(SUM(quantity_on_hand * unit_cost) FILTER (
            WHERE expiry_date IS NOT NULL AND expiry_date <= CURRENT_DATE + INTERVAL '30 days'
          ), 0)::numeric(14,2)::float8 AS expiring_30d_value
        FROM inventory_batches
        WHERE quantity_on_hand > 0
      `),
            pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE status IN ('OPEN', 'ACKNOWLEDGED'))::int AS open_alerts,
          COUNT(*) FILTER (WHERE status IN ('OPEN', 'ACKNOWLEDGED') AND alert_type = 'STOCKOUT')::int AS stockout_alerts,
          COUNT(*) FILTER (WHERE status IN ('OPEN', 'ACKNOWLEDGED') AND alert_type = 'LOW_STOCK')::int AS low_stock_alerts,
          COUNT(*) FILTER (WHERE status IN ('OPEN', 'ACKNOWLEDGED') AND alert_type IN ('EXPIRY_CRITICAL', 'EXPIRY_WARNING'))::int AS expiry_alerts,
          COUNT(*) FILTER (WHERE status IN ('OPEN', 'ACKNOWLEDGED') AND alert_type = 'DEAD_STOCK')::int AS dead_stock_alerts
        FROM alerts
      `),
            pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE status IN ('DRAFT', 'APPROVED', 'SENT', 'PARTIALLY_RECEIVED'))::int AS open_pos,
          COALESCE(SUM(total_amount) FILTER (WHERE status IN ('APPROVED', 'SENT', 'PARTIALLY_RECEIVED')), 0)::numeric(14,2)::float8 AS committed_po_value
        FROM purchase_orders
      `),
            pool.query(`
        SELECT
          COALESCE(AVG(otif_rate), 0)::numeric(5,4)::float8 AS avg_otif_rate,
          COALESCE(AVG(composite_score), 0)::numeric(5,2)::float8 AS avg_supplier_score
        FROM supplier_products
      `),
            pool.query(`
        SELECT
          COALESCE(SUM(quantity_sold) FILTER (WHERE sale_date >= CURRENT_DATE - INTERVAL '30 days'), 0)::int AS units_sold_30d,
          COALESCE(SUM(revenue) FILTER (WHERE sale_date >= CURRENT_DATE - INTERVAL '30 days'), 0)::numeric(14,2)::float8 AS revenue_30d
        FROM sales_history_daily
      `),
        ]);
        res.json({
            inventory: invRes.rows[0],
            alerts: alertRes.rows[0],
            procurement: poRes.rows[0],
            suppliers: supRes.rows[0],
            sales: salesRes.rows[0],
        });
    }
    catch (err) {
        next(err);
    }
});
// ---------------------------------------------------------------------------
// Warehouses
// ---------------------------------------------------------------------------
apiRouter.get('/warehouses', async (_req, res, next) => {
    try {
        const { rows } = await pool.query(`
      SELECT
        w.*,
        COALESCE(SUM(ib.quantity_on_hand), 0)::int AS total_units,
        COALESCE(SUM(ib.quantity_on_hand * ib.unit_cost), 0)::numeric(14,2)::float8 AS total_value
      FROM warehouses w
      LEFT JOIN inventory_batches ib ON ib.warehouse_id = w.id
      GROUP BY w.id
      ORDER BY w.code ASC
    `);
        res.json({ warehouses: rows });
    }
    catch (err) {
        next(err);
    }
});
const createWarehouseSchema = z.object({
    code: z.string().min(2).max(20),
    name: z.string().min(2).max(120),
    city: z.string().min(2).max(80),
    state: z.string().min(2).max(80),
    capacityUnits: z.number().int().positive().default(50000),
});
apiRouter.post('/warehouses', async (req, res, next) => {
    try {
        const body = parseBody(createWarehouseSchema, req.body);
        const { rows } = await pool.query(`INSERT INTO warehouses (code, name, city, state, capacity_units)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`, [body.code.toUpperCase(), body.name, body.city, body.state, body.capacityUnits]);
        res.status(201).json({ warehouse: rows[0] });
    }
    catch (err) {
        next(err);
    }
});
// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------
apiRouter.get('/products', async (_req, res, next) => {
    try {
        const { rows } = await pool.query(`
      SELECT
        p.*,
        p.unit_cost::float8,
        p.selling_price::float8,
        p.order_cost::float8,
        p.holding_cost_rate::float8,
        p.service_level_z::float8,
        COALESCE(SUM(ib.quantity_on_hand), 0)::int AS total_on_hand
      FROM products p
      LEFT JOIN inventory_batches ib ON ib.product_id = p.id
      GROUP BY p.id
      ORDER BY p.sku ASC
    `);
        res.json({ products: rows });
    }
    catch (err) {
        next(err);
    }
});
const createProductSchema = z.object({
    sku: z.string().min(2).max(40),
    name: z.string().min(2).max(150),
    category: z.string().min(2).max(80),
    unitOfMeasure: z.string().default('unit'),
    unitCost: z.number().nonnegative(),
    sellingPrice: z.number().nonnegative(),
    orderCost: z.number().nonnegative().default(250),
    holdingCostRate: z.number().positive().default(0.22),
    shelfLifeDays: z.number().int().positive().nullable().optional(),
    serviceLevelZ: z.number().positive().default(1.65),
    abcClass: z.enum(['A', 'B', 'C']).default('B'),
});
apiRouter.post('/products', async (req, res, next) => {
    try {
        const body = parseBody(createProductSchema, req.body);
        const { rows } = await pool.query(`INSERT INTO products (
         sku, name, category, unit_of_measure, unit_cost, selling_price,
         order_cost, holding_cost_rate, shelf_life_days, service_level_z, abc_class
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`, [
            body.sku.toUpperCase(),
            body.name,
            body.category,
            body.unitOfMeasure,
            body.unitCost,
            body.sellingPrice,
            body.orderCost,
            body.holdingCostRate,
            body.shelfLifeDays ?? null,
            body.serviceLevelZ,
            body.abcClass,
        ]);
        res.status(201).json({ product: rows[0] });
    }
    catch (err) {
        next(err);
    }
});
apiRouter.get('/products/:id', async (req, res, next) => {
    try {
        const { rows } = await pool.query('SELECT * FROM products WHERE id = $1', [req.params.id]);
        if (rows.length === 0)
            throw new NotFoundError('Product not found');
        const [{ rows: batches }, { rows: sales }] = await Promise.all([
            pool.query(`SELECT ib.*, w.code AS warehouse_code, w.name AS warehouse_name
         FROM inventory_batches ib
         JOIN warehouses w ON w.id = ib.warehouse_id
         WHERE ib.product_id = $1 AND ib.quantity_on_hand > 0
         ORDER BY ib.expiry_date ASC NULLS LAST`, [req.params.id]),
            pool.query(`SELECT sale_date::text, SUM(quantity_sold)::int AS quantity_sold, SUM(revenue)::float8 AS revenue
         FROM sales_history_daily
         WHERE product_id = $1 AND sale_date >= CURRENT_DATE - INTERVAL '60 days'
         GROUP BY sale_date
         ORDER BY sale_date ASC`, [req.params.id]),
        ]);
        res.json({ product: rows[0], batches, salesHistory: sales });
    }
    catch (err) {
        next(err);
    }
});
// ---------------------------------------------------------------------------
// Centralized Inventory, Batches, Ledger Movements, Transfers
// ---------------------------------------------------------------------------
apiRouter.get('/inventory', async (req, res, next) => {
    try {
        const items = await getCentralizedInventory({
            warehouseId: typeof req.query.warehouseId === 'string' ? req.query.warehouseId : undefined,
            category: typeof req.query.category === 'string' ? req.query.category : undefined,
            search: typeof req.query.search === 'string' ? req.query.search : undefined,
            lowStockOnly: req.query.lowStockOnly === 'true',
        });
        res.json({ items });
    }
    catch (err) {
        next(err);
    }
});
apiRouter.get('/inventory/batches', async (req, res, next) => {
    try {
        const warehouseId = typeof req.query.warehouseId === 'string' ? req.query.warehouseId : null;
        const { rows } = await pool.query(`SELECT
         ib.*,
         ib.unit_cost::float8,
         p.sku,
         p.name AS product_name,
         w.code AS warehouse_code,
         w.name AS warehouse_name,
         CASE
           WHEN ib.expiry_date IS NULL THEN NULL
           ELSE (ib.expiry_date - CURRENT_DATE)::int
         END AS days_until_expiry
       FROM inventory_batches ib
       JOIN products p ON p.id = ib.product_id
       JOIN warehouses w ON w.id = ib.warehouse_id
       WHERE ib.quantity_on_hand > 0
         AND ($1::uuid IS NULL OR ib.warehouse_id = $1)
       ORDER BY ib.expiry_date ASC NULLS LAST, p.sku ASC`, [warehouseId]);
        res.json({ batches: rows });
    }
    catch (err) {
        next(err);
    }
});
apiRouter.get('/inventory/movements', async (req, res, next) => {
    try {
        const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50)));
        const { rows } = await pool.query(`SELECT
         sm.*,
         sm.unit_cost::float8,
         p.sku,
         p.name AS product_name,
         w.code AS warehouse_code
       FROM stock_movements sm
       JOIN products p ON p.id = sm.product_id
       JOIN warehouses w ON w.id = sm.warehouse_id
       ORDER BY sm.created_at DESC
       LIMIT $1`, [limit]);
        res.json({ movements: rows });
    }
    catch (err) {
        next(err);
    }
});
const movementSchema = z.object({
    productId: z.string().uuid(),
    warehouseId: z.string().uuid(),
    movementType: z.enum(['RECEIPT', 'SALE', 'ADJUSTMENT', 'EXPIRED_WRITE_OFF']),
    quantity: z.number().int().refine((n) => n !== 0, 'Quantity must be non-zero'),
    batchNumber: z.string().optional(),
    expiryDate: z.string().nullable().optional(),
    unitCost: z.number().nonnegative().optional(),
    referenceType: z.string().optional(),
    referenceId: z.string().optional(),
    idempotencyKey: z.string().optional(),
    actor: z.string().optional(),
    notes: z.string().optional(),
});
apiRouter.post('/inventory/movements', async (req, res, next) => {
    try {
        const body = parseBody(movementSchema, req.body);
        const result = await recordStockMovement(body);
        await processPendingOutboxEvents(10);
        res.status(result.deduplicated ? 200 : 201).json(result);
    }
    catch (err) {
        next(err);
    }
});
const transferSchema = z.object({
    productId: z.string().uuid(),
    fromWarehouseId: z.string().uuid(),
    toWarehouseId: z.string().uuid(),
    quantity: z.number().int().positive(),
    idempotencyKey: z.string().optional(),
    actor: z.string().optional(),
    notes: z.string().optional(),
});
apiRouter.post('/inventory/transfers', async (req, res, next) => {
    try {
        const body = parseBody(transferSchema, req.body);
        const result = await transferStock(body);
        await processPendingOutboxEvents(10);
        res.status(result.deduplicated ? 200 : 201).json(result);
    }
    catch (err) {
        next(err);
    }
});
// ---------------------------------------------------------------------------
// Suppliers & Performance
// ---------------------------------------------------------------------------
apiRouter.get('/suppliers', async (_req, res, next) => {
    try {
        const suppliers = await listSuppliersWithScorecards();
        res.json({ suppliers });
    }
    catch (err) {
        next(err);
    }
});
apiRouter.get('/suppliers/:id/performance', async (req, res, next) => {
    try {
        const detail = await getSupplierPerformanceDetail(req.params.id);
        res.json(detail);
    }
    catch (err) {
        next(err);
    }
});
// ---------------------------------------------------------------------------
// Purchase Orders & GRN Receiving
// ---------------------------------------------------------------------------
apiRouter.get('/purchase-orders', async (req, res, next) => {
    try {
        const orders = await listPurchaseOrders({
            status: typeof req.query.status === 'string' ? req.query.status : undefined,
            warehouseId: typeof req.query.warehouseId === 'string' ? req.query.warehouseId : undefined,
            supplierId: typeof req.query.supplierId === 'string' ? req.query.supplierId : undefined,
        });
        res.json({ purchaseOrders: orders });
    }
    catch (err) {
        next(err);
    }
});
const createPoSchema = z.object({
    supplierId: z.string().uuid(),
    warehouseId: z.string().uuid(),
    expectedDeliveryDate: z.string().optional(),
    notes: z.string().optional(),
    createdBy: z.string().optional(),
    items: z
        .array(z.object({
        productId: z.string().uuid(),
        orderedQty: z.number().int().positive(),
        unitPrice: z.number().nonnegative().optional(),
    }))
        .min(1),
});
apiRouter.post('/purchase-orders', async (req, res, next) => {
    try {
        const body = parseBody(createPoSchema, req.body);
        const po = await createPurchaseOrder(body);
        res.status(201).json({ purchaseOrder: po });
    }
    catch (err) {
        next(err);
    }
});
apiRouter.post('/purchase-orders/auto-generate', async (req, res, next) => {
    try {
        const warehouseId = typeof req.body?.warehouseId === 'string' ? req.body.warehouseId : undefined;
        const result = await autoDraftPurchaseOrders({ warehouseId, actor: 'api-auto-po' });
        res.status(201).json(result);
    }
    catch (err) {
        next(err);
    }
});
const transitionSchema = z.object({
    targetStatus: z.enum(['APPROVED', 'SENT', 'CANCELLED']),
});
apiRouter.post('/purchase-orders/:id/transition', async (req, res, next) => {
    try {
        const body = parseBody(transitionSchema, req.body);
        const po = await transitionPurchaseOrder(req.params.id, body.targetStatus);
        res.json({ purchaseOrder: po });
    }
    catch (err) {
        next(err);
    }
});
const receivePoSchema = z.object({
    receivedBy: z.string().optional(),
    notes: z.string().optional(),
    items: z
        .array(z.object({
        productId: z.string().uuid(),
        acceptedQty: z.number().int().nonnegative(),
        rejectedQty: z.number().int().nonnegative().optional(),
        batchNumber: z.string().optional(),
        expiryDate: z.string().nullable().optional(),
    }))
        .min(1),
});
apiRouter.post('/purchase-orders/:id/receive', async (req, res, next) => {
    try {
        const body = parseBody(receivePoSchema, req.body);
        const result = await receivePurchaseOrder(req.params.id, body);
        await processPendingOutboxEvents(10);
        res.status(201).json(result);
    }
    catch (err) {
        next(err);
    }
});
// ---------------------------------------------------------------------------
// ML Demand Forecasting, Reorder Recommendations & Dead Stock
// ---------------------------------------------------------------------------
apiRouter.post('/forecasts/refresh', async (req, res, next) => {
    try {
        const result = await refreshForecastsFromMl({
            productId: typeof req.body?.productId === 'string' ? req.body.productId : undefined,
            warehouseId: typeof req.body?.warehouseId === 'string' ? req.body.warehouseId : undefined,
        });
        await processPendingOutboxEvents(10);
        res.json(result);
    }
    catch (err) {
        next(err);
    }
});
apiRouter.get('/forecasts', async (req, res, next) => {
    try {
        const horizon = Number(req.query.horizon ?? 30);
        const { rows } = await pool.query(`SELECT
         df.*,
         df.predicted_daily_demand::float8,
         df.demand_std::float8,
         df.total_predicted_demand::float8,
         df.lower_bound_total::float8,
         df.upper_bound_total::float8,
         df.wape::float8,
         df.mae::float8,
         p.sku,
         p.name AS product_name,
         p.category,
         w.code AS warehouse_code
       FROM demand_forecasts df
       JOIN products p ON p.id = df.product_id
       JOIN warehouses w ON w.id = df.warehouse_id
       WHERE df.horizon_days = $1
       ORDER BY df.total_predicted_demand DESC`, [horizon]);
        res.json({ forecasts: rows });
    }
    catch (err) {
        next(err);
    }
});
apiRouter.get('/reorder-suggestions', async (req, res, next) => {
    try {
        const onlyNeeded = req.query.onlyNeeded !== 'false';
        const { rows } = await pool.query(`SELECT
         rr.*,
         rr.days_of_cover::float8,
         p.sku,
         p.name AS product_name,
         p.category,
         p.unit_cost::float8,
         w.code AS warehouse_code,
         w.name AS warehouse_name,
         s.name AS supplier_name,
         s.code AS supplier_code
       FROM reorder_recommendations rr
       JOIN products p ON p.id = rr.product_id
       JOIN warehouses w ON w.id = rr.warehouse_id
       LEFT JOIN suppliers s ON s.id = rr.preferred_supplier_id
       WHERE ($1::boolean = FALSE OR rr.needs_reorder = TRUE)
       ORDER BY rr.needs_reorder DESC, COALESCE(rr.days_of_cover, 999) ASC`, [onlyNeeded]);
        res.json({ suggestions: rows });
    }
    catch (err) {
        next(err);
    }
});
apiRouter.get('/dead-stock', async (req, res, next) => {
    try {
        const data = await analyzeDeadStockWithMl({
            noSaleDaysThreshold: req.query.noSaleDays ? Number(req.query.noSaleDays) : 60,
            overstockDohThreshold: req.query.overstockDoh ? Number(req.query.overstockDoh) : 120,
        });
        res.json(data);
    }
    catch (err) {
        next(err);
    }
});
// ---------------------------------------------------------------------------
// Alerts & Outbox
// ---------------------------------------------------------------------------
apiRouter.get('/alerts', async (req, res, next) => {
    try {
        const alerts = await listAlerts({
            status: typeof req.query.status === 'string' ? req.query.status : undefined,
            alertType: typeof req.query.alertType === 'string' ? req.query.alertType : undefined,
            warehouseId: typeof req.query.warehouseId === 'string' ? req.query.warehouseId : undefined,
        });
        res.json({ alerts });
    }
    catch (err) {
        next(err);
    }
});
apiRouter.post('/alerts/scan', async (_req, res, next) => {
    try {
        const result = await scanAndSyncAlerts();
        res.json(result);
    }
    catch (err) {
        next(err);
    }
});
const patchAlertSchema = z.object({
    status: z.enum(['ACKNOWLEDGED', 'RESOLVED']),
});
apiRouter.patch('/alerts/:id', async (req, res, next) => {
    try {
        const body = parseBody(patchAlertSchema, req.body);
        const alert = await updateAlertStatus(req.params.id, body.status);
        res.json({ alert });
    }
    catch (err) {
        next(err);
    }
});
apiRouter.get('/health/details', async (_req, res) => {
    let dbOk = false;
    let mlOk = false;
    try {
        await pool.query('SELECT 1');
        dbOk = true;
    }
    catch {
        dbOk = false;
    }
    try {
        const mlRes = await fetch(`${env.mlServiceUrl}/health`);
        mlOk = mlRes.ok;
    }
    catch {
        mlOk = false;
    }
    res.status(dbOk ? 200 : 503).json({
        status: dbOk && mlOk ? 'ok' : dbOk ? 'degraded' : 'error',
        database: dbOk ? 'up' : 'down',
        mlService: mlOk ? 'up' : 'down',
    });
});
// ---------------------------------------------------------------------------
// Initial User Data Upload, Templates & Workspace Reset
// ---------------------------------------------------------------------------
apiRouter.get('/import/template/:kind', (req, res, next) => {
    const kind = req.params.kind;
    if (!(kind in CSV_TEMPLATES)) {
        next(new ValidationError(`Unknown template "${req.params.kind}". Use warehouses, suppliers, inventory, or sales.`));
        return;
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="stockpilot-${kind}-template.csv"`);
    res.send(CSV_TEMPLATES[kind]);
});
const importCsvSchema = z.object({
    warehousesCsv: z.string().optional(),
    suppliersCsv: z.string().optional(),
    inventoryCsv: z.string().optional(),
    salesCsv: z.string().optional(),
    runForecasts: z.boolean().optional(),
});
apiRouter.post('/import/csv', async (req, res, next) => {
    try {
        const body = parseBody(importCsvSchema, req.body);
        const bundle = parseCsvPayloadToBundle(body);
        if (body.runForecasts !== undefined) {
            bundle.runForecasts = body.runForecasts;
        }
        const result = await importInitialBundle(bundle);
        await processPendingOutboxEvents(10);
        res.status(201).json(result);
    }
    catch (err) {
        next(err);
    }
});
const importBundleSchema = z.object({
    warehouses: z
        .array(z.object({
        code: z.string().min(1),
        name: z.string().min(1),
        city: z.string().min(1),
        state: z.string().min(1),
        capacityUnits: z.number().int().positive().optional(),
    }))
        .optional(),
    suppliers: z
        .array(z.object({
        code: z.string().min(1),
        name: z.string().min(1),
        contactEmail: z.string().email(),
        phone: z.string().min(3),
        city: z.string().min(1),
        paymentTermsDays: z.number().int().nonnegative().optional(),
    }))
        .optional(),
    inventory: z
        .array(z.object({
        sku: z.string().min(1),
        name: z.string().min(1),
        category: z.string().min(1),
        unitOfMeasure: z.string().optional(),
        unitCost: z.number().nonnegative(),
        sellingPrice: z.number().nonnegative(),
        shelfLifeDays: z.number().int().positive().nullable().optional(),
        abcClass: z.enum(['A', 'B', 'C']).optional(),
        warehouseCode: z.string().optional(),
        batchNumber: z.string().optional(),
        expiryDate: z.string().nullable().optional(),
        openingQty: z.number().int().nonnegative().optional(),
        supplierCode: z.string().optional(),
        promisedLeadTimeDays: z.number().int().positive().optional(),
        moq: z.number().int().positive().optional(),
        packSize: z.number().int().positive().optional(),
    }))
        .optional(),
    sales: z
        .array(z.object({
        sku: z.string().min(1),
        warehouseCode: z.string().min(1),
        saleDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        quantitySold: z.number().int().nonnegative(),
        wasStockout: z.boolean().optional(),
    }))
        .optional(),
    runForecasts: z.boolean().optional(),
});
apiRouter.post('/import/bundle', async (req, res, next) => {
    try {
        const body = parseBody(importBundleSchema, req.body);
        const result = await importInitialBundle(body);
        await processPendingOutboxEvents(10);
        res.status(201).json(result);
    }
    catch (err) {
        next(err);
    }
});
apiRouter.delete('/admin/reset', async (_req, res, next) => {
    try {
        await resetAllOperationalData();
        res.json({ reset: true });
    }
    catch (err) {
        next(err);
    }
});
// ---------------------------------------------------------------------------
// Sales Counter (Customer / POS Orders)
// ---------------------------------------------------------------------------
apiRouter.get('/sales-orders', async (req, res, next) => {
    try {
        const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 40)));
        const orders = await listCustomerOrders(limit);
        res.json({ orders });
    }
    catch (err) {
        next(err);
    }
});
const createCustomerOrderSchema = z.object({
    warehouseId: z.string().uuid(),
    customerName: z.string().min(1).max(120),
    customerContact: z.string().max(80).optional(),
    channel: z.enum(['POS', 'B2B', 'ONLINE']).default('POS'),
    createdBy: z.string().max(80).optional(),
    idempotencyKey: z.string().optional(),
    items: z
        .array(z.object({
        productId: z.string().uuid(),
        quantity: z.number().int().positive(),
        unitPrice: z.number().nonnegative().optional(),
    }))
        .min(1),
});
apiRouter.post('/sales-orders', async (req, res, next) => {
    try {
        const body = parseBody(createCustomerOrderSchema, req.body);
        const order = await createCustomerOrder(body);
        await processPendingOutboxEvents(10);
        res.status(201).json({ order });
    }
    catch (err) {
        next(err);
    }
});
// ---------------------------------------------------------------------------
// Warehouse / Store Staff Manual Reorder Policies & Purchase Requests
// ---------------------------------------------------------------------------
apiRouter.get('/purchase-requests', async (req, res, next) => {
    try {
        const status = typeof req.query.status === 'string' ? req.query.status : undefined;
        const requests = await listPurchaseRequests(status);
        res.json({ requests });
    }
    catch (err) {
        next(err);
    }
});
const createPurchaseRequestSchema = z.object({
    warehouseId: z.string().uuid(),
    preferredSupplierId: z.string().uuid().nullable().optional(),
    requestedBy: z.string().min(1).max(80),
    priority: z.enum(['URGENT', 'NORMAL']).default('NORMAL'),
    notes: z.string().max(300).optional(),
    items: z
        .array(z.object({
        productId: z.string().uuid(),
        requestedQty: z.number().int().positive(),
        reason: z.string().max(200).optional(),
    }))
        .min(1),
});
apiRouter.post('/purchase-requests', async (req, res, next) => {
    try {
        const body = parseBody(createPurchaseRequestSchema, req.body);
        const requestRow = await createPurchaseRequest(body);
        res.status(201).json({ request: requestRow });
    }
    catch (err) {
        next(err);
    }
});
apiRouter.post('/purchase-requests/:id/convert', async (req, res, next) => {
    try {
        const supplierId = typeof req.body?.supplierId === 'string' ? req.body.supplierId : undefined;
        const actor = typeof req.body?.actor === 'string' ? req.body.actor : 'manager';
        const result = await convertRequestToPo(req.params.id, supplierId, actor);
        res.status(201).json(result);
    }
    catch (err) {
        next(err);
    }
});
apiRouter.post('/purchase-requests/:id/reject', async (req, res, next) => {
    try {
        const requestRow = await rejectPurchaseRequest(req.params.id);
        res.json({ request: requestRow });
    }
    catch (err) {
        next(err);
    }
});
const manualPolicySchema = z.object({
    productId: z.string().uuid(),
    warehouseId: z.string().uuid(),
    preferredSupplierId: z.string().uuid().nullable().optional(),
    safetyStock: z.number().int().nonnegative(),
    reorderPoint: z.number().int().nonnegative(),
    suggestedOrderQty: z.number().int().nonnegative(),
    actor: z.string().max(80).optional(),
    notes: z.string().max(300).optional(),
});
apiRouter.put('/reorder-policies/manual', async (req, res, next) => {
    try {
        const body = parseBody(manualPolicySchema, req.body);
        const recommendation = await upsertManualReorderPolicy(body);
        res.json({ recommendation });
    }
    catch (err) {
        next(err);
    }
});
// ---------------------------------------------------------------------------
// Supplier Portal (External Vendor Order View & Dispatch ASN)
// ---------------------------------------------------------------------------
apiRouter.get('/supplier-portal/:supplierId/orders', async (req, res, next) => {
    try {
        const data = await listSupplierPortalOrders(req.params.supplierId);
        res.json(data);
    }
    catch (err) {
        next(err);
    }
});
const dispatchSchema = z.object({
    purchaseOrderId: z.string().uuid(),
    supplierId: z.string().uuid(),
    carrierName: z.string().min(1).max(120),
    trackingNumber: z.string().min(1).max(120),
    estimatedArrivalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    dispatchedBy: z.string().max(80).optional(),
    notes: z.string().max(300).optional(),
});
apiRouter.post('/supplier-portal/dispatch', async (req, res, next) => {
    try {
        const body = parseBody(dispatchSchema, req.body);
        const dispatch = await submitSupplierDispatch(body);
        res.status(201).json({ dispatch });
    }
    catch (err) {
        next(err);
    }
});
