from __future__ import annotations

import math
from datetime import date, timedelta
from typing import Any

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import Ridge

from app.schemas import (
    DailySalePoint,
    HorizonForecast,
    ItemForecastOutput,
    ReorderRecommendationOut,
    SkuWarehouseInput,
)

FEATURE_COLUMNS = [
    "lag_1",
    "lag_7",
    "lag_14",
    "lag_28",
    "roll_mean_7",
    "roll_std_7",
    "roll_mean_14",
    "roll_mean_30",
    "sin_dow",
    "cos_dow",
    "day_of_month",
    "is_weekend",
    "trend_idx",
]


def _build_continuous_series(sales_history: list[DailySalePoint]) -> pd.DataFrame:
    """Convert sparse daily sales into a continuous date-indexed series with stockout uncensoring."""
    if not sales_history:
        return pd.DataFrame(columns=["ds", "y", "was_stockout"])

    raw = pd.DataFrame(
        [
            {
                "ds": pd.Timestamp(p.sale_date),
                "y": float(p.quantity_sold),
                "was_stockout": p.was_stockout,
            }
            for p in sales_history
        ]
    )
    raw = (
        raw.groupby("ds", as_index=False)
        .agg({"y": "sum", "was_stockout": "max"})
        .sort_values("ds")
    )

    full_dates = pd.date_range(raw["ds"].min(), raw["ds"].max(), freq="D")
    df = pd.DataFrame({"ds": full_dates}).merge(raw, on="ds", how="left")
    df["y"] = df["y"].fillna(0.0)
    df["was_stockout"] = df["was_stockout"].fillna(False).astype(bool)

    # Uncensor stockout days using rolling median of non-stockout days so zero sales during
    # stockouts do not artificially depress future demand forecasts.
    non_stockout_median = (
        df.loc[~df["was_stockout"], "y"].rolling(14, min_periods=1).median().reindex(df.index).ffill().bfill()
    )
    censored_mask = df["was_stockout"] & (df["y"] <= 0.0)
    if censored_mask.any():
        fallback_val = float(df.loc[~df["was_stockout"], "y"].median() or 0.0)
        df.loc[censored_mask, "y"] = non_stockout_median.loc[censored_mask].fillna(fallback_val)

    return df.reset_index(drop=True)


def _compute_feature_row(history_values: list[float], target_date: pd.Timestamp, trend_idx: int) -> list[float]:
    n = len(history_values)

    def lag(k: int) -> float:
        return float(history_values[-k]) if n >= k else float(np.mean(history_values))

    w7 = history_values[-7:]
    w14 = history_values[-14:]
    w30 = history_values[-30:]
    dow = target_date.day_of_week
    angle = 2.0 * math.pi * dow / 7.0

    return [
        lag(1),
        lag(7),
        lag(14),
        lag(28),
        float(np.mean(w7)),
        float(np.std(w7, ddof=0)),
        float(np.mean(w14)),
        float(np.mean(w30)),
        math.sin(angle),
        math.cos(angle),
        float(target_date.day),
        1.0 if dow >= 5 else 0.0,
        float(trend_idx),
    ]


def _make_supervised_dataset(df: pd.DataFrame, start_idx: int = 28) -> tuple[np.ndarray, np.ndarray]:
    values = df["y"].tolist()
    dates = df["ds"].tolist()
    X_rows: list[list[float]] = []
    y_rows: list[float] = []

    for idx in range(start_idx, len(values)):
        X_rows.append(_compute_feature_row(values[:idx], dates[idx], idx))
        y_rows.append(float(values[idx]))

    return np.asarray(X_rows, dtype=float), np.asarray(y_rows, dtype=float)


def _croston_sba(series: np.ndarray, alpha: float = 0.18) -> tuple[float, float]:
    """Syntetos-Boylan Approximation for intermittent/sparse demand."""
    positive_indices = np.where(series > 0)[0]
    if len(positive_indices) == 0:
        return 0.0, 0.0

    z = float(series[positive_indices[0]])
    p = 1.0
    last_idx = int(positive_indices[0])

    for idx in positive_indices[1:]:
        interval = float(idx - last_idx)
        z = alpha * float(series[idx]) + (1.0 - alpha) * z
        p = alpha * interval + (1.0 - alpha) * p
        last_idx = int(idx)

    daily_rate = max(0.0, (1.0 - alpha / 2.0) * (z / max(p, 1.0)))
    std = float(np.std(series[-30:], ddof=0)) if len(series) > 1 else daily_rate * 0.5
    return daily_rate, max(std, 0.1 * daily_rate)


