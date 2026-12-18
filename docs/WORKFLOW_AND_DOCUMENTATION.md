# StockPilot — System Workflow & Technical Documentation

This document describes the complete operational workflows, architecture, algorithms, database design, concurrency guarantees, and API surface of **StockPilot**.

For quick installation and running instructions, see [README.md](../README.md).

---

## 1. System Overview & Problem Statement

MSMEs typically lose money in two opposite directions:
- **Overstocking / Dead Stock:** Working capital locked in slow-moving or expiring batches.
- **Stockouts:** Lost revenue and fulfillment delays caused by late reorders or unreliable supplier lead times.

StockPilot provides a single multi-warehouse platform combining **ACID inventory accounting**, **human-operated portals** (Operations Manager, Sales Counter, Warehouse Staff, Supplier Portal), **event-driven alert/PO automation**, and a **Scikit-learn demand forecasting & optimisation service**.

---

## 2. System Architecture

```mermaid
flowchart LR
  subgraph Client["Browser Client"]
    UI["React + JavaScript + Vite (:5173)"]
  end

  subgraph API["Core Application Server"]
    Node["Node.js + Express + JS (:4000)"]
    Outbox["Transactional Outbox Worker (5s poll)"]
  end

  subgraph Data["Persistence Layer"]
    PG[("PostgreSQL 16 (:5432)")]
  end

  subgraph ML["Forecasting & Analytics"]
    FastAPI["Python + FastAPI + Scikit-learn (:8000)"]
  end

  UI -- "REST /api/v1 (Vite proxy)" --> Node
  Node -- "ACID Transactions + FOR UPDATE" --> PG
  Node -- "Enqueue domain_events" --> PG
  Outbox -- "FOR UPDATE SKIP LOCKED" --> PG
  Outbox -- "Alert Scan / Auto-PO" --> Node
  Node -- "POST /forecast/run & /dead-stock/analyze" --> FastAPI
```

### Runtime Orchestration (`run.py`)
`python run.py` starts the stack in dependency order:
1. Creates `.env` from `.env.example` if missing and ensures `ml-service/.venv`, `backend/node_modules`, and `frontend/node_modules` exist.
2. Checks `docker info`; if stopped, runs `docker desktop start` (falling back to `Docker Desktop.exe` on Windows) and starts `stockpilot-postgres` (`docker compose up -d postgres`).
3. Starts `ml-service` (`uvicorn app.main:app --port 8000`) and waits for `/health`.
4. Runs PostgreSQL migrations (`backend/src/db/migrate.js`). Leaves the database empty by default for user uploads unless `--seed` is passed.
5. Starts `backend` (`:4000`) and `frontend` (`:5173`), streaming prefixed logs (`[ml]`, `[api]`, `[web]`).

---

## 3. End-to-End Business Workflow

```mermaid
flowchart TD
  Start["1. Initial Data Upload (CSV or Manual)"] --> Inv["Multi-Warehouse Inventory & FEFO Batches"]
  Inv --> Sales["2. Real Demand Capture (Sales Counter Orders)"]
  Sales --> Ledger["Append-Only stock_movements + sales_history_daily"]
  Ledger --> Events["Transactional Outbox (domain_events)"]

  Events --> Alerts["Alert Sync (Stockout / Low Stock / Expiry / Dead Stock)"]

  Ledger --> PolicyChoice{"3. Replenishment Policy Source"}
  PolicyChoice -- "ML Mode" --> ML["Python Scikit-learn Forecast + SS / ROP / EOQ"]
  PolicyChoice -- "Manual Mode" --> Manual["Warehouse Staff Manual Policy Override"]

  ML --> Rec["reorder_recommendations"]
  Manual --> Rec

  Rec --> PoChoice{"4. Purchase Initiation"}
  PoChoice -- "Auto-Draft" --> DraftPO["Purchase Order (DRAFT, auto_generated=true)"]
  PoChoice -- "Staff Request" --> StaffReq["purchase_requests (PENDING)"]
  StaffReq -- "Manager Converts" --> DraftPO

  DraftPO --> Approved["APPROVED"]
  Approved --> Sent["SENT"]
  Sent --> ASN["5. Supplier Portal: Submit Dispatch (ASN)"]
  ASN --> GRN["6. Receive Goods (GRN)"]
  Sent --> GRN

  GRN --> Inv
  GRN --> SupKPI["7. Recalculate Supplier Lead-Time, OTIF & Score"]
  SupKPI --> ML
```

