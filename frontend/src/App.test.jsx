import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
function mockApiResponses() {
    const responses = {
        '/api/v1/health/details': { status: 'ok', database: 'up', mlService: 'up' },
        '/api/v1/dashboard/summary': {
            inventory: {
                active_skus: 14,
                total_units_on_hand: 3850,
                total_inventory_value: 412500,
                expiring_30d_value: 14200,
            },
            alerts: {
                open_alerts: 3,
                stockout_alerts: 1,
                low_stock_alerts: 1,
                expiry_alerts: 1,
                dead_stock_alerts: 0,
            },
            procurement: { open_pos: 2, committed_po_value: 18500 },
            suppliers: { avg_otif_rate: 0.91, avg_supplier_score: 88.4 },
            sales: { units_sold_30d: 4200, revenue_30d: 615000 },
        },
        '/api/v1/warehouses': {
            warehouses: [
                {
                    id: 'w1',
                    code: 'BLR-01',
                    name: 'Bengaluru Central Hub',
                    city: 'Bengaluru',
                    state: 'KA',
                    capacity_units: 80000,
                    total_units: 1800,
                    total_value: 210000,
                },
            ],
        },
        '/api/v1/products': {
            products: [
                {
                    id: 'p1',
                    sku: 'BEV-101',
                    name: 'Cold Brew Coffee Can 250ml',
                    category: 'Beverages',
                    unit_of_measure: 'unit',
                    unit_cost: 48,
                    selling_price: 85,
                    shelf_life_days: 90,
                    abc_class: 'A',
                    xyz_class: 'X',
                    total_on_hand: 150,
                },
            ],
        },
        '/api/v1/inventory': {
            items: [
                {
                    product_id: 'p1',
                    sku: 'BEV-101',
                    product_name: 'Cold Brew Coffee Can 250ml',
                    category: 'Beverages',
                    unit_of_measure: 'unit',
                    unit_cost: 48,
                    selling_price: 85,
                    shelf_life_days: 90,
                    abc_class: 'A',
                    xyz_class: 'X',
                    warehouse_id: 'w1',
                    warehouse_code: 'BLR-01',
                    warehouse_name: 'Bengaluru Central Hub',
                    on_hand_qty: 95,
                    reserved_qty: 0,
                    available_qty: 95,
                    on_order_qty: 120,
                    inventory_position: 215,
                    stock_value: 4560,
                    nearest_expiry_date: '2026-12-22',
                    safety_stock: 42,
                    reorder_point: 170,
                    eoq: 320,
                    suggested_order_qty: 0,
                    days_of_cover: 3.1,
                    needs_reorder: false,
                    predicted_daily_demand: 30.5,
                    model_name: 'hist_gradient_boosting',
                },
            ],
        },
        '/api/v1/inventory/batches': { batches: [] },
        '/api/v1/inventory/movements?limit=75': { movements: [] },
        '/api/v1/forecasts?horizon=30': { forecasts: [] },
        '/api/v1/reorder-suggestions?onlyNeeded=false': { suggestions: [] },
        '/api/v1/purchase-orders': { purchaseOrders: [] },
        '/api/v1/purchase-requests': { requests: [] },
        '/api/v1/sales-orders?limit=40': { orders: [] },
        '/api/v1/suppliers': { suppliers: [] },
        '/api/v1/alerts': { alerts: [] },
        '/api/v1/dead-stock': { findings: [], total_locked_capital: 0 },
    };
    vi.stubGlobal('fetch', vi.fn(async (input) => {
        const url = String(input);
        const body = responses[url] ?? {};
        return new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    }));
}
describe('StockPilot Frontend App', () => {
    beforeEach(() => {
        mockApiResponses();
    });
    it('renders executive KPIs and navigates to Inventory sortable table & modal dialog', async () => {
        render(<App />);
        await waitFor(() => {
            expect(screen.getByText('Total Inventory Value')).toBeInTheDocument();
        });
        expect(screen.getByText('All Online')).toBeInTheDocument();
        const menu = screen.getByRole('button', { name: 'Workspace menu' });
        expect(menu).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(menu);
        expect(menu).toHaveAttribute('aria-expanded', 'true');
        fireEvent.click(screen.getByRole('button', { name: /Inventory & Ledger/i }));
        await waitFor(() => {
            expect(screen.getByText('BEV-101')).toBeInTheDocument();
        });
        expect(menu).toHaveAttribute('aria-expanded', 'false');
        const sort = screen.getByLabelText('Sort by');
        const sku = Array.from(sort.options).find(option => option.text === 'SKU');
        fireEvent.change(sort, { target: { value: sku.value } });
        fireEvent.click(screen.getByRole('button', { name: 'Reverse sort order' }));
        const skuSortBtn = screen.getByRole('button', { name: /SKU/i });
        expect(skuSortBtn.closest('th')).toHaveAttribute('aria-sort', 'descending');
        fireEvent.click(skuSortBtn);
        expect(skuSortBtn.closest('th')).toHaveAttribute('aria-sort', 'ascending');
        fireEvent.click(screen.getByRole('button', { name: /Record Movement/i }));
        expect(screen.getByRole('heading', { name: 'Record Inventory Movement' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
        fireEvent.click(screen.getByRole('button', { name: /Initial Data Upload/i }));
        expect(screen.getByRole('heading', { name: /Upload Your Initial Inventory & Supply Chain CSVs/i })).toBeInTheDocument();
        const roleSelect = screen.getByLabelText(/Active User Role/i);
        fireEvent.change(roleSelect, { target: { value: 'sales' } });
        expect(screen.getByRole('heading', { name: /Customer Order Checkout/i })).toBeInTheDocument();
        fireEvent.change(roleSelect, { target: { value: 'staff' } });
        expect(screen.getByRole('heading', { name: /Set Manual Reorder Policy/i })).toBeInTheDocument();
        fireEvent.change(roleSelect, { target: { value: 'supplier' } });
        expect(screen.getByRole('heading', { name: /Supplier Fulfillment & Dispatch Portal/i })).toBeInTheDocument();
    });
});
