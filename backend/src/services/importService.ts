import { withTransaction } from '../db/pool.js';
import { ValidationError } from '../errors.js';
import { enqueueDomainEvent } from '../events/outbox.js';
import { scanAndSyncAlerts } from './alertService.js';
import { refreshForecastsFromMl } from './forecastService.js';
import { addBatchStock } from './inventoryService.js';

export type TemplateKind = 'warehouses' | 'suppliers' | 'inventory' | 'sales';

export const CSV_TEMPLATES: Record<TemplateKind, string> = {
  warehouses: [
    'code,name,city,state,capacity_units',
    'WH-01,Main Hub,Bengaluru,Karnataka,50000',
  ].join('\n'),
  suppliers: [
    'code,name,contact_email,phone,city,payment_terms_days',
    'SUP-01,Acme Supplies Pvt Ltd,orders@acme.in,+91-9800000001,Mumbai,30',
  ].join('\n'),
  inventory: [
    'sku,name,category,unit_of_measure,unit_cost,selling_price,shelf_life_days,warehouse_code,batch_number,expiry_date,opening_qty,supplier_code,promised_lead_time_days,moq,pack_size',
    'SKU-101,Sample Product,Retail,unit,100,160,180,WH-01,BATCH-001,2027-06-01,50,SUP-01,5,10,5',
  ].join('\n'),
  sales: [
    'sku,warehouse_code,sale_date,quantity_sold,was_stockout',
    'SKU-101,WH-01,2026-11-30,12,false',
  ].join('\n'),
};

export interface WarehouseImportRow {
  code: string;
  name: string;
  city: string;
  state: string;
  capacityUnits?: number;
}

export interface SupplierImportRow {
  code: string;
  name: string;
  contactEmail: string;
  phone: string;
  city: string;
  paymentTermsDays?: number;
}

export interface InventoryImportRow {
  sku: string;
  name: string;
  category: string;
  unitOfMeasure?: string;
  unitCost: number;
  sellingPrice: number;
  orderCost?: number;
  holdingCostRate?: number;
  shelfLifeDays?: number | null;
  abcClass?: 'A' | 'B' | 'C';
  warehouseCode?: string;
  batchNumber?: string;
  expiryDate?: string | null;
  openingQty?: number;
  supplierCode?: string;
  promisedLeadTimeDays?: number;
  moq?: number;
  packSize?: number;
}

export interface SalesImportRow {
  sku: string;
  warehouseCode: string;
  saleDate: string;
  quantitySold: number;
  wasStockout?: boolean;
}

export interface ImportBundleInput {
  warehouses?: WarehouseImportRow[];
  suppliers?: SupplierImportRow[];
  inventory?: InventoryImportRow[];
  sales?: SalesImportRow[];
  runForecasts?: boolean;
}

/**
 * RFC-4180 CSV parser supporting quoted commas, escaped quotes, BOM, and CRLF/LF.
 */
export function parseCsvRecords(rawText: string): Array<Record<string, string>> {
  const text = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell !== '')) rows.push(currentRow);
      currentRow = [];
      currentField = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell !== '')) rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (currentField !== '' || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((cell) => cell !== '')) rows.push(currentRow);
  }

  if (rows.length < 2) {
    return [];
  }

  const headers = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  return rows.slice(1).map((cells) => {
    const record: Record<string, string> = {};
    headers.forEach((header, idx) => {
      record[header] = (cells[idx] ?? '').trim();
    });
    return record;
  });
}

function parseOptionalInt(val: string | undefined, field: string, rowNum: number): number | null {
  if (!val) return null;
  const n = Number(val);
  if (!Number.isInteger(n) || n < 0) {
    throw new ValidationError(`Row ${rowNum}: "${field}" must be a non-negative integer (got "${val}")`);
  }
  return n;
}

function parseRequiredNum(val: string | undefined, field: string, rowNum: number): number {
  if (val === undefined || val === '') {
    throw new ValidationError(`Row ${rowNum}: missing required column "${field}"`);
  }
  const n = Number(val);
  if (Number.isNaN(n) || n < 0) {
    throw new ValidationError(`Row ${rowNum}: "${field}" must be a valid non-negative number (got "${val}")`);
  }
  return n;
}

