import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Truck } from 'lucide-react';
import { api } from '../api/client';
import { ModalDialog } from '../components/ModalDialog';
import { StatusBadge } from '../components/StatusBadge';
import type { SupplierPortalOrder, SupplierScorecard } from '../types/api';
import { formatCurrency, formatDate, formatDateTime } from '../utils/format';

interface SupplierPortalPageProps {
  operatorName: string;
  suppliers: SupplierScorecard[];
  onMutated: (message: string) => Promise<void>;
}

export function SupplierPortalPage({
  operatorName,
  suppliers,
  onMutated,
}: SupplierPortalPageProps) {
  const [supplierId, setSupplierId] = useState(suppliers[0]?.id ?? '');
  const [orders, setOrders] = useState<SupplierPortalOrder[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [dispatchPo, setDispatchPo] = useState<SupplierPortalOrder | null>(null);
  const [carrierName, setCarrierName] = useState('');
  const [trackingNumber, setTrackingNumber] = useState('');
  const [etaDate, setEtaDate] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const activeSupplierId = supplierId || suppliers[0]?.id || '';

  const loadOrders = useCallback(async (id: string) => {
    if (!id) {
      setOrders([]);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.getSupplierPortalOrders(id);
      setOrders(res.orders);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load supplier orders');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOrders(activeSupplierId);
  }, [activeSupplierId, loadOrders]);

  const handleDispatchSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!dispatchPo) return;
    setErrorMsg(null);
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.reportValidity();
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.submitSupplierDispatch({
        purchaseOrderId: dispatchPo.id,
        supplierId: activeSupplierId,
        carrierName: carrierName.trim(),
        trackingNumber: trackingNumber.trim(),
        estimatedArrivalDate: etaDate || undefined,
        dispatchedBy: operatorName || 'supplier-portal',
        notes: notes.trim() || undefined,
      });
      setDispatchPo(null);
      setCarrierName('');
      setTrackingNumber('');
      setEtaDate('');
      setNotes('');
      await loadOrders(activeSupplierId);
      await onMutated(
        `Submitted dispatch notice ${res.dispatch.dispatch_number} for ${dispatchPo.po_number}.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to submit dispatch');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Supplier Fulfillment &amp; Dispatch Portal</h2>
            <p className="hint" style={{ margin: '0.2rem 0 0' }}>
              Suppliers view approved/sent Purchase Orders addressed to them and submit shipment tracking (ASN) and updated ETAs.
            </p>
          </div>
          <div className="field" style={{ minInlineSize: '250px' }}>
            <label htmlFor="sp-sup-select">Acting as Supplier</label>
            <select
              id="sp-sup-select"
              value={activeSupplierId}
              onChange={(e) => setSupplierId(e.target.value)}
            >
              {suppliers.length === 0 ? (
                <option value="">No suppliers available</option>
              ) : (
                suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} — {s.name}
                  </option>
                ))
              )}
            </select>
          </div>
        </div>

        {errorMsg && (
          <div className="banner banner-danger" role="alert" style={{ marginBlockEnd: '1rem' }}>
            {errorMsg}
          </div>
        )}

        {loading ? (
          <p className="hint">Loading purchase orders for supplier...</p>
        ) : orders.length === 0 ? (
          <p className="hint">No approved or sent purchase orders found for this supplier.</p>
        ) : (
          <div style={{ display: 'grid', gap: '0.9rem' }}>
            {orders.map((po) => (
              <article
                key={po.id}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: '10px',
                  padding: '0.95rem 1.05rem',
                  background: 'var(--surface-alt)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.75rem',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <strong>{po.po_number}</strong>
                      <StatusBadge
                        tone={po.status === 'RECEIVED' ? 'ok' : po.status === 'SENT' ? 'warn' : 'neutral'}
                        label={po.status}
                      />
                    </div>
                    <div className="hint" style={{ marginBlockStart: '0.2rem' }}>
                      Ship To: <strong>{po.warehouse_name}</strong> ({po.warehouse_city}) · Requested ETA:{' '}
                      {formatDate(po.expected_delivery_date)}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                    <strong>{formatCurrency(po.total_amount, true)}</strong>
                    {['APPROVED', 'SENT', 'PARTIALLY_RECEIVED'].includes(po.status) && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          setEtaDate(po.expected_delivery_date ?? '');
                          setDispatchPo(po);
                        }}
                      >
                        <Truck size={14} aria-hidden="true" />
                        <span>Submit Dispatch (ASN)</span>
                      </button>
                    )}
                  </div>
                </div>

                <div style={{ marginBlockStart: '0.7rem', display: 'grid', gap: '0.35rem' }}>
                  {po.items.map((it) => (
                    <div
                      key={it.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: '0.85rem',
                        padding: '0.35rem 0.6rem',
                        borderRadius: '6px',
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                      }}
                    >
                      <span>
                        <strong>{it.sku}</strong> — {it.product_name}
                      </span>
                      <span>
                        Ordered: {it.ordered_qty} · Received: {it.received_qty}
                      </span>
                    </div>
                  ))}
                </div>

                {po.dispatches.length > 0 && (
                  <div style={{ marginBlockStart: '0.65rem', display: 'grid', gap: '0.3rem' }}>
                    <div className="kpi-label">Submitted Dispatches</div>
                    {po.dispatches.map((d) => (
                      <div key={d.id} className="hint">
                        <strong>{d.dispatch_number}</strong> · {d.carrier_name} ({d.tracking_number}) · ETA:{' '}
                        {formatDate(d.estimated_arrival_date)} · Sent {formatDateTime(d.dispatched_at)}
                      </div>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <ModalDialog
        open={dispatchPo !== null}
        title={dispatchPo ? `Submit Dispatch Notice: ${dispatchPo.po_number}` : 'Submit Dispatch'}
        onClose={() => setDispatchPo(null)}
      >
        <form onSubmit={handleDispatchSubmit} noValidate>
          <div style={{ display: 'grid', gap: '0.85rem' }}>
            <div className="field">
              <label htmlFor="asn-carrier">Carrier / Logistics Partner *</label>
              <input
                id="asn-carrier"
                required
                value={carrierName}
                onChange={(e) => setCarrierName(e.target.value)}
                placeholder="e.g. Delhivery Freight / BlueDart"
              />
              <span className="error-msg">Carrier name is required.</span>
            </div>
            <div className="field">
              <label htmlFor="asn-track">Tracking / Waybill Number *</label>
              <input
                id="asn-track"
                required
                value={trackingNumber}
                onChange={(e) => setTrackingNumber(e.target.value)}
                placeholder="e.g. AWB-9823410"
              />
              <span className="error-msg">Tracking number is required.</span>
            </div>
            <div className="field">
              <label htmlFor="asn-eta">Estimated Arrival Date</label>
              <input
                id="asn-eta"
                type="date"
                value={etaDate}
                onChange={(e) => setEtaDate(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="asn-notes">Dispatch Notes</label>
              <input
                id="asn-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Vehicle number or pallet count"
              />
            </div>
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setDispatchPo(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Submitting...' : 'Confirm Dispatch'}
              </button>
            </div>
          </div>
        </form>
      </ModalDialog>
    </>
  );
}
