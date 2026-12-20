const origin = (import.meta.env.VITE_API_URL ?? '').trim().replace(/\/+$/, '');
const BASE = `${origin}/api/v1`;
export class ApiClientError extends Error {
    status;
    details;
    constructor(status, message, details) {
        super(message);
        this.status = status;
        this.details = details;
    }
}
async function requestJson(url, init) {
    const res = await fetch(url, {
        headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
        ...init,
    });
    const text = await res.text();
    let data = {};
    if (text) {
        try {
            data = JSON.parse(text);
        }
        catch {
            throw new ApiClientError(res.status, `Backend API returned a non-JSON response (HTTP ${res.status}). Check that the API server is running.`);
        }
    }
    if (!res.ok) {
        const errObj = data?.error;
        throw new ApiClientError(res.status, errObj?.message ?? `Request failed with status ${res.status}`, errObj?.details);
    }
    return data;
}
export const api = {
    getHealth: () => requestJson(`${BASE}/health/details`),
    getDashboardSummary: () => requestJson(`${BASE}/dashboard/summary`),
    getWarehouses: () => requestJson(`${BASE}/warehouses`),
    getProducts: () => requestJson(`${BASE}/products`),
    getInventory: (params) => {
        const qs = new URLSearchParams();
        if (params?.warehouseId)
            qs.set('warehouseId', params.warehouseId);
        if (params?.category)
            qs.set('category', params.category);
        if (params?.search)
            qs.set('search', params.search);
        if (params?.lowStockOnly)
            qs.set('lowStockOnly', 'true');
        const query = qs.toString();
        return requestJson(`${BASE}/inventory${query ? `?${query}` : ''}`);
    },
    getBatches: (warehouseId) => requestJson(`${BASE}/inventory/batches${warehouseId ? `?warehouseId=${encodeURIComponent(warehouseId)}` : ''}`),
    getMovements: (limit = 75) => requestJson(`${BASE}/inventory/movements?limit=${limit}`),
    recordMovement: (payload) => requestJson(`${BASE}/inventory/movements`, {
        method: 'POST',
        body: JSON.stringify(payload),
    }),
    transferStock: (payload) => requestJson(`${BASE}/inventory/transfers`, {
        method: 'POST',
        body: JSON.stringify(payload),
    }),
    refreshForecasts: () => requestJson(`${BASE}/forecasts/refresh`, {
        method: 'POST',
        body: JSON.stringify({}),
    }),
    getForecasts: (horizon = 30) => requestJson(`${BASE}/forecasts?horizon=${horizon}`),
    getReorderSuggestions: (onlyNeeded = false) => requestJson(`${BASE}/reorder-suggestions?onlyNeeded=${onlyNeeded}`),
    getDeadStock: () => requestJson(`${BASE}/dead-stock`),
    getPurchaseOrders: (status) => requestJson(`${BASE}/purchase-orders${status && status !== 'ALL' ? `?status=${encodeURIComponent(status)}` : ''}`),
    createPurchaseOrder: (payload) => requestJson(`${BASE}/purchase-orders`, {
        method: 'POST',
        body: JSON.stringify(payload),
    }),
    autoGeneratePurchaseOrders: () => requestJson(`${BASE}/purchase-orders/auto-generate`, {
        method: 'POST',
        body: JSON.stringify({}),
    }),
    transitionPurchaseOrder: (id, targetStatus) => requestJson(`${BASE}/purchase-orders/${id}/transition`, {
        method: 'POST',
        body: JSON.stringify({ targetStatus }),
    }),
    receivePurchaseOrder: (id, payload) => requestJson(`${BASE}/purchase-orders/${id}/receive`, {
        method: 'POST',
        body: JSON.stringify(payload),
    }),
    getSuppliers: () => requestJson(`${BASE}/suppliers`),
    getSupplierDetail: (id) => requestJson(`${BASE}/suppliers/${id}/performance`),
    getAlerts: (status) => requestJson(`${BASE}/alerts${status && status !== 'ALL' ? `?status=${encodeURIComponent(status)}` : ''}`),
    scanAlerts: () => requestJson(`${BASE}/alerts/scan`, { method: 'POST' }),
    updateAlertStatus: (id, status) => requestJson(`${BASE}/alerts/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
    }),
    getImportTemplateUrl: (kind) => `${BASE}/import/template/${kind}`,
    importCsvFiles: (payload) => requestJson(`${BASE}/import/csv`, {
        method: 'POST',
        body: JSON.stringify(payload),
    }),
    importBundle: (payload) => requestJson(`${BASE}/import/bundle`, {
        method: 'POST',
        body: JSON.stringify(payload),
    }),
    resetAllData: () => requestJson(`${BASE}/admin/reset`, {
        method: 'DELETE',
    }),
    getSalesOrders: (limit = 40) => requestJson(`${BASE}/sales-orders?limit=${limit}`),
    createSalesOrder: (payload) => requestJson(`${BASE}/sales-orders`, {
        method: 'POST',
        body: JSON.stringify(payload),
    }),
    getPurchaseRequests: (status) => requestJson(`${BASE}/purchase-requests${status ? `?status=${encodeURIComponent(status)}` : ''}`),
    createPurchaseRequest: (payload) => requestJson(`${BASE}/purchase-requests`, {
        method: 'POST',
        body: JSON.stringify(payload),
    }),
    convertPurchaseRequest: (id, supplierId, actor = 'manager') => requestJson(`${BASE}/purchase-requests/${id}/convert`, {
        method: 'POST',
        body: JSON.stringify({ supplierId, actor }),
    }),
    rejectPurchaseRequest: (id) => requestJson(`${BASE}/purchase-requests/${id}/reject`, {
        method: 'POST',
    }),
    upsertManualReorderPolicy: (payload) => requestJson(`${BASE}/reorder-policies/manual`, {
        method: 'PUT',
        body: JSON.stringify(payload),
    }),
    getSupplierPortalOrders: (supplierId) => requestJson(`${BASE}/supplier-portal/${supplierId}/orders`),
    submitSupplierDispatch: (payload) => requestJson(`${BASE}/supplier-portal/dispatch`, {
        method: 'POST',
        body: JSON.stringify(payload),
    }),
};