function parseRequiredStr(val: string | undefined, field: string, rowNum: number): string {
  if (!val || !val.trim()) {
    throw new ValidationError(`Row ${rowNum}: missing required value for "${field}"`);
  }
  return val.trim();
}

export function parseCsvPayloadToBundle(csvFiles: {
  warehousesCsv?: string;
  suppliersCsv?: string;
  inventoryCsv?: string;
  salesCsv?: string;
}): ImportBundleInput {
  const bundle: ImportBundleInput = { runForecasts: true };

  if (csvFiles.warehousesCsv?.trim()) {
    bundle.warehouses = parseCsvRecords(csvFiles.warehousesCsv).map((r, idx) => ({
      code: parseRequiredStr(r.code, 'code', idx + 2).toUpperCase(),
      name: parseRequiredStr(r.name, 'name', idx + 2),
      city: parseRequiredStr(r.city, 'city', idx + 2),
      state: parseRequiredStr(r.state, 'state', idx + 2),
      capacityUnits: parseOptionalInt(r.capacity_units, 'capacity_units', idx + 2) ?? 50000,
    }));
  }

  if (csvFiles.suppliersCsv?.trim()) {
    bundle.suppliers = parseCsvRecords(csvFiles.suppliersCsv).map((r, idx) => ({
      code: parseRequiredStr(r.code, 'code', idx + 2).toUpperCase(),
      name: parseRequiredStr(r.name, 'name', idx + 2),
      contactEmail: parseRequiredStr(r.contact_email, 'contact_email', idx + 2),
      phone: parseRequiredStr(r.phone, 'phone', idx + 2),
      city: parseRequiredStr(r.city, 'city', idx + 2),
      paymentTermsDays: parseOptionalInt(r.payment_terms_days, 'payment_terms_days', idx + 2) ?? 30,
    }));
  }

  if (csvFiles.inventoryCsv?.trim()) {
    bundle.inventory = parseCsvRecords(csvFiles.inventoryCsv).map((r, idx) => {
      const rowNum = idx + 2;
      const abc = (r.abc_class || 'B').toUpperCase();
      if (!['A', 'B', 'C'].includes(abc)) {
        throw new ValidationError(`Row ${rowNum}: "abc_class" must be A, B, or C`);
      }
      return {
        sku: parseRequiredStr(r.sku, 'sku', rowNum).toUpperCase(),
        name: parseRequiredStr(r.name, 'name', rowNum),
        category: parseRequiredStr(r.category, 'category', rowNum),
        unitOfMeasure: r.unit_of_measure || 'unit',
        unitCost: parseRequiredNum(r.unit_cost, 'unit_cost', rowNum),
        sellingPrice: parseRequiredNum(r.selling_price, 'selling_price', rowNum),
        shelfLifeDays: parseOptionalInt(r.shelf_life_days, 'shelf_life_days', rowNum),
        abcClass: abc as 'A' | 'B' | 'C',
        warehouseCode: r.warehouse_code ? r.warehouse_code.toUpperCase() : undefined,
        batchNumber: r.batch_number || undefined,
        expiryDate: r.expiry_date || null,
        openingQty: parseOptionalInt(r.opening_qty, 'opening_qty', rowNum) ?? 0,
        supplierCode: r.supplier_code ? r.supplier_code.toUpperCase() : undefined,
        promisedLeadTimeDays: parseOptionalInt(r.promised_lead_time_days, 'promised_lead_time_days', rowNum) ?? 5,
        moq: parseOptionalInt(r.moq, 'moq', rowNum) ?? 1,
        packSize: parseOptionalInt(r.pack_size, 'pack_size', rowNum) ?? 1,
      };
    });
  }

  if (csvFiles.salesCsv?.trim()) {
    bundle.sales = parseCsvRecords(csvFiles.salesCsv).map((r, idx) => {
      const rowNum = idx + 2;
      const saleDate = parseRequiredStr(r.sale_date, 'sale_date', rowNum);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(saleDate)) {
        throw new ValidationError(`Row ${rowNum}: "sale_date" must be YYYY-MM-DD (got "${saleDate}")`);
      }
      return {
        sku: parseRequiredStr(r.sku, 'sku', rowNum).toUpperCase(),
        warehouseCode: parseRequiredStr(r.warehouse_code, 'warehouse_code', rowNum).toUpperCase(),
        saleDate,
        quantitySold: parseOptionalInt(r.quantity_sold, 'quantity_sold', rowNum) ?? 0,
        wasStockout: r.was_stockout?.toLowerCase() === 'true',
      };
    });
  }

  return bundle;
}

