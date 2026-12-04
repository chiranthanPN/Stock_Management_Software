import { Activity, AlertTriangle, Boxes, Cpu, IndianRupee, ShoppingCart, Truck, UploadCloud } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import type {
  AlertItem,
  DashboardSummary,
  ReorderSuggestion,
  Warehouse,
} from '../types/api';
import { formatCurrency, formatNumber, formatPercent } from '../utils/format';

interface OverviewPageProps {
  summary: DashboardSummary | null;
  warehouses: Warehouse[];
  suggestions: ReorderSuggestion[];
  alerts: AlertItem[];
  busyAction: string | null;
  onRefreshForecasts: () => void;
  onAutoGeneratePos: () => void;
  onScanAlerts: () => void;
  onNavigate: (tab: 'import' | 'inventory' | 'forecasting' | 'procurement' | 'suppliers') => void;
}

export function OverviewPage({
  summary,
  warehouses,
  suggestions,
  alerts,
  busyAction,
  onRefreshForecasts,
  onAutoGeneratePos,
  onScanAlerts,
  onNavigate,
}: OverviewPageProps) {
  const maxWhValue = Math.max(1, ...warehouses.map((w) => w.total_value));
  const topReorders = suggestions.filter((s) => s.needs_reorder).slice(0, 6);
  const topAlerts = alerts.filter((a) => a.status !== 'RESOLVED').slice(0, 6);

  return (
    <>
      {warehouses.length === 0 && (
        <section className="card" aria-label="Initial workspace setup">
          <div className="card-header" style={{ marginBlockEnd: 0 }}>
            <div>
              <h2 className="card-title">Welcome to StockPilot — Upload Your Initial Data</h2>
              <p className="hint" style={{ margin: '0.2rem 0 0' }}>
                Your workspace starts empty. Upload CSV spreadsheets or enter your warehouses, suppliers, opening stock, and past sales directly.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onNavigate('import')}
            >
              <UploadCloud size={16} aria-hidden="true" />
              <span>Upload Initial Data</span>
            </button>
          </div>
        </section>
      )}

      <section className="card" aria-label="Quick supply chain actions">
        <div className="card-header" style={{ marginBlockEnd: 0 }}>
          <div>
            <h2 className="card-title">Supply Chain Command Actions</h2>
            <p className="hint" style={{ margin: '0.2rem 0 0' }}>
              Run Scikit-learn demand forecasts, auto-draft supplier POs, or re-evaluate stockout and expiry alerts.
            </p>
          </div>
          <div className="topbar-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busyAction !== null}
              onClick={onRefreshForecasts}
            >
              <Cpu size={16} aria-hidden="true" />
              <span>{busyAction === 'forecast' ? 'Running ML...' : 'Run ML Forecasts'}</span>
            </button>
            <button
              type="button"
              className="btn"
              disabled={busyAction !== null}
              onClick={onAutoGeneratePos}
            >
              <ShoppingCart size={16} aria-hidden="true" />
              <span>{busyAction === 'autopo' ? 'Drafting POs...' : 'Auto-Draft POs'}</span>
            </button>
            <button
              type="button"
              className="btn"
              disabled={busyAction !== null}
              onClick={onScanAlerts}
            >
              <Activity size={16} aria-hidden="true" />
              <span>{busyAction === 'alerts' ? 'Scanning...' : 'Scan Alerts'}</span>
            </button>
          </div>
        </div>
      </section>

      <section className="kpi-grid" aria-label="Key inventory and supply chain metrics">
        <article className="card">
          <div className="kpi-label">Total Inventory Value</div>
          <div className="kpi-value">{formatCurrency(summary?.inventory.total_inventory_value)}</div>
          <div className="kpi-sub">
            <Boxes size={14} aria-hidden="true" /> {formatNumber(summary?.inventory.total_units_on_hand)} units across{' '}
            {formatNumber(summary?.inventory.active_skus)} SKUs
          </div>
        </article>

        <article className="card">
          <div className="kpi-label">30-Day Sales Revenue</div>
          <div className="kpi-value">{formatCurrency(summary?.sales.revenue_30d)}</div>
          <div className="kpi-sub">
            <IndianRupee size={14} aria-hidden="true" /> {formatNumber(summary?.sales.units_sold_30d)} units sold
          </div>
        </article>

        <article className="card">
          <div className="kpi-label">Stockout &amp; Low Stock</div>
          <div className="kpi-value">
            {formatNumber((summary?.alerts.stockout_alerts ?? 0) + (summary?.alerts.low_stock_alerts ?? 0))}
          </div>
          <div className="kpi-sub">
            <AlertTriangle size={14} aria-hidden="true" /> {formatNumber(summary?.alerts.stockout_alerts)} stockouts ·{' '}
            {formatNumber(summary?.alerts.low_stock_alerts)} below ROP
          </div>
        </article>

        <article className="card">
          <div className="kpi-label">Capital at Expiry Risk (≤30d)</div>
          <div className="kpi-value">{formatCurrency(summary?.inventory.expiring_30d_value)}</div>
          <div className="kpi-sub">
            {formatNumber(summary?.alerts.expiry_alerts)} active expiry alerts
          </div>
        </article>

        <article className="card">
          <div className="kpi-label">Open Purchase Orders</div>
          <div className="kpi-value">{formatNumber(summary?.procurement.open_pos)}</div>
          <div className="kpi-sub">
            Committed: {formatCurrency(summary?.procurement.committed_po_value)}
          </div>
        </article>

        <article className="card">
          <div className="kpi-label">Supplier OTIF Rate</div>
          <div className="kpi-value">{formatPercent(summary?.suppliers.avg_otif_rate)}</div>
          <div className="kpi-sub">
            <Truck size={14} aria-hidden="true" /> Avg score: {summary?.suppliers.avg_supplier_score?.toFixed(1) ?? '—'} / 100
          </div>
        </article>
      </section>

      <section className="card" aria-label="Warehouse capital distribution">
        <div className="card-header">
          <h2 className="card-title">Multi-Warehouse Capital Allocation</h2>
          <button type="button" className="btn btn-sm" onClick={() => onNavigate('inventory')}>
            Inspect Inventory
          </button>
        </div>
        <div style={{ display: 'grid', gap: '0.85rem' }}>
          {warehouses.map((wh) => {
            const pct = Math.round((wh.total_value / maxWhValue) * 100);
            return (
              <div key={wh.id}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBlockEnd: '0.3rem', fontSize: '0.875rem' }}>
                  <strong>
                    {wh.code} — {wh.name} ({wh.city})
                  </strong>
                  <span>
                    {formatCurrency(wh.total_value)} · {formatNumber(wh.total_units)} units
                  </span>
                </div>
                <div
                  style={{
                    blockSize: '10px',
                    borderRadius: '999px',
                    background: 'var(--surface-alt)',
                    overflow: 'hidden',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div
                    style={{
                      inlineSize: `${pct}%`,
                      blockSize: '100%',
                      background: 'var(--brand)',
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <div className="split-grid">
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">Priority Reorder Queue</h2>
            <button type="button" className="btn btn-sm" onClick={() => onNavigate('forecasting')}>
              All Suggestions
            </button>
          </div>
          {topReorders.length === 0 ? (
            <p className="hint">No SKUs are currently below their reorder point.</p>
          ) : (
            <div style={{ display: 'grid', gap: '0.65rem' }}>
              {topReorders.map((item) => (
                <div
                  key={`${item.product_id}-${item.warehouse_id}`}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.75rem',
                    padding: '0.6rem 0.75rem',
                    borderRadius: '8px',
                    background: 'var(--surface-alt)',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700 }}>
                      {item.sku} · {item.warehouse_code}
                    </div>
                    <div className="hint">
                      {item.product_name} · Avail {item.available_qty} / ROP {item.reorder_point}
                    </div>
                  </div>
                  <div style={{ textAlign: 'end' }}>
                    <StatusBadge tone="warn" label={`Order ${item.suggested_order_qty}`} />
                    <div className="hint">{item.supplier_code ?? 'No supplier'}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="card">
          <div className="card-header">
            <h2 className="card-title">Active Alerts</h2>
            <button type="button" className="btn btn-sm" onClick={() => onNavigate('suppliers')}>
              Alert Center
            </button>
          </div>
          {topAlerts.length === 0 ? (
            <p className="hint">All inventory and expiry alerts are resolved.</p>
          ) : (
            <div style={{ display: 'grid', gap: '0.65rem' }}>
              {topAlerts.map((al) => (
                <div
                  key={al.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: '0.75rem',
                    padding: '0.6rem 0.75rem',
                    borderRadius: '8px',
                    background: 'var(--surface-alt)',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700 }}>{al.title}</div>
                    <div className="hint">{al.message}</div>
                  </div>
                  <StatusBadge
                    tone={al.severity === 'CRITICAL' ? 'danger' : al.severity === 'HIGH' ? 'warn' : 'neutral'}
                    label={al.severity}
                  />
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
