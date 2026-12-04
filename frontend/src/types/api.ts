export interface DashboardSummary {
  inventory: {
    active_skus: number;
    total_units_on_hand: number;
    total_inventory_value: number;
    expiring_30d_value: number;
  };
  alerts: {
    open_alerts: number;
    stockout_alerts: number;
    low_stock_alerts: number;
    expiry_alerts: number;
    dead_stock_alerts: number;
  };
  procurement: {
    open_pos: number;
    committed_po_value: number;
  };
  suppliers: {
    avg_otif_rate: number;
    avg_supplier_score: number;
  };
  sales: {
    units_sold_30d: number;
    revenue_30d: number;
  };
}

export interface Warehouse {
  id: string;
  code: string;
  name: string;
  city: string;
  state: string;
  capacity_units: number;
  total_units: number;
  total_value: number;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  category: string;
  unit_of_measure: string;
  unit_cost: number;
  selling_price: number;
  shelf_life_days: number | null;
  abc_class: 'A' | 'B' | 'C';
  xyz_class: 'X' | 'Y' | 'Z';
  total_on_hand: number;
}

export interface CentralizedInventoryItem {
  product_id: string;
  sku: string;
  product_name: string;
  category: string;
  unit_of_measure: string;
  unit_cost: number;
  selling_price: number;
  shelf_life_days: number | null;
  abc_class: 'A' | 'B' | 'C';
  xyz_class: 'X' | 'Y' | 'Z';
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  on_hand_qty: number;
  reserved_qty: number;
  available_qty: number;
  on_order_qty: number;
  inventory_position: number;
  stock_value: number;
  nearest_expiry_date: string | null;
  safety_stock: number | null;
  reorder_point: number | null;
  eoq: number | null;
  suggested_order_qty: number | null;
  days_of_cover: number | null;
  needs_reorder: boolean;
  policy_source?: 'ML' | 'MANUAL' | 'NONE';
  predicted_daily_demand: number | null;
  model_name: string | null;
}

export interface InventoryBatch {
  id: string;
  product_id: string;
  sku: string;
  product_name: string;
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  batch_number: string;
  expiry_date: string | null;
  days_until_expiry: number | null;
  quantity_on_hand: number;
  quantity_reserved: number;
  unit_cost: number;
  received_at: string;
}

export interface StockMovement {
  id: string;
  product_id: string;
  sku: string;
  product_name: string;
  warehouse_id: string;
  warehouse_code: string;
  movement_type: string;
  quantity_delta: number;
  balance_after: number;
  unit_cost: number;
  reference_type: string;
  reference_id: string;
  actor: string;
  notes: string | null;
  created_at: string;
}

export interface DemandForecast {
  id: string;
  product_id: string;
  sku: string;
  product_name: string;
  category: string;
  warehouse_id: string;
  warehouse_code: string;
  horizon_days: number;
  predicted_daily_demand: number;
  demand_std: number;
  total_predicted_demand: number;
  lower_bound_total: number;
  upper_bound_total: number;
  wape: number | null;
  mae: number | null;
  model_name: string;
  generated_at: string;
}

export interface ReorderSuggestion {
  id: string;
  product_id: string;
  sku: string;
  product_name: string;
  category: string;
  unit_cost: number;
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  preferred_supplier_id: string | null;
  supplier_name: string | null;
  supplier_code: string | null;
  safety_stock: number;
  reorder_point: number;
  eoq: number;
  suggested_order_qty: number;
  available_qty: number;
  on_order_qty: number;
  inventory_position: number;
  days_of_cover: number | null;
  needs_reorder: boolean;
  source?: 'ML' | 'MANUAL';
  rationale: {
    predicted_daily_demand?: number;
    demand_std?: number;
    lead_time_mean_days?: number;
    lead_time_std_days?: number;
    service_level_z?: number;
    moq?: number;
    pack_size?: number;
    shelf_life_cap?: number | null;
    shelf_life_capped?: boolean;
  };
}

export interface DeadStockFinding {
  product_id: string;
  sku: string;
  product_name: string;
  warehouse_id: string;
  warehouse_code: string;
  classification: 'DEAD_STOCK' | 'SLOW_MOVING' | 'OVERSTOCK';
  on_hand_qty: number;
  locked_capital: number;
  days_since_last_sale: number;
  days_of_hand: number | null;
  recommended_action: string;
  transfer_target_warehouse_id: string | null;
  transfer_target_warehouse_code: string | null;
  suggested_transfer_qty: number;
}

export interface PurchaseOrderItem {
  id: string;
  product_id: string;
  sku: string;
  product_name: string;
  shelf_life_days: number | null;
  ordered_qty: number;
  received_qty: number;
  unit_price: number;
}

export interface PurchaseOrder {
  id: string;
  po_number: string;
  supplier_id: string;
  supplier_name: string;
  supplier_code: string;
  warehouse_id: string;
  warehouse_name: string;
  warehouse_code: string;
  status: 'DRAFT' | 'APPROVED' | 'SENT' | 'PARTIALLY_RECEIVED' | 'RECEIVED' | 'CANCELLED';
  auto_generated: boolean;
  total_amount: number;
  expected_delivery_date: string | null;
  sent_at: string | null;
  received_at: string | null;
  notes: string | null;
  created_by: string;
  created_at: string;
  items: PurchaseOrderItem[];
}

export interface SupplierScorecard {
  id: string;
  code: string;
  name: string;
  contact_email: string;
  phone: string;
  city: string;
  payment_terms_days: number;
  supplied_skus: number;
  total_pos: number;
  total_grns: number;
  avg_promised_lead_time: number;
  avg_actual_lead_time: number;
  avg_lead_time_std: number;
  otif_rate: number;
  defect_rate: number;
  composite_score: number;
}

export interface AlertItem {
  id: string;
  alert_type: 'LOW_STOCK' | 'STOCKOUT' | 'EXPIRY_CRITICAL' | 'EXPIRY_WARNING' | 'DEAD_STOCK';
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  product_id: string;
  sku: string;
  product_name: string;
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  title: string;
  message: string;
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface SystemHealth {
  status: 'ok' | 'degraded' | 'error';
  database: 'up' | 'down';
  mlService: 'up' | 'down';
}

export interface CustomerOrder {
  id: string;
  order_number: string;
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  customer_name: string;
  customer_contact: string | null;
  channel: 'POS' | 'B2B' | 'ONLINE';
  status: string;
  total_amount: number;
  created_by: string;
  created_at: string;
  items: Array<{
    id: string;
    product_id: string;
    sku: string;
    product_name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>;
}

export interface PurchaseRequest {
  id: string;
  request_number: string;
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  preferred_supplier_id: string | null;
  supplier_code: string | null;
  supplier_name: string | null;
  requested_by: string;
  priority: 'URGENT' | 'NORMAL';
  status: 'PENDING' | 'CONVERTED_TO_PO' | 'REJECTED';
  notes: string | null;
  converted_po_id: string | null;
  converted_po_number: string | null;
  created_at: string;
  items: Array<{
    id: string;
    product_id: string;
    sku: string;
    product_name: string;
    unit_cost: number;
    requested_qty: number;
    reason: string | null;
  }>;
}

export interface SupplierDispatch {
  id: string;
  dispatch_number: string;
  purchase_order_id: string;
  carrier_name: string;
  tracking_number: string;
  estimated_arrival_date: string | null;
  dispatched_by: string;
  notes: string | null;
  dispatched_at: string;
}

export interface SupplierPortalOrder extends PurchaseOrder {
  warehouse_city: string;
  dispatches: SupplierDispatch[];
}
