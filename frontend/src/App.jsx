import { useState } from 'react';
import { api } from './api/client';
import { workspaces } from './workspace/workspaces';
import { WorkspaceShell } from './workspace/WorkspaceShell';
import { useWorkspaceData } from './workspace/useWorkspaceData';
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
    const [role, setRole] = useState('manager');
    const [operatorName, setOperatorName] = useState(workspaces.manager.operator);
    const [activeTab, setActiveTab] = useState(workspaces.manager.tabs[0].id);
    const [busyAction, setBusyAction] = useState(null);
    const [notice, setNotice] = useState(null);
    const [transferPrefill, setTransferPrefill] = useState(null);
    const {
        data, loading, connectionError, setConnectionError, refresh, horizon, changeHorizon,
    } = useWorkspaceData();
    const {
        health, summary, warehouses, products, inventory, batches, movements, forecasts,
        suggestions, deadStock, deadStockCapital, purchaseOrders, purchaseRequests,
        salesOrders, suppliers, alerts,
    } = data;

    function switchRole(nextRole) {
        setRole(nextRole);
        setOperatorName(workspaces[nextRole].operator);
        setActiveTab(workspaces[nextRole].tabs[0].id);
        setTransferPrefill(null);
    }

    const handleMutated = async (message) => {
        setNotice(message);
        await refresh();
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
    return (
      <WorkspaceShell
        role={role} switchRole={switchRole} operatorName={operatorName} setOperatorName={setOperatorName}
        activeTab={activeTab} setActiveTab={setActiveTab} health={health}
        counts={{ alerts: openAlertsCount, pending: pendingReqCount }}
        loading={loading} onRefresh={refresh}
      >
        {connectionError && (<div className="banner banner-danger" role="alert">
            <div>
              <strong>Backend API Unavailable:</strong> {connectionError} Check your connection and try again.
            </div>
            <button type="button" className="btn btn-sm" onClick={refresh}>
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
            {activeTab === 'overview' && (<OverviewPage summary={summary} warehouses={warehouses} suggestions={suggestions} alerts={alerts} busyAction={busyAction} onRefreshForecasts={handleRefreshForecasts} onAutoGeneratePos={handleAutoGeneratePos} onScanAlerts={handleScanAlerts} onNavigate={setActiveTab}/>)}

            {activeTab === 'import' && (<ImportDataPage warehouses={warehouses} suppliers={suppliers} onMutated={handleMutated}/>)}

            {activeTab === 'inventory' && (<InventoryPage inventory={inventory} batches={batches} movements={movements} warehouses={warehouses} products={products} initialTransferPrefill={transferPrefill} onClearPrefill={() => setTransferPrefill(null)} onMutated={handleMutated}/>)}

            {activeTab === 'forecasting' && (<ForecastingPage forecasts={forecasts} suggestions={suggestions} deadStock={deadStock} deadStockCapital={deadStockCapital} horizon={horizon} busyAction={busyAction} onChangeHorizon={changeHorizon} onRefreshForecasts={handleRefreshForecasts} onRebalanceTransfer={(finding) => {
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
      </WorkspaceShell>
    );
}
export default App;
