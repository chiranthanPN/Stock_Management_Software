import { Boxes, ClipboardList, Cpu, LayoutDashboard, ShoppingBag, ShoppingCart, Truck, UploadCloud } from 'lucide-react';

// The first tab is the landing page. Visibility here is for navigation only.
export const workspaces = {
    manager: {
        label: 'Operations Manager',
        operator: 'Operations Lead',
        tabs: [
            { id: 'overview', label: 'Overview', icon: LayoutDashboard },
            { id: 'import', label: 'Initial Data Upload', icon: UploadCloud },
            { id: 'inventory', label: 'Inventory & Ledger', icon: Boxes },
            { id: 'forecasting', label: 'ML Forecasts & Dead Stock', icon: Cpu },
            { id: 'procurement', label: 'Purchase Orders', icon: ShoppingCart, badge: 'pending' },
            { id: 'suppliers', label: 'Suppliers & Alerts', icon: Truck, badge: 'alerts' },
        ],
    },
    sales: {
        label: 'Sales Counter (Orders)',
        operator: 'Sales Counter',
        tabs: [
            { id: 'sales-counter', label: 'Sales Counter (POS)', icon: ShoppingBag },
            { id: 'inventory', label: 'Available Stock', icon: Boxes },
        ],
    },
    staff: {
        label: 'Warehouse Staff (Manual)',
        operator: 'Warehouse Staff',
        tabs: [
            { id: 'staff-replenish', label: 'Manual Reorder & Requests', icon: ClipboardList },
            { id: 'inventory', label: 'Inventory & Transfers', icon: Boxes },
            { id: 'import', label: 'Initial Data Upload', icon: UploadCloud },
        ],
    },
    supplier: {
        label: 'Supplier Portal',
        operator: 'Supplier Partner',
        tabs: [
            { id: 'supplier-portal', label: 'Supplier Dispatch Portal', icon: Truck },
        ],
    },
};
