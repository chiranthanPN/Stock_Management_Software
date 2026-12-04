import { useCallback, useEffect, useState } from 'react';
import {
  BellRing,
  Boxes,
  ClipboardList,
  Cpu,
  LayoutDashboard,
  Package,
  RefreshCw,
  ShoppingBag,
  ShoppingCart,
  Truck,
  UploadCloud,
  UserCheck,
} from 'lucide-react';
import { api } from './api/client';
import { StatusBadge } from './components/StatusBadge';
import { ThemeToggle } from './components/ThemeToggle';
import { ForecastingPage } from './pages/ForecastingPage';
import { ImportDataPage } from './pages/ImportDataPage';
import { InventoryPage } from './pages/InventoryPage';
import { OverviewPage } from './pages/OverviewPage';
import { ProcurementPage } from './pages/ProcurementPage';
import { SalesCounterPage } from './pages/SalesCounterPage';
import { StaffReplenishmentPage } from './pages/StaffReplenishmentPage';
import { SupplierPortalPage } from './pages/SupplierPortalPage';
import { SuppliersAlertsPage } from './pages/SuppliersAlertsPage';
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
  SupplierScorecard,
  SystemHealth,
  Warehouse,
} from './types/api';

type UserRole = 'manager' | 'sales' | 'staff' | 'supplier';
type NavTab =
  | 'overview'
  | 'import'
  | 'inventory'
  | 'forecasting'
  | 'procurement'
  | 'suppliers'
  | 'sales-counter'
  | 'staff-replenish'
  | 'supplier-portal';

