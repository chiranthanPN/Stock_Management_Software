import { useState } from 'react';
import { BellRing, Check, Eye } from 'lucide-react';
import { api } from '../api/client';
import { ModalDialog } from '../components/ModalDialog';
import { SortableTable, type ColumnDef } from '../components/SortableTable';
import { StatusBadge } from '../components/StatusBadge';
import type { AlertItem, SupplierScorecard } from '../types/api';
import { formatDateTime, formatPercent } from '../utils/format';

interface SuppliersAlertsPageProps {
  suppliers: SupplierScorecard[];
  alerts: AlertItem[];
  busyAction: string | null;
  onScanAlerts: () => void;
  onMutated: (message: string) => Promise<void>;
}

export function SuppliersAlertsPage({
  suppliers,
  alerts,
  busyAction,
  onScanAlerts,
  onMutated,
}: SuppliersAlertsPageProps) {
  const [alertFilter, setAlertFilter] = useState<'ACTIVE' | 'ALL'>('ACTIVE');
  const [detailLoading, setDetailLoading] = useState(false);
  const [supplierDetail, setSupplierDetail] = useState<Awaited<
    ReturnType<typeof api.getSupplierDetail>
  > | null>(null);

  const visibleAlerts =
    alertFilter === 'ACTIVE'
      ? alerts.filter((a) => a.status !== 'RESOLVED')
      : alerts;

  const openDetail = async (id: string) => {
    setDetailLoading(true);
    try {
      const data = await api.getSupplierDetail(id);
      setSupplierDetail(data);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleAlertAction = async (id: string, status: 'ACKNOWLEDGED' | 'RESOLVED') => {
    await api.updateAlertStatus(id, status);
    await onMutated(`Alert marked ${status}.`);
  };

  const supplierColumns: ColumnDef<SupplierScorecard>[] = [
    {
      key: 'name',
      label: 'Supplier',
      type: 'string',
      sortValue: (s) => s.name,
      render: (s) => (
        <div>
          <strong>{s.name}</strong>
          <div className="hint">
            {s.code} · {s.city} · {s.supplied_skus} SKUs
          </div>
        </div>
      ),
    },
    {
      key: 'score',
      label: 'Score',
      type: 'number',
      align: 'end',
      sortValue: (s) => s.composite_score,
      render: (s) => (
        <StatusBadge
          tone={s.composite_score >= 90 ? 'ok' : s.composite_score >= 78 ? 'warn' : 'danger'}
          label={`${s.composite_score.toFixed(1)} / 100`}
        />
      ),
    },
    {
      key: 'lead',
      label: 'Lead Time (Promised → Actual)',
      type: 'number',
      align: 'end',
      sortValue: (s) => s.avg_actual_lead_time,
      render: (s) =>
        `${s.avg_promised_lead_time.toFixed(1)}d → ${s.avg_actual_lead_time.toFixed(1)}d (±${s.avg_lead_time_std.toFixed(1)}d)`,
    },
    {
      key: 'otif',
      label: 'OTIF %',
      type: 'number',
      align: 'end',
      sortValue: (s) => s.otif_rate,
      render: (s) => formatPercent(s.otif_rate),
    },
    {
      key: 'defect',
      label: 'Defect %',
      type: 'number',
      align: 'end',
      sortValue: (s) => s.defect_rate,
      render: (s) => formatPercent(s.defect_rate),
    },
    {
      key: 'action',
      label: 'Inspect',
      render: (s) => (
        <button
          type="button"
          className="btn btn-sm"
          disabled={detailLoading}
          onClick={() => openDetail(s.id)}
        >
          <Eye size={14} aria-hidden="true" />
          <span>Details</span>
        </button>
      ),
    },
  ];

  return (
    <>
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Supplier Performance &amp; Lead-Time Reliability</h2>
            <p className="hint" style={{ margin: '0.2rem 0 0' }}>
              Empirical lead-time mean and variance (σ_L) feed directly into ML Safety Stock &amp; Reorder Point formulas.
            </p>
          </div>
        </div>

        <SortableTable
          caption="Supplier performance scorecards"
          rows={suppliers}
          rowKey={(s) => s.id}
          columns={supplierColumns}
        />
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Alert Center ({visibleAlerts.length})</h2>
            <p className="hint" style={{ margin: '0.2rem 0 0' }}>
              Stockout, low-stock, FEFO expiry, and dead-stock alerts evaluated automatically by the transactional outbox.
            </p>
          </div>
          <div className="topbar-actions">
            <button
              type="button"
              className={`btn btn-sm ${alertFilter === 'ACTIVE' ? 'btn-primary' : ''}`}
              onClick={() => setAlertFilter('ACTIVE')}
            >
              Active
            </button>
            <button
              type="button"
              className={`btn btn-sm ${alertFilter === 'ALL' ? 'btn-primary' : ''}`}
              onClick={() => setAlertFilter('ALL')}
            >
              All History
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyAction !== null}
              onClick={onScanAlerts}
            >
              <BellRing size={14} aria-hidden="true" />
              <span>{busyAction === 'alerts' ? 'Scanning...' : 'Scan Now'}</span>
            </button>
          </div>
        </div>

        {visibleAlerts.length === 0 ? (
          <p className="hint">No alerts in this view.</p>
        ) : (
          <div style={{ display: 'grid', gap: '0.65rem' }}>
            {visibleAlerts.map((a) => (
              <article
                key={a.id}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '0.75rem',
                  padding: '0.8rem 0.95rem',
                  borderRadius: '10px',
                  background: 'var(--surface-alt)',
                  border: '1px solid var(--border)',
                }}
              >
                <div style={{ flex: '1 1 300px' }}>
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong>{a.title}</strong>
                    <StatusBadge
                      tone={a.severity === 'CRITICAL' ? 'danger' : a.severity === 'HIGH' ? 'warn' : 'neutral'}
                      label={`${a.alert_type} · ${a.severity}`}
                    />
                    <span className="badge">{a.status}</span>
                  </div>
                  <div className="hint" style={{ marginBlockStart: '0.25rem' }}>
                    {a.message}
                  </div>
                </div>
                {a.status !== 'RESOLVED' && (
                  <div style={{ display: 'flex', gap: '0.45rem' }}>
                    {a.status === 'OPEN' && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleAlertAction(a.id, 'ACKNOWLEDGED')}
                      >
                        Acknowledge
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => handleAlertAction(a.id, 'RESOLVED')}
                    >
                      <Check size={14} aria-hidden="true" />
                      <span>Resolve</span>
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <ModalDialog
        open={supplierDetail !== null}
        title={supplierDetail ? `${supplierDetail.supplier.name} (${supplierDetail.supplier.code})` : 'Supplier Detail'}
        onClose={() => setSupplierDetail(null)}
      >
        {supplierDetail && (
          <div style={{ display: 'grid', gap: '0.85rem' }}>
            <div className="hint">
              Contact: {supplierDetail.supplier.contact_email} · {supplierDetail.supplier.phone} · Net{' '}
              {supplierDetail.supplier.payment_terms_days}d terms
            </div>
            <div>
              <strong>Supplied SKUs ({supplierDetail.products.length})</strong>
              <div style={{ display: 'grid', gap: '0.4rem', marginBlockStart: '0.4rem' }}>
                {supplierDetail.products.map((p) => (
                  <div
                    key={p.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '0.85rem',
                      padding: '0.4rem 0.6rem',
                      borderRadius: '6px',
                      background: 'var(--surface-alt)',
                    }}
                  >
                    <span>
                      <strong>{p.sku}</strong> — {p.product_name}
                    </span>
                    <span>
                      Actual {Number(p.effective_lead_time_mean).toFixed(1)}d · OTIF{' '}
                      {formatPercent(Number(p.otif_rate))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <strong>Recent GRNs ({supplierDetail.recentGrns.length})</strong>
              <div style={{ display: 'grid', gap: '0.4rem', marginBlockStart: '0.4rem' }}>
                {supplierDetail.recentGrns.map((g) => (
                  <div
                    key={g.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '0.83rem',
                      padding: '0.35rem 0.6rem',
                      borderRadius: '6px',
                      background: 'var(--surface-alt)',
                    }}
                  >
                    <span>
                      {g.grn_number} ({g.po_number} → {g.warehouse_code})
                    </span>
                    <span>
                      {Number(g.actual_lead_time_days).toFixed(1)}d · {g.on_time ? 'On-Time' : 'Late'} ·{' '}
                      {g.in_full ? 'In-Full' : 'Short'} · {formatDateTime(g.received_at)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <div className="dialog-actions">
              <button type="button" className="btn btn-primary" onClick={() => setSupplierDetail(null)}>
                Close
              </button>
            </div>
          </div>
        )}
      </ModalDialog>
    </>
  );
}