/**
 * Atomically import user-uploaded warehouses, suppliers, products + opening inventory,
 * and historical sales inside a single PostgreSQL transaction.
 */
export async function importInitialBundle(input: ImportBundleInput) {
  const warehouses = input.warehouses ?? [];
  const suppliers = input.suppliers ?? [];
  const inventory = input.inventory ?? [];
  const sales = input.sales ?? [];

  if (
    warehouses.length === 0 &&
    suppliers.length === 0 &&
    inventory.length === 0 &&
    sales.length === 0
  ) {
    throw new ValidationError('Provide at least one warehouse, supplier, inventory, or sales record to import.');
  }

  const counts = await withTransaction(async (client) => {
    const whMap = new Map<string, string>();
    const supMap = new Map<string, string>();
    const prodMap = new Map<string, { id: string; sellingPrice: number }>();

    const { rows: existingWh } = await client.query<{ id: string; code: string }>(
      'SELECT id, code FROM warehouses',
    );
    for (const w of existingWh) whMap.set(w.code.toUpperCase(), w.id);

    const { rows: existingSup } = await client.query<{ id: string; code: string }>(
      'SELECT id, code FROM suppliers',
    );
    for (const s of existingSup) supMap.set(s.code.toUpperCase(), s.id);

    const { rows: existingProd } = await client.query<{ id: string; sku: string; selling_price: string }>(
      'SELECT id, sku, selling_price::text FROM products',
    );
    for (const p of existingProd) {
      prodMap.set(p.sku.toUpperCase(), { id: p.id, sellingPrice: Number(p.selling_price) });
    }

    for (const w of warehouses) {
      const code = w.code.trim().toUpperCase();
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO warehouses (code, name, city, state, capacity_units)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (code) DO UPDATE SET
           name = EXCLUDED.name,
           city = EXCLUDED.city,
           state = EXCLUDED.state,
           capacity_units = EXCLUDED.capacity_units,
           is_active = TRUE
         RETURNING id`,
        [code, w.name.trim(), w.city.trim(), w.state.trim(), w.capacityUnits ?? 50000],
      );
      whMap.set(code, rows[0].id);
    }

    for (const s of suppliers) {
      const code = s.code.trim().toUpperCase();
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO suppliers (code, name, contact_email, phone, city, payment_terms_days)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (code) DO UPDATE SET
           name = EXCLUDED.name,
           contact_email = EXCLUDED.contact_email,
           phone = EXCLUDED.phone,
           city = EXCLUDED.city,
           payment_terms_days = EXCLUDED.payment_terms_days,
           is_active = TRUE
         RETURNING id`,
        [code, s.name.trim(), s.contactEmail.trim(), s.phone.trim(), s.city.trim(), s.paymentTermsDays ?? 30],
      );
      supMap.set(code, rows[0].id);
    }

    let batchesAdded = 0;
    for (const item of inventory) {
      const sku = item.sku.trim().toUpperCase();
      const { rows: pRows } = await client.query<{ id: string; selling_price: string }>(
        `INSERT INTO products (
           sku, name, category, unit_of_measure, unit_cost, selling_price,
           order_cost, holding_cost_rate, shelf_life_days, abc_class
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (sku) DO UPDATE SET
           name = EXCLUDED.name,
           category = EXCLUDED.category,
           unit_of_measure = EXCLUDED.unit_of_measure,
           unit_cost = EXCLUDED.unit_cost,
           selling_price = EXCLUDED.selling_price,
           shelf_life_days = EXCLUDED.shelf_life_days,
           abc_class = EXCLUDED.abc_class,
           is_active = TRUE
         RETURNING id, selling_price::text`,
        [
          sku,
          item.name.trim(),
          item.category.trim(),
          item.unitOfMeasure ?? 'unit',
          item.unitCost,
          item.sellingPrice,
          item.orderCost ?? 250,
          item.holdingCostRate ?? 0.22,
          item.shelfLifeDays ?? null,
          item.abcClass ?? 'B',
        ],
      );
      const productId = pRows[0].id;
      prodMap.set(sku, { id: productId, sellingPrice: Number(pRows[0].selling_price) });

      if (item.supplierCode) {
        const supCode = item.supplierCode.trim().toUpperCase();
        const supId = supMap.get(supCode);
        if (!supId) {
          throw new ValidationError(
            `SKU ${sku}: supplier_code "${supCode}" does not exist. Upload or create the supplier first.`,
          );
        }
        const promised = Math.max(1, item.promisedLeadTimeDays ?? 5);
        await client.query(
          `INSERT INTO supplier_products (
             product_id, supplier_id, is_preferred, promised_lead_time_days,
             moq, pack_size, unit_price, effective_lead_time_mean, effective_lead_time_std
           ) VALUES ($1, $2, TRUE, $3, $4, $5, $6, $3, 0.75)
           ON CONFLICT (product_id, supplier_id) DO UPDATE SET
             is_preferred = TRUE,
             promised_lead_time_days = EXCLUDED.promised_lead_time_days,
             moq = EXCLUDED.moq,
             pack_size = EXCLUDED.pack_size,
             unit_price = EXCLUDED.unit_price`,
          [productId, supId, promised, item.moq ?? 1, item.packSize ?? 1, item.unitCost],
        );
      }

      if ((item.openingQty ?? 0) > 0) {
        const whCode = item.warehouseCode?.trim().toUpperCase();
        if (!whCode) {
          throw new ValidationError(`SKU ${sku}: warehouse_code is required when opening_qty > 0.`);
        }
        const whId = whMap.get(whCode);
        if (!whId) {
          throw new ValidationError(
            `SKU ${sku}: warehouse_code "${whCode}" does not exist. Upload or create the warehouse first.`,
          );
        }
        const batchNum = item.batchNumber?.trim() || `${sku}-${whCode}-INIT`;
        await addBatchStock(client, {
          productId,
          warehouseId: whId,
          quantity: item.openingQty!,
          batchNumber: batchNum,
          expiryDate: item.expiryDate || null,
          unitCost: item.unitCost,
          movementType: 'RECEIPT',
          referenceType: 'INITIAL_UPLOAD',
          referenceId: `INIT-${batchNum}`,
          actor: 'user-upload',
          notes: 'Initial inventory uploaded by user',
        });
        batchesAdded += 1;
      }
    }

    for (const s of sales) {
      const sku = s.sku.trim().toUpperCase();
      const whCode = s.warehouseCode.trim().toUpperCase();
      const prod = prodMap.get(sku);
      if (!prod) {
        throw new ValidationError(`Sales row (${s.saleDate}): unknown SKU "${sku}".`);
      }
      const whId = whMap.get(whCode);
      if (!whId) {
        throw new ValidationError(`Sales row (${s.saleDate}): unknown warehouse_code "${whCode}".`);
      }
      const revenue = Number((s.quantitySold * prod.sellingPrice).toFixed(2));
      await client.query(
        `INSERT INTO sales_history_daily (product_id, warehouse_id, sale_date, quantity_sold, revenue, was_stockout)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (product_id, warehouse_id, sale_date) DO UPDATE SET
           quantity_sold = EXCLUDED.quantity_sold,
           revenue = EXCLUDED.revenue,
           was_stockout = EXCLUDED.was_stockout`,
        [prod.id, whId, s.saleDate, s.quantitySold, revenue, Boolean(s.wasStockout)],
      );
    }

    await enqueueDomainEvent(client, {
      eventType: 'STOCK_CHANGED',
      aggregateType: 'import',
      aggregateId: `import-${Date.now()}`,
      payload: {
        warehouses: warehouses.length,
        suppliers: suppliers.length,
        products: inventory.length,
        batchesAdded,
        salesRows: sales.length,
      },
    });

    return {
      warehousesUpserted: warehouses.length,
      suppliersUpserted: suppliers.length,
      productsUpserted: inventory.length,
      batchesAdded,
      salesRowsUpserted: sales.length,
    };
  });

  await scanAndSyncAlerts();

  let forecastTriggered = false;
  if ((input.runForecasts ?? true) && (sales.length > 0 || inventory.length > 0)) {
    try {
      await refreshForecastsFromMl();
      forecastTriggered = true;
    } catch {
      forecastTriggered = false;
    }
  }

  return { ...counts, forecastTriggered };
}

export async function resetAllOperationalData(): Promise<void> {
  await withTransaction(async (client) => {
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
  });
}
