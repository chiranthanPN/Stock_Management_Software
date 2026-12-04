import { useId, useMemo, useState, type FormEvent } from 'react';
import { ArrowLeftRight, Plus } from 'lucide-react';
import { api } from '../api/client';
import { ModalDialog } from '../components/ModalDialog';
import { SortableTable, type ColumnDef } from '../components/SortableTable';
import { StatusBadge } from '../components/StatusBadge';
import type {
  CentralizedInventoryItem,
  InventoryBatch,
  Product,
  StockMovement,
  Warehouse,
} from '../types/api';
import { formatCurrency, formatDate, formatDateTime, formatNumber } from '../utils/format';

interface InventoryPageProps {
  inventory: CentralizedInventoryItem[];
  batches: InventoryBatch[];
  movements: StockMovement[];
  warehouses: Warehouse[];
  products: Product[];
  initialTransferPrefill?: {
    productId: string;
    fromWarehouseId: string;
    toWarehouseId: string;
    quantity: number;
  } | null;
  onClearPrefill: () => void;
  onMutated: (message: string) => Promise<void>;
}

export function InventoryPage({
  inventory,
  batches,
  movements,
  warehouses,
  products,
  initialTransferPrefill,
  onClearPrefill,
  onMutated,
}: InventoryPageProps) {
  const [subTab, setSubTab] = useState<'stock' | 'batches' | 'ledger'>('stock');
  const [searchText, setSearchText] = useState('');
  const [warehouseFilter, setWarehouseFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [lowStockOnly, setLowStockOnly] = useState(false);

  const [movementOpen, setMovementOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(Boolean(initialTransferPrefill));
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const searchId = useId();
  const whSelectId = useId();
  const catSelectId = useId();

  // Movement form state
  const [mvProductId, setMvProductId] = useState(products[0]?.id ?? '');
  const [mvWarehouseId, setMvWarehouseId] = useState(warehouses[0]?.id ?? '');
  const [mvType, setMvType] = useState<'SALE' | 'RECEIPT' | 'ADJUSTMENT' | 'EXPIRED_WRITE_OFF'>('SALE');
  const [mvQty, setMvQty] = useState('5');
  const [mvBatch, setMvBatch] = useState('');
  const [mvExpiry, setMvExpiry] = useState('');
  const [mvNotes, setMvNotes] = useState('');

  // Transfer form state
  const [trfProductId, setTrfProductId] = useState(
    initialTransferPrefill?.productId ?? products[0]?.id ?? '',
  );
  const [trfFromWh, setTrfFromWh] = useState(
    initialTransferPrefill?.fromWarehouseId ?? warehouses[0]?.id ?? '',
  );
  const [trfToWh, setTrfToWh] = useState(
    initialTransferPrefill?.toWarehouseId ?? warehouses[1]?.id ?? '',
  );
  const [trfQty, setTrfQty] = useState(
    String(initialTransferPrefill?.quantity ?? 10),
  );
  const [trfNotes, setTrfNotes] = useState('Inter-warehouse stock rebalance');

  const categories = useMemo(
    () => Array.from(new Set(inventory.map((i) => i.category))).sort(),
    [inventory],
  );

  const filteredStock = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return inventory.filter((row) => {
      if (warehouseFilter !== 'ALL' && row.warehouse_id !== warehouseFilter) return false;
      if (categoryFilter !== 'ALL' && row.category !== categoryFilter) return false;
      if (lowStockOnly && !row.needs_reorder && row.available_qty > 0) return false;
      if (q && !row.sku.toLowerCase().includes(q) && !row.product_name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [inventory, searchText, warehouseFilter, categoryFilter, lowStockOnly]);

  const stockColumns: ColumnDef<CentralizedInventoryItem>[] = [
    {
      key: 'sku',
      label: 'SKU',
      type: 'string',
      sortValue: (r) => r.sku,
      render: (r) => (
        <div>
          <strong>{r.sku}</strong>
          <div className="hint">{r.product_name}</div>
        </div>
      ),
    },
    {
      key: 'warehouse',
      label: 'Warehouse',
      type: 'string',
      sortValue: (r) => r.warehouse_code,
      render: (r) => <span>{r.warehouse_code}</span>,
    },
    {
      key: 'available',
      label: 'Available',
      type: 'number',
      align: 'end',
      sortValue: (r) => r.available_qty,
      render: (r) => (
        <span>
          <strong>{formatNumber(r.available_qty)}</strong>{' '}
          <span className="hint">/ {formatNumber(r.on_hand_qty)}</span>
        </span>
      ),
    },
    {
      key: 'on_order',
      label: 'On Order',
      type: 'number',
      align: 'end',
      sortValue: (r) => r.on_order_qty,
      render: (r) => formatNumber(r.on_order_qty),
    },
    {
      key: 'rop',
      label: 'ROP / SS',
      type: 'number',
      align: 'end',
      sortValue: (r) => r.reorder_point ?? -1,
      render: (r) =>
        r.reorder_point !== null ? `${r.reorder_point} / ${r.safety_stock ?? 0}` : '—',
    },
    {
      key: 'doc',
      label: 'Cover (Days)',
      type: 'number',
      align: 'end',
      sortValue: (r) => r.days_of_cover ?? 9999,
      render: (r) => (r.days_of_cover !== null ? `${r.days_of_cover.toFixed(1)}d` : '—'),
    },
    {
      key: 'status',
      label: 'Health',
      type: 'string',
      sortValue: (r) => (r.available_qty === 0 ? 0 : r.needs_reorder ? 1 : 2),
      render: (r) => {
        if (r.available_qty === 0) return <StatusBadge tone="danger" label="Stockout" />;
        if (r.needs_reorder) return <StatusBadge tone="warn" label={`Reorder ${r.suggested_order_qty ?? ''}`} />;
        return <StatusBadge tone="ok" label="Healthy" />;
      },
    },
    {
      key: 'value',
      label: 'Value',
      type: 'number',
      align: 'end',
      sortValue: (r) => r.stock_value,
      render: (r) => formatCurrency(r.stock_value),
    },
  ];

  const batchColumns: ColumnDef<InventoryBatch>[] = [
    {
      key: 'batch',
      label: 'Batch',
      type: 'string',
      sortValue: (b) => b.batch_number,
      render: (b) => <strong>{b.batch_number}</strong>,
    },
    {
      key: 'sku',
      label: 'Product',
      type: 'string',
      sortValue: (b) => b.sku,
      render: (b) => `${b.sku} — ${b.product_name}`,
    },
    {
      key: 'wh',
      label: 'Warehouse',
      type: 'string',
      sortValue: (b) => b.warehouse_code,
      render: (b) => b.warehouse_code,
    },
    {
      key: 'qty',
      label: 'On Hand',
      type: 'number',
      align: 'end',
      sortValue: (b) => b.quantity_on_hand,
      render: (b) => formatNumber(b.quantity_on_hand),
    },
    {
      key: 'expiry',
      label: 'Expiry',
      type: 'number',
      sortValue: (b) => b.days_until_expiry ?? 99999,
      render: (b) => {
        if (!b.expiry_date) return 'Non-perishable';
        const d = b.days_until_expiry ?? 999;
        if (d <= 7) return <StatusBadge tone="danger" label={`${formatDate(b.expiry_date)} (${d}d)`} />;
        if (d <= 30) return <StatusBadge tone="warn" label={`${formatDate(b.expiry_date)} (${d}d)`} />;
        return <span>{formatDate(b.expiry_date)} ({d}d)</span>;
      },
    },
  ];

  const movementColumns: ColumnDef<StockMovement>[] = [
    {
      key: 'time',
      label: 'Timestamp',
      type: 'string',
      sortValue: (m) => m.created_at,
      render: (m) => formatDateTime(m.created_at),
    },
    {
      key: 'type',
      label: 'Type',
      type: 'string',
      sortValue: (m) => m.movement_type,
      render: (m) => (
        <StatusBadge
          tone={m.quantity_delta > 0 ? 'ok' : m.movement_type === 'EXPIRED_WRITE_OFF' ? 'danger' : 'neutral'}
          label={m.movement_type}
        />
      ),
    },
    {
      key: 'sku',
      label: 'SKU',
      type: 'string',
      sortValue: (m) => m.sku,
      render: (m) => `${m.sku} · ${m.warehouse_code}`,
    },
    {
      key: 'delta',
      label: 'Delta',
      type: 'number',
      align: 'end',
      sortValue: (m) => m.quantity_delta,
      render: (m) => (
        <strong>{m.quantity_delta > 0 ? `+${m.quantity_delta}` : m.quantity_delta}</strong>
      ),
    },
    {
      key: 'bal',
      label: 'Balance After',
      type: 'number',
      align: 'end',
      sortValue: (m) => m.balance_after,
      render: (m) => formatNumber(m.balance_after),
    },
    {
      key: 'ref',
      label: 'Reference',
      type: 'string',
      sortValue: (m) => m.reference_id,
      render: (m) => <span className="hint">{m.reference_id}</span>,
    },
  ];

  const handleMovementSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.reportValidity();
      return;
    }
    setSubmitting(true);
    try {
      await api.recordMovement({
        productId: mvProductId || products[0]?.id,
        warehouseId: mvWarehouseId || warehouses[0]?.id,
        movementType: mvType,
        quantity: Number(mvQty),
        batchNumber: mvBatch.trim() || undefined,
        expiryDate: mvExpiry || undefined,
        notes: mvNotes.trim() || undefined,
        idempotencyKey: `ui-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      });
      setMovementOpen(false);
      await onMutated('Recorded inventory movement via ACID FEFO ledger.');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to record movement');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTransferSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.reportValidity();
      return;
    }
    if (trfFromWh === trfToWh) {
      setFormError('Source and destination warehouses must be different.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.transferStock({
        productId: trfProductId || products[0]?.id,
        fromWarehouseId: trfFromWh,
        toWarehouseId: trfToWh,
        quantity: Number(trfQty),
        notes: trfNotes.trim() || undefined,
        idempotencyKey: `trf-ui-${Date.now()}`,
      });
      setTransferOpen(false);
      onClearPrefill();
      await onMutated(`Completed atomic inter-warehouse transfer (${res.referenceId}).`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Transfer failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <section className="card">
        <div className="card-header">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            <button
              type="button"
              className={`btn btn-sm ${subTab === 'stock' ? 'btn-primary' : ''}`}
              onClick={() => setSubTab('stock')}
            >
              Centralized Stock ({filteredStock.length})
            </button>
            <button
              type="button"
              className={`btn btn-sm ${subTab === 'batches' ? 'btn-primary' : ''}`}
              onClick={() => setSubTab('batches')}
            >
              Batches &amp; Expiry ({batches.length})
            </button>
            <button
              type="button"
              className={`btn btn-sm ${subTab === 'ledger' ? 'btn-primary' : ''}`}
              onClick={() => setSubTab('ledger')}
            >
              ACID Ledger Log ({movements.length})
            </button>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setFormError(null);
                setTransferOpen(true);
              }}
            >
              <ArrowLeftRight size={15} aria-hidden="true" />
              <span>Transfer Stock</span>
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                setFormError(null);
                setMvProductId(products[0]?.id ?? '');
                setMvWarehouseId(warehouses[0]?.id ?? '');
                setMovementOpen(true);
              }}
            >
              <Plus size={15} aria-hidden="true" />
              <span>Record Movement</span>
            </button>
          </div>
        </div>

        {subTab === 'stock' && (
          <div role="search" style={{ marginBlockEnd: '1rem' }}>
            <div className="filter-bar">
              <div className="field" style={{ flex: '1 1 220px' }}>
                <label htmlFor={searchId}>Search SKU or product</label>
                <input
                  id={searchId}
                  type="search"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="e.g. BEV-101 or Cold Brew"
                />
              </div>

              <div className="field">
                <label htmlFor={whSelectId}>Warehouse</label>
                <select
                  id={whSelectId}
                  value={warehouseFilter}
                  onChange={(e) => setWarehouseFilter(e.target.value)}
                >
                  <option value="ALL">All warehouses</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {w.city}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor={catSelectId}>Category</label>
                <select
                  id={catSelectId}
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                >
                  <option value="ALL">All categories</option>
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={lowStockOnly}
                  onChange={(e) => setLowStockOnly(e.target.checked)}
                />
                <span>Low stock / stockout only</span>
              </label>
            </div>
          </div>
        )}

        {subTab === 'stock' && (
          <SortableTable
            caption="Multi-warehouse centralized stock levels"
            rows={filteredStock}
            rowKey={(r) => `${r.product_id}:${r.warehouse_id}`}
            columns={stockColumns}
          />
        )}
        {subTab === 'batches' && (
          <SortableTable
            caption="FEFO inventory batches and expiry dates"
            rows={batches}
            rowKey={(b) => b.id}
            columns={batchColumns}
          />
        )}
        {subTab === 'ledger' && (
          <SortableTable
            caption="Append-only ACID stock movement ledger"
            rows={movements}
            rowKey={(m) => m.id}
            columns={movementColumns}
          />
        )}
      </section>

      <ModalDialog
        open={movementOpen}
        title="Record Inventory Movement"
        onClose={() => setMovementOpen(false)}
      >
        <form onSubmit={handleMovementSubmit} noValidate>
          <div style={{ display: 'grid', gap: '0.85rem' }}>
            {formError && (
              <div className="banner banner-danger" role="alert">
                {formError}
              </div>
            )}
            <div className="field">
              <label htmlFor="mv-product">Product *</label>
              <select
                id="mv-product"
                value={mvProductId || products[0]?.id || ''}
                onChange={(e) => setMvProductId(e.target.value)}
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
              <label htmlFor="mv-warehouse">Warehouse *</label>
              <select
                id="mv-warehouse"
                value={mvWarehouseId || warehouses[0]?.id || ''}
                onChange={(e) => setMvWarehouseId(e.target.value)}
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
              <label htmlFor="mv-type">Movement Type *</label>
              <select
                id="mv-type"
                value={mvType}
                onChange={(e) => setMvType(e.target.value as typeof mvType)}
              >
                <option value="SALE">Sale (FEFO Deduction)</option>
                <option value="RECEIPT">Manual Receipt (+ Stock)</option>
                <option value="ADJUSTMENT">Cycle Count Adjustment</option>
                <option value="EXPIRED_WRITE_OFF">Expired Write-Off</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="mv-qty">Quantity *</label>
              <input
                id="mv-qty"
                type="number"
                required
                min={mvType === 'ADJUSTMENT' ? undefined : 1}
                value={mvQty}
                onChange={(e) => setMvQty(e.target.value)}
              />
              <span className="error-msg">Enter a valid non-zero quantity.</span>
            </div>
            {mvType === 'RECEIPT' && (
              <>
                <div className="field">
                  <label htmlFor="mv-batch">Batch Number</label>
                  <input
                    id="mv-batch"
                    type="text"
                    value={mvBatch}
                    onChange={(e) => setMvBatch(e.target.value)}
                    placeholder="Optional (auto-generated if blank)"
                  />
                </div>
                <div className="field">
                  <label htmlFor="mv-expiry">Expiry Date</label>
                  <input
                    id="mv-expiry"
                    type="date"
                    value={mvExpiry}
                    onChange={(e) => setMvExpiry(e.target.value)}
                  />
                </div>
              </>
            )}
            <div className="field">
              <label htmlFor="mv-notes">Notes</label>
              <input
                id="mv-notes"
                type="text"
                value={mvNotes}
                onChange={(e) => setMvNotes(e.target.value)}
                placeholder="Order reference or reason"
              />
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="btn"
                onClick={() => setMovementOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Saving...' : 'Commit Movement'}
              </button>
            </div>
          </div>
        </form>
      </ModalDialog>

      <ModalDialog
        open={transferOpen}
        title="Inter-Warehouse Stock Transfer"
        onClose={() => {
          setTransferOpen(false);
          onClearPrefill();
        }}
      >
        <form onSubmit={handleTransferSubmit} noValidate>
          <div style={{ display: 'grid', gap: '0.85rem' }}>
            {formError && (
              <div className="banner banner-danger" role="alert">
                {formError}
              </div>
            )}
            <div className="field">
              <label htmlFor="trf-prod">Product *</label>
              <select
                id="trf-prod"
                value={trfProductId || products[0]?.id || ''}
                onChange={(e) => setTrfProductId(e.target.value)}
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
              <label htmlFor="trf-from">From Warehouse *</label>
              <select
                id="trf-from"
                value={trfFromWh || warehouses[0]?.id || ''}
                onChange={(e) => setTrfFromWh(e.target.value)}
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
              <label htmlFor="trf-to">To Warehouse *</label>
              <select
                id="trf-to"
                value={trfToWh || warehouses[1]?.id || ''}
                onChange={(e) => setTrfToWh(e.target.value)}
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
              <label htmlFor="trf-qty">Transfer Quantity *</label>
              <input
                id="trf-qty"
                type="number"
                min={1}
                required
                value={trfQty}
                onChange={(e) => setTrfQty(e.target.value)}
              />
              <span className="error-msg">Enter a positive transfer quantity.</span>
            </div>
            <div className="field">
              <label htmlFor="trf-notes">Reason / Notes</label>
              <input
                id="trf-notes"
                type="text"
                value={trfNotes}
                onChange={(e) => setTrfNotes(e.target.value)}
              />
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setTransferOpen(false);
                  onClearPrefill();
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Transferring...' : 'Execute Atomic Transfer'}
              </button>
            </div>
          </div>
        </form>
      </ModalDialog>
    </>
  );
}
