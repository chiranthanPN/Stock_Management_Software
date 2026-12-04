# StockPilot

Intelligent Inventory and Supply Chain Management platform for MSMEs.

## Problem

Small and medium businesses often struggle with two opposite inventory issues:
- **Overstocking**, which locks up working capital and increases dead-stock/expiry losses.
- **Stockouts**, which lead to lost sales and disrupted operations.

## Core Features

- **Centralised Multi-Warehouse Inventory Tracking** (SKU, warehouse, batch/lot, expiry, available vs. reserved stock)
- **Event-Driven Inventory Ledger** with ACID PostgreSQL transactions
- **Demand Forecasting** using historical sales (`Python` + `Scikit-learn`)
- **Inventory Optimisation & Suggested Reorder Quantities** (Safety Stock, ROP, EOQ)
- **Automated Purchase Order (PO) Generation & Receiving**
- **Low-Stock, Stockout-Risk & Expiry Alerts**
- **Dead-Stock & Overstock Identification**
- **Supplier Performance & Lead-Time Tracking**

## Planned Tech Stack

- **Frontend:** React, TypeScript
- **Backend API:** Node.js, TypeScript
- **Database:** PostgreSQL (Docker Compose)
- **ML / Forecasting Service:** Python, Scikit-learn
