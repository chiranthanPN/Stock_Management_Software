import { api } from '../api/client';

export const emptyWorkspace = {
    health: null, summary: null, warehouses: [], products: [], inventory: [],
    batches: [], movements: [], forecasts: [], suggestions: [], purchaseOrders: [],
    purchaseRequests: [], salesOrders: [], suppliers: [], alerts: [],
    deadStock: [], deadStockCapital: 0,
};

// Keep response names beside their endpoints so adding a request cannot
// shift a positional Promise.all result into the wrong page.
export async function loadWorkspace(horizon) {
    const requests = {
        health: api.getHealth().catch(() => ({ status: 'error', database: 'down', mlService: 'down' })),
        summary: api.getDashboardSummary(),
        warehouses: api.getWarehouses().then(r => r.warehouses),
        products: api.getProducts().then(r => r.products),
        inventory: api.getInventory().then(r => r.items),
        batches: api.getBatches().then(r => r.batches),
        movements: api.getMovements(75).then(r => r.movements),
        forecasts: api.getForecasts(horizon).then(r => r.forecasts),
        suggestions: api.getReorderSuggestions(false).then(r => r.suggestions),
        purchaseOrders: api.getPurchaseOrders().then(r => r.purchaseOrders),
        purchaseRequests: api.getPurchaseRequests().then(r => r.requests),
        salesOrders: api.getSalesOrders(40).then(r => r.orders),
        suppliers: api.getSuppliers().then(r => r.suppliers),
        alerts: api.getAlerts().then(r => r.alerts),
        analysis: api.getDeadStock().catch(() => ({ findings: [], total_locked_capital: 0 })),
    };
    const entries = await Promise.all(
        Object.entries(requests).map(async ([key, request]) => [key, await request])
    );
    const { analysis, ...data } = Object.fromEntries(entries);
    return { ...data, deadStock: analysis.findings, deadStockCapital: analysis.total_locked_capital };
}
