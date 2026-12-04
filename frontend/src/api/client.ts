import type {
  AlertItem,
  CentralizedInventoryItem,
  CustomerOrder,
  DashboardSummary,
  DeadStockFinding,
  DemandForecast,
  InventoryBatch,
  Product,
  PurchaseOrder,
  PurchaseRequest,
  ReorderSuggestion,
  StockMovement,
  SupplierDispatch,
  SupplierPortalOrder,
  SupplierScorecard,
  SystemHealth,
  Warehouse,
} from '../types/api';

const BASE = '/api/v1';

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });

  const text = await res.text();
  const data = text ? JSON.parse(text) : {};

  if (!res.ok) {
    throw new ApiClientError(
      res.status,
      data?.error?.message ?? `Request failed with status ${res.status}`,
      data?.error?.details,
    );
  }

  return data as T;
}

export const api = {
  getHealth: () => requestJson<SystemHealth>(`${BASE}/health/details`),
  getDashboardSummary: () => requestJson<DashboardSummary>(`${BASE}/dashboard/summary`),
  getWarehouses: () => requestJson<{ warehouses: Warehouse[] }>(`${BASE}/warehouses`),
  getProducts: () => requestJson<{ products: Product[] }>(`${BASE}/products`),

  getInventory: (params?: { warehouseId?: string; category?: string; search?: string; lowStockOnly?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.warehouseId) qs.set('warehouseId', params.warehouseId);
    if (params?.category) qs.set('category', params.category);
    if (params?.search) qs.set('search', params.search);
    if (params?.lowStockOnly) qs.set('lowStockOnly', 'true');
    const query = qs.toString();
    return requestJson<{ items: CentralizedInventoryItem[] }>(`${BASE}/inventory${query ? `?${query}` : ''}`);
  },

  getBatches: (warehouseId?: string) =>
    requestJson<{ batches: InventoryBatch[] }>(
      `${BASE}/inventory/batches${warehouseId ? `?warehouseId=${encodeURIComponent(warehouseId)}` : ''}`,
    ),

  getMovements: (limit = 75) =>
    requestJson<{ movements: StockMovement[] }>(`${BASE}/inventory/movements?limit=${limit}`),

  recordMovement: (payload: {
    productId: string;
    warehouseId: string;
    movementType: 'RECEIPT' | 'SALE' | 'ADJUSTMENT' | 'EXPIRED_WRITE_OFF';
    quantity: number;
    batchNumber?: string;
    expiryDate?: string | null;
    unitCost?: number;
    notes?: string;
    idempotencyKey?: string;
  }) =>
    requestJson<{ deduplicated: boolean }>(`${BASE}/inventory/movements`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  transferStock: (payload: {
    productId: string;
    fromWarehouseId: string;
    toWarehouseId: string;
    quantity: number;
    notes?: string;
    idempotencyKey?: string;
  }) =>
    requestJson<{ deduplicated: boolean; referenceId: string }>(`${BASE}/inventory/transfers`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  refreshForecasts: () =>
    requestJson<{ summary: Record<string, unknown>; persistedCount: number }>(`${BASE}/forecasts/refresh`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getForecasts: (horizon = 30) =>
    requestJson<{ forecasts: DemandForecast[] }>(`${BASE}/forecasts?horizon=${horizon}`),

  getReorderSuggestions: (onlyNeeded = false) =>
    requestJson<{ suggestions: ReorderSuggestion[] }>(`${BASE}/reorder-suggestions?onlyNeeded=${onlyNeeded}`),

  getDeadStock: () =>
    requestJson<{ findings: DeadStockFinding[]; total_locked_capital: number }>(`${BASE}/dead-stock`),

  getPurchaseOrders: (status?: string) =>
    requestJson<{ purchaseOrders: PurchaseOrder[] }>(
      `${BASE}/purchase-orders${status && status !== 'ALL' ? `?status=${encodeURIComponent(status)}` : ''}`,
    ),

  createPurchaseOrder: (payload: {
    supplierId: string;
    warehouseId: string;
    expectedDeliveryDate?: string;
    notes?: string;
    items: Array<{ productId: string; orderedQty: number }>;
  }) =>
    requestJson<{ purchaseOrder: PurchaseOrder }>(`${BASE}/purchase-orders`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  autoGeneratePurchaseOrders: () =>
    requestJson<{ createdOrders: PurchaseOrder[]; itemsCount: number }>(`${BASE}/purchase-orders/auto-generate`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  transitionPurchaseOrder: (id: string, targetStatus: 'APPROVED' | 'SENT' | 'CANCELLED') =>
    requestJson<{ purchaseOrder: PurchaseOrder }>(`${BASE}/purchase-orders/${id}/transition`, {
      method: 'POST',
      body: JSON.stringify({ targetStatus }),
    }),

  receivePurchaseOrder: (
    id: string,
    payload: {
      receivedBy?: string;
      notes?: string;
      items: Array<{
        productId: string;
        acceptedQty: number;
        rejectedQty?: number;
        batchNumber?: string;
        expiryDate?: string | null;
      }>;
    },
  ) =>
    requestJson<{ grnNumber: string; poStatus: string }>(`${BASE}/purchase-orders/${id}/receive`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getSuppliers: () => requestJson<{ suppliers: SupplierScorecard[] }>(`${BASE}/suppliers`),

  getSupplierDetail: (id: string) =>
    requestJson<{
      supplier: SupplierScorecard;
      products: Array<{
        id: string;
        sku: string;
        product_name: string;
        category: string;
        is_preferred: boolean;
        promised_lead_time_days: number;
        effective_lead_time_mean: string;
        effective_lead_time_std: string;
        moq: number;
        pack_size: number;
        unit_price: string;
        otif_rate: string;
        defect_rate: string;
        composite_score: string;
      }>;
      recentGrns: Array<{
        id: string;
        grn_number: string;
        po_number: string;
        warehouse_code: string;
        actual_lead_time_days: string;
        on_time: boolean;
        in_full: boolean;
        received_at: string;
      }>;
    }>(`${BASE}/suppliers/${id}/performance`),

  getAlerts: (status?: string) =>
    requestJson<{ alerts: AlertItem[] }>(
      `${BASE}/alerts${status && status !== 'ALL' ? `?status=${encodeURIComponent(status)}` : ''}`,
    ),

  scanAlerts: () => requestJson<{ createdOrActive: number; resolved: number }>(`${BASE}/alerts/scan`, { method: 'POST' }),

  updateAlertStatus: (id: string, status: 'ACKNOWLEDGED' | 'RESOLVED') =>
    requestJson<{ alert: AlertItem }>(`${BASE}/alerts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  getImportTemplateUrl: (kind: 'warehouses' | 'suppliers' | 'inventory' | 'sales') =>
    `${BASE}/import/template/${kind}`,

  importCsvFiles: (payload: {
    warehousesCsv?: string;
    suppliersCsv?: string;
    inventoryCsv?: string;
    salesCsv?: string;
    runForecasts?: boolean;
  }) =>
    requestJson<{
      warehousesUpserted: number;
      suppliersUpserted: number;
      productsUpserted: number;
      batchesAdded: number;
      salesRowsUpserted: number;
      forecastTriggered: boolean;
    }>(`${BASE}/import/csv`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  importBundle: (payload: {
    warehouses?: Array<{
      code: string;
      name: string;
      city: string;
      state: string;
      capacityUnits?: number;
    }>;
    suppliers?: Array<{
      code: string;
      name: string;
      contactEmail: string;
      phone: string;
      city: string;
      paymentTermsDays?: number;
    }>;
    inventory?: Array<{
      sku: string;
      name: string;
      category: string;
      unitOfMeasure?: string;
      unitCost: number;
      sellingPrice: number;
      shelfLifeDays?: number | null;
      warehouseCode?: string;
      batchNumber?: string;
      expiryDate?: string | null;
      openingQty?: number;
      supplierCode?: string;
      promisedLeadTimeDays?: number;
      moq?: number;
      packSize?: number;
    }>;
    runForecasts?: boolean;
  }) =>
    requestJson<{
      warehousesUpserted: number;
      suppliersUpserted: number;
      productsUpserted: number;
      batchesAdded: number;
      salesRowsUpserted: number;
      forecastTriggered: boolean;
    }>(`${BASE}/import/bundle`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resetAllData: () =>
    requestJson<{ reset: boolean }>(`${BASE}/admin/reset`, {
      method: 'DELETE',
    }),

  getSalesOrders: (limit = 40) =>
    requestJson<{ orders: CustomerOrder[] }>(`${BASE}/sales-orders?limit=${limit}`),

  createSalesOrder: (payload: {
    warehouseId: string;
    customerName: string;
    customerContact?: string;
    channel: 'POS' | 'B2B' | 'ONLINE';
    createdBy?: string;
    items: Array<{ productId: string; quantity: number }>;
  }) =>
    requestJson<{ order: CustomerOrder }>(`${BASE}/sales-orders`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getPurchaseRequests: (status?: string) =>
    requestJson<{ requests: PurchaseRequest[] }>(
      `${BASE}/purchase-requests${status ? `?status=${encodeURIComponent(status)}` : ''}`,
    ),

  createPurchaseRequest: (payload: {
    warehouseId: string;
    preferredSupplierId?: string | null;
    requestedBy: string;
    priority: 'URGENT' | 'NORMAL';
    notes?: string;
    items: Array<{ productId: string; requestedQty: number; reason?: string }>;
  }) =>
    requestJson<{ request: PurchaseRequest }>(`${BASE}/purchase-requests`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  convertPurchaseRequest: (id: string, supplierId?: string, actor = 'manager') =>
    requestJson<{ purchaseOrder: PurchaseOrder }>(`${BASE}/purchase-requests/${id}/convert`, {
      method: 'POST',
      body: JSON.stringify({ supplierId, actor }),
    }),

  rejectPurchaseRequest: (id: string) =>
    requestJson<{ request: PurchaseRequest }>(`${BASE}/purchase-requests/${id}/reject`, {
      method: 'POST',
    }),

  upsertManualReorderPolicy: (payload: {
    productId: string;
    warehouseId: string;
    preferredSupplierId?: string | null;
    safetyStock: number;
    reorderPoint: number;
    suggestedOrderQty: number;
    actor?: string;
    notes?: string;
  }) =>
    requestJson<{ recommendation: ReorderSuggestion }>(`${BASE}/reorder-policies/manual`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getSupplierPortalOrders: (supplierId: string) =>
    requestJson<{ supplier: SupplierScorecard; orders: SupplierPortalOrder[] }>(
      `${BASE}/supplier-portal/${supplierId}/orders`,
    ),

  submitSupplierDispatch: (payload: {
    purchaseOrderId: string;
    supplierId: string;
    carrierName: string;
    trackingNumber: string;
    estimatedArrivalDate?: string;
    dispatchedBy?: string;
    notes?: string;
  }) =>
    requestJson<{ dispatch: SupplierDispatch }>(`${BASE}/supplier-portal/dispatch`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