export function App() {
  const [role, setRole] = useState<UserRole>('manager');
  const [operatorName, setOperatorName] = useState('Operations Lead');
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [horizon, setHorizon] = useState<number>(30);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [inventory, setInventory] = useState<CentralizedInventoryItem[]>([]);
  const [batches, setBatches] = useState<InventoryBatch[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [forecasts, setForecasts] = useState<DemandForecast[]>([]);
  const [suggestions, setSuggestions] = useState<ReorderSuggestion[]>([]);
  const [deadStock, setDeadStock] = useState<DeadStockFinding[]>([]);
  const [deadStockCapital, setDeadStockCapital] = useState(0);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [purchaseRequests, setPurchaseRequests] = useState<PurchaseRequest[]>([]);
  const [salesOrders, setSalesOrders] = useState<CustomerOrder[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierScorecard[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);

  const [transferPrefill, setTransferPrefill] = useState<{
    productId: string;
    fromWarehouseId: string;
    toWarehouseId: string;
    quantity: number;
  } | null>(null);

  const loadAll = useCallback(async (selectedHorizon = horizon) => {
    setConnectionError(null);
    try {
      const [
        healthRes,
        sumRes,
        whRes,
        prodRes,
        invRes,
        batchRes,
        movRes,
        fcRes,
        sugRes,
        poRes,
        prRes,
        soRes,
        supRes,
        alRes,
      ] = await Promise.all([
        api.getHealth().catch(() => ({ status: 'error' as const, database: 'down' as const, mlService: 'down' as const })),
        api.getDashboardSummary(),
        api.getWarehouses(),
        api.getProducts(),
        api.getInventory(),
        api.getBatches(),
        api.getMovements(75),
        api.getForecasts(selectedHorizon),
        api.getReorderSuggestions(false),
        api.getPurchaseOrders(),
        api.getPurchaseRequests(),
        api.getSalesOrders(40),
        api.getSuppliers(),
        api.getAlerts(),
      ]);

      setHealth(healthRes);
      setSummary(sumRes);
      setWarehouses(whRes.warehouses);
      setProducts(prodRes.products);
      setInventory(invRes.items);
      setBatches(batchRes.batches);
      setMovements(movRes.movements);
      setForecasts(fcRes.forecasts);
      setSuggestions(sugRes.suggestions);
      setPurchaseOrders(poRes.purchaseOrders);
      setPurchaseRequests(prRes.requests);
      setSalesOrders(soRes.orders);
      setSuppliers(supRes.suppliers);
      setAlerts(alRes.alerts);

      // Dead-stock analyzer depends on Python ML service; keep graceful if ML is offline.
      try {
        const dsRes = await api.getDeadStock();
        setDeadStock(dsRes.findings);
        setDeadStockCapital(dsRes.total_locked_capital);
      } catch {
        setDeadStock([]);
        setDeadStockCapital(0);
      }
    } catch (err) {
      setConnectionError(
        err instanceof Error
          ? err.message
          : 'Unable to reach StockPilot API on http://localhost:4000.',
      );
    } finally {
      setLoading(false);
    }
  }, [horizon]);

  useEffect(() => {
    loadAll(horizon);
  }, [loadAll, horizon]);

  const handleMutated = async (message: string) => {
    setNotice(message);
    await loadAll(horizon);
  };

  const handleRefreshForecasts = async () => {
    setBusyAction('forecast');
    setNotice(null);
    try {
      const res = await api.refreshForecasts();
      await handleMutated(
        `ML forecast refresh completed for ${res.persistedCount} SKU-warehouse pairs.`,
      );
    } catch (err) {
      setConnectionError(err instanceof Error ? err.message : 'ML forecast refresh failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAutoGeneratePos = async () => {
    setBusyAction('autopo');
    setNotice(null);
    try {
      const res = await api.autoGeneratePurchaseOrders();
      await handleMutated(
        res.createdOrders.length > 0
          ? `Drafted ${res.createdOrders.length} supplier PO(s) covering ${res.itemsCount} SKU(s).`
          : 'No new draft POs needed — open orders already cover SKUs below ROP.',
      );
    } catch (err) {
      setConnectionError(err instanceof Error ? err.message : 'Auto PO generation failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleScanAlerts = async () => {
    setBusyAction('alerts');
    setNotice(null);
    try {
      const res = await api.scanAlerts();
      await handleMutated(
        `Alert scan finished: ${res.createdOrActive} active, ${res.resolved} resolved.`,
      );
    } catch (err) {
      setConnectionError(err instanceof Error ? err.message : 'Alert scan failed');
    } finally {
      setBusyAction(null);
    }
  };

  const openAlertsCount = alerts.filter((a) => a.status !== 'RESOLVED').length;
  const pendingReqCount = purchaseRequests.filter((r) => r.status === 'PENDING').length;

  const switchRole = (nextRole: UserRole) => {
    setRole(nextRole);
    if (nextRole === 'sales') {
      setOperatorName('Sales Counter');
      setActiveTab('sales-counter');
    } else if (nextRole === 'staff') {
      setOperatorName('Warehouse Staff');
      setActiveTab('staff-replenish');
    } else if (nextRole === 'supplier') {
      setOperatorName('Supplier Partner');
      setActiveTab('supplier-portal');
    } else {
      setOperatorName('Operations Lead');
      setActiveTab('overview');
    }
  };

  const navByRole: Record<
    UserRole,
    Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard; badge?: number }>
  > = {
    manager: [
      { id: 'overview', label: 'Overview', icon: LayoutDashboard },
      { id: 'import', label: 'Initial Data Upload', icon: UploadCloud },
      { id: 'inventory', label: 'Inventory & Ledger', icon: Boxes },
      { id: 'forecasting', label: 'ML Forecasts & Dead Stock', icon: Cpu },
      { id: 'procurement', label: 'Purchase Orders', icon: ShoppingCart, badge: pendingReqCount || undefined },
      { id: 'suppliers', label: 'Suppliers & Alerts', icon: Truck, badge: openAlertsCount || undefined },
    ],
    sales: [
      { id: 'sales-counter', label: 'Sales Counter (POS)', icon: ShoppingBag },
      { id: 'inventory', label: 'Available Stock', icon: Boxes },
    ],
    staff: [
      { id: 'staff-replenish', label: 'Manual Reorder & Requests', icon: ClipboardList },
      { id: 'inventory', label: 'Inventory & Transfers', icon: Boxes },
      { id: 'import', label: 'Initial Data Upload', icon: UploadCloud },
    ],
    supplier: [
      { id: 'supplier-portal', label: 'Supplier Dispatch Portal', icon: Truck },
    ],
  };

  const navItems = navByRole[role];
  const pageTitle = navItems.find((n) => n.id === activeTab)?.label ?? 'StockPilot';

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Primary navigation">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true">
            <Package size={20} />
          </div>
          <div>
            <p className="brand-title">StockPilot</p>
            <p className="brand-sub">MSME Supply Chain BI</p>
          </div>
        </div>

        <div
          style={{
            display: 'grid',
            gap: '0.5rem',
            padding: '0.65rem',
            borderRadius: '10px',
            background: 'var(--surface-alt)',
            border: '1px solid var(--border)',
          }}
        >
          <div className="field" style={{ minInlineSize: 0 }}>
            <label htmlFor="role-select">Active User Role</label>
            <select
              id="role-select"
              value={role}
              onChange={(e) => switchRole(e.target.value as UserRole)}
            >
              <option value="manager">Operations Manager</option>
              <option value="sales">Sales Counter (Orders)</option>
              <option value="staff">Warehouse Staff (Manual)</option>
              <option value="supplier">Supplier Portal</option>
            </select>
          </div>
          <div className="field" style={{ minInlineSize: 0 }}>
            <label htmlFor="operator-name">Acting As</label>
            <input
              id="operator-name"
              type="text"
              value={operatorName}
              onChange={(e) => setOperatorName(e.target.value)}
            />
          </div>
        </div>

        <nav aria-label="Workspace sections">
          <ul className="nav-list">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="nav-btn"
                    aria-current={activeTab === item.id ? 'page' : undefined}
                    onClick={() => setActiveTab(item.id)}
                  >
                    <Icon size={17} aria-hidden="true" />
                    <span>{item.label}</span>
                    {item.badge ? <span className="nav-badge">{item.badge}</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="sidebar-footer">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="hint">DB / ML Health</span>
            <StatusBadge
              tone={health?.status === 'ok' ? 'ok' : health?.status === 'degraded' ? 'warn' : 'danger'}
              label={
                health?.status === 'ok'
                  ? 'All Online'
                  : health?.status === 'degraded'
                    ? 'ML Offline'
                    : 'Offline'
              }
            />
          </div>
          <ThemeToggle />
        </div>
      </aside>

      <header className="topbar">
        <h1 className="topbar-title">{pageTitle}</h1>
        <div className="topbar-actions">
          <span className="badge">
            <UserCheck size={14} aria-hidden="true" />
            <span>{operatorName || role}</span>
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setRole('manager');
              setActiveTab('suppliers');
            }}
            aria-label={`View ${openAlertsCount} open alerts`}
          >
            <BellRing size={15} aria-hidden="true" />
            <span>{openAlertsCount} Alerts</span>
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={loading}
            onClick={() => loadAll(horizon)}
          >
            <RefreshCw size={15} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </header>

      <main className="main-content">
        {connectionError && (
          <div className="banner banner-danger" role="alert">
            <div>
              <strong>Backend API Unavailable:</strong> {connectionError} Start PostgreSQL (`docker compose up -d postgres`), Python ML (`uvicorn app.main:app --port 8000`), and Node API (`npm run dev`).
            </div>
            <button type="button" className="btn btn-sm" onClick={() => loadAll(horizon)}>
              Retry Connection
            </button>
          </div>
        )}

        {notice && (
          <div className="banner banner-ok" role="status">
            <span>{notice}</span>
            <button type="button" className="btn btn-sm" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </div>
        )}

        {loading ? (
          <section className="card" aria-busy="true">
            <p>Loading StockPilot inventory and supply chain telemetry...</p>
          </section>
        ) : (
          <>
            {activeTab === 'overview' && (
              <OverviewPage
                summary={summary}
                warehouses={warehouses}
                suggestions={suggestions}
                alerts={alerts}
                busyAction={busyAction}
                onRefreshForecasts={handleRefreshForecasts}
                onAutoGeneratePos={handleAutoGeneratePos}
                onScanAlerts={handleScanAlerts}
                onNavigate={(t) => setActiveTab(t)}
              />
            )}

            {activeTab === 'import' && (
              <ImportDataPage
                warehouses={warehouses}
                suppliers={suppliers}
                onMutated={handleMutated}
              />
            )}

            {activeTab === 'inventory' && (
              <InventoryPage
                inventory={inventory}
                batches={batches}
                movements={movements}
                warehouses={warehouses}
                products={products}
                initialTransferPrefill={transferPrefill}
                onClearPrefill={() => setTransferPrefill(null)}
                onMutated={handleMutated}
              />
            )}

            {activeTab === 'forecasting' && (
              <ForecastingPage
                forecasts={forecasts}
                suggestions={suggestions}
                deadStock={deadStock}
                deadStockCapital={deadStockCapital}
                horizon={horizon}
                busyAction={busyAction}
                onChangeHorizon={(h) => setHorizon(h)}
                onRefreshForecasts={handleRefreshForecasts}
                onRebalanceTransfer={(finding) => {
                  if (!finding.transfer_target_warehouse_id) return;
                  setTransferPrefill({
                    productId: finding.product_id,
                    fromWarehouseId: finding.warehouse_id,
                    toWarehouseId: finding.transfer_target_warehouse_id,
                    quantity: finding.suggested_transfer_qty,
                  });
                  setActiveTab('inventory');
                }}
              />
            )}

            {activeTab === 'procurement' && (
              <ProcurementPage
                purchaseOrders={purchaseOrders}
                purchaseRequests={purchaseRequests}
                suppliers={suppliers}
                warehouses={warehouses}
                products={products}
                busyAction={busyAction}
                onAutoGeneratePos={handleAutoGeneratePos}
                onMutated={handleMutated}
              />
            )}

            {activeTab === 'suppliers' && (
              <SuppliersAlertsPage
                suppliers={suppliers}
                alerts={alerts}
                busyAction={busyAction}
                onScanAlerts={handleScanAlerts}
                onMutated={handleMutated}
              />
            )}

            {activeTab === 'sales-counter' && (
              <SalesCounterPage
                operatorName={operatorName}
                warehouses={warehouses}
                inventory={inventory}
                salesOrders={salesOrders}
                onMutated={handleMutated}
              />
            )}

            {activeTab === 'staff-replenish' && (
              <StaffReplenishmentPage
                operatorName={operatorName}
                warehouses={warehouses}
                products={products}
                suppliers={suppliers}
                suggestions={suggestions}
                purchaseRequests={purchaseRequests}
                onMutated={handleMutated}
              />
            )}

            {activeTab === 'supplier-portal' && (
              <SupplierPortalPage
                operatorName={operatorName}
                suppliers={suppliers}
                onMutated={handleMutated}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}

export default App;
