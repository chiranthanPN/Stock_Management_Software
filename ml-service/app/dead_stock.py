from __future__ import annotations

from collections import defaultdict

from app.schemas import DeadStockFinding, DeadStockItemInput


def analyze_dead_stock(
    items: list[DeadStockItemInput],
    no_sale_days_threshold: int = 60,
    overstock_doh_threshold: float = 120.0,
) -> tuple[list[DeadStockFinding], float]:
    """Identify dead stock, slow-moving stock, and overstock, plus inter-warehouse rebalance targets."""
    by_product: dict[str, list[DeadStockItemInput]] = defaultdict(list)
    for item in items:
        by_product[item.product_id].append(item)

    findings: list[DeadStockFinding] = []
    total_locked_capital = 0.0

    for item in items:
        if item.on_hand_qty <= 0:
            continue

        doh = (
            round(item.on_hand_qty / item.predicted_daily_demand, 1)
            if item.predicted_daily_demand > 0.01
            else None
        )

        classification: str | None = None
        if item.days_since_last_sale >= no_sale_days_threshold:
            classification = "DEAD_STOCK"
        elif doh is not None and doh >= overstock_doh_threshold:
            classification = "OVERSTOCK"
        elif item.days_since_last_sale >= max(30, no_sale_days_threshold // 2) and (doh is None or doh >= 75.0):
            classification = "SLOW_MOVING"

        if classification is None:
            continue

        locked_capital = round(item.on_hand_qty * item.unit_cost, 2)
        total_locked_capital += locked_capital

        # Look for another warehouse selling this SKU faster with < 21 days of cover.
        best_target: DeadStockItemInput | None = None
        best_target_demand = 0.0
        for sibling in by_product[item.product_id]:
            if sibling.warehouse_id == item.warehouse_id:
                continue
            sibling_doh = (
                sibling.on_hand_qty / sibling.predicted_daily_demand
                if sibling.predicted_daily_demand > 0.05
                else 999.0
            )
            if sibling.predicted_daily_demand > max(0.5, item.predicted_daily_demand * 1.5) and sibling_doh < 21.0:
                if sibling.predicted_daily_demand > best_target_demand:
                    best_target = sibling
                    best_target_demand = sibling.predicted_daily_demand

        transfer_qty = 0
        if best_target is not None:
            needed_30d = max(0, int(round(best_target.predicted_daily_demand * 30 - best_target.available_qty)))
            excess_here = max(0, item.available_qty - int(round(item.predicted_daily_demand * 30)))
            transfer_qty = min(needed_30d, excess_here)

        if best_target is not None and transfer_qty > 0:
            action = f"Transfer {transfer_qty} units to {best_target.warehouse_code} (high demand, low cover)"
        elif classification == "DEAD_STOCK":
            action = "Halt auto-reordering; run 20-30% clearance markdown or bundle with fast-moving SKUs"
        elif classification == "OVERSTOCK":
            action = "Pause replenishment until Days of Hand drops below 45 days"
        else:
            action = "Monitor velocity and offer targeted B2B promotional discount"

        findings.append(
            DeadStockFinding(
                product_id=item.product_id,
                sku=item.sku,
                product_name=item.product_name,
                warehouse_id=item.warehouse_id,
                warehouse_code=item.warehouse_code,
                classification=classification,  # type: ignore[arg-type]
                on_hand_qty=item.on_hand_qty,
                locked_capital=locked_capital,
                days_since_last_sale=item.days_since_last_sale,
                days_of_hand=doh,
                recommended_action=action,
                transfer_target_warehouse_id=best_target.warehouse_id if transfer_qty > 0 and best_target else None,
                transfer_target_warehouse_code=best_target.warehouse_code if transfer_qty > 0 and best_target else None,
                suggested_transfer_qty=transfer_qty,
            )
        )

    findings.sort(key=lambda f: f.locked_capital, reverse=True)
    return findings, round(total_locked_capital, 2)
