from __future__ import annotations

from datetime import date
from typing import Any, Literal
from pydantic import BaseModel, Field


class DailySalePoint(BaseModel):
    sale_date: date
    quantity_sold: int = Field(ge=0)
    was_stockout: bool = False


class SkuWarehouseInput(BaseModel):
    product_id: str
    sku: str
    warehouse_id: str
    warehouse_code: str
    unit_cost: float = Field(ge=0)
    selling_price: float = Field(ge=0)
    order_cost: float = Field(default=250.0, ge=0)
    holding_cost_rate: float = Field(default=0.22, gt=0)
    shelf_life_days: int | None = Field(default=None, gt=0)
    service_level_z: float = Field(default=1.65, gt=0)
    available_qty: int = Field(default=0, ge=0)
    on_order_qty: int = Field(default=0, ge=0)
    preferred_supplier_id: str | None = None
    lead_time_mean_days: float = Field(default=5.0, gt=0)
    lead_time_std_days: float = Field(default=1.0, ge=0)
    moq: int = Field(default=1, ge=1)
    pack_size: int = Field(default=1, ge=1)
    sales_history: list[DailySalePoint] = Field(default_factory=list)


class ForecastRequest(BaseModel):
    items: list[SkuWarehouseInput]
    horizons: list[int] = Field(default_factory=lambda: [7, 14, 30])


class HorizonForecast(BaseModel):
    horizon_days: int
    predicted_daily_demand: float
    demand_std: float
    total_predicted_demand: float
    lower_bound_total: float
    upper_bound_total: float
    wape: float | None
    mae: float | None
    model_name: str


class ReorderRecommendationOut(BaseModel):
    product_id: str
    warehouse_id: str
    preferred_supplier_id: str | None
    safety_stock: int
    reorder_point: int
    eoq: int
    suggested_order_qty: int
    available_qty: int
    on_order_qty: int
    inventory_position: int
    days_of_cover: float | None
    needs_reorder: bool
    xyz_class: Literal["X", "Y", "Z"]
    rationale: dict[str, Any]


class ItemForecastOutput(BaseModel):
    product_id: str
    warehouse_id: str
    forecasts: list[HorizonForecast]
    recommendation: ReorderRecommendationOut


class ForecastResponse(BaseModel):
    results: list[ItemForecastOutput]
    summary: dict[str, Any]


class DeadStockItemInput(BaseModel):
    product_id: str
    sku: str
    product_name: str
    warehouse_id: str
    warehouse_code: str
    on_hand_qty: int = Field(ge=0)
    available_qty: int = Field(ge=0)
    unit_cost: float = Field(ge=0)
    predicted_daily_demand: float = Field(ge=0)
    days_since_last_sale: int = Field(ge=0)


class DeadStockAnalyzeRequest(BaseModel):
    items: list[DeadStockItemInput]
    no_sale_days_threshold: int = Field(default=60, ge=1)
    overstock_doh_threshold: float = Field(default=120.0, gt=0)


class DeadStockFinding(BaseModel):
    product_id: str
    sku: str
    product_name: str
    warehouse_id: str
    warehouse_code: str
    classification: Literal["DEAD_STOCK", "SLOW_MOVING", "OVERSTOCK"]
    on_hand_qty: int
    locked_capital: float
    days_since_last_sale: int
    days_of_hand: float | None
    recommended_action: str
    transfer_target_warehouse_id: str | None = None
    transfer_target_warehouse_code: str | None = None
    suggested_transfer_qty: int = 0


class DeadStockAnalyzeResponse(BaseModel):
    findings: list[DeadStockFinding]
    total_locked_capital: float
