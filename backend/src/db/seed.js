import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from './migrate.js';
import { pool, withTransaction } from './pool.js';
import { scanAndSyncAlerts } from '../services/alertService.js';
import { refreshForecastsFromMl } from '../services/forecastService.js';
function isoDateOffset(daysFromToday) {
    const dt = new Date();
    dt.setDate(dt.getDate() + daysFromToday);
    return dt.toISOString().slice(0, 10);
}
// Deterministic pseudo-random helper so seed runs are reproducible.
function seededRand(seed) {
    let state = seed >>> 0;
    return () => {
        state = (1664525 * state + 1013904223) >>> 0;
        return state / 4294967296;
    };
}
export async function seedDatabase() {
    await runMigrations();
    const rand = seededRand(20261204);
    await withTransaction(async (client) => {
        // Clear operational data so seed is cleanly idempotent.
        await client.query(`
      TRUNCATE TABLE
        domain_events,
        alerts,
        reorder_recommendations,
        demand_forecasts,
        goods_receipt_items,
        goods_receipts,
        purchase_order_items,
        purchase_orders,
        sales_history_daily,
        stock_movements,
        inventory_batches,
        supplier_products,
        products,
        suppliers,
        warehouses
      CASCADE
    `);
        // 1. Warehouses
        const warehouseDefs = [
            { code: 'BLR-01', name: 'Bengaluru Central Hub', city: 'Bengaluru', state: 'Karnataka', cap: 80000 },
            { code: 'MUM-01', name: 'Mumbai West Distribution', city: 'Mumbai', state: 'Maharashtra', cap: 65000 },
            { code: 'DEL-01', name: 'Delhi NCR Fulfillment', city: 'Gurugram', state: 'Haryana', cap: 55000 },
        ];
        const whIds = new Map();
        for (const w of warehouseDefs) {
            const { rows } = await client.query(`INSERT INTO warehouses (code, name, city, state, capacity_units)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`, [w.code, w.name, w.city, w.state, w.cap]);
            whIds.set(w.code, rows[0].id);
        }
        // 2. Suppliers
        const supplierDefs = [
            { code: 'SUP-KAV', name: 'Kaveri Agro & Beverages', email: 'orders@kaveriagro.in', phone: '+91-80-4123-8800', city: 'Mysuru', terms: 30 },
            { code: 'SUP-SAH', name: 'Sahyadri FMCG Distributors', email: 'supply@sahyadrifmcg.in', phone: '+91-22-6610-4400', city: 'Pune', terms: 45 },
            { code: 'SUP-IND', name: 'Indus Hygiene & Care Pvt Ltd', email: 'dispatch@indushygiene.in', phone: '+91-124-409-2200', city: 'Noida', terms: 30 },
            { code: 'SUP-DEC', name: 'Deccan Spice & Staples', email: 'trade@deccanspice.in', phone: '+91-40-2355-9100', city: 'Hyderabad', terms: 15 },
        ];
        const supIds = new Map();
        for (const s of supplierDefs) {
            const { rows } = await client.query(`INSERT INTO suppliers (code, name, contact_email, phone, city, payment_terms_days)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [s.code, s.name, s.email, s.phone, s.city, s.terms]);
            supIds.set(s.code, rows[0].id);
        }
        // 3. Products (MSME Retail & FMCG Mix: fast movers, perishables, slow/dead stock)
        const productDefs = [
            { sku: 'BEV-101', name: 'Cold Brew Coffee Can 250ml', cat: 'Beverages', cost: 48, price: 85, shelf: 90, abc: 'A', sup: 'SUP-KAV', lead: 4, moq: 48, pack: 12, baseDaily: { 'BLR-01': 32, 'MUM-01': 24, 'DEL-01': 16 }, stock: { 'BLR-01': 95, 'MUM-01': 210, 'DEL-01': 140 } },
            { sku: 'BEV-102', name: 'Tender Coconut Water 200ml', cat: 'Beverages', cost: 22, price: 40, shelf: 45, abc: 'A', sup: 'SUP-KAV', lead: 3, moq: 60, pack: 24, baseDaily: { 'BLR-01': 42, 'MUM-01': 36, 'DEL-01': 18 }, stock: { 'BLR-01': 70, 'MUM-01': 260, 'DEL-01': 110 } },
            { sku: 'BEV-103', name: 'Kombucha Ginger Lemon 330ml', cat: 'Beverages', cost: 65, price: 120, shelf: 30, abc: 'B', sup: 'SUP-KAV', lead: 5, moq: 24, pack: 12, baseDaily: { 'BLR-01': 12, 'MUM-01': 10, 'DEL-01': 4 }, stock: { 'BLR-01': 85, 'MUM-01': 95, 'DEL-01': 40 } },
            { sku: 'SNK-201', name: 'Roasted Makhana Peri-Peri 90g', cat: 'Snacks', cost: 52, price: 99, shelf: 180, abc: 'A', sup: 'SUP-DEC', lead: 6, moq: 40, pack: 20, baseDaily: { 'BLR-01': 25, 'MUM-01': 18, 'DEL-01': 0 }, stock: { 'BLR-01': 40, 'MUM-01': 180, 'DEL-01': 420 } }, // Dead stock in DEL-01, low in BLR-01!
            { sku: 'SNK-202', name: 'Millet Energy Bar Box (6x40g)', cat: 'Snacks', cost: 95, price: 165, shelf: 150, abc: 'B', sup: 'SUP-SAH', lead: 5, moq: 30, pack: 10, baseDaily: { 'BLR-01': 14, 'MUM-01': 16, 'DEL-01': 11 }, stock: { 'BLR-01': 130, 'MUM-01': 45, 'DEL-01': 115 } },
            { sku: 'SNK-203', name: 'Artisanal Peanut Butter 500g', cat: 'Snacks', cost: 135, price: 240, shelf: 240, abc: 'B', sup: 'SUP-SAH', lead: 7, moq: 24, pack: 6, baseDaily: { 'BLR-01': 11, 'MUM-01': 9, 'DEL-01': 8 }, stock: { 'BLR-01': 0, 'MUM-01': 120, 'DEL-01': 90 } }, // Stockout in BLR-01!
            { sku: 'STP-301', name: 'Cold-Pressed Groundnut Oil 1L', cat: 'Staples', cost: 165, price: 255, shelf: 270, abc: 'A', sup: 'SUP-DEC', lead: 6, moq: 36, pack: 12, baseDaily: { 'BLR-01': 22, 'MUM-01': 26, 'DEL-01': 19 }, stock: { 'BLR-01': 240, 'MUM-01': 110, 'DEL-01': 220 } },
            { sku: 'STP-302', name: 'Organic Brown Basmati Rice 2kg', cat: 'Staples', cost: 185, price: 295, shelf: 365, abc: 'A', sup: 'SUP-DEC', lead: 8, moq: 25, pack: 5, baseDaily: { 'BLR-01': 16, 'MUM-01': 14, 'DEL-01': 20 }, stock: { 'BLR-01': 190, 'MUM-01': 185, 'DEL-01': 85 } },
            { sku: 'STP-303', name: 'Himalayan Pink Salt 1kg', cat: 'Staples', cost: 45, price: 85, shelf: null, abc: 'C', sup: 'SUP-DEC', lead: 7, moq: 50, pack: 25, baseDaily: { 'BLR-01': 8, 'MUM-01': 7, 'DEL-01': 9 }, stock: { 'BLR-01': 150, 'MUM-01': 140, 'DEL-01': 160 } },
            { sku: 'DRY-401', name: 'Greek Yogurt Plain 400g', cat: 'Dairy & Fresh', cost: 62, price: 110, shelf: 14, abc: 'A', sup: 'SUP-KAV', lead: 2, moq: 20, pack: 10, baseDaily: { 'BLR-01': 28, 'MUM-01': 20, 'DEL-01': 12 }, stock: { 'BLR-01': 55, 'MUM-01': 48, 'DEL-01': 35 } },
            { sku: 'HYG-501', name: 'Herbal Handwash Refill 750ml', cat: 'Personal Care', cost: 78, price: 149, shelf: 540, abc: 'B', sup: 'SUP-IND', lead: 5, moq: 40, pack: 20, baseDaily: { 'BLR-01': 15, 'MUM-01': 17, 'DEL-01': 14 }, stock: { 'BLR-01': 180, 'MUM-01': 165, 'DEL-01': 170 } },
            { sku: 'HYG-502', name: 'Bamboo Toothbrush Pack of 4', cat: 'Personal Care', cost: 88, price: 175, shelf: null, abc: 'C', sup: 'SUP-IND', lead: 9, moq: 50, pack: 25, baseDaily: { 'BLR-01': 3, 'MUM-01': 0, 'DEL-01': 4 }, stock: { 'BLR-01': 90, 'MUM-01': 260, 'DEL-01': 80 } }, // Dead stock in MUM-01!
            { sku: 'HOM-601', name: 'Plant-Based Dishwash Liquid 1L', cat: 'Home Care', cost: 92, price: 179, shelf: 720, abc: 'B', sup: 'SUP-IND', lead: 4, moq: 36, pack: 12, baseDaily: { 'BLR-01': 14, 'MUM-01': 12, 'DEL-01': 15 }, stock: { 'BLR-01': 140, 'MUM-01': 135, 'DEL-01': 55 } },
            { sku: 'HOM-602', name: 'Microfiber Cleaning Cloths (5pk)', cat: 'Home Care', cost: 74, price: 145, shelf: null, abc: 'C', sup: 'SUP-SAH', lead: 6, moq: 40, pack: 20, baseDaily: { 'BLR-01': 6, 'MUM-01': 5, 'DEL-01': 7 }, stock: { 'BLR-01': 680, 'MUM-01': 95, 'DEL-01': 110 } }, // Overstock in BLR-01 (>100 DOH)!
        ];
        const prodIds = new Map();
        for (const p of productDefs) {
            const { rows } = await client.query(`INSERT INTO products (
           sku, name, category, unit_of_measure, unit_cost, selling_price,
           order_cost, holding_cost_rate, shelf_life_days, service_level_z, abc_class
         ) VALUES ($1, $2, $3, 'unit', $4, $5, 250, 0.22, $6, 1.65, $7)
         RETURNING id`, [p.sku, p.name, p.cat, p.cost, p.price, p.shelf, p.abc]);
            const pid = rows[0].id;
            prodIds.set(p.sku, pid);
            const primarySupId = supIds.get(p.sup);
            await client.query(`INSERT INTO supplier_products (
           product_id, supplier_id, is_preferred, promised_lead_time_days,
           moq, pack_size, unit_price, effective_lead_time_mean,
           effective_lead_time_std, otif_rate, defect_rate, composite_score
         ) VALUES ($1, $2, TRUE, $3, $4, $5, $6, $7, $8, $9, $10, $11)`, [
                pid,
                primarySupId,
                p.lead,
                p.moq,
                p.pack,
                p.cost,
                p.sup === 'SUP-DEC' ? p.lead + 2.2 : p.lead + 0.4,
                p.sup === 'SUP-DEC' ? 2.4 : 0.7,
                p.sup === 'SUP-DEC' ? 0.76 : 0.96,
                p.sup === 'SUP-DEC' ? 0.035 : 0.008,
                p.sup === 'SUP-DEC' ? 74.5 : 94.2,
            ]);
            // Add a secondary backup supplier for A-class items.
            if (p.abc === 'A') {
                const altCode = p.sup === 'SUP-SAH' ? 'SUP-KAV' : 'SUP-SAH';
                await client.query(`INSERT INTO supplier_products (
             product_id, supplier_id, is_preferred, promised_lead_time_days,
             moq, pack_size, unit_price, effective_lead_time_mean,
             effective_lead_time_std, otif_rate, defect_rate, composite_score
           ) VALUES ($1, $2, FALSE, $3, $4, $5, $6, $7, 0.9, 0.93, 0.01, 90.0)`, [pid, supIds.get(altCode), p.lead + 1, p.moq, p.pack, Number((p.cost * 1.04).toFixed(2)), p.lead + 1.2]);
            }
            // Create initial inventory batches + ledger receipt + 180 days sales history
            for (const wCode of ['BLR-01', 'MUM-01', 'DEL-01']) {
                const wid = whIds.get(wCode);
                const qty = p.stock[wCode];
                if (qty > 0) {
                    // Split perishables into an expiring-soon batch + a fresher batch so expiry alerts shine.
                    if (p.shelf !== null && p.shelf <= 90 && qty >= 40) {
                        const soonQty = Math.min(25, Math.floor(qty * 0.35));
                        const freshQty = qty - soonQty;
                        const criticalSoon = p.sku === 'DRY-401' && wCode === 'BLR-01' ? 4 : 18;
                        const { rows: b1 } = await client.query(`INSERT INTO inventory_batches (
                 product_id, warehouse_id, batch_number, expiry_date, quantity_on_hand, unit_cost
               ) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [pid, wid, `${p.sku}-${wCode}-E1`, isoDateOffset(criticalSoon), soonQty, p.cost]);
                        const { rows: b2 } = await client.query(`INSERT INTO inventory_batches (
                 product_id, warehouse_id, batch_number, expiry_date, quantity_on_hand, unit_cost
               ) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [pid, wid, `${p.sku}-${wCode}-F2`, isoDateOffset(p.shelf - 5), freshQty, p.cost]);
                        await client.query(`INSERT INTO stock_movements (
                 product_id, warehouse_id, batch_id, movement_type, quantity_delta,
                 balance_after, unit_cost, reference_type, reference_id, actor, notes
               ) VALUES
                 ($1, $2, $3, 'RECEIPT', $4, $4, $7, 'SEED', 'INIT-SEED', 'seed', 'Initial expiring batch'),
                 ($1, $2, $5, 'RECEIPT', $6, $8, $7, 'SEED', 'INIT-SEED', 'seed', 'Initial fresh batch')`, [pid, wid, b1[0].id, soonQty, b2[0].id, freshQty, p.cost, qty]);
                    }
                    else {
                        const expiry = p.shelf ? isoDateOffset(Math.max(35, p.shelf - 15)) : null;
                        const { rows: b } = await client.query(`INSERT INTO inventory_batches (
                 product_id, warehouse_id, batch_number, expiry_date, quantity_on_hand, unit_cost
               ) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [pid, wid, `${p.sku}-${wCode}-B1`, expiry, qty, p.cost]);
                        await client.query(`INSERT INTO stock_movements (
                 product_id, warehouse_id, batch_id, movement_type, quantity_delta,
                 balance_after, unit_cost, reference_type, reference_id, actor, notes
               ) VALUES ($1, $2, $3, 'RECEIPT', $4, $4, $5, 'SEED', 'INIT-SEED', 'seed', 'Initial warehouse stock')`, [pid, wid, b[0].id, qty, p.cost]);
                    }
                }
                // Seed 180 days of historical daily sales
                const base = p.baseDaily[wCode];
                for (let d = 180; d >= 1; d--) {
                    const dtStr = isoDateOffset(-d);
                    const dt = new Date(dtStr);
                    const dow = dt.getUTCDay();
                    const isWeekend = dow === 0 || dow === 6;
                    let qtySold = 0;
                    if (base === 0) {
                        // Dead-stock scenario: last sold > 75 days ago
                        qtySold = d > 80 && d % 12 === 0 ? 3 : 0;
                    }
                    else {
                        const trendFactor = 0.85 + (180 - d) * 0.0018;
                        const weekendFactor = isWeekend ? 1.25 : 0.95;
                        const noise = 0.75 + rand() * 0.5;
                        qtySold = Math.max(0, Math.round(base * trendFactor * weekendFactor * noise));
                    }
                    const wasStockout = p.sku === 'SNK-203' && wCode === 'BLR-01' && d <= 2;
                    if (wasStockout)
                        qtySold = 0;
                    await client.query(`INSERT INTO sales_history_daily (product_id, warehouse_id, sale_date, quantity_sold, revenue, was_stockout)
             VALUES ($1, $2, $3, $4, $5, $6)`, [pid, wid, dtStr, qtySold, Number((qtySold * p.price).toFixed(2)), wasStockout]);
                }
            }
        }
        // 4. Historical completed POs + GRNs so supplier lead-time & OTIF history exists
        const historicalPos = [
            { poNum: 'PO-HIST-1001', sup: 'SUP-KAV', wh: 'BLR-01', sku: 'BEV-101', qty: 180, price: 48, actualLead: 3.2, onTime: true, inFull: true, rejected: 0 },
            { poNum: 'PO-HIST-1002', sup: 'SUP-KAV', wh: 'MUM-01', sku: 'BEV-102', qty: 240, price: 22, actualLead: 3.4, onTime: true, inFull: true, rejected: 1 },
            { poNum: 'PO-HIST-1003', sup: 'SUP-DEC', wh: 'BLR-01', sku: 'SNK-201', qty: 120, price: 52, actualLead: 9.5, onTime: false, inFull: false, rejected: 6 },
            { poNum: 'PO-HIST-1004', sup: 'SUP-DEC', wh: 'DEL-01', sku: 'STP-301', qty: 144, price: 165, actualLead: 8.1, onTime: false, inFull: true, rejected: 2 },
            { poNum: 'PO-HIST-1005', sup: 'SUP-IND', wh: 'MUM-01', sku: 'HYG-501', qty: 120, price: 78, actualLead: 5.1, onTime: true, inFull: true, rejected: 0 },
        ];
        for (const h of historicalPos) {
            const supId = supIds.get(h.sup);
            const whId = whIds.get(h.wh);
            const prodId = prodIds.get(h.sku);
            const total = Number((h.qty * h.price).toFixed(2));
            const { rows: poRows } = await client.query(`INSERT INTO purchase_orders (
           po_number, supplier_id, warehouse_id, status, auto_generated,
           total_amount, expected_delivery_date, sent_at, received_at, created_by
         ) VALUES ($1, $2, $3, 'RECEIVED', TRUE, $4, $5, NOW() - INTERVAL '14 days', NOW() - INTERVAL '7 days', 'seed')
         RETURNING id`, [h.poNum, supId, whId, total, isoDateOffset(-9)]);
            const { rows: poiRows } = await client.query(`INSERT INTO purchase_order_items (
           purchase_order_id, product_id, ordered_qty, received_qty, unit_price
         ) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [poRows[0].id, prodId, h.qty, h.qty - h.rejected, h.price]);
            const { rows: grnRows } = await client.query(`INSERT INTO goods_receipts (
           grn_number, purchase_order_id, warehouse_id, supplier_id,
           received_by, actual_lead_time_days, on_time, in_full
         ) VALUES ($1, $2, $3, $4, 'seed', $5, $6, $7) RETURNING id`, [`GRN-${h.poNum.slice(-4)}`, poRows[0].id, whId, supId, h.actualLead, h.onTime, h.inFull]);
            await client.query(`INSERT INTO goods_receipt_items (
           goods_receipt_id, purchase_order_item_id, product_id,
           batch_number, accepted_qty, rejected_qty, unit_cost
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [grnRows[0].id, poiRows[0].id, prodId, `HIST-${h.poNum.slice(-4)}`, h.qty - h.rejected, h.rejected, h.price]);
        }
        // One open SENT PO so on_order_qty is visibly reflected in inventory position
        const { rows: openPo } = await client.query(`INSERT INTO purchase_orders (
         po_number, supplier_id, warehouse_id, status, auto_generated,
         total_amount, expected_delivery_date, sent_at, notes, created_by
       ) VALUES ($1, $2, $3, 'SENT', TRUE, $4, $5, NOW() - INTERVAL '2 days', 'In-transit replenishment order', 'seed')
       RETURNING id`, ['PO-OPEN-2041', supIds.get('SUP-KAV'), whIds.get('BLR-01'), 6840, isoDateOffset(2)]);
        await client.query(`INSERT INTO purchase_order_items (purchase_order_id, product_id, ordered_qty, unit_price)
       VALUES ($1, $2, 120, 48), ($1, $3, 48, 22)`, [openPo[0].id, prodIds.get('BEV-101'), prodIds.get('BEV-102')]);
    });
    // Trigger Scikit-learn forecasting if ML service is running; otherwise run alert scan directly.
    try {
        await refreshForecastsFromMl();
        console.log('Seeded database and populated Scikit-learn forecasts & reorder recommendations.');
    }
    catch (err) {
        console.warn('ML service not reachable during seed; skipping ML forecast refresh (run POST /api/v1/forecasts/refresh once ml-service is up):', err instanceof Error ? err.message : String(err));
    }
    await scanAndSyncAlerts();
    console.log('Seed complete and alerts synchronized.');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    seedDatabase()
        .then(() => pool.end())
        .catch((err) => {
        console.error('Seed failed:', err);
        process.exit(1);
    });
}
