-- StockPilot Initial PostgreSQL Schema
-- Covers multi-warehouse inventory, FEFO batch tracking, ACID stock movement ledger,
-- supplier lead-time & OTIF metrics, automated PO lifecycle, demand forecasts,
-- reorder optimisation recommendations, alerts, and transactional outbox events.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS schema_migrations (
  filename TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Warehouses
CREATE TABLE IF NOT EXISTS warehouses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  state TEXT NOT NULL,
  capacity_units INTEGER NOT NULL DEFAULT 50000 CHECK (capacity_units > 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Suppliers
CREATE TABLE IF NOT EXISTS suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  contact_email TEXT NOT NULL,
  phone TEXT NOT NULL,
  city TEXT NOT NULL,
  payment_terms_days INTEGER NOT NULL DEFAULT 30 CHECK (payment_terms_days >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Products (Master SKU Catalog)
CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  unit_of_measure TEXT NOT NULL DEFAULT 'unit',
  unit_cost NUMERIC(12, 2) NOT NULL CHECK (unit_cost >= 0),
  selling_price NUMERIC(12, 2) NOT NULL CHECK (selling_price >= 0),
  order_cost NUMERIC(12, 2) NOT NULL DEFAULT 250.00 CHECK (order_cost >= 0),
  holding_cost_rate NUMERIC(6, 4) NOT NULL DEFAULT 0.2200 CHECK (holding_cost_rate > 0),
  shelf_life_days INTEGER NULL CHECK (shelf_life_days IS NULL OR shelf_life_days > 0),
  service_level_z NUMERIC(4, 2) NOT NULL DEFAULT 1.65 CHECK (service_level_z > 0),
  abc_class CHAR(1) NOT NULL DEFAULT 'B' CHECK (abc_class IN ('A', 'B', 'C')),
  xyz_class CHAR(1) NOT NULL DEFAULT 'Y' CHECK (xyz_class IN ('X', 'Y', 'Z')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Supplier-Product Links & Empirical Performance Tracking
CREATE TABLE IF NOT EXISTS supplier_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  is_preferred BOOLEAN NOT NULL DEFAULT FALSE,
  promised_lead_time_days INTEGER NOT NULL CHECK (promised_lead_time_days > 0),
  moq INTEGER NOT NULL DEFAULT 1 CHECK (moq > 0),
  pack_size INTEGER NOT NULL DEFAULT 1 CHECK (pack_size > 0),
  unit_price NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
  effective_lead_time_mean NUMERIC(8, 2) NOT NULL DEFAULT 5.00,
  effective_lead_time_std NUMERIC(8, 2) NOT NULL DEFAULT 1.00,
  otif_rate NUMERIC(5, 4) NOT NULL DEFAULT 0.9500 CHECK (otif_rate >= 0 AND otif_rate <= 1),
  defect_rate NUMERIC(5, 4) NOT NULL DEFAULT 0.0100 CHECK (defect_rate >= 0 AND defect_rate <= 1),
  composite_score NUMERIC(5, 2) NOT NULL DEFAULT 90.00,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, supplier_id)
);

CREATE INDEX IF NOT EXISTS idx_supplier_products_preferred
  ON supplier_products (product_id, is_preferred DESC, composite_score DESC);

-- 5. Inventory Batches (SKU x Warehouse x Batch/Lot for FEFO & Expiry)
CREATE TABLE IF NOT EXISTS inventory_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  batch_number TEXT NOT NULL,
  expiry_date DATE NULL,
  quantity_on_hand INTEGER NOT NULL DEFAULT 0 CHECK (quantity_on_hand >= 0),
  quantity_reserved INTEGER NOT NULL DEFAULT 0 CHECK (quantity_reserved >= 0 AND quantity_reserved <= quantity_on_hand),
  unit_cost NUMERIC(12, 2) NOT NULL CHECK (unit_cost >= 0),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, warehouse_id, batch_number)
);

CREATE INDEX IF NOT EXISTS idx_inventory_batches_fefo
  ON inventory_batches (product_id, warehouse_id, expiry_date ASC NULLS LAST, received_at ASC);

-- 6. Stock Movements (Append-Only ACID Audit Ledger)
CREATE TABLE IF NOT EXISTS stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  batch_id UUID NULL REFERENCES inventory_batches(id) ON DELETE SET NULL,
  movement_type TEXT NOT NULL CHECK (
    movement_type IN (
      'RECEIPT',
      'SALE',
      'TRANSFER_OUT',
      'TRANSFER_IN',
      'ADJUSTMENT',
      'EXPIRED_WRITE_OFF',
      'RESERVE',
      'RELEASE'
    )
  ),
  quantity_delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  unit_cost NUMERIC(12, 2) NOT NULL DEFAULT 0,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  idempotency_key TEXT NULL UNIQUE,
  actor TEXT NOT NULL DEFAULT 'system',
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_lookup
  ON stock_movements (product_id, warehouse_id, created_at DESC);

