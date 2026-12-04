import { useMemo, useState, type FormEvent } from 'react';
import { Plus, ShoppingBag, Trash2 } from 'lucide-react';
import { api } from '../api/client';
import { SortableTable, type ColumnDef } from '../components/SortableTable';
import { StatusBadge } from '../components/StatusBadge';
import type { CentralizedInventoryItem, CustomerOrder, Warehouse } from '../types/api';
import { formatCurrency, formatDateTime, formatNumber } from '../utils/format';

interface SalesCounterPageProps {
  operatorName: string;
  warehouses: Warehouse[];
  inventory: CentralizedInventoryItem[];
  salesOrders: CustomerOrder[];
  onMutated: (message: string) => Promise<void>;
}

interface CartLine {
  productId: string;
  sku: string;
  name: string;
  unitPrice: number;
  maxAvailable: number;
  quantity: number;
}

export function SalesCounterPage({
  operatorName,
  warehouses,
  inventory,
  salesOrders,
  onMutated,
}: SalesCounterPageProps) {
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? '');
  const [customerName, setCustomerName] = useState('');
  const [customerContact, setCustomerContact] = useState('');
  const [channel, setChannel] = useState<'POS' | 'B2B' | 'ONLINE'>('POS');
  const [searchText, setSearchText] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeWhId = warehouseId || warehouses[0]?.id || '';

  const warehouseCatalog = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return inventory.filter((item) => {
      if (item.warehouse_id !== activeWhId) return false;
      if (q && !item.sku.toLowerCase().includes(q) && !item.product_name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [inventory, activeWhId, searchText]);

  const addToCart = (item: CentralizedInventoryItem) => {
    if (item.available_qty <= 0) return;
    setErrorMsg(null);
    setCart((prev) => {
      const existing = prev.find((c) => c.productId === item.product_id);
      if (existing) {
        return prev.map((c) =>
          c.productId === item.product_id
            ? { ...c, quantity: Math.min(c.maxAvailable, c.quantity + 1) }
            : c,
        );
      }
      return [
        ...prev,
        {
          productId: item.product_id,
          sku: item.sku,
          name: item.product_name,
          unitPrice: item.selling_price,
          maxAvailable: item.available_qty,
          quantity: 1,
        },
      ];
    });
  };

  const cartTotal = cart.reduce((acc, c) => acc + c.unitPrice * c.quantity, 0);

  const handleCheckout = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.reportValidity();
      return;
    }
    if (cart.length === 0) {
      setErrorMsg('Add at least one in-stock item to the order cart.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.createSalesOrder({
        warehouseId: activeWhId,
        customerName: customerName.trim(),
        customerContact: customerContact.trim() || undefined,
        channel,
        createdBy: operatorName || 'sales-counter',
        items: cart.map((c) => ({ productId: c.productId, quantity: c.quantity })),
      });
      setCart([]);
      setCustomerName('');
      setCustomerContact('');
      await onMutated(
        `Completed ${res.order.order_number} (${formatCurrency(res.order.total_amount, true)}) — FEFO stock deducted & sales history updated.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Checkout failed');
    } finally {
      setSubmitting(false);
    }
  };

  const orderColumns: ColumnDef<CustomerOrder>[] = [
    {
      key: 'num',
      label: 'Order #',
      type: 'string',
      sortValue: (o) => o.order_number,
      render: (o) => (
        <div>
          <strong>{o.order_number}</strong>
          <div className="hint">{formatDateTime(o.created_at)}</div>
        </div>
      ),
    },
    {
      key: 'cust',
      label: 'Customer',
      type: 'string',
      sortValue: (o) => o.customer_name,
      render: (o) => (
        <div>
          <strong>{o.customer_name}</strong>
          <div className="hint">
            {o.channel} · By {o.created_by}
          </div>
        </div>
      ),
    },
    {
      key: 'wh',
      label: 'Warehouse',
      type: 'string',
      sortValue: (o) => o.warehouse_code,
      render: (o) => o.warehouse_code,
    },
    {
      key: 'items',
      label: 'Items',
      type: 'number',
      align: 'end',
      sortValue: (o) => o.items.reduce((a, i) => a + i.quantity, 0),
      render: (o) =>
        `${o.items.length} SKU(s) (${o.items.reduce((a, i) => a + i.quantity, 0)} units)`,
    },
    {
      key: 'total',
      label: 'Total',
      type: 'number',
      align: 'end',
      sortValue: (o) => o.total_amount,
      render: (o) => <strong>{formatCurrency(o.total_amount, true)}</strong>,
    },
  ];

  return (
    <>
      <div className="split-grid">
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Available Stock for Sale</h2>
              <p className="hint" style={{ margin: '0.2rem 0 0' }}>
                Select a fulfillment warehouse and add products to build a real customer order.
              </p>
            </div>
          </div>

          <div className="filter-bar" style={{ marginBlockEnd: '0.9rem' }}>
            <div className="field">
              <label htmlFor="pos-wh">Fulfillment Warehouse</label>
              <select
                id="pos-wh"
                value={activeWhId}
                onChange={(e) => {
                  setWarehouseId(e.target.value);
                  setCart([]);
                }}
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.city}
                  </option>
                ))}
              </select>
            </div>

            <div className="field" style={{ flex: '1 1 180px' }}>
              <label htmlFor="pos-search">Find Product</label>
              <input
                id="pos-search"
                type="search"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Search SKU or name"
              />
            </div>
          </div>

          {warehouseCatalog.length === 0 ? (
            <p className="hint">No products found in this warehouse. Upload initial inventory first.</p>
          ) : (
            <div style={{ display: 'grid', gap: '0.55rem', maxBlockSize: '420px', overflowY: 'auto' }}>
              {warehouseCatalog.map((item) => (
                <div
                  key={item.product_id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.75rem',
                    padding: '0.65rem 0.8rem',
                    borderRadius: '8px',
                    background: 'var(--surface-alt)',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div>
                    <strong>
                      {item.sku} — {item.product_name}
                    </strong>
                    <div className="hint">
                      Price: {formatCurrency(item.selling_price, true)} · Avail:{' '}
                      <strong>{formatNumber(item.available_qty)}</strong> {item.unit_of_measure}
                    </div>
                  </div>
                  {item.available_qty > 0 ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => addToCart(item)}
                    >
                      <Plus size={14} aria-hidden="true" />
                      <span>Add</span>
                    </button>
                  ) : (
                    <StatusBadge tone="danger" label="Out of stock" />
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="card">
          <div className="card-header">
            <h2 className="card-title">Customer Order Checkout</h2>
            <span className="badge">{cart.length} line(s)</span>
          </div>

          <form onSubmit={handleCheckout} noValidate>
            <div style={{ display: 'grid', gap: '0.8rem' }}>
              {errorMsg && (
                <div className="banner banner-danger" role="alert">
                  {errorMsg}
                </div>
              )}

              <div className="filter-bar">
                <div className="field" style={{ flex: '1 1 180px' }}>
                  <label htmlFor="pos-cust">Customer / Business Name *</label>
                  <input
                    id="pos-cust"
                    required
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="e.g. Sharma Kirana Store"
                  />
                  <span className="error-msg">Customer name is required.</span>
                </div>

                <div className="field">
                  <label htmlFor="pos-chan">Channel</label>
                  <select
                    id="pos-chan"
                    value={channel}
                    onChange={(e) => setChannel(e.target.value as 'POS' | 'B2B' | 'ONLINE')}
                  >
                    <option value="POS">POS Counter</option>
                    <option value="B2B">B2B Wholesale</option>
                    <option value="ONLINE">Online Order</option>
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="pos-contact">Phone / Email</label>
                  <input
                    id="pos-contact"
                    value={customerContact}
                    onChange={(e) => setCustomerContact(e.target.value)}
                    placeholder="Optional"
                  />
                </div>
              </div>

              {cart.length === 0 ? (
                <p className="hint">No items in cart yet. Click &ldquo;Add&rdquo; on any available SKU.</p>
              ) : (
                <div style={{ display: 'grid', gap: '0.45rem' }}>
                  {cart.map((line) => (
                    <div
                      key={line.productId}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.6rem',
                        padding: '0.5rem 0.7rem',
                        borderRadius: '8px',
                        border: '1px solid var(--border)',
                      }}
                    >
                      <div style={{ flex: '1 1 auto' }}>
                        <strong>{line.sku}</strong> — {line.name}
                        <div className="hint">
                          {formatCurrency(line.unitPrice, true)} each (max {line.maxAvailable})
                        </div>
                      </div>
                      <input
                        type="number"
                        aria-label={`Quantity for ${line.sku}`}
                        min={1}
                        max={line.maxAvailable}
                        value={line.quantity}
                        onChange={(e) => {
                          const qty = Math.max(1, Math.min(line.maxAvailable, Number(e.target.value) || 1));
                          setCart((prev) =>
                            prev.map((c) => (c.productId === line.productId ? { ...c, quantity: qty } : c)),
                          );
                        }}
                        style={{ inlineSize: '76px', padding: '0.35rem', borderRadius: '6px', border: '1px solid var(--border)' }}
                      />
                      <strong>{formatCurrency(line.unitPrice * line.quantity, true)}</strong>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        aria-label={`Remove ${line.sku}`}
                        onClick={() => setCart((prev) => prev.filter((c) => c.productId !== line.productId))}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingTop: '0.6rem',
                  borderTop: '1px solid var(--border)',
                }}
              >
                <div>
                  <div className="kpi-label">Order Total</div>
                  <strong style={{ fontSize: '1.25rem' }}>{formatCurrency(cartTotal, true)}</strong>
                </div>
                <button type="submit" className="btn btn-primary" disabled={submitting || cart.length === 0}>
                  <ShoppingBag size={16} aria-hidden="true" />
                  <span>{submitting ? 'Processing...' : 'Complete Order & Deduct Stock'}</span>
                </button>
              </div>
            </div>
          </form>
        </section>
      </div>

      <section className="card">
        <SortableTable
          caption="Recent Customer Orders (Human-Generated Demand)"
          rows={salesOrders}
          rowKey={(o) => o.id}
          columns={orderColumns}
        />
      </section>
    </>
  );
}