def _select_and_forecast(
    df: pd.DataFrame,
    max_horizon: int,
) -> tuple[np.ndarray, float, float | None, float | None, str]:
    """Train candidate scikit-learn models, backtest on recent window, and forecast daily values."""
    if df.empty:
        return np.zeros(max_horizon), 0.0, None, None, "no_history"

    series = df["y"].to_numpy(dtype=float)
    zero_ratio = float(np.mean(series <= 0.0))

    if len(df) < 45 or zero_ratio > 0.65:
        if len(df) >= 14 and zero_ratio > 0.45:
            daily_rate, std = _croston_sba(series)
            model_name = "croston_sba"
        else:
            window = series[-14:] if len(series) >= 14 else series
            weights = np.linspace(1.0, 2.0, num=len(window))
            daily_rate = float(np.average(window, weights=weights))
            std = float(np.std(window, ddof=0)) if len(window) > 1 else max(0.25 * daily_rate, 0.25)
            model_name = "weighted_moving_avg"
        preds = np.full(max_horizon, max(0.0, daily_rate), dtype=float)
        return preds, max(std, 0.05), None, None, model_name

    X_all, y_all = _make_supervised_dataset(df, start_idx=28)
    val_size = min(14, max(7, len(X_all) // 5))
    X_train, X_val = X_all[:-val_size], X_all[-val_size:]
    y_train, y_val = y_all[:-val_size], y_all[-val_size:]

    hgb_min_leaf = min(20, max(2, len(X_train) // 4))
    candidates: dict[str, Any] = {
        "hist_gradient_boosting": HistGradientBoostingRegressor(
            max_depth=4,
            learning_rate=0.08,
            max_iter=80,
            min_samples_leaf=hgb_min_leaf,
            random_state=42,
        ),
        "random_forest": RandomForestRegressor(
            n_estimators=60, max_depth=8, min_samples_leaf=2, random_state=42, n_jobs=1
        ),
        "ridge_regression": Ridge(alpha=1.0),
    }

    best_name = "ridge_regression"
    best_mae = float("inf")
    best_wape: float | None = None
    best_residuals = np.zeros_like(y_val)

    for name, model in candidates.items():
        model.fit(X_train, y_train)
        val_pred = np.clip(model.predict(X_val), 0.0, None)
        mae = float(np.mean(np.abs(y_val - val_pred)))
        denom = float(np.sum(y_val))
        wape = float(np.sum(np.abs(y_val - val_pred)) / denom) if denom > 0 else None
        if mae < best_mae:
            best_mae = mae
            best_wape = wape
            best_name = name
            best_residuals = y_val - val_pred

    # Refit winning model on the full supervised dataset for forward recursive prediction.
    final_model = candidates[best_name]
    final_model.fit(X_all, y_all)

    rolling_history = series.tolist()
    last_date: pd.Timestamp = df["ds"].iloc[-1]
    base_trend = len(df)
    forecasts: list[float] = []

    for step in range(1, max_horizon + 1):
        target_dt = last_date + pd.Timedelta(days=step)
        row = np.asarray([_compute_feature_row(rolling_history, target_dt, base_trend + step - 1)], dtype=float)
        pred = max(0.0, float(final_model.predict(row)[0]))
        forecasts.append(pred)
        rolling_history.append(pred)

    resid_std = float(np.std(best_residuals, ddof=1)) if len(best_residuals) > 1 else 0.0
    empirical_std = float(np.std(series[-30:], ddof=0))
    demand_std = max(resid_std, 0.5 * empirical_std, 0.1)

    return np.asarray(forecasts, dtype=float), demand_std, best_wape, best_mae, best_name


def compute_inventory_policy(
    item: SkuWarehouseInput,
    predicted_daily_demand: float,
    demand_std: float,
) -> ReorderRecommendationOut:
    """Calculate Safety Stock, ROP, EOQ, and shelf-life-aware suggested order quantity."""
    z = item.service_level_z
    mu_l = item.lead_time_mean_days
    sigma_l = item.lead_time_std_days

    safety_stock = math.ceil(
        z * math.sqrt(max(0.0, mu_l * (demand_std**2) + (predicted_daily_demand**2) * (sigma_l**2)))
    )
    reorder_point = math.ceil(predicted_daily_demand * mu_l + safety_stock)

    annual_demand = max(0.0, predicted_daily_demand * 365.0)
    unit_holding_cost = max(item.unit_cost * item.holding_cost_rate, 0.5)
    eoq = (
        max(1, math.ceil(math.sqrt((2.0 * annual_demand * item.order_cost) / unit_holding_cost)))
        if annual_demand > 0
        else 0
    )

    inventory_position = item.available_qty + item.on_order_qty
    needs_reorder = inventory_position <= reorder_point and predicted_daily_demand > 0

    shelf_life_cap: int | None = None
    shelf_life_capped = False
    suggested_qty = 0

    if needs_reorder:
        # Order enough to cover EOQ plus any deficit below ROP.
        deficit = max(0, reorder_point - inventory_position)
        raw_target = max(eoq, deficit + math.ceil(predicted_daily_demand * mu_l))

        if item.shelf_life_days is not None and predicted_daily_demand > 0:
            # Avoid ordering more than 70% of shelf-life demand to minimize expiry waste.
            shelf_life_cap = max(1, math.floor(0.7 * item.shelf_life_days * predicted_daily_demand))
            if raw_target > shelf_life_cap:
                raw_target = shelf_life_cap
                shelf_life_capped = True

        # Enforce supplier MOQ and pack-size rounding.
        pack = max(1, item.pack_size)
        rounded = math.ceil(max(raw_target, item.moq) / pack) * pack
        suggested_qty = int(rounded)

    days_of_cover = (
        round(item.available_qty / predicted_daily_demand, 2)
        if predicted_daily_demand > 0.01
        else None
    )

    cv = (demand_std / predicted_daily_demand) if predicted_daily_demand > 0.01 else 9.99
    xyz_class = "X" if cv <= 0.5 else ("Y" if cv <= 1.0 else "Z")

    return ReorderRecommendationOut(
        product_id=item.product_id,
        warehouse_id=item.warehouse_id,
        preferred_supplier_id=item.preferred_supplier_id,
        safety_stock=int(safety_stock),
        reorder_point=int(reorder_point),
        eoq=int(eoq),
        suggested_order_qty=int(suggested_qty),
        available_qty=item.available_qty,
        on_order_qty=item.on_order_qty,
        inventory_position=inventory_position,
        days_of_cover=days_of_cover,
        needs_reorder=needs_reorder,
        xyz_class=xyz_class,
        rationale={
            "predicted_daily_demand": round(predicted_daily_demand, 3),
            "demand_std": round(demand_std, 3),
            "lead_time_mean_days": round(mu_l, 2),
            "lead_time_std_days": round(sigma_l, 2),
            "service_level_z": z,
            "moq": item.moq,
            "pack_size": item.pack_size,
            "shelf_life_cap": shelf_life_cap,
            "shelf_life_capped": shelf_life_capped,
            "moq_exceeded_shelf_life": bool(
                shelf_life_capped and shelf_life_cap is not None and item.moq > shelf_life_cap
            ),
        },
    )


def run_forecast_batch(
    items: list[SkuWarehouseInput],
    horizons: list[int],
) -> tuple[list[ItemForecastOutput], dict[str, Any]]:
    valid_horizons = sorted({h for h in horizons if h > 0}) or [30]
    max_h = max(valid_horizons)
    results: list[ItemForecastOutput] = []
    model_counts: dict[str, int] = {}
    reorder_count = 0

    for item in items:
        df = _build_continuous_series(item.sales_history)
        daily_preds, demand_std, wape, mae, model_name = _select_and_forecast(df, max_h)
        model_counts[model_name] = model_counts.get(model_name, 0) + 1

        horizon_outputs: list[HorizonForecast] = []
        for h in valid_horizons:
            slice_preds = daily_preds[:h]
            total_pred = float(np.sum(slice_preds))
            avg_daily = total_pred / h if h > 0 else 0.0
            horizon_std = demand_std * math.sqrt(h)
            lower = max(0.0, total_pred - 1.65 * horizon_std)
            upper = total_pred + 1.65 * horizon_std

            horizon_outputs.append(
                HorizonForecast(
                    horizon_days=h,
                    predicted_daily_demand=round(avg_daily, 4),
                    demand_std=round(demand_std, 4),
                    total_predicted_demand=round(total_pred, 2),
                    lower_bound_total=round(lower, 2),
                    upper_bound_total=round(upper, 2),
                    wape=round(wape, 4) if wape is not None else None,
                    mae=round(mae, 4) if mae is not None else None,
                    model_name=model_name,
                )
            )

        lead_horizon = min(max_h, max(1, round(item.lead_time_mean_days)))
        lead_daily_demand = float(np.mean(daily_preds[:lead_horizon])) if len(daily_preds) > 0 else 0.0
        rec = compute_inventory_policy(item, lead_daily_demand, demand_std)
        if rec.needs_reorder:
            reorder_count += 1

        results.append(
            ItemForecastOutput(
                product_id=item.product_id,
                warehouse_id=item.warehouse_id,
                forecasts=horizon_outputs,
                recommendation=rec,
            )
        )

    summary = {
        "items_processed": len(results),
        "reorder_triggered_count": reorder_count,
        "model_distribution": model_counts,
    }
    return results, summary
