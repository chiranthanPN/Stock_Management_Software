# StockPilot — Intelligent Inventory & Supply Chain Management

StockPilot helps small and medium businesses (MSMEs) decide **what to purchase, when to purchase it, and how much stock to maintain** across multiple warehouses—preventing both working-capital lockup (overstock/dead stock) and lost sales (stockouts).

> For complete architecture diagrams, end-to-end workflows, ML formulas, DB schema ER diagram, and API specs, see [docs/WORKFLOW_AND_DOCUMENTATION.md](docs/WORKFLOW_AND_DOCUMENTATION.md).

---

## Development resources

- [Developer guide and feature roadmap](docs/DEVELOPER_GUIDE.md)
- [Android installation and API configuration](frontend/MOBILE.md)

## Architecture

| Component | Path | Port | Responsibilities |
| :--- | :--- | :--- | :--- |
| **PostgreSQL 16** | `docker-compose.yml` | `5432` | ACID stock ledger, multi-warehouse FEFO batches, POs, GRNs, forecasts, alerts, transactional outbox |
| **Python ML Service** | `ml-service/` | `8000` | FastAPI + Scikit-learn (`HistGradientBoosting`, `RandomForest`, `Ridge`, `Croston-SBA`), Safety Stock, ROP, EOQ, dead-stock analysis |
| **Node.js + JS API** | `backend/` | `4000` | Express REST API, row-level locking (`FOR UPDATE` + advisory locks), CSV onboarding, PO lifecycle, outbox worker |
| **React + JS UI** | `frontend/` | `5173` | Role-based command center: Manager BI, Initial CSV/Manual Upload, Sales Counter, Warehouse Staff, Supplier Portal |

---

## Prerequisites

- **Docker Desktop** (for PostgreSQL 16, or an existing PostgreSQL instance with `--skip-db`)
- **Node.js** `v22.12+` or `v24` (verified on `v24.22.0`)
- **Python** `3.10+` (verified on `3.15.0` with `scikit-learn >= 1.9.1`)

---

## Setup Guide

### Option A: One-Command Setup & Launch (Recommended)

From the repository root:

```powershell
cd A:\projects\stockpilot
python run.py --open
```

What `run.py` automatically handles:
1. Creates `.env` from `.env.example` if missing.
2. Creates `ml-service/.venv` and installs Python dependencies if missing, and runs `npm install` in `backend/` and `frontend/` if `node_modules/` is missing.
3. Checks Docker; if the Docker daemon is stopped, starts Docker Desktop automatically and brings up `stockpilot-postgres` via `docker compose up -d postgres`.
4. Starts the Python ML service (`:8000`) and waits for `/health`.
5. Applies SQL migrations (`001_initial_schema.sql`, `002_multi_role_workflows.sql`).
6. Starts the Node.js API (`:4000`) and React Vite UI (`:5173`) and opens `http://localhost:5173` when `--open` is passed.

Press `Ctrl+C` in that terminal to cleanly stop all services.

#### `run.py` CLI Flags

| Flag | Description |
| :--- | :--- |
| `python run.py` | Start full stack with an empty database ready for your own initial upload (or keeps existing DB data) |
| `python run.py --open` | Start full stack and automatically open `http://localhost:5173` |
| `python run.py --seed` | Populate sample MSME retail/FMCG data (3 warehouses, 4 suppliers, 14 SKUs, 180d sales) and run ML forecasts |
| `python run.py --skip-db` | Skip Docker PostgreSQL startup and connect to the `DATABASE_URL` configured in `.env` |
| `python run.py --test` | Run Python `pytest`, Node.js syntax check + `vitest`, and React `vite build` + `vitest` |

---

### Option B: Manual Service-by-Service Setup

If you prefer running each service in its own terminal:

#### 1. Configure Environment
```powershell
Copy-Item .env.example .env
```

#### 2. Start PostgreSQL
```powershell
docker compose up -d postgres
```

