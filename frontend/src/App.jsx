import { useCallback, useRef, useEffect, useState } from 'react';
import { Menu, X, BellRing, Boxes, ClipboardList, Cpu, LayoutDashboard, Package, RefreshCw, ShoppingBag, ShoppingCart, Truck, UploadCloud, UserCheck, } from 'lucide-react';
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
export function App() {
    const [menuOpen, setMenuOpen] = useState(false);
    const menuButton = useRef(null);
    const closeMenu = () => {
        setMenuOpen(false);
        menuButton.current?.focus();
    };
    const [role, setRole] = useState('manager');
    const [operatorName, setOperatorName] = useState('Operations Lead');
    const [activeTab, setActiveTab] = useState('overview');
    const [horizon, setHorizon] = useState(30);
    const [loading, setLoading] = useState(true);
    const [busyAction, setBusyAction] = useState(null);
    const [connectionError, setConnectionError] = useState(null);
    const [notice, setNotice] = useState(null);
    const [health, setHealth] = useState(null);
    const [summary, setSummary] = useState(null);
    const [warehouses, setWarehouses] = useState([]);
    const [products, setProducts] = useState([]);
    const [inventory, setInventory] = useState([]);
    const [batches, setBatches] = useState([]);
    const [movements, setMovements] = useState([]);
    const [forecasts, setForecasts] = useState([]);
    const [suggestions, setSuggestions] = useState([]);
    const [deadStock, setDeadStock] = useState([]);
    const [deadStockCapital, setDeadStockCapital] = useState(0);
    const [purchaseOrders, setPurchaseOrders] = useState([]);
    const [purchaseRequests, setPurchaseRequests] = useState([]);
    const [salesOrders, setSalesOrders] = useState([]);
    const [suppliers, setSuppliers] = useState([]);
    const [alerts, setAlerts] = useState([]);
    const [transferPrefill, setTransferPrefill] = useState(null);
    const loadAll = useCallback(async (selectedHorizon = horizon) => {
        setConnectionError(null);
        try {
            const [healthRes, sumRes, whRes, prodRes, invRes, batchRes, movRes, fcRes, sugRes, poRes, prRes, soRes, supRes, alRes, dsRes,] = await Promise.all([
                api.getHealth().catch(() => ({ status: 'error', database: 'down', mlService: 'down' })),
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
                api.getDeadStock().catch(() => ({ findings: [], total_locked_capital: 0 })),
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
            setDeadStock(dsRes.findings);
            setDeadStockCapital(dsRes.total_locked_capital);
        }
        catch (err) {
            setConnectionError(err instanceof Error
                ? err.message
                : 'Unable to reach StockPilot API.');
        }
        finally {
            setLoading(false);
        }
    }, [horizon]);
    useEffect(() => {
        loadAll(30);
        // Initial full load only; horizon changes fetch forecasts directly via handleChangeHorizon.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const handleChangeHorizon = async (nextHorizon) => {
        setHorizon(nextHorizon);
        try {
            const fcRes = await api.getForecasts(nextHorizon);
            setForecasts(fcRes.forecasts);
        }
        catch (err) {
            setConnectionError(err instanceof Error ? err.message : 'Failed to load forecasts');
        }
    };
    const handleMutated = async (message) => {
        setNotice(message);
        await loadAll(horizon);
    };
    const handleRefreshForecasts = async () => {
        setBusyAction('forecast');
        setNotice(null);
        try {
            const res = await api.refreshForecasts();
            await handleMutated(`ML forecast refresh completed for ${res.persistedCount} SKU-warehouse pairs.`);
        }
        catch (err) {
            setConnectionError(err instanceof Error ? err.message : 'ML forecast refresh failed');
        }
        finally {
            setBusyAction(null);
        }
    };
    const handleAutoGeneratePos = async () => {
        setBusyAction('autopo');
        setNotice(null);
        try {
            const res = await api.autoGeneratePurchaseOrders();
            await handleMutated(res.createdOrders.length > 0
                ? `Drafted ${res.createdOrders.length} supplier PO(s) covering ${res.itemsCount} SKU(s).`
                : 'No new draft POs needed — open orders already cover SKUs below ROP.');
        }
        catch (err) {
            setConnectionError(err instanceof Error ? err.message : 'Auto PO generation failed');
        }
        finally {
            setBusyAction(null);
        }
    };
    const handleScanAlerts = async () => {
        setBusyAction('alerts');
        setNotice(null);
        try {
            const res = await api.scanAlerts();
            await handleMutated(`Alert scan finished: ${res.createdOrActive} active, ${res.resolved} resolved.`);
        }
        catch (err) {
            setConnectionError(err instanceof Error ? err.message : 'Alert scan failed');
        }
        finally {
            setBusyAction(null);
        }
    };
    const openAlertsCount = alerts.filter((a) => a.status !== 'RESOLVED').length;
    const pendingReqCount = purchaseRequests.filter((r) => r.status === 'PENDING').length;
    const switchRole = (nextRole) => {
        setRole(nextRole);
        if (nextRole === 'sales') {
            setOperatorName('Sales Counter');
            setActiveTab('sales-counter');
        }
        else if (nextRole === 'staff') {
            setOperatorName('Warehouse Staff');
            setActiveTab('staff-replenish');
        }
        else if (nextRole === 'supplier') {
            setOperatorName('Supplier Partner');
            setActiveTab('supplier-portal');
        }
        else {
            setOperatorName('Operations Lead');
            setActiveTab('overview');
        }
    };
    const navByRole = {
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
    return (<div className="app-shell" onKeyDown={(event) => {
        if (menuOpen && event.key === 'Escape') closeMenu();
    }}>
      <header className="topbar">
        <button type="button" className="btn menu-toggle" aria-controls="workspace-menu"
          aria-expanded={menuOpen} aria-label="Workspace menu" ref={menuButton}
          onClick={() => setMenuOpen(!menuOpen)}>
          {menuOpen ? <X aria-hidden="true"/> : <Menu aria-hidden="true"/>}
        </button>
        <h1 className="topbar-title">{pageTitle}</h1>
        <div className="topbar-actions">
          <span className="badge">
            <UserCheck size={14} aria-hidden="true"/>
            <span>{operatorName || role}</span>
          </span>
          <button type="button" className="btn btn-sm" onClick={() => {
            setRole('manager');
            setActiveTab('suppliers');
            setMenuOpen(false);
        }} aria-label={`View ${openAlertsCount} open alerts`}>
            <BellRing size={15} aria-hidden="true"/>
            <span>{openAlertsCount} Alerts</span>
          </button>
          <button type="button" className="btn btn-sm" aria-label="Refresh" disabled={loading} onClick={() => loadAll(horizon)}>
            <RefreshCw size={15} aria-hidden="true"/>
            <span>Refresh</span>
          </button>
        </div>
      </header>

      <aside id="workspace-menu" data-open={menuOpen} className="sidebar" aria-label="Primary navigation">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true">
            <Package size={20}/>
          </div>
          <div>
            <p className="brand-title">StockPilot</p>
            <p className="brand-sub">MSME Supply Chain BI</p>
          </div>
        </div>

        <div style={{
            display: 'grid',
            gap: '0.5rem',
            padding: '0.65rem',
            borderRadius: '10px',
            background: 'var(--surface-alt)',
            border: '1px solid var(--border)',
        }}>
          <div className="field" style={{ minInlineSize: 0 }}>
            <label htmlFor="role-select">Active User Role</label>
            <select id="role-select" value={role} onChange={(e) => switchRole(e.target.value)}>
              <option value="manager">Operations Manager</option>
              <option value="sales">Sales Counter (Orders)</option>
              <option value="staff">Warehouse Staff (Manual)</option>
              <option value="supplier">Supplier Portal</option>
            </select>
          </div>
          <div className="field" style={{ minInlineSize: 0 }}>
            <label htmlFor="operator-name">Acting As</label>
            <input id="operator-name" type="text" value={operatorName} onChange={(e) => setOperatorName(e.target.value)}/>
          </div>
        </div>

        <nav aria-label="Workspace sections">
          <ul className="nav-list">
            {navItems.map((item) => {
            const Icon = item.icon;
            return (<li key={item.id}>
                  <button type="button" className="nav-btn" aria-current={activeTab === item.id ? 'page' : undefined} onClick={() => {
                      setActiveTab(item.id);
                      closeMenu();
                  }}>
                    <Icon size={17} aria-hidden="true"/>
                    <span>{item.label}</span>
                    {item.badge ? <span className="nav-badge">{item.badge}</span> : null}
                  </button>
                </li>);
        })}
          </ul>
        </nav>

        <div className="sidebar-footer">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="hint">DB / ML Health</span>
            <StatusBadge tone={health?.status === 'ok' ? 'ok' : health?.status === 'degraded' ? 'warn' : 'danger'} label={health?.status === 'ok'
            ? 'All Online'
            : health?.status === 'degraded'
                ? 'ML Offline'
                : 'Offline'}/>
          </div>
          <ThemeToggle />
        </div>
      </aside>

      <main className="main-content">
        {connectionError && (<div className="banner banner-danger" role="alert">
            <div>
              <strong>Backend API Unavailable:</strong> {connectionError} Check your connection and try again.
            </div>
            <button type="button" className="btn btn-sm" onClick={() => loadAll(horizon)}>
              Retry Connection
            </button>
          </div>)}

        {notice && (<div className="banner banner-ok" role="status">
            <span>{notice}</span>
            <button type="button" className="btn btn-sm" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </div>)}

        {loading ? (<section className="card" aria-busy="true">
            <p>Loading StockPilot inventory and supply chain telemetry...</p>
          </section>) : (<>
            {activeTab === 'overview' && (<OverviewPage summary={summary} warehouses={warehouses} suggestions={suggestions} alerts={alerts} busyAction={busyAction} onRefreshForecasts={handleRefreshForecasts} onAutoGeneratePos={handleAutoGeneratePos} onScanAlerts={handleScanAlerts} onNavigate={(t) => setActiveTab(t)}/>)}

            {activeTab === 'import' && (<ImportDataPage warehouses={warehouses} suppliers={suppliers} onMutated={handleMutated}/>)}

            {activeTab === 'inventory' && (<InventoryPage inventory={inventory} batches={batches} movements={movements} warehouses={warehouses} products={products} initialTransferPrefill={transferPrefill} onClearPrefill={() => setTransferPrefill(null)} onMutated={handleMutated}/>)}

            {activeTab === 'forecasting' && (<ForecastingPage forecasts={forecasts} suggestions={suggestions} deadStock={deadStock} deadStockCapital={deadStockCapital} horizon={horizon} busyAction={busyAction} onChangeHorizon={handleChangeHorizon} onRefreshForecasts={handleRefreshForecasts} onRebalanceTransfer={(finding) => {
                    if (!finding.transfer_target_warehouse_id)
                        return;
                    setTransferPrefill({
                        productId: finding.product_id,
                        fromWarehouseId: finding.warehouse_id,
                        toWarehouseId: finding.transfer_target_warehouse_id,
                        quantity: finding.suggested_transfer_qty,
                    });
                    setActiveTab('inventory');
                }}/>)}

            {activeTab === 'procurement' && (<ProcurementPage purchaseOrders={purchaseOrders} purchaseRequests={purchaseRequests} suppliers={suppliers} warehouses={warehouses} products={products} busyAction={busyAction} onAutoGeneratePos={handleAutoGeneratePos} onMutated={handleMutated}/>)}

            {activeTab === 'suppliers' && (<SuppliersAlertsPage suppliers={suppliers} alerts={alerts} busyAction={busyAction} onScanAlerts={handleScanAlerts} onMutated={handleMutated}/>)}

            {activeTab === 'sales-counter' && (<SalesCounterPage operatorName={operatorName} warehouses={warehouses} inventory={inventory} salesOrders={salesOrders} onMutated={handleMutated}/>)}

            {activeTab === 'staff-replenish' && (<StaffReplenishmentPage operatorName={operatorName} warehouses={warehouses} products={products} suppliers={suppliers} suggestions={suggestions} purchaseRequests={purchaseRequests} onMutated={handleMutated}/>)}

            {activeTab === 'supplier-portal' && (<SupplierPortalPage operatorName={operatorName} suppliers={suppliers} onMutated={handleMutated}/>)}
          </>)}
      </main>
    </div>);
}
export default App;
