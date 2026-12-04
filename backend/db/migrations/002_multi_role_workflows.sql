-- Multi-role human-generated operations:
-- 1. Sales Counter customer orders
-- 2. Warehouse Staff manual reorder policies & multi-item purchase requests
-- 3. Supplier Portal dispatch notices (ASN)

ALTER TABLE reorder_recommendations
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'ML'
  CHECK (source IN ('ML', 'MANUAL'));

CREATE TABLE IF NOT EXISTS customer_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number TEXT NOT NULL UNIQUE,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  customer_name TEXT NOT NULL,
  customer_contact TEXT NULL,
  channel TEXT NOT NULL DEFAULT 'POS' CHECK (channel IN ('POS', 'B2B', 'ONLINE')),
  status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'CANCELLED')),
  total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT 'sales-counter',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS customer_order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES customer_orders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
  line_total NUMERIC(14, 2) NOT NULL CHECK (line_total >= 0)
);

CREATE TABLE IF NOT EXISTS purchase_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number TEXT NOT NULL UNIQUE,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  preferred_supplier_id UUID NULL REFERENCES suppliers(id) ON DELETE SET NULL,
  requested_by TEXT NOT NULL DEFAULT 'warehouse-staff',
  priority TEXT NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('URGENT', 'NORMAL')),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CONVERTED_TO_PO', 'REJECTED')),
  notes TEXT NULL,
  converted_po_id UUID NULL REFERENCES purchase_orders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS purchase_request_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  requested_qty INTEGER NOT NULL CHECK (requested_qty > 0),
  reason TEXT NULL
);

CREATE TABLE IF NOT EXISTS supplier_dispatches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dispatch_number TEXT NOT NULL UNIQUE,
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  carrier_name TEXT NOT NULL,
  tracking_number TEXT NOT NULL,
  estimated_arrival_date DATE NULL,
  dispatched_by TEXT NOT NULL DEFAULT 'supplier-portal',
  notes TEXT NULL,
  dispatched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