#### 3. Start Python Scikit-learn ML Service
```powershell
cd ml-service
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

#### 4. Migrate & Start Node.js Backend API
*(On Windows PowerShell, use `npm.cmd` if `npm.ps1` execution policy is restricted.)*
```powershell
cd backend
npm.cmd install
npm.cmd run migrate
# Optional: npm.cmd run seed   # Only if you want sample MSME demo data instead of uploading your own
npm.cmd run dev
```

#### 5. Start React Frontend
```powershell
cd frontend
npm.cmd install
npm.cmd run dev
```
Open `http://localhost:5173`.

---

## Environment Variables (`.env`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `POSTGRES_USER` | `stockpilot` | PostgreSQL username for Docker container |
| `POSTGRES_PASSWORD` | `stockpilot_dev_pass` | PostgreSQL password |
| `POSTGRES_DB` | `stockpilot` | Database name |
| `POSTGRES_PORT` | `5432` | Host port mapped to PostgreSQL |
| `DATABASE_URL` | `postgresql://stockpilot:stockpilot_dev_pass@localhost:5432/stockpilot` | Connection string used by Node.js backend |
| `PORT` | `4000` | Node.js API port |
| `NODE_ENV` | `development` | Node environment |
| `ML_SERVICE_URL` | `http://localhost:8000` | URL of Python FastAPI ML service |
| `OUTBOX_POLL_INTERVAL_MS` | `5000` | Transactional outbox polling interval (ms) |
| `ML_PORT` | `8000` | Python ML service port |

---

## Usage Guide

### Step 1: Initial Data Onboarding (`Initial Data Upload`)

By default, StockPilot starts with a clean, empty database. Open **Initial Data Upload** in the sidebar (or click **Upload Initial Data** on the Overview welcome banner):

1. **CSV Upload (Recommended for bulk data):**
   - Download the 4 ready-to-fill CSV templates directly in the UI (`Warehouses`, `Suppliers`, `Products & Opening Stock`, `Historical Daily Sales`).
   - Upload any combination of CSVs—you'll see a live row-count preview before importing.
   - Optionally check **Run Scikit-learn demand forecasts automatically after import**, then click **Import Uploaded CSVs**.
2. **Manual Entry:**
   - Use the **1. Add Warehouse**, **2. Add Supplier**, and **3. Add Product & Stock** forms to add your initial records without spreadsheets.
3. **Starting Over:**
   - Click **Clear All Data** (with confirmation modal) at any time to truncate operational tables and re-upload fresh data.

---

### Step 2: Switching User Roles in the Same App

Use the **Active User Role** selector and **Acting As** name field in the left sidebar to switch between four operational personas sharing the same live PostgreSQL database:

#### 1. Operations Manager
- **Overview:** Monitor Total Inventory Value, 30-Day Revenue, Stockouts/Low-Stock counts, Capital at Expiry Risk ($\le 30$ days), Open POs, Supplier OTIF %, and Multi-Warehouse Capital Allocation. Trigger **Run ML Forecasts**, **Auto-Draft POs**, or **Scan Alerts** anytime.
- **Inventory & Ledger:** Search/filter centralized multi-warehouse stock (`Available`, `Reserved`, `On-Order`, `ROP/SS`, `Days of Cover`), inspect **Batches & Expiry**, review the append-only **ACID Ledger Log**, record manual stock movements (`SALE`, `RECEIPT`, `ADJUSTMENT`, `EXPIRED_WRITE_OFF`), or execute atomic **Inter-Warehouse Transfers**.
- **ML Forecasts & Dead Stock:** Compare 7/14/30-day demand predictions with 90% confidence intervals and backtest WAPE, click **Inspect** to view the Safety Stock / ROP / EOQ math (including `ML` vs `MANUAL` source), and act on **Dead-Stock & Overstock** inter-warehouse rebalance suggestions.
- **Purchase Orders:** Convert **Pending Staff Replenishment Requests** into Draft POs, auto-draft POs from ML recommendations, create manual POs, approve/send orders (`DRAFT` → `APPROVED` → `SENT`), and record Goods Receipts (**Receive GRN**) with accepted/rejected quantities and batch expiry dates.
- **Suppliers & Alerts:** Inspect empirical supplier scorecards (promised vs. actual lead time $\mu_L \pm \sigma_L$, OTIF %, defect rate) and acknowledge/resolve active alerts.