---

## 4. Role-Based Operational Workflows

A single **Active User Role** selector (`Operations Manager`, `Sales Counter`, `Warehouse Staff`, `Supplier Portal`) and **Acting As** field in [App.jsx](../frontend/src/App.jsx) let different users operate on the same live PostgreSQL database with role-focused views.

| Role | Primary UI Page(s) | What the User Generates | Primary Backend Endpoints |
| :--- | :--- | :--- | :--- |
| **Operations Manager** | `OverviewPage`, `ImportDataPage`, `InventoryPage`, `ForecastingPage`, `ProcurementPage`, `SuppliersAlertsPage` | Initial imports, manual adjustments/transfers, ML forecast runs, PO approvals/sends, GRNs, alert acknowledgements/resolutions | `/dashboard/summary`, `/import/*`, `/forecasts/refresh`, `/purchase-orders/*`, `/alerts/*`, `/suppliers/*` |
| **Sales Counter** | `SalesCounterPage`, `InventoryPage` | Multi-item POS / B2B / Online customer orders that deduct FEFO batches and record real daily sales history | `GET/POST /api/v1/sales-orders` |
| **Warehouse Staff** | `StaffReplenishmentPage`, `InventoryPage`, `ImportDataPage` | Manual Safety Stock / ROP / Suggested Order Qty overrides (`source=MANUAL`), multi-item replenishment requests (`NORMAL`/`URGENT`), transfers | `PUT /api/v1/reorder-policies/manual`, `GET/POST /api/v1/purchase-requests`, `POST /api/v1/inventory/transfers` |
| **Supplier Portal** | `SupplierPortalPage` | Shipment dispatch confirmations (ASN: carrier, tracking/waybill, updated ETA) for `APPROVED`/`SENT`/`PARTIALLY_RECEIVED` POs | `GET /api/v1/supplier-portal/:supplierId/orders`, `POST /api/v1/supplier-portal/dispatch` |

---

## 5. Core Technical Workflows

### 5.1 Initial Data Onboarding Flow
Implemented in [importService.js](../backend/src/services/importService.js) and [ImportDataPage.jsx](../frontend/src/pages/ImportDataPage.jsx):
1. User downloads ready-to-fill CSV templates (`GET /api/v1/import/template/:kind`) for `warehouses`, `suppliers`, `inventory`, and `sales`.
2. Uploaded CSVs are parsed client-side for row-count previews, then sent to `POST /api/v1/import/csv` (Express body limit `15mb`).
3. Server parses RFC-4180 CSV (BOM stripping, quoted commas, escaped quotes, normalized headers) and validates every row (returning clear row-numbered `400 VALIDATION_ERROR` messages on failure).
4. Inside a single PostgreSQL transaction:
   - Upserts `warehouses` by `code`.
   - Upserts `suppliers` by `code`.
   - Upserts `products` by `sku`, links preferred `supplier_products` when `supplier_code` is provided, and adds opening `inventory_batches` + `RECEIPT` `stock_movements` (`reference_type = 'INITIAL_UPLOAD'`).
   - Upserts `sales_history_daily` by `(product_id, warehouse_id, sale_date)`.
   - Enqueues `STOCK_CHANGED` in `domain_events`.
5. Runs `scanAndSyncAlerts()`. If `runForecasts` is true and the ML service is reachable, runs `refreshForecastsFromMl()`.
6. To wipe existing/demo data and re-upload cleanly, `DELETE /api/v1/admin/reset` truncates operational tables in a transaction.

### 5.2 ACID Sales Checkout & FEFO Batch Deduction

