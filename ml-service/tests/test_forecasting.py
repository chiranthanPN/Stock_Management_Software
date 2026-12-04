from datetime import date, timedelta

from fastapi.testclient import TestClient

from app.dead_stock import analyze_dead_stock
from app.forecasting import compute_inventory_policy, run_forecast_batch
from app.main import app
from app.schemas import DailySalePoint, DeadStockItemInput, SkuWarehouseInput

client = TestClient(app)


def _generate_sales(days: int, base: int = 20, intermittent: bool = False) -> list[DailySalePoint]:
    start = date(2026, 6, 1)
    out: list[DailySalePoint] = []
    for i in range(days):
        dt = start + timedelta(days=i)
        if intermittent:
            qty = 8 if i % 9 == 0 else 0
        else:
            weekend_boost = 6 if dt.weekday() >= 5 else 0
            qty = base + weekend_boost + (i % 5)
        out.append(DailySalePoint(sale_date=dt, quantity_sold=qty, was_stockout=False))
    return out


def test_health_endpoint() -> None:
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"


def test_ml_forecast_selects_sklearn_model_for_long_series() -> None:
    item = SkuWarehouseInput(
        product_id="p1",
        sku="SKU-001",
        warehouse_id="w1",
        warehouse_code="BLR-01",
        unit_cost=100.0,
        selling_price=160.0,
        available_qty=40,
        on_order_qty=0,
        lead_time_mean_days=5.0,
        lead_time_std_days=1.2,
        moq=50,
        pack_size=10,
        sales_history=_generate_sales(120, base=18),
    )
    results, summary = run_forecast_batch([item], [7, 14, 30])
    assert summary["items_processed"] == 1
    out = results[0]
    assert len(out.forecasts) == 3
    assert out.forecasts[0].model_name in {"hist_gradient_boosting", "random_forest", "ridge_regression"}
    assert out.forecasts[0].predicted_daily_demand > 10.0
    assert out.recommendation.needs_reorder is True
    assert out.recommendation.suggested_order_qty >= 50
    assert out.recommendation.suggested_order_qty % 10 == 0


def test_intermittent_sku_uses_croston_or_wma_fallback() -> None:
    item = SkuWarehouseInput(
        product_id="p2",
        sku="SKU-SPARSE",
        warehouse_id="w1",
        warehouse_code="BLR-01",
        unit_cost=250.0,
        selling_price=400.0,
        available_qty=5,
        on_order_qty=0,
        sales_history=_generate_sales(60, intermittent=True),
    )
    results, _ = run_forecast_batch([item], [30])
    assert results[0].forecasts[0].model_name in {"croston_sba", "weighted_moving_avg"}


def test_shelf_life_cap_limits_order_quantity() -> None:
    item = SkuWarehouseInput(
        product_id="p3",
        sku="SKU-DAIRY",
        warehouse_id="w1",
        warehouse_code="BLR-01",
        unit_cost=40.0,
        selling_price=65.0,
        order_cost=5000.0,  # Very high order cost drives huge EOQ
        holding_cost_rate=0.10,
        shelf_life_days=14,
        available_qty=10,
        on_order_qty=0,
        lead_time_mean_days=3.0,
        lead_time_std_days=0.5,
        moq=10,
        pack_size=5,
    )
    rec = compute_inventory_policy(item, predicted_daily_demand=10.0, demand_std=2.0)
    assert rec.needs_reorder is True
    assert rec.rationale["shelf_life_capped"] is True
    assert rec.suggested_order_qty <= 105  # 0.7 * 14 * 10 = 98 -> rounded to pack 5 = 100


def test_dead_stock_detects_rebalance_transfer_opportunity() -> None:
    findings, total_locked = analyze_dead_stock(
        [
            DeadStockItemInput(
                product_id="p4",
                sku="SKU-SNACK",
                product_name="Roasted Makhana 100g",
                warehouse_id="w-del",
                warehouse_code="DEL-01",
                on_hand_qty=400,
                available_qty=400,
                unit_cost=45.0,
                predicted_daily_demand=0.2,
                days_since_last_sale=75,
            ),
            DeadStockItemInput(
                product_id="p4",
                sku="SKU-SNACK",
                product_name="Roasted Makhana 100g",
                warehouse_id="w-blr",
                warehouse_code="BLR-01",
                on_hand_qty=20,
                available_qty=20,
                unit_cost=45.0,
                predicted_daily_demand=8.0,
                days_since_last_sale=0,
            ),
        ]
    )
    assert len(findings) == 1
    assert findings[0].classification == "DEAD_STOCK"
    assert findings[0].transfer_target_warehouse_code == "BLR-01"
    assert findings[0].suggested_transfer_qty > 0
    assert total_locked == 18000.0
