import { useId, useState, type ChangeEvent, type FormEvent } from 'react';
import { Download, FileSpreadsheet, Plus, Trash2, UploadCloud } from 'lucide-react';
import { api } from '../api/client';
import { ModalDialog } from '../components/ModalDialog';
import { StatusBadge } from '../components/StatusBadge';
import type { SupplierScorecard, Warehouse } from '../types/api';

interface ImportDataPageProps {
  warehouses: Warehouse[];
  suppliers: SupplierScorecard[];
  onMutated: (message: string) => Promise<void>;
}

interface CsvSlotState {
  fileName: string;
  content: string;
  rowCount: number;
}

function countCsvRows(text: string): number {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return Math.max(0, lines.length - 1);
}

export function ImportDataPage({ warehouses, suppliers, onMutated }: ImportDataPageProps) {
  const [whCsv, setWhCsv] = useState<CsvSlotState | null>(null);
  const [supCsv, setSupCsv] = useState<CsvSlotState | null>(null);
  const [invCsv, setInvCsv] = useState<CsvSlotState | null>(null);
  const [salesCsv, setSalesCsv] = useState<CsvSlotState | null>(null);
  const [runForecasts, setRunForecasts] = useState(true);

  const [submittingCsv, setSubmittingCsv] = useState(false);
  const [submittingManual, setSubmittingManual] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);

  // Quick manual initial entry state
  const [manualMode, setManualMode] = useState<'warehouse' | 'supplier' | 'product'>('warehouse');
  const [whCode, setWhCode] = useState('');
  const [whName, setWhName] = useState('');
  const [whCity, setWhCity] = useState('');
  const [whState, setWhState] = useState('');

  const [supCode, setSupCode] = useState('');
  const [supName, setSupName] = useState('');
  const [supEmail, setSupEmail] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supCity, setSupCity] = useState('');

  const [sku, setSku] = useState('');
  const [prodName, setProdName] = useState('');
  const [prodCat, setProdCat] = useState('');
  const [unitCost, setUnitCost] = useState('50');
  const [sellPrice, setSellPrice] = useState('90');
  const [shelfDays, setShelfDays] = useState('');
  const [openingWhCode, setOpeningWhCode] = useState(warehouses[0]?.code ?? '');
  const [openingQty, setOpeningQty] = useState('100');
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [linkedSupCode, setLinkedSupCode] = useState(suppliers[0]?.code ?? '');
  const [leadDays, setLeadDays] = useState('5');

  const whFileId = useId();
  const supFileId = useId();
  const invFileId = useId();
  const salesFileId = useId();

  const handleFilePick =
    (setter: (val: CsvSlotState | null) => void) =>
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) {
        setter(null);
        return;
      }
      const text = await file.text();
      setter({
        fileName: file.name,
        content: text,
        rowCount: countCsvRows(text),
      });
    };

  const handleCsvImport = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!whCsv && !supCsv && !invCsv && !salesCsv) {
      setErrorMsg('Select at least one CSV file to import.');
      return;
    }

    setSubmittingCsv(true);
    try {
      const res = await api.importCsvFiles({
        warehousesCsv: whCsv?.content,
        suppliersCsv: supCsv?.content,
        inventoryCsv: invCsv?.content,
        salesCsv: salesCsv?.content,
        runForecasts,
      });
      setWhCsv(null);
      setSupCsv(null);
      setInvCsv(null);
      setSalesCsv(null);
      await onMutated(
        `Imported ${res.warehousesUpserted} warehouse(s), ${res.suppliersUpserted} supplier(s), ${res.productsUpserted} SKU(s), ${res.batchesAdded} opening batch(es), and ${res.salesRowsUpserted} sales row(s)${res.forecastTriggered ? ' + ML forecasts refreshed' : ''}.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'CSV import failed');
    } finally {
      setSubmittingCsv(false);
    }
  };

  const handleManualSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.reportValidity();
      return;
    }

    setSubmittingManual(true);
    try {
      if (manualMode === 'warehouse') {
        await api.importBundle({
          warehouses: [{ code: whCode, name: whName, city: whCity, state: whState }],
          runForecasts: false,
        });
        setWhCode('');
        setWhName('');
        setWhCity('');
        setWhState('');
        await onMutated(`Added warehouse ${whCode.toUpperCase()}.`);
      } else if (manualMode === 'supplier') {
        await api.importBundle({
          suppliers: [
            {
              code: supCode,
              name: supName,
              contactEmail: supEmail,
              phone: supPhone,
              city: supCity,
            },
          ],
          runForecasts: false,
        });
        setSupCode('');
        setSupName('');
        setSupEmail('');
        setSupPhone('');
        setSupCity('');
        await onMutated(`Added supplier ${supCode.toUpperCase()}.`);
      } else {
        await api.importBundle({
          inventory: [
            {
              sku,
              name: prodName,
              category: prodCat,
              unitCost: Number(unitCost),
              sellingPrice: Number(sellPrice),
              shelfLifeDays: shelfDays ? Number(shelfDays) : null,
              warehouseCode: (openingWhCode || warehouses[0]?.code) || undefined,
              openingQty: Number(openingQty) || 0,
              batchNumber: batchNumber.trim() || undefined,
              expiryDate: expiryDate || null,
              supplierCode: (linkedSupCode || suppliers[0]?.code) || undefined,
              promisedLeadTimeDays: Number(leadDays) || 5,
            },
          ],
          runForecasts: false,
        });
        setSku('');
        setProdName('');
        setProdCat('');
        setBatchNumber('');
        await onMutated(`Saved product ${sku.toUpperCase()} with opening stock.`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save record');
    } finally {
      setSubmittingManual(false);
    }
  };

  const handleResetConfirm = async () => {
    setErrorMsg(null);
    setSubmittingCsv(true);
    try {
      await api.resetAllData();
      setResetOpen(false);
      await onMutated('Cleared all database records. Ready for your initial data upload.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reset data');
    } finally {
      setSubmittingCsv(false);
    }
  };

  const csvSlots: Array<{
    id: string;
    kind: 'warehouses' | 'suppliers' | 'inventory' | 'sales';
    title: string;
    desc: string;
    state: CsvSlotState | null;
    setter: (val: CsvSlotState | null) => void;
  }> = [
    {
      id: whFileId,
      kind: 'warehouses',
      title: '1. Warehouses CSV',
      desc: 'Columns: code, name, city, state, capacity_units',
      state: whCsv,
      setter: setWhCsv,
    },
    {
      id: supFileId,
      kind: 'suppliers',
      title: '2. Suppliers CSV',
      desc: 'Columns: code, name, contact_email, phone, city, payment_terms_days',
      state: supCsv,
      setter: setSupCsv,
    },
    {
      id: invFileId,
      kind: 'inventory',
      title: '3. Products & Opening Stock CSV',
      desc: 'Columns: sku, name, category, unit_cost, selling_price, warehouse_code, opening_qty, supplier_code...',
      state: invCsv,
      setter: setInvCsv,
    },
    {
      id: salesFileId,
      kind: 'sales',
      title: '4. Historical Daily Sales CSV',
      desc: 'Columns: sku, warehouse_code, sale_date (YYYY-MM-DD), quantity_sold, was_stockout',
      state: salesCsv,
      setter: setSalesCsv,
    },
  ];

  return (
    <>
      {errorMsg && (
        <div className="banner banner-danger" role="alert">
          <span>{errorMsg}</span>
        </div>
      )}

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Upload Your Initial Inventory &amp; Supply Chain CSVs</h2>
            <p className="hint" style={{ margin: '0.2rem 0 0' }}>
              Download the CSV templates, fill in your own warehouses, suppliers, opening stock, and past sales, then import atomically into PostgreSQL.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            onClick={() => setResetOpen(true)}
          >
            <Trash2 size={14} aria-hidden="true" />
            <span>Clear All Data</span>
          </button>
        </div>

        <form onSubmit={handleCsvImport}>
          <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
            {csvSlots.map((slot) => (
              <div
                key={slot.kind}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: '10px',
                  padding: '0.9rem',
                  background: 'var(--surface-alt)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.6rem',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                  <strong>{slot.title}</strong>
                  <a
                    className="btn btn-sm"
                    href={api.getImportTemplateUrl(slot.kind)}
                    download={`stockpilot-${slot.kind}-template.csv`}
                  >
                    <Download size={13} aria-hidden="true" />
                    <span>Template</span>
                  </a>
                </div>
                <span className="hint">{slot.desc}</span>
                <div className="field" style={{ minInlineSize: 0 }}>
                  <label htmlFor={slot.id}>Choose CSV file</label>
                  <input
                    id={slot.id}
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleFilePick(slot.setter)}
                  />
                </div>
                {slot.state && (
                  <StatusBadge
                    tone="ok"
                    label={`${slot.state.fileName} (${slot.state.rowCount} rows)`}
                  />
                )}
              </div>
            ))}
          </div>

          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.85rem',
              marginBlockStart: '1rem',
            }}
          >
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={runForecasts}
                onChange={(e) => setRunForecasts(e.target.checked)}
              />
              <span>Run Scikit-learn demand forecasts automatically after import</span>
            </label>

            <button type="submit" className="btn btn-primary" disabled={submittingCsv}>
              <UploadCloud size={16} aria-hidden="true" />
              <span>{submittingCsv ? 'Importing...' : 'Import Uploaded CSVs'}</span>
            </button>
          </div>
        </form>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Or Add Initial Records Manually</h2>
            <p className="hint" style={{ margin: '0.2rem 0 0' }}>
              Quickly create your first warehouse, supplier, or SKU with opening batch stock without a spreadsheet.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
            {(['warehouse', 'supplier', 'product'] as const).map((m) => (
              <button
                key={m}
                type="button"
                className={`btn btn-sm ${manualMode === m ? 'btn-primary' : ''}`}
                onClick={() => setManualMode(m)}
              >
                <FileSpreadsheet size={14} aria-hidden="true" />
                <span>
                  {m === 'warehouse'
                    ? '1. Add Warehouse'
                    : m === 'supplier'
                      ? '2. Add Supplier'
                      : '3. Add Product & Stock'}
                </span>
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleManualSubmit} noValidate>
          {manualMode === 'warehouse' && (
            <div className="filter-bar">
              <div className="field">
                <label htmlFor="m-wh-code">Warehouse Code *</label>
                <input id="m-wh-code" required value={whCode} onChange={(e) => setWhCode(e.target.value)} placeholder="BLR-01" />
              </div>
              <div className="field" style={{ flex: '1 1 200px' }}>
                <label htmlFor="m-wh-name">Warehouse Name *</label>
                <input id="m-wh-name" required value={whName} onChange={(e) => setWhName(e.target.value)} placeholder="Main Hub" />
              </div>
              <div className="field">
                <label htmlFor="m-wh-city">City *</label>
                <input id="m-wh-city" required value={whCity} onChange={(e) => setWhCity(e.target.value)} placeholder="Bengaluru" />
              </div>
              <div className="field">
                <label htmlFor="m-wh-state">State *</label>
                <input id="m-wh-state" required value={whState} onChange={(e) => setWhState(e.target.value)} placeholder="Karnataka" />
              </div>
              <button type="submit" className="btn btn-primary" disabled={submittingManual}>
                <Plus size={15} aria-hidden="true" />
                <span>Save Warehouse</span>
              </button>
            </div>
          )}

          {manualMode === 'supplier' && (
            <div className="filter-bar">
              <div className="field">
                <label htmlFor="m-sup-code">Supplier Code *</label>
                <input id="m-sup-code" required value={supCode} onChange={(e) => setSupCode(e.target.value)} placeholder="SUP-01" />
              </div>
              <div className="field" style={{ flex: '1 1 200px' }}>
                <label htmlFor="m-sup-name">Supplier Name *</label>
                <input id="m-sup-name" required value={supName} onChange={(e) => setSupName(e.target.value)} placeholder="Acme Distributors" />
              </div>
              <div className="field">
                <label htmlFor="m-sup-email">Email *</label>
                <input id="m-sup-email" type="email" required value={supEmail} onChange={(e) => setSupEmail(e.target.value)} placeholder="orders@acme.in" />
              </div>
              <div className="field">
                <label htmlFor="m-sup-phone">Phone *</label>
                <input id="m-sup-phone" required value={supPhone} onChange={(e) => setSupPhone(e.target.value)} placeholder="+91-9800000001" />
              </div>
              <div className="field">
                <label htmlFor="m-sup-city">City *</label>
                <input id="m-sup-city" required value={supCity} onChange={(e) => setSupCity(e.target.value)} placeholder="Mumbai" />
              </div>
              <button type="submit" className="btn btn-primary" disabled={submittingManual}>
                <Plus size={15} aria-hidden="true" />
                <span>Save Supplier</span>
              </button>
            </div>
          )}

          {manualMode === 'product' && (
            <div className="filter-bar">
              <div className="field">
                <label htmlFor="m-sku">SKU *</label>
                <input id="m-sku" required value={sku} onChange={(e) => setSku(e.target.value)} placeholder="SKU-101" />
              </div>
              <div className="field" style={{ flex: '1 1 200px' }}>
                <label htmlFor="m-pname">Product Name *</label>
                <input id="m-pname" required value={prodName} onChange={(e) => setProdName(e.target.value)} placeholder="Organic Tea 250g" />
              </div>
              <div className="field">
                <label htmlFor="m-pcat">Category *</label>
                <input id="m-pcat" required value={prodCat} onChange={(e) => setProdCat(e.target.value)} placeholder="Beverages" />
              </div>
              <div className="field">
                <label htmlFor="m-cost">Unit Cost (₹) *</label>
                <input id="m-cost" type="number" min={0} step="0.01" required value={unitCost} onChange={(e) => setUnitCost(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="m-price">Selling Price (₹) *</label>
                <input id="m-price" type="number" min={0} step="0.01" required value={sellPrice} onChange={(e) => setSellPrice(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="m-wh">Opening Warehouse</label>
                <select id="m-wh" value={openingWhCode || warehouses[0]?.code || ''} onChange={(e) => setOpeningWhCode(e.target.value)}>
                  <option value="">None (catalog only)</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.code}>
                      {w.code} — {w.city}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="m-qty">Opening Qty</label>
                <input id="m-qty" type="number" min={0} value={openingQty} onChange={(e) => setOpeningQty(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="m-sup">Preferred Supplier</label>
                <select id="m-sup" value={linkedSupCode || suppliers[0]?.code || ''} onChange={(e) => setLinkedSupCode(e.target.value)}>
                  <option value="">None</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.code}>
                      {s.code} — {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="m-lead">Lead Time (days)</label>
                <input id="m-lead" type="number" min={1} value={leadDays} onChange={(e) => setLeadDays(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="m-batch">Batch Number</label>
                <input id="m-batch" value={batchNumber} onChange={(e) => setBatchNumber(e.target.value)} placeholder="Optional" />
              </div>
              <div className="field">
                <label htmlFor="m-shelf">Shelf Life (days)</label>
                <input id="m-shelf" type="number" min={1} value={shelfDays} onChange={(e) => setShelfDays(e.target.value)} placeholder="Optional" />
              </div>
              <div className="field">
                <label htmlFor="m-exp">Batch Expiry</label>
                <input id="m-exp" type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} />
              </div>
              <button type="submit" className="btn btn-primary" disabled={submittingManual}>
                <Plus size={15} aria-hidden="true" />
                <span>Save Product</span>
              </button>
            </div>
          )}
        </form>
      </section>

      <ModalDialog
        open={resetOpen}
        title="Clear All StockPilot Data?"
        onClose={() => setResetOpen(false)}
      >
        <p style={{ margin: 0 }}>
          This truncates all warehouses, suppliers, products, inventory batches, purchase orders, forecasts, and sales history so you can upload fresh initial data.
        </p>
        <div className="dialog-actions">
          <button type="button" className="btn" autoFocus onClick={() => setResetOpen(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={submittingCsv}
            onClick={handleResetConfirm}
          >
            {submittingCsv ? 'Clearing...' : 'Yes, Clear All Data'}
          </button>
        </div>
      </ModalDialog>
    </>
  );
}