Implemented in [inventoryService.js](../backend/src/services/inventoryService.js) (`deductBatchesFefo`) and [salesOrderService.js](../backend/src/services/salesOrderService.js) (`createCustomerOrder`):

```mermaid
sequenceDiagram
  participant SC as Sales Counter UI
  participant API as Node.js API
  participant PG as PostgreSQL

  SC->>API: POST /api/v1/sales-orders
  API->>PG: BEGIN TRANSACTION
  API->>PG: INSERT customer_orders (order_number)
  loop Each Order Line Item
    API->>PG: SELECT pg_advisory_xact_lock(hashtext(productId), hashtext(warehouseId))
    API->>PG: SELECT inventory_batches ... ORDER BY expiry_date ASC NULLS LAST FOR UPDATE
    alt Available < Requested Qty
      API->>PG: ROLLBACK
      API-->>SC: 409 INSUFFICIENT_STOCK
    else Available >= Requested Qty
      API->>PG: UPDATE inventory_batches (decrement FEFO batches)
      API->>PG: INSERT stock_movements (append-only SALE delta + balance_after)
      API->>PG: UPSERT sales_history_daily (qty, revenue, was_stockout)
      API->>PG: INSERT customer_order_items
    end
  end
  API->>PG: INSERT domain_events (STOCK_CHANGED)
  API->>PG: COMMIT
  API->>PG: processPendingOutboxEvents() -> scanAndSyncAlerts()
  API-->>SC: 201 Created (Order Receipt)
```

Key consistency guarantees:
- **Advisory Lock + Row Lock:** `pg_advisory_xact_lock` prevents phantom races even when zero batch rows exist; `FOR UPDATE` serializes concurrent deductions on the same SKU × Warehouse.
- **Idempotency Keys:** `stock_movements.idempotency_key` (`UNIQUE`) prevents double-debits on retried requests.
- **Zero Negative Stock:** Enforced both in service logic and via PostgreSQL `CHECK (quantity_on_hand >= 0)` and `CHECK (quantity_reserved <= quantity_on_hand)`.

### 5.3 Deadlock-Safe Inter-Warehouse Transfers
Implemented in `transferStock` ([inventoryService.js](../backend/src/services/inventoryService.js)):
1. Rejects same-warehouse or non-positive transfers.
2. Sorts `fromWarehouseId` and `toWarehouseId` lexicographically and acquires `pg_advisory_xact_lock` in that deterministic order so simultaneous `A → B` and `B → A` transfers cannot deadlock.
3. Deducts FEFO batches from the source warehouse (`TRANSFER_OUT`), inserts matching destination batches preserving `expiry_date` and `unit_cost` (`TRANSFER_IN`), emits `STOCK_CHANGED`, and commits atomically.

### 5.4 Purchase Order, Staff Request & Dispatch Lifecycle

```mermaid
stateDiagram-v2
  [*] --> PR_PENDING: Staff Submits Request
  PR_PENDING --> CONVERTED_TO_PO: Manager Converts
  PR_PENDING --> PR_REJECTED: Manager Rejects

  [*] --> DRAFT: Manual / ML Auto-Draft
  CONVERTED_TO_PO --> DRAFT
  DRAFT --> APPROVED: Manager Approves
  DRAFT --> CANCELLED: Cancel
  APPROVED --> SENT: Manager Sends (or Supplier ASN)
  APPROVED --> CANCELLED: Cancel
  SENT --> PARTIALLY_RECEIVED: Partial GRN
  SENT --> RECEIVED: Full GRN
  SENT --> CANCELLED: Cancel
  PARTIALLY_RECEIVED --> RECEIVED: Remaining GRN
```

**GRN Receiving & Supplier Feedback Loop (`receivePurchaseOrder` in [purchaseOrderService.js](../backend/src/services/purchaseOrderService.js)):**
- Creates/updates `inventory_batches` with accepted quantities and assigned batch/expiry dates.
- Appends `RECEIPT` entries to `stock_movements`.
- Computes `actual_lead_time_days` (`received_at - sent_at`), `on_time`, and `in_full`.
- Calls `recalculateSupplierMetrics` ([supplierService.js](../backend/src/services/supplierService.js)), updating `supplier_products` (`effective_lead_time_mean`, `effective_lead_time_std`, `otif_rate`, `defect_rate`, `composite_score`), which immediately feeds future Safety Stock and ROP calculations.

