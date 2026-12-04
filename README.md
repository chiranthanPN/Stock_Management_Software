# StockPilot

Intelligent Inventory and Supply Chain Management platform for MSMEs.

## Problem

Small and medium businesses often struggle with two opposite inventory issues:
- **Overstocking**, which locks up working capital and increases dead-stock/expiry losses.
- **Stockouts**, which lead to lost sales and disrupted operations.

## Architecture

- **`docker-compose.yml`**: PostgreSQL 16 (`stockpilot-postgres`) and optional containerized ML service.
- **`frontend/`**: React + TypeScript + Vite dashboard (`5173`, proxied to API `:4000`):
  - Overview KPIs, Multi-Warehouse Capital Allocation, and Priority Reorder & Alert Feeds
  - Centralized Multi-Warehouse Inventory, FEFO Batches, ACID Ledger Log, and Inter-Warehouse Transfers
  - Scikit-learn Demand Forecasts (7/14/30d), Reorder Policy Inspector, and Dead-Stock Rebalancer
  - Purchase Order Lifecycle (`DRAFT` → `APPROVED` → `SENT` → `RECEIVED`) & Goods Receipt (GRN)
  - Supplier Scorecards (Empirical Lead Time, OTIF %, Defect Rate) & Alert Center
- **`backend/`**: Node.js + TypeScript + Express + PostgreSQL (`pg`) transactional API:
  - Append-only ACID inventory ledger (`stock_movements`) with row-level `FOR UPDATE` + advisory locks
  - FEFO (First-Expired, First-Out) batch deduction & deadlock-safe inter-warehouse transfers
  - Transactional Outbox (`domain_events`) triggering alert scans and auto-drafted Purchase Orders
  - Empirical supplier lead-time mean/std, OTIF %, defect rate, and composite scorecard
- **`ml-service/`**: Python + FastAPI + Scikit-learn forecasting & optimization service:
  - Time-series feature engineering (`lag_1/7/14/28`, rolling stats, calendar seasonality)
  - Model competition (`HistGradientBoostingRegressor`, `RandomForestRegressor`, `Ridge`) with WAPE/MAE backtesting + Croston-SBA intermittent demand fallback
  - Dynamic Safety Stock, Reorder Point (ROP), EOQ, MOQ/pack-size rounding, and shelf-life cap
  - Dead-stock & overstock detection with inter-warehouse transfer recommendations

## Quick Start

### Option A: One-Command Launcher (`run.py`)
Start Docker Desktop, then run:
```powershell
python run.py
```
Useful flags:
- `python run.py --open` — open `http://localhost:5173` automatically when ready
- `python run.py --seed` — force re-seed sample MSME data
- `python run.py --test` — run Python, Node.js, and React test suites

### Option B: Manual Service Startup

### 1. Start PostgreSQL
```powershell
docker compose up -d postgres
```

### 2. Start Python ML Service
```powershell
cd ml-service
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

### 3. Migrate, Seed & Start Node.js API
```powershell
cd backend
npm.cmd run migrate
npm.cmd run seed
npm.cmd run dev
```

### 4. Start React Frontend
```powershell
cd frontend
npm.cmd run dev
```
Open `http://localhost:5173`.

## Running Tests

```powershell
# Python ML service tests
.\ml-service\.venv\Scripts\pytest.exe ml-service\tests

# Node.js backend tests
npm.cmd --prefix backend test

# React frontend build & tests
npm.cmd --prefix frontend run build
npm.cmd --prefix frontend test
```