-- 7. Daily Sales History (Time-Series Input for Scikit-learn Forecasting)
CREATE TABLE IF NOT EXISTS sales_history_daily (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  sale_date DATE NOT NULL,
  quantity_sold INTEGER NOT NULL DEFAULT 0 CHECK (quantity_sold >= 0),
  revenue NUMERIC(14, 2) NOT NULL DEFAULT 0,
  was_stockout BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (product_id, warehouse_id, sale_date)
);

CREATE INDEX IF NOT EXISTS idx_sales_history_series
  ON sales_history_daily (product_id, warehouse_id, sale_date ASC);

-- 8. Purchase Orders
CREATE TABLE IF NOT EXISTS purchase_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  po_number TEXT NOT NULL UNIQUE,
  supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (
    status IN ('DRAFT', 'APPROVED', 'SENT', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED')
  ),
  auto_generated BOOLEAN NOT NULL DEFAULT FALSE,
  total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  expected_delivery_date DATE NULL,
  sent_at TIMESTAMPTZ NULL,
  received_at TIMESTAMPTZ NULL,
  notes TEXT NULL,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  ordered_qty INTEGER NOT NULL CHECK (ordered_qty > 0),
  received_qty INTEGER NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  unit_price NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
  UNIQUE (purchase_order_id, product_id)
);

-- 9. Goods Receipts (GRNs -> Feed Supplier Lead-Time & OTIF Analytics)
CREATE TABLE IF NOT EXISTS goods_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  grn_number TEXT NOT NULL UNIQUE,
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE RESTRICT,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  received_by TEXT NOT NULL DEFAULT 'warehouse-operator',
  actual_lead_time_days NUMERIC(8, 2) NULL,
  on_time BOOLEAN NOT NULL DEFAULT TRUE,
  in_full BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS goods_receipt_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  goods_receipt_id UUID NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
  purchase_order_item_id UUID NOT NULL REFERENCES purchase_order_items(id) ON DELETE RESTRICT,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  batch_number TEXT NOT NULL,
  expiry_date DATE NULL,
  accepted_qty INTEGER NOT NULL CHECK (accepted_qty >= 0),
  rejected_qty INTEGER NOT NULL DEFAULT 0 CHECK (rejected_qty >= 0),
  unit_cost NUMERIC(12, 2) NOT NULL CHECK (unit_cost >= 0)
);

-- 10. Demand Forecasts (Populated by Python Scikit-learn Service)
CREATE TABLE IF NOT EXISTS demand_forecasts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  horizon_days INTEGER NOT NULL CHECK (horizon_days > 0),
  predicted_daily_demand NUMERIC(12, 4) NOT NULL DEFAULT 0,
  demand_std NUMERIC(12, 4) NOT NULL DEFAULT 0,
  total_predicted_demand NUMERIC(14, 2) NOT NULL DEFAULT 0,
  lower_bound_total NUMERIC(14, 2) NOT NULL DEFAULT 0,
  upper_bound_total NUMERIC(14, 2) NOT NULL DEFAULT 0,
  wape NUMERIC(8, 4) NULL,
  mae NUMERIC(12, 4) NULL,
  model_name TEXT NOT NULL,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, warehouse_id, horizon_days)
);

-- 11. Reorder Recommendations (Safety Stock, ROP, EOQ, Suggested Qty)
CREATE TABLE IF NOT EXISTS reorder_recommendations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  preferred_supplier_id UUID NULL REFERENCES suppliers(id) ON DELETE SET NULL,
  safety_stock INTEGER NOT NULL DEFAULT 0,
  reorder_point INTEGER NOT NULL DEFAULT 0,
  eoq INTEGER NOT NULL DEFAULT 0,
  suggested_order_qty INTEGER NOT NULL DEFAULT 0,
  available_qty INTEGER NOT NULL DEFAULT 0,
  on_order_qty INTEGER NOT NULL DEFAULT 0,
  inventory_position INTEGER NOT NULL DEFAULT 0,
  days_of_cover NUMERIC(10, 2) NULL,
  needs_reorder BOOLEAN NOT NULL DEFAULT FALSE,
  rationale JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, warehouse_id)
);

-- 12. Alerts (Low Stock, Stockout, Expiry, Dead Stock)
CREATE TABLE IF NOT EXISTS alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_type TEXT NOT NULL CHECK (
    alert_type IN ('LOW_STOCK', 'STOCKOUT', 'EXPIRY_CRITICAL', 'EXPIRY_WARNING', 'DEAD_STOCK')
  ),
  severity TEXT NOT NULL CHECK (severity IN ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW')),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  batch_id UUID NULL REFERENCES inventory_batches(id) ON DELETE SET NULL,
  dedupe_key TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_alerts_open_dedupe
  ON alerts (dedupe_key)
  WHERE status IN ('OPEN', 'ACKNOWLEDGED');

-- 13. Transactional Outbox Domain Events
CREATE TABLE IF NOT EXISTS domain_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSED', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_domain_events_pending
  ON domain_events (status, created_at ASC)
  WHERE status = 'PENDING';
