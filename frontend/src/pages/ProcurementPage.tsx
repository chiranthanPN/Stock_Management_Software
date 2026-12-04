import { useState, type FormEvent } from 'react';
import { Check, PackageCheck, Plus, Send, Sparkles } from 'lucide-react';
import { api } from '../api/client';
import { ModalDialog } from '../components/ModalDialog';
import { StatusBadge } from '../components/StatusBadge';
import type {
  Product,
  PurchaseOrder,
  PurchaseRequest,
  SupplierScorecard,
  Warehouse,
} from '../types/api';
import { formatCurrency, formatDate } from '../utils/format';

interface ProcurementPageProps {
  purchaseOrders: PurchaseOrder[];
  purchaseRequests: PurchaseRequest[];
  suppliers: SupplierScorecard[];
  warehouses: Warehouse[];
  products: Product[];
  busyAction: string | null;
  onAutoGeneratePos: () => void;
  onMutated: (message: string) => Promise<void>;
}

export function ProcurementPage({
  purchaseOrders,
  purchaseRequests,
  suppliers,
  warehouses,
  products,
  busyAction,
  onAutoGeneratePos,
  onMutated,
}: ProcurementPageProps) {
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [createOpen, setCreateOpen] = useState(false);
  const [receivingPo, setReceivingPo] = useState<PurchaseOrder | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Manual PO creation state
  const [poSupplierId, setPoSupplierId] = useState(suppliers[0]?.id ?? '');
  const [poWarehouseId, setPoWarehouseId] = useState(warehouses[0]?.id ?? '');
  const [poProductId, setPoProductId] = useState(products[0]?.id ?? '');
  const [poQty, setPoQty] = useState('40');
  const [poNotes, setPoNotes] = useState('');

  // GRN receiving form state (keyed by product_id)
  const [grnLines, setGrnLines] = useState<
    Record<string, { acceptedQty: number; rejectedQty: number; batchNumber: string; expiryDate: string }>
  >({});

  const visibleOrders =
    statusFilter === 'ALL'
      ? purchaseOrders
      : purchaseOrders.filter((po) => po.status === statusFilter);

  const openReceiveModal = (po: PurchaseOrder) => {
    const initial: typeof grnLines = {};
    for (const item of po.items) {
      const remaining = Math.max(0, item.ordered_qty - item.received_qty);
      initial[item.product_id] = {
        acceptedQty: remaining,
        rejectedQty: 0,
        batchNumber: `${item.sku}-${po.po_number.slice(-4)}`,
        expiryDate: '',
      };
    }
    setGrnLines(initial);
    setErrorMsg(null);
    setReceivingPo(po);
  };

  const handleTransition = async (poId: string, target: 'APPROVED' | 'SENT' | 'CANCELLED') => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await api.transitionPurchaseOrder(poId, target);
      await onMutated(`Purchase order updated to ${target}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Transition failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreatePo = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.reportValidity();
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.createPurchaseOrder({
        supplierId: poSupplierId || suppliers[0]?.id,
        warehouseId: poWarehouseId || warehouses[0]?.id,
        notes: poNotes.trim() || undefined,
        items: [{ productId: poProductId || products[0]?.id, orderedQty: Number(poQty) }],
      });
      setCreateOpen(false);
      await onMutated(`Created manual Purchase Order ${res.purchaseOrder.po_number}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create PO');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReceiveGrn = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!receivingPo) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const payloadItems = receivingPo.items.map((it) => {
        const entry = grnLines[it.product_id];
        return {
          productId: it.product_id,
          acceptedQty: entry?.acceptedQty ?? 0,
          rejectedQty: entry?.rejectedQty ?? 0,
          batchNumber: entry?.batchNumber || undefined,
          expiryDate: entry?.expiryDate ? entry.expiryDate : undefined,
        };
      });
      const res = await api.receivePurchaseOrder(receivingPo.id, {
        receivedBy: 'warehouse-operator',
        items: payloadItems,
      });
      setReceivingPo(null);
      await onMutated(
        `Recorded ${res.grnNumber} (${res.poStatus}) and updated supplier lead-time & OTIF metrics.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to record GRN');
    } finally {
      setSubmitting(false);
    }
  };

  const statusTone = (status: PurchaseOrder['status']) => {
    if (status === 'RECEIVED') return 'ok';
    if (status === 'CANCELLED') return 'danger';
    if (status === 'DRAFT' || status === 'PARTIALLY_RECEIVED') return 'warn';
    return 'neutral';
  };

  const pendingRequests = purchaseRequests.filter((r) => r.status === 'PENDING');

  const handleConvertRequest = async (req: PurchaseRequest) => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await api.convertPurchaseRequest(
        req.id,
        req.preferred_supplier_id ?? suppliers[0]?.id,
      );
      await onMutated(
        `Converted ${req.request_number} into Draft PO ${res.purchaseOrder.po_number}.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to convert request');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRejectRequest = async (reqId: string) => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await api.rejectPurchaseRequest(reqId);
      await onMutated('Marked purchase request as REJECTED.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reject request');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      {pendingRequests.length > 0 && (
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                Pending Staff Replenishment Requests ({pendingRequests.length})
              </h2>
              <p className="hint" style={{ margin: '0.2rem 0 0' }}>
                Human-submitted requests from Warehouse Staff ready to convert into Purchase Orders.
              </p>
            </div>
          </div>
          <div style={{ display: 'grid', gap: '0.65rem' }}>
            {pendingRequests.map((req) => (
              <div
                key={req.id}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '0.75rem',
                  padding: '0.75rem 0.9rem',
                  borderRadius: '8px',
                  background: 'var(--surface-alt)',
                  border: '1px solid var(--border)',
                }}
              >
                <div>
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong>{req.request_number}</strong>
                    <StatusBadge
                      tone={req.priority === 'URGENT' ? 'danger' : 'warn'}
                      label={req.priority}
                    />
                    <span className="hint">
                      {req.warehouse_code} · Requested by {req.requested_by}
                    </span>
                  </div>
                  <div className="hint" style={{ marginBlockStart: '0.2rem' }}>
                    {req.items.map((it) => `${it.sku} × ${it.requested_qty}`).join(', ')}
                    {req.notes ? ` · "${req.notes}"` : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={submitting}
                    onClick={() => handleConvertRequest(req)}
                  >
                    <Check size={14} aria-hidden="true" />
                    <span>Convert to PO</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={submitting}
                    onClick={() => handleRejectRequest(req.id)}
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Purchase Orders &amp; Goods Receipt (GRN)</h2>
            <p className="hint" style={{ margin: '0.2rem 0 0' }}>
              Auto-drafted orders group SKUs below ROP by preferred supplier; GRNs update FEFO batches and supplier OTIF.
            </p>
          </div>
          <div className="topbar-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyAction !== null}
              onClick={onAutoGeneratePos}
            >
              <Sparkles size={15} aria-hidden="true" />
              <span>{busyAction === 'autopo' ? 'Drafting...' : 'Auto-Draft from ML'}</span>
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                setErrorMsg(null);
                setPoSupplierId(suppliers[0]?.id ?? '');
                setPoWarehouseId(warehouses[0]?.id ?? '');
                setPoProductId(products[0]?.id ?? '');
                setCreateOpen(true);
              }}
            >
              <Plus size={15} aria-hidden="true" />
              <span>New Purchase Order</span>
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', marginBlockEnd: '1rem' }}>
          {['ALL', 'DRAFT', 'APPROVED', 'SENT', 'PARTIALLY_RECEIVED', 'RECEIVED'].map((st) => (
            <button
              key={st}
              type="button"
              className={`btn btn-sm ${statusFilter === st ? 'btn-primary' : ''}`}
              onClick={() => setStatusFilter(st)}
            >
              {st}
            </button>
          ))}
        </div>

        {errorMsg && (
          <div className="banner banner-danger" role="alert" style={{ marginBlockEnd: '1rem' }}>
            {errorMsg}
          </div>
        )}

        {visibleOrders.length === 0 ? (
          <p className="hint">No purchase orders match the selected status.</p>
        ) : (
          <div style={{ display: 'grid', gap: '0.9rem' }}>
            {visibleOrders.map((po) => (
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
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
                      <strong>{po.po_number}</strong>
                      <StatusBadge tone={statusTone(po.status)} label={po.status} />
                      {po.auto_generated && <span className="badge">ML Auto-Generated</span>}
                    </div>
                    <div className="hint" style={{ marginBlockStart: '0.2rem' }}>
                      Supplier: <strong>{po.supplier_name}</strong> · Destination:{' '}
                      <strong>{po.warehouse_code}</strong> · ETA: {formatDate(po.expected_delivery_date)}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                    <strong>{formatCurrency(po.total_amount, true)}</strong>
                    {po.status === 'DRAFT' && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={submitting}
                        onClick={() => handleTransition(po.id, 'APPROVED')}
                      >
                        <Check size={14} aria-hidden="true" />
                        <span>Approve</span>
                      </button>
                    )}
                    {po.status === 'APPROVED' && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={submitting}
                        onClick={() => handleTransition(po.id, 'SENT')}
                      >
                        <Send size={14} aria-hidden="true" />
                        <span>Mark Sent</span>
                      </button>
                    )}
                    {['APPROVED', 'SENT', 'PARTIALLY_RECEIVED'].includes(po.status) && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={submitting}
                        onClick={() => openReceiveModal(po)}
                      >
                        <PackageCheck size={14} aria-hidden="true" />
                        <span>Receive GRN</span>
                      </button>
                    )}
                    {['DRAFT', 'APPROVED', 'SENT'].includes(po.status) && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={submitting}
                        onClick={() => handleTransition(po.id, 'CANCELLED')}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>

                <div style={{ marginBlockStart: '0.75rem', display: 'grid', gap: '0.35rem' }}>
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
                        Ordered: {it.ordered_qty} · Received: {it.received_qty} ·{' '}
                        {formatCurrency(it.unit_price, true)}/unit
                      </span>
                    </div>
                  ))}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <ModalDialog open={createOpen} title="Create Purchase Order" onClose={() => setCreateOpen(false)}>
        <form onSubmit={handleCreatePo} noValidate>
          <div style={{ display: 'grid', gap: '0.85rem' }}>
            <div className="field">
              <label htmlFor="po-sup">Supplier *</label>
              <select
                id="po-sup"
                value={poSupplierId || suppliers[0]?.id || ''}
                onChange={(e) => setPoSupplierId(e.target.value)}
                required
              >
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="po-wh">Destination Warehouse *</label>
              <select
                id="po-wh"
                value={poWarehouseId || warehouses[0]?.id || ''}
                onChange={(e) => setPoWarehouseId(e.target.value)}
                required
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="po-prod">Product *</label>
              <select
                id="po-prod"
                value={poProductId || products[0]?.id || ''}
                onChange={(e) => setPoProductId(e.target.value)}
                required
              >
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} — {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="po-qty">Order Quantity *</label>
              <input
                id="po-qty"
                type="number"
                min={1}
                required
                value={poQty}
                onChange={(e) => setPoQty(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="po-notes">Notes</label>
              <input
                id="po-notes"
                type="text"
                value={poNotes}
                onChange={(e) => setPoNotes(e.target.value)}
              />
            </div>
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setCreateOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Creating...' : 'Create Draft PO'}
              </button>
            </div>
          </div>
        </form>
      </ModalDialog>

      <ModalDialog
        open={receivingPo !== null}
        title={receivingPo ? `Receive Goods (GRN): ${receivingPo.po_number}` : 'Receive Goods'}
        onClose={() => setReceivingPo(null)}
      >
        {receivingPo && (
          <form onSubmit={handleReceiveGrn} noValidate>
            <div style={{ display: 'grid', gap: '0.9rem' }}>
              <p className="hint" style={{ margin: 0 }}>
                Receiving stock creates FEFO inventory batches and updates empirical supplier lead-time &amp; OTIF scorecards.
              </p>
              {receivingPo.items.map((item) => {
                const entry = grnLines[item.product_id] ?? {
                  acceptedQty: Math.max(0, item.ordered_qty - item.received_qty),
                  rejectedQty: 0,
                  batchNumber: '',
                  expiryDate: '',
                };
                return (
                  <fieldset
                    key={item.id}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: '8px',
                      padding: '0.75rem',
                    }}
                  >
                    <legend style={{ fontWeight: 700, paddingInline: '0.35rem' }}>
                      {item.sku} — {item.product_name} (Remaining:{' '}
                      {Math.max(0, item.ordered_qty - item.received_qty)})
                    </legend>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
                      <div className="field" style={{ minInlineSize: 0 }}>
                        <label htmlFor={`acc-${item.id}`}>Accepted Qty</label>
                        <input
                          id={`acc-${item.id}`}
                          type="number"
                          min={0}
                          required
                          value={entry.acceptedQty}
                          onChange={(e) =>
                            setGrnLines((prev) => ({
                              ...prev,
                              [item.product_id]: { ...entry, acceptedQty: Number(e.target.value) },
                            }))
                          }
                        />
                      </div>
                      <div className="field" style={{ minInlineSize: 0 }}>
                        <label htmlFor={`rej-${item.id}`}>Rejected / Damaged</label>
                        <input
                          id={`rej-${item.id}`}
                          type="number"
                          min={0}
                          required
                          value={entry.rejectedQty}
                          onChange={(e) =>
                            setGrnLines((prev) => ({
                              ...prev,
                              [item.product_id]: { ...entry, rejectedQty: Number(e.target.value) },
                            }))
                          }
                        />
                      </div>
                      <div className="field" style={{ minInlineSize: 0 }}>
                        <label htmlFor={`bat-${item.id}`}>Batch Number</label>
                        <input
                          id={`bat-${item.id}`}
                          type="text"
                          value={entry.batchNumber}
                          onChange={(e) =>
                            setGrnLines((prev) => ({
                              ...prev,
                              [item.product_id]: { ...entry, batchNumber: e.target.value },
                            }))
                          }
                        />
                      </div>
                      <div className="field" style={{ minInlineSize: 0 }}>
                        <label htmlFor={`exp-${item.id}`}>Expiry Date (optional)</label>
                        <input
                          id={`exp-${item.id}`}
                          type="date"
                          value={entry.expiryDate}
                          onChange={(e) =>
                            setGrnLines((prev) => ({
                              ...prev,
                              [item.product_id]: { ...entry, expiryDate: e.target.value },
                            }))
                          }
                        />
                      </div>
                    </div>
                  </fieldset>
                );
              })}

              <div className="dialog-actions">
                <button type="button" className="btn" onClick={() => setReceivingPo(null)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  {submitting ? 'Recording...' : 'Confirm GRN & Add Stock'}
                </button>
              </div>
            </div>
          </form>
        )}
      </ModalDialog>
    </>
  );
}
