import { useState } from 'react';
import { ArrowRightLeft, Cpu, Info } from 'lucide-react';
import { ModalDialog } from '../components/ModalDialog';
import { SortableTable, type ColumnDef } from '../components/SortableTable';
import { StatusBadge } from '../components/StatusBadge';
import type { DeadStockFinding, DemandForecast, ReorderSuggestion } from '../types/api';
import { formatCurrency, formatNumber, formatPercent } from '../utils/format';

interface ForecastingPageProps {
  forecasts: DemandForecast[];
  suggestions: ReorderSuggestion[];
  deadStock: DeadStockFinding[];
  deadStockCapital: number;
  horizon: number;
  busyAction: string | null;
  onChangeHorizon: (h: number) => void;
  onRefreshForecasts: () => void;
  onRebalanceTransfer: (finding: DeadStockFinding) => void;
}

export function ForecastingPage({
  forecasts,
  suggestions,
  deadStock,
  deadStockCapital,
  horizon,
  busyAction,
  onChangeHorizon,
  onRefreshForecasts,
  onRebalanceTransfer,
}: ForecastingPageProps) {
  const [selectedRationale, setSelectedRationale] = useState<ReorderSuggestion | null>(null);

  const forecastColumns: ColumnDef<DemandForecast>[] = [
    {
      key: 'sku',
      label: 'SKU',
      type: 'string',
      sortValue: (f) => f.sku,
      render: (f) => (
        <div>
          <strong>{f.sku}</strong>
          <div className="hint">{f.product_name}</div>
        </div>
      ),
    },
    {
      key: 'wh',
      label: 'Warehouse',
      type: 'string',
      sortValue: (f) => f.warehouse_code,
      render: (f) => f.warehouse_code,
    },
    {
      key: 'model',
      label: 'Scikit-learn Model',
      type: 'string',
      sortValue: (f) => f.model_name,
      render: (f) => <span className="badge">{f.model_name}</span>,
    },
    {
      key: 'daily',
      label: 'Pred / Day',
      type: 'number',
      align: 'end',
      sortValue: (f) => f.predicted_daily_demand,
      render: (f) => f.predicted_daily_demand.toFixed(2),
    },
    {
      key: 'total',
      label: `${horizon}d Demand (90% CI)`,
      type: 'number',
      align: 'end',
      sortValue: (f) => f.total_predicted_demand,
      render: (f) => (
        <div>
          <strong>{formatNumber(Math.round(f.total_predicted_demand))}</strong>
          <div className="hint">
            [{Math.round(f.lower_bound_total)} – {Math.round(f.upper_bound_total)}]
          </div>
        </div>
      ),
    },
    {
      key: 'wape',
      label: 'Backtest WAPE',
      type: 'number',
      align: 'end',
      sortValue: (f) => f.wape ?? 99,
      render: (f) => (f.wape !== null ? formatPercent(f.wape) : 'Fallback'),
    },
  ];

  const reorderColumns: ColumnDef<ReorderSuggestion>[] = [
    {
      key: 'sku',
      label: 'SKU · Warehouse',
      type: 'string',
      sortValue: (r) => r.sku,
      render: (r) => (
        <div>
          <strong>
            {r.sku} · {r.warehouse_code}
          </strong>
          <div className="hint">{r.product_name}</div>
        </div>
      ),
    },
    {
      key: 'pos',
      label: 'Inv. Position',
      type: 'number',
      align: 'end',
      sortValue: (r) => r.inventory_position,
      render: (r) => `${r.available_qty} + ${r.on_order_qty} = ${r.inventory_position}`,
    },
    {
      key: 'policy',
      label: 'SS / ROP / EOQ',
      type: 'number',
      align: 'end',
      sortValue: (r) => r.reorder_point,
      render: (r) => `${r.safety_stock} / ${r.reorder_point} / ${r.eoq}`,
    },
    {
      key: 'suggested',
      label: 'Suggested Qty',
      type: 'number',
      align: 'end',
      sortValue: (r) => r.suggested_order_qty,
      render: (r) => (
        <div style={{ display: 'inline-flex', gap: '0.35rem', alignItems: 'center' }}>
          <span className="badge">{r.source ?? 'ML'}</span>
          {r.needs_reorder ? (
            <StatusBadge tone="warn" label={`Order ${r.suggested_order_qty}`} />
          ) : (
            <StatusBadge tone="ok" label="Sufficient" />
          )}
        </div>
      ),
    },
    {
      key: 'why',
      label: 'Math',
      render: (r) => (
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setSelectedRationale(r)}
        >
          <Info size={14} aria-hidden="true" />
          <span>Inspect</span>
        </button>
      ),
    },
  ];

  return (
    <>
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">ML Demand Forecasts (Python + Scikit-learn)</h2>
            <p className="hint" style={{ margin: '0.2rem 0 0' }}>
              Competing HistGradientBoosting, RandomForest, and Ridge models with stockout uncensoring &amp; Croston-SBA fallback.
            </p>
          </div>
          <div className="topbar-actions">
            {[7, 14, 30].map((h) => (
              <button
                key={h}
                type="button"
                className={`btn btn-sm ${horizon === h ? 'btn-primary' : ''}`}
                onClick={() => onChangeHorizon(h)}
              >
                {h}-Day
              </button>
            ))}
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busyAction !== null}
              onClick={onRefreshForecasts}
            >
              <Cpu size={15} aria-hidden="true" />
              <span>{busyAction === 'forecast' ? 'Training...' : 'Re-train Forecasts'}</span>
            </button>
          </div>
        </div>

        <SortableTable
          caption={`Demand forecasts (${horizon}-day horizon)`}
          rows={forecasts}
          rowKey={(f) => f.id}
          columns={forecastColumns}
        />
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Reorder Point &amp; EOQ Optimisation</h2>
        </div>
        <SortableTable
          caption="Inventory optimisation policy and suggested reorder quantities"
          rows={suggestions}
          rowKey={(r) => r.id}
          columns={reorderColumns}
        />
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Dead-Stock &amp; Overstock Working Capital Analyzer</h2>
            <p className="hint" style={{ margin: '0.2rem 0 0' }}>
              Total locked capital identified: <strong>{formatCurrency(deadStockCapital)}</strong>
            </p>
          </div>
        </div>

        {deadStock.length === 0 ? (
          <p className="hint">No dead-stock or overstock exposure detected.</p>
        ) : (
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            {deadStock.map((item) => (
              <div
                key={`${item.product_id}:${item.warehouse_id}`}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.75rem',
                  padding: '0.8rem 0.95rem',
                  borderRadius: '10px',
                  background: 'var(--surface-alt)',
                  border: '1px solid var(--border)',
                }}
              >
                <div style={{ flex: '1 1 280px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <strong>
                      {item.sku} · {item.warehouse_code}
                    </strong>
                    <StatusBadge
                      tone={item.classification === 'DEAD_STOCK' ? 'danger' : 'warn'}
                      label={item.classification}
                    />
                  </div>
                  <div className="hint" style={{ marginBlockStart: '0.2rem' }}>
                    {item.product_name} · {formatNumber(item.on_hand_qty)} units ·{' '}
                    {item.days_since_last_sale}d since last sale ·{' '}
                    {item.days_of_hand ? `${item.days_of_hand}d cover` : 'No recent velocity'}
                  </div>
                  <div style={{ fontSize: '0.85rem', marginBlockStart: '0.3rem' }}>
                    {item.recommended_action}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                  <div style={{ textAlign: 'end' }}>
                    <div className="kpi-label">Locked Capital</div>
                    <strong>{formatCurrency(item.locked_capital)}</strong>
                  </div>
                  {item.transfer_target_warehouse_id && item.suggested_transfer_qty > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => onRebalanceTransfer(item)}
                    >
                      <ArrowRightLeft size={14} aria-hidden="true" />
                      <span>
                        Move {item.suggested_transfer_qty} → {item.transfer_target_warehouse_code}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <ModalDialog
        open={selectedRationale !== null}
        title={
          selectedRationale
            ? `Replenishment Math: ${selectedRationale.sku} (${selectedRationale.warehouse_code})`
            : 'Replenishment Math'
        }
        onClose={() => setSelectedRationale(null)}
      >
        {selectedRationale && (
          <div style={{ display: 'grid', gap: '0.6rem', fontSize: '0.9rem' }}>
            <div>
              <strong>Predicted Daily Demand (d̂):</strong>{' '}
              {selectedRationale.rationale.predicted_daily_demand ?? '—'} units/day (σ_d ={' '}
              {selectedRationale.rationale.demand_std ?? '—'})
            </div>
            <div>
              <strong>Supplier Empirical Lead Time (μ_L ± σ_L):</strong>{' '}
              {selectedRationale.rationale.lead_time_mean_days ?? '—'} ±{' '}
              {selectedRationale.rationale.lead_time_std_days ?? '—'} days
            </div>
            <div>
              <strong>Service Level Z-score:</strong> {selectedRationale.rationale.service_level_z ?? 1.65} (~95%)
            </div>
            <div>
              <strong>Safety Stock (SS):</strong> {selectedRationale.safety_stock} units
            </div>
            <div>
              <strong>Reorder Point (ROP = d̂·μ_L + SS):</strong> {selectedRationale.reorder_point} units
            </div>
            <div>
              <strong>Economic Order Quantity (EOQ):</strong> {selectedRationale.eoq} units
            </div>
            <div>
              <strong>Constraints:</strong> MOQ {selectedRationale.rationale.moq ?? 1}, Pack size{' '}
              {selectedRationale.rationale.pack_size ?? 1}
              {selectedRationale.rationale.shelf_life_capped
                ? ` · Capped at ${selectedRationale.rationale.shelf_life_cap} units due to shelf-life guard`
                : ''}
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setSelectedRationale(null)}
              >
                Close
              </button>
            </div>
          </div>
        )}
      </ModalDialog>
    </>
  );
}