### 5.5 Transactional Outbox Event Pipeline
Implemented in [outbox.js](../backend/src/events/outbox.js):
- Every stock mutation commits domain events (`STOCK_CHANGED`, `PO_RECEIVED`, `FORECAST_REFRESHED`) inside the same DB transaction into `domain_events`.
- Workers claim rows with `FOR UPDATE SKIP LOCKED` (inline after mutating API routes and every `OUTBOX_POLL_INTERVAL_MS`, default `5000ms`).
- All three event types trigger `scanAndSyncAlerts()`.
- `FORECAST_REFRESHED` also triggers `autoDraftPurchaseOrders({ actor: 'event-outbox' })`.
- Failed events increment `attempts` and transition to `FAILED` after `5` attempts.

---

## 6. ML Forecasting & Inventory Optimisation Engine

Implemented in [forecasting.py](../ml-service/app/forecasting.py) and [dead_stock.py](../ml-service/app/dead_stock.py).

### 6.1 Demand Forecasting Pipeline (`POST /forecast/run`)
1. **Series Reconstruction & Stockout Uncensoring:** Fills missing daily dates with `0`. Days where `was_stockout = true` and `quantity_sold = 0` are imputed using a 14-day rolling median of non-stockout days so lost sales do not artificially depress forecasts.
2. **Routing Logic:**
   - **Intermittent / Short History** (`< 45` days or `> 65%` zero-demand days): Uses **Croston-SBA** (`croston_sba`, $\alpha = 0.18$) when `>= 14` days and `> 45%` zeros, otherwise **Weighted Moving Average** (`weighted_moving_avg`).
   - **Rich History** (`>= 45` days, `<= 65%` zeros): Builds supervised feature rows (`lag_1`, `lag_7`, `lag_14`, `lag_28`, `roll_mean_7`, `roll_std_7`, `roll_mean_14`, `roll_mean_30`, `sin_dow`, `cos_dow`, `day_of_month`, `is_weekend`, `trend_idx`), holds out the last `7–14` days for backtesting, and competes:
     - `HistGradientBoostingRegressor` (`max_depth=4`, `learning_rate=0.08`, `max_iter=80`)
     - `RandomForestRegressor` (`n_estimators=60`, `max_depth=8`, `min_samples_leaf=2`)
     - `Ridge` (`alpha=1.0`)
   - The lowest-MAE model is refit on the full history and recursively predicts daily demand across requested horizons (`7`, `14`, `30` days), recording `wape`, `mae`, and 90% confidence intervals (`total ± 1.65 · σ_d · √h`).

### 6.2 Inventory Optimisation Formulas
Using forecast daily demand $\hat{d}$, demand std dev $\sigma_d$, empirical supplier lead time $\mu_L$, lead-time std dev $\sigma_L$, service factor $z$ (default `1.65` for ~95%), annual demand $D = 365 \cdot \hat{d}$, order cost $S$, and unit holding cost $H = \max(\text{unit\_cost} \cdot \text{holding\_cost\_rate}, 0.5)$:

- **Safety Stock:** $SS = \lceil z \cdot \sqrt{\mu_L \sigma_d^2 + \hat{d}^2 \sigma_L^2} \rceil$
- **Reorder Point:** $ROP = \lceil \hat{d} \cdot \mu_L + SS \rceil$
- **Economic Order Quantity:** $EOQ = \lceil \sqrt{\frac{2 D S}{H}} \rceil$
- **Inventory Position:** $\text{Available} + \text{On-Order}$
- **Shelf-Life Cap:** For perishable SKUs, order quantities are capped at $\lfloor 0.7 \cdot \text{shelf\_life\_days} \cdot \hat{d} \rfloor$ to reduce expiry waste before enforcing supplier `MOQ` and rounding up to `pack_size` multiples.
- **XYZ Volatility Class:** `X` ($CV \le 0.5$), `Y` ($0.5 < CV \le 1.0$), `Z` ($CV > 1.0$), where $CV = \sigma_d / \hat{d}$.

