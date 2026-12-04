import { useState, type FormEvent } from 'react';
import { ClipboardList, Plus, Save, Trash2 } from 'lucide-react';
import { api } from '../api/client';
import { SortableTable, type ColumnDef } from '../components/SortableTable';
import { StatusBadge } from '../components/StatusBadge';
import type {
  Product,
  PurchaseRequest,
  ReorderSuggestion,
  SupplierScorecard,
  Warehouse,
} from '../types/api';
import { formatDateTime } from '../utils/format';

interface StaffReplenishmentPageProps {
  operatorName: string;
  warehouses: Warehouse[];
  products: Product[];
  suppliers: SupplierScorecard[];
  suggestions: ReorderSuggestion[];
  purchaseRequests: PurchaseRequest[];
  onMutated: (message: string) => Promise<void>;
}

export function StaffReplenishmentPage({
  operatorName,
  warehouses,
  products,
  suppliers,
  suggestions,
  purchaseRequests,
  onMutated,
}: StaffReplenishmentPageProps) {
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Manual Reorder Policy state
  const [polProductId, setPolProductId] = useState(products[0]?.id ?? '');
  const [polWhId, setPolWhId] = useState(warehouses[0]?.id ?? '');
  const [polSupId, setPolSupId] = useState(suppliers[0]?.id ?? '');
  const [safetyStock, setSafetyStock] = useState('20');
  const [reorderPoint, setReorderPoint] = useState('50');
  const [suggestedQty, setSuggestedQty] = useState('100');
  const [polNotes, setPolNotes] = useState('');

  // Multi-item Purchase Request state
  const [reqWhId, setReqWhId] = useState(warehouses[0]?.id ?? '');
  const [reqSupId, setReqSupId] = useState(suppliers[0]?.id ?? '');
  const [reqPriority, setReqPriority] = useState<'NORMAL' | 'URGENT'>('NORMAL');
  const [reqNotes, setReqNotes] = useState('');
  const [lineProdId, setLineProdId] = useState(products[0]?.id ?? '');
  const [lineQty, setLineQty] = useState('30');
  const [lineReason, setLineReason] = useState('');
  const [reqItems, setReqItems] = useState<
    Array<{ productId: string; sku: string; name: string; requestedQty: number; reason?: string }>
  >([]);

  const handleSaveManualPolicy = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.reportValidity();
      return;
    }
    setSubmitting(true);
    try {
      await api.upsertManualReorderPolicy({
        productId: polProductId || products[0]?.id,
        warehouseId: polWhId || warehouses[0]?.id,
        preferredSupplierId: (polSupId || suppliers[0]?.id) || null,
        safetyStock: Number(safetyStock),
        reorderPoint: Number(reorderPoint),
        suggestedOrderQty: Number(suggestedQty),
        actor: operatorName || 'warehouse-staff',
        notes: polNotes.trim() || undefined,
      });
      await onMutated('Saved manual Safety Stock & Reorder Point policy (source: MANUAL).');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save manual policy');
    } finally {
      setSubmitting(false);
    }
  };

  const addRequestLine = () => {
    const prod = products.find((p) => p.id === (lineProdId || products[0]?.id));
    if (!prod) return;
    const qty = Math.max(1, Number(lineQty) || 1);
    setReqItems((prev) => {
      const exists = prev.find((i) => i.productId === prod.id);
      if (exists) {
        return prev.map((i) => (i.productId === prod.id ? { ...i, requestedQty: i.requestedQty + qty } : i));
      }
      return [
        ...prev,
        {
          productId: prod.id,
          sku: prod.sku,
          name: prod.name,
          requestedQty: qty,
          reason: lineReason.trim() || undefined,
        },
      ];
    });
    setLineReason('');
  };

  const handleSubmitRequest = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    if (reqItems.length === 0) {
      setErrorMsg('Add at least one SKU to the replenishment request.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.createPurchaseRequest({
        warehouseId: reqWhId || warehouses[0]?.id,
        preferredSupplierId: (reqSupId || suppliers[0]?.id) || null,
        requestedBy: operatorName || 'warehouse-staff',
        priority: reqPriority,
        notes: reqNotes.trim() || undefined,
        items: reqItems.map((i) => ({
          productId: i.productId,
          requestedQty: i.requestedQty,
          reason: i.reason,
        })),
      });
      setReqItems([]);
      setReqNotes('');
      await onMutated(
        `Submitted replenishment request ${res.request.request_number} for Manager approval into a PO.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to submit request');
    } finally {
      setSubmitting(false);
    }
  };

  const requestColumns: ColumnDef<PurchaseRequest>[] = [
    {
      key: 'num',
      label: 'Request #',
      type: 'string',
      sortValue: (r) => r.request_number,
      render: (r) => (
        <div>
          <strong>{r.request_number}</strong>
          <div className="hint">{formatDateTime(r.created_at)}</div>
        </div>
      ),
    },
    {
      key: 'wh',
      label: 'Warehouse',
      type: 'string',
      sortValue: (r) => r.warehouse_code,
      render: (r) => `${r.warehouse_code} · By ${r.requested_by}`,
    },
    {
      key: 'priority',
      label: 'Priority',
      type: 'string',
      sortValue: (r) => r.priority,
      render: (r) => (
        <StatusBadge tone={r.priority === 'URGENT' ? 'danger' : 'neutral'} label={r.priority} />
      ),
    },
    {
      key: 'items',
      label: 'Requested Items',
      render: (r) =>
        r.items.map((it) => `${it.sku} (${it.requested_qty})`).join(', '),
    },
    {
      key: 'status',
      label: 'Status',
      type: 'string',
      sortValue: (r) => r.status,
      render: (r) => (
        <StatusBadge
          tone={r.status === 'CONVERTED_TO_PO' ? 'ok' : r.status === 'REJECTED' ? 'danger' : 'warn'}
          label={r.converted_po_number ? `PO: ${r.converted_po_number}` : r.status}
        />
      ),
    },
  ];

  const manualPolicies = suggestions.filter((s) => s.source === 'MANUAL');

  return (
    <>
      {errorMsg && (
        <div className="banner banner-danger" role="alert">
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="split-grid">
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Set Manual Reorder Policy (Non-ML)</h2>
              <p className="hint" style={{ margin: '0.2rem 0 0' }}>
                Define Safety Stock, Reorder Point, and Order Qty manually instead of using ML predictions.
              </p>
            </div>
          </div>

          <form onSubmit={handleSaveManualPolicy} noValidate>
            <div style={{ display: 'grid', gap: '0.8rem' }}>
              <div className="filter-bar">
                <div className="field" style={{ flex: '1 1 180px' }}>
                  <label htmlFor="mp-prod">Product *</label>
                  <select
                    id="mp-prod"
                    value={polProductId || products[0]?.id || ''}
                    onChange={(e) => setPolProductId(e.target.value)}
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
                  <label htmlFor="mp-wh">Warehouse *</label>
                  <select
                    id="mp-wh"
                    value={polWhId || warehouses[0]?.id || ''}
                    onChange={(e) => setPolWhId(e.target.value)}
                    required
                  >
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.code} — {w.city}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="mp-sup">Preferred Supplier</label>
                  <select
                    id="mp-sup"
                    value={polSupId || suppliers[0]?.id || ''}
                    onChange={(e) => setPolSupId(e.target.value)}
                  >
                    <option value="">None</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} — {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="filter-bar">
                <div className="field">
                  <label htmlFor="mp-ss">Safety Stock *</label>
                  <input
                    id="mp-ss"
                    type="number"
                    min={0}
                    required
                    value={safetyStock}
                    onChange={(e) => setSafetyStock(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="mp-rop">Reorder Point (ROP) *</label>
                  <input
                    id="mp-rop"
                    type="number"
                    min={0}
                    required
                    value={reorderPoint}
                    onChange={(e) => setReorderPoint(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="mp-qty">Suggested Order Qty *</label>
                  <input
                    id="mp-qty"
                    type="number"
                    min={0}
                    required
                    value={suggestedQty}
                    onChange={(e) => setSuggestedQty(e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="mp-notes">Reason / Staff Note</label>
                <input
                  id="mp-notes"
                  value={polNotes}
                  onChange={(e) => setPolNotes(e.target.value)}
                  placeholder="e.g. Upcoming festival demand / store manager estimate"
                />
              </div>

              <div>
                <button type="submit" className="btn btn-primary" disabled={submitting || products.length === 0}>
                  <Save size={15} aria-hidden="true" />
                  <span>{submitting ? 'Saving...' : 'Save Manual Policy'}</span>
                </button>
              </div>
            </div>
          </form>

          {manualPolicies.length > 0 && (
            <div style={{ marginBlockStart: '1rem' }}>
              <div className="kpi-label" style={{ marginBlockEnd: '0.4rem' }}>
                Active Manual Policies ({manualPolicies.length})
              </div>
              <div style={{ display: 'grid', gap: '0.4rem' }}>
                {manualPolicies.slice(0, 4).map((p) => (
                  <div
                    key={p.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '0.85rem',
                      padding: '0.45rem 0.65rem',
                      borderRadius: '6px',
                      background: 'var(--surface-alt)',
                    }}
                  >
                    <span>
                      <strong>{p.sku}</strong> · {p.warehouse_code}
                    </span>
                    <span>
                      SS {p.safety_stock} / ROP {p.reorder_point} / Order {p.suggested_order_qty}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Submit Replenishment Request (to Manager)</h2>
              <p className="hint" style={{ margin: '0.2rem 0 0' }}>
                Build a multi-SKU purchase request for approval instead of ML auto-PO drafting.
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmitRequest} noValidate>
            <div style={{ display: 'grid', gap: '0.8rem' }}>
              <div className="filter-bar">
                <div className="field">
                  <label htmlFor="pr-wh">Warehouse *</label>
                  <select
                    id="pr-wh"
                    value={reqWhId || warehouses[0]?.id || ''}
                    onChange={(e) => setReqWhId(e.target.value)}
                    required
                  >
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.code} — {w.city}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="pr-sup">Suggested Supplier</label>
                  <select
                    id="pr-sup"
                    value={reqSupId || suppliers[0]?.id || ''}
                    onChange={(e) => setReqSupId(e.target.value)}
                  >
                    <option value="">Any / Let Manager Pick</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} — {s.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="pr-prio">Priority</label>
                  <select
                    id="pr-prio"
                    value={reqPriority}
                    onChange={(e) => setReqPriority(e.target.value as 'NORMAL' | 'URGENT')}
                  >
                    <option value="NORMAL">Normal</option>
                    <option value="URGENT">Urgent</option>
                  </select>
                </div>
              </div>

              <div className="filter-bar" style={{ padding: '0.7rem', borderRadius: '8px', background: 'var(--surface-alt)' }}>
                <div className="field" style={{ flex: '1 1 180px' }}>
                  <label htmlFor="pr-prod">Product</label>
                  <select
                    id="pr-prod"
                    value={lineProdId || products[0]?.id || ''}
                    onChange={(e) => setLineProdId(e.target.value)}
                  >
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.sku} — {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field" style={{ minInlineSize: '95px' }}>
                  <label htmlFor="pr-qty">Qty</label>
                  <input
                    id="pr-qty"
                    type="number"
                    min={1}
                    value={lineQty}
                    onChange={(e) => setLineQty(e.target.value)}
                  />
                </div>
                <div className="field" style={{ flex: '1 1 140px' }}>
                  <label htmlFor="pr-reason">Line Reason</label>
                  <input
                    id="pr-reason"
                    value={lineReason}
                    onChange={(e) => setLineReason(e.target.value)}
                    placeholder="Shelf empty"
                  />
                </div>
                <button type="button" className="btn btn-sm" onClick={addRequestLine}>
                  <Plus size={14} aria-hidden="true" />
                  <span>Add Line</span>
                </button>
              </div>

              {reqItems.length > 0 && (
                <div style={{ display: 'grid', gap: '0.4rem' }}>
                  {reqItems.map((it) => (
                    <div
                      key={it.productId}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '0.45rem 0.65rem',
                        borderRadius: '6px',
                        border: '1px solid var(--border)',
                      }}
                    >
                      <span>
                        <strong>{it.sku}</strong> — {it.name} · Qty: <strong>{it.requestedQty}</strong>
                        {it.reason ? ` (${it.reason})` : ''}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        aria-label={`Remove ${it.sku}`}
                        onClick={() => setReqItems((prev) => prev.filter((x) => x.productId !== it.productId))}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="field">
                <label htmlFor="pr-notes">Request Notes</label>
                <input
                  id="pr-notes"
                  value={reqNotes}
                  onChange={(e) => setReqNotes(e.target.value)}
                  placeholder="Optional delivery instructions"
                />
              </div>

              <div>
                <button type="submit" className="btn btn-primary" disabled={submitting || reqItems.length === 0}>
                  <ClipboardList size={15} aria-hidden="true" />
                  <span>{submitting ? 'Submitting...' : 'Submit Request'}</span>
                </button>
              </div>
            </div>
          </form>
        </section>
      </div>

      <section className="card">
        <SortableTable
          caption="Staff Replenishment Requests"
          rows={purchaseRequests}
          rowKey={(r) => r.id}
          columns={requestColumns}
        />
      </section>
    </>
  );
}
