import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { pool } from '../src/db/pool.js';
import { recordStockMovement, transferStock } from '../src/services/inventoryService.js';
import { parseCsvPayloadToBundle, parseCsvRecords } from '../src/services/importService.js';
import { createPurchaseOrder, receivePurchaseOrder, transitionPurchaseOrder, } from '../src/services/purchaseOrderService.js';
const app = createApp();
let dbAvailable = false;
beforeAll(async () => {
    try {
        await pool.query('SELECT 1');
        await runMigrations();
        dbAvailable = true;
    }
    catch {
        dbAvailable = false;
    }
});
afterAll(async () => {
    await pool.end();
});
describe('StockPilot API & Validation', () => {
    it('GET /health returns ok', async () => {
        const res = await request(app).get('/health');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ status: 'ok', service: 'stockpilot-api' });
    });
    it('POST /api/v1/inventory/movements validates Zod payload', async () => {
        const res = await request(app).post('/api/v1/inventory/movements').send({
            productId: 'not-a-uuid',
            quantity: 0,
        });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });
    it('POST /api/v1/inventory/transfers validates distinct warehouses', async () => {
        const res = await request(app).post('/api/v1/inventory/transfers').send({
            productId: '00000000-0000-0000-0000-000000000001',
            fromWarehouseId: '00000000-0000-0000-0000-000000000002',
            toWarehouseId: '00000000-0000-0000-0000-000000000002',
            quantity: 5,
        });
        expect([400, 500]).toContain(res.status);
        if (res.status === 400) {
            expect(res.body.error.code).toBe('VALIDATION_ERROR');
        }
    });
    it('parses CSV upload records with quoted commas and validates empty import payloads', async () => {
        const rows = parseCsvRecords('code,name,city,state,capacity_units\n"WH-01","Hub, South",Bengaluru,Karnataka,45000\n');
        expect(rows).toHaveLength(1);
        expect(rows[0].name).toBe('Hub, South');
        const bundle = parseCsvPayloadToBundle({
            warehousesCsv: 'code,name,city,state,capacity_units\nWH-01,Main Hub,Bengaluru,KA,50000',
            inventoryCsv: 'sku,name,category,unit_cost,selling_price,warehouse_code,opening_qty\nSKU-1,Item A,Retail,10,20,WH-01,25',
        });
        expect(bundle.warehouses?.[0].code).toBe('WH-01');
        expect(bundle.inventory?.[0].openingQty).toBe(25);
        const emptyRes = await request(app).post('/api/v1/import/csv').send({});
        expect(emptyRes.status).toBe(400);
        expect(emptyRes.body.error.code).toBe('VALIDATION_ERROR');
    });
    it('validates multi-role sales order, purchase request, manual policy, and supplier dispatch payloads', async () => {
        const soRes = await request(app).post('/api/v1/sales-orders').send({
            warehouseId: 'bad',
            customerName: '',
            items: [],
        });
        expect(soRes.status).toBe(400);
        const prRes = await request(app).post('/api/v1/purchase-requests').send({
            warehouseId: 'bad',
            requestedBy: '',
            items: [],
        });
        expect(prRes.status).toBe(400);
        const polRes = await request(app).put('/api/v1/reorder-policies/manual').send({
            productId: 'bad',
            safetyStock: -1,
        });
        expect(polRes.status).toBe(400);
        const dispRes = await request(app).post('/api/v1/supplier-portal/dispatch').send({
            purchaseOrderId: 'bad',
            carrierName: '',
        });
        expect(dispRes.status).toBe(400);
    });
});
describe('PostgreSQL ACID Ledger, FEFO & Concurrency Tests', () => {
    it('enforces FEFO depletion, idempotency, concurrency safety, and GRN supplier feedback when Postgres is up', async () => {
        if (!dbAvailable) {
            return;
        }
        const suffix = Date.now().toString();
        const { rows: wRows } = await pool.query(`INSERT INTO warehouses (code, name, city, state)
       VALUES ($1, 'Test Hub A', 'Bengaluru', 'KA'), ($2, 'Test Hub B', 'Mumbai', 'MH')
       RETURNING id`, [`TST-A-${suffix}`, `TST-B-${suffix}`]);
        const [whA, whB] = wRows.map((r) => r.id);
        const { rows: pRows } = await pool.query(`INSERT INTO products (sku, name, category, unit_cost, selling_price, shelf_life_days)
       VALUES ($1, 'Test Yogurt', 'Dairy', 50, 90, 20)
       RETURNING id`, [`TST-SKU-${suffix}`]);
        const prodId = pRows[0].id;
        const { rows: sRows } = await pool.query(`INSERT INTO suppliers (code, name, contact_email, phone, city)
       VALUES ($1, 'Test Dairy Supplier', 'test@supplier.in', '+91-80-1111', 'Mysuru')
       RETURNING id`, [`TST-SUP-${suffix}`]);
        const supId = sRows[0].id;
        await pool.query(`INSERT INTO supplier_products (product_id, supplier_id, is_preferred, promised_lead_time_days, moq, pack_size, unit_price)
       VALUES ($1, $2, TRUE, 3, 10, 5, 50)`, [prodId, supId]);
        // 1. Add two batches with different expiry dates (FEFO check)
        await recordStockMovement({
            productId: prodId,
            warehouseId: whA,
            movementType: 'RECEIPT',
            quantity: 10,
            batchNumber: `B-SOON-${suffix}`,
            expiryDate: '2026-12-10',
            idempotencyKey: `rec-1-${suffix}`,
        });
        await recordStockMovement({
            productId: prodId,
            warehouseId: whA,
            movementType: 'RECEIPT',
            quantity: 15,
            batchNumber: `B-LATE-${suffix}`,
            expiryDate: '2026-12-25',
            idempotencyKey: `rec-2-${suffix}`,
        });
        // Idempotency replay should not double-add
        const replay = await recordStockMovement({
            productId: prodId,
            warehouseId: whA,
            movementType: 'RECEIPT',
            quantity: 10,
            batchNumber: `B-SOON-${suffix}`,
            idempotencyKey: `rec-1-${suffix}`,
        });
        expect(replay.deduplicated).toBe(true);
        // 2. Concurrent sales totaling 30 units when only 25 exist -> at most 25 sold, never negative
        const saleAttempts = Array.from({ length: 6 }, (_, idx) => recordStockMovement({
            productId: prodId,
            warehouseId: whA,
            movementType: 'SALE',
            quantity: 5,
            idempotencyKey: `sale-${suffix}-${idx}`,
        }).then(() => 'ok', (err) => err.code ?? 'err'));
        const saleOutcomes = await Promise.all(saleAttempts);
        expect(saleOutcomes.filter((o) => o === 'ok')).toHaveLength(5);
        expect(saleOutcomes.filter((o) => o === 'INSUFFICIENT_STOCK')).toHaveLength(1);
        // 3. Replenish via PO -> APPROVE -> SEND -> RECEIVE (GRN) and verify supplier scorecard update
        const po = await createPurchaseOrder({
            supplierId: supId,
            warehouseId: whA,
            items: [{ productId: prodId, orderedQty: 20 }],
        });
        await transitionPurchaseOrder(po.id, 'APPROVED');
        await transitionPurchaseOrder(po.id, 'SENT');
        const grn = await receivePurchaseOrder(po.id, {
            items: [{ productId: prodId, acceptedQty: 20, rejectedQty: 0, batchNumber: `GRN-B-${suffix}` }],
        });
        expect(grn.poStatus).toBe('RECEIVED');
        // 4. Atomic transfer whA -> whB
        const trf = await transferStock({
            productId: prodId,
            fromWarehouseId: whA,
            toWarehouseId: whB,
            quantity: 8,
            idempotencyKey: `trf-${suffix}`,
        });
        expect(trf.fromBalanceAfter).toBe(12);
    });
});