#### 2. Sales Counter (Orders & POS)
- Select the **Fulfillment Warehouse**, **Customer Name**, and **Channel** (`POS`, `B2B`, or `ONLINE`).
- Browse live available stock for that warehouse, add items to the cart (quantities capped to available units), and click **Complete Order & Deduct Stock**.
- Each completed order atomically deducts FEFO batches, writes `SALE` entries to `stock_movements`, updates `sales_history_daily` with real customer demand, and triggers low-stock/stockout alert evaluation.

#### 3. Warehouse Staff (Manual Reorder & Requests)
- **Set Manual Reorder Policy (Non-ML):** Choose any SKU × Warehouse and directly set `Safety Stock`, `Reorder Point`, `Suggested Order Qty`, and `Preferred Supplier` (`source = MANUAL`), overriding or replacing ML thresholds.
- **Submit Replenishment Request:** Build a multi-SKU request (`NORMAL` or `URGENT`) with per-line reasons for the Operations Manager to convert into a Draft PO.

#### 4. Supplier Portal
- Select which supplier account you represent (`Acting as Supplier`).
- View all `APPROVED`, `SENT`, `PARTIALLY_RECEIVED`, and `RECEIVED` Purchase Orders addressed to you.
- Click **Submit Dispatch (ASN)** on any active PO to enter carrier name, tracking/waybill number, updated ETA, and dispatch notes.

---

## Key API Endpoints

- `GET /health` & `GET /api/v1/health/details` — API, PostgreSQL, and ML service health
- `GET /api/v1/dashboard/summary` — Executive KPIs
- `GET /api/v1/inventory`, `/inventory/batches`, `/inventory/movements` — Stock, FEFO batches, and ACID ledger
- `POST /api/v1/inventory/movements`, `POST /api/v1/inventory/transfers` — Transactional stock mutations
- `GET /api/v1/import/template/:kind`, `POST /api/v1/import/csv`, `POST /api/v1/import/bundle`, `DELETE /api/v1/admin/reset` — User onboarding & reset
- `GET/POST /api/v1/sales-orders` — Sales Counter customer orders
- `GET/POST /api/v1/purchase-requests`, `POST /api/v1/purchase-requests/:id/convert`, `PUT /api/v1/reorder-policies/manual` — Staff manual policies & requisitions
- `GET /api/v1/supplier-portal/:supplierId/orders`, `POST /api/v1/supplier-portal/dispatch` — Supplier portal & ASN dispatch
- `GET/POST /api/v1/purchase-orders`, `/auto-generate`, `/:id/transition`, `/:id/receive` — PO & GRN lifecycle
- `POST /api/v1/forecasts/refresh`, `GET /api/v1/forecasts`, `GET /api/v1/reorder-suggestions`, `GET /api/v1/dead-stock` — ML forecasting & optimization
- `GET /api/v1/suppliers`, `GET /api/v1/suppliers/:id/performance`, `GET /api/v1/alerts` — Supplier scorecards & alerts

---

## Running Tests

Run all builds and unit tests across Python, Node.js, and React:

```powershell
python run.py --test
```

Or run individually:

```powershell
# Python ML service tests
.\ml-service\.venv\Scripts\python.exe -m pytest -v ml-service

# Node.js backend syntax check & tests (ensure PostgreSQL is running for live DB integration assertions)
npm.cmd --prefix backend run check
npm.cmd --prefix backend test

# React frontend build & tests
npm.cmd --prefix frontend run build
npm.cmd --prefix frontend test
```

---

## Troubleshooting

- **Docker daemon not reachable:** Open **Docker Desktop** from the Start menu (or let `python run.py` launch it automatically) and wait until the engine is ready. Alternatively, pass `--skip-db` and point `DATABASE_URL` in `.env` to a running PostgreSQL 16 instance.
- **PowerShell `npm.ps1 cannot be loaded`:** Use `npm.cmd` instead of `npm` in PowerShell, or use `python run.py` which calls `npm.cmd` automatically on Windows.
- **Moved project folder (`ml-service\.venv`):** `python run.py` invokes `.venv\Scripts\python.exe -m ...` so it remains portable, but if you want clean `.exe` wrappers (`pip.exe`, `uvicorn.exe`) after moving directories, delete `ml-service\.venv` and re-run `python run.py`.