### 6.3 Dead-Stock & Overstock Analyzer (`POST /dead-stock/analyze`)
- `DEAD_STOCK`: `days_since_last_sale >= 60` (default threshold) with `on_hand_qty > 0`.
- `OVERSTOCK`: `days_of_hand >= 120` (default threshold).
- `SLOW_MOVING`: `days_since_last_sale >= 30` and `days_of_hand >= 75` (or no recent demand).
- **Rebalance Matching:** Scans sibling warehouses for the same SKU with demand `> max(0.5, 1.5 × local_demand)` and `< 21` days of cover, calculating a recommended `suggested_transfer_qty`.

---

## 7. Supplier Scorecard & Alert Rules

### Supplier Composite Score (0–100)
Computed in [supplierService.js](../backend/src/services/supplierService.js) per SKU-supplier from GRN history:
- **55%** On-Time In-Full (`otif_rate`)
- **30%** Quality (`1 - defect_rate`)
- **15%** Lead-Time Consistency (`max(0, 1 - σ_L / max(μ_L, 1))`)

### Alert Evaluation & Deduplication
Implemented in [alertService.js](../backend/src/services/alertService.js). Alerts use a partial unique index `uq_alerts_open_dedupe` (`WHERE status IN ('OPEN', 'ACKNOWLEDGED')`) so repeated scans update existing open alerts instead of duplicating them, and automatically resolve cleared alerts.

| Alert Type | Trigger Condition | Severity |
| :--- | :--- | :--- |
| `STOCKOUT` | `available_qty == 0` and `reorder_point > 0` | `CRITICAL` |
| `LOW_STOCK` | `0 < available_qty <= reorder_point` | `HIGH` (if `<= safety_stock`) / `MEDIUM` |
| `EXPIRY_CRITICAL` | Batch `quantity_on_hand > 0` expiring in `<= 7` days | `CRITICAL` |
| `EXPIRY_WARNING` | Batch `quantity_on_hand > 0` expiring in `8–30` days | `HIGH` |
| `DEAD_STOCK` | `on_hand_qty > 0` and `days_since_last_sale >= 60` | `MEDIUM` |

---

## 8. Database Schema Overview

Migrations: [001_initial_schema.sql](../backend/db/migrations/001_initial_schema.sql) and [002_multi_role_workflows.sql](../backend/db/migrations/002_multi_role_workflows.sql).

```mermaid
erDiagram
  warehouses ||--o{ inventory_batches : "stores"
  warehouses ||--o{ stock_movements : "logs"
  warehouses ||--o{ sales_history_daily : "records"
  warehouses ||--o{ customer_orders : "fulfills"
  warehouses ||--o{ purchase_orders : "receives"
  warehouses ||--o{ purchase_requests : "requests"

  products ||--o{ supplier_products : "sourced_via"
  suppliers ||--o{ supplier_products : "supplies"
  products ||--o{ inventory_batches : "tracked_in"
  products ||--o{ stock_movements : "audited_in"
  products ||--o{ sales_history_daily : "sold_in"
  products ||--o{ demand_forecasts : "forecasted_by"
  products ||--o{ reorder_recommendations : "governed_by"
  products ||--o{ alerts : "triggers"

  customer_orders ||--o{ customer_order_items : "contains"
  purchase_requests ||--o{ purchase_request_items : "requests"
  purchase_orders ||--o{ purchase_order_items : "contains"
  purchase_orders ||--o{ supplier_dispatches : "tracked_by"
  purchase_orders ||--o{ goods_receipts : "received_via"
  goods_receipts ||--o{ goods_receipt_items : "details"
```

Additional infrastructure tables: `schema_migrations` (migration tracking) and `domain_events` (transactional outbox).

---

## 9. API Reference

### Node.js Backend (`http://localhost:4000`)

| Area | Method & Path | Purpose |
| :--- | :--- | :--- |
| Health | `GET /health`, `GET /api/v1/health/details` | Service, PostgreSQL, and ML health |
| Dashboard | `GET /api/v1/dashboard/summary` | KPI aggregates (value, sales, alerts, POs, OTIF) |
| Master Data | `GET/POST /api/v1/warehouses`, `GET/POST /api/v1/products`, `GET /api/v1/products/:id` | Warehouses and SKU catalog |
| Inventory | `GET /api/v1/inventory`, `/inventory/batches`, `/inventory/movements` | Stock levels, FEFO batches, ledger log |
| Stock Ops | `POST /api/v1/inventory/movements`, `POST /api/v1/inventory/transfers` | ACID movements & deadlock-safe transfers |
| Onboarding | `GET /api/v1/import/template/:kind`, `POST /api/v1/import/csv`, `POST /api/v1/import/bundle`, `DELETE /api/v1/admin/reset` | CSV templates, bulk/manual initial import, reset |
| Sales Counter | `GET/POST /api/v1/sales-orders` | Multi-item POS / B2B / Online customer orders |
| Staff Requests | `GET/POST /api/v1/purchase-requests`, `POST /api/v1/purchase-requests/:id/convert`, `POST /api/v1/purchase-requests/:id/reject` | Human replenishment requests & PO conversion |
| Manual Policy | `PUT /api/v1/reorder-policies/manual` | Override Safety Stock / ROP / Order Qty (`source=MANUAL`) |
| Procurement | `GET/POST /api/v1/purchase-orders`, `POST /api/v1/purchase-orders/auto-generate`, `POST /api/v1/purchase-orders/:id/transition`, `POST /api/v1/purchase-orders/:id/receive` | PO creation, auto-drafting, transitions, GRN receiving |
| Supplier Portal | `GET /api/v1/supplier-portal/:supplierId/orders`, `POST /api/v1/supplier-portal/dispatch` | Vendor PO view & ASN dispatch submission |
| Suppliers | `GET /api/v1/suppliers`, `GET /api/v1/suppliers/:id/performance` | Supplier scorecards & GRN history |
| ML & Analytics | `POST /api/v1/forecasts/refresh`, `GET /api/v1/forecasts`, `GET /api/v1/reorder-suggestions`, `GET /api/v1/dead-stock` | Forecast training, reorder policies, dead-stock analysis |
| Alerts | `GET /api/v1/alerts`, `POST /api/v1/alerts/scan`, `PATCH /api/v1/alerts/:id` | Alert listing, rescanning, acknowledge/resolve |

### Python ML Service (`http://localhost:8000`)

| Method & Path | Purpose |
| :--- | :--- |
| `GET /health` | ML service health check |
| `POST /forecast/run` | Scikit-learn demand forecast competition + SS / ROP / EOQ / XYZ computation |
| `POST /dead-stock/analyze` | Dead-stock, slow-moving, overstock detection & rebalance recommendations |

Interactive OpenAPI docs are available at `http://localhost:8000/docs` while `ml-service` is running.

---

## 10. Verification & Test Suite

Run `python run.py --test` to execute all checks:

| Layer | Suite | Coverage |
| :--- | :--- | :--- |
| **Python ML** | [test_forecasting.py](../ml-service/tests/test_forecasting.py) (`pytest`) | Health check, Scikit-learn model selection, Croston-SBA/WMA fallback, shelf-life cap, dead-stock rebalance detection |
| **Node.js Backend** | [api.test.js](../backend/tests/api.test.js) (`node --check` + `vitest`) | Health check, Zod validation across movements/transfers/import/sales orders/requests/manual policies/dispatches, RFC-4180 CSV parser, plus live PostgreSQL ACID/FEFO/concurrency/GRN integration test (runs when PostgreSQL is reachable) |
| **React Frontend** | [App.test.jsx](../frontend/src/App.test.jsx) (`vite build` + `vitest`) | Executive KPI rendering, sortable table interaction, native modal `<dialog>`, Initial Data Upload view, and role switching (`Sales Counter`, `Warehouse Staff`, `Supplier Portal`) with mocked `fetch` |
