from fastapi import FastAPI

from app.dead_stock import analyze_dead_stock
from app.forecasting import run_forecast_batch
from app.schemas import (
    DeadStockAnalyzeRequest,
    DeadStockAnalyzeResponse,
    ForecastRequest,
    ForecastResponse,
)

app = FastAPI(
    title="StockPilot ML Service",
    description="Demand forecasting (Scikit-learn), inventory optimisation (EOQ/ROP/Safety Stock), and dead-stock analytics.",
    version="1.0.0",
)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "stockpilot-ml"}


@app.post("/forecast/run", response_model=ForecastResponse)
def forecast_run(payload: ForecastRequest) -> ForecastResponse:
    results, summary = run_forecast_batch(payload.items, payload.horizons)
    return ForecastResponse(results=results, summary=summary)


@app.post("/dead-stock/analyze", response_model=DeadStockAnalyzeResponse)
def dead_stock_analyze(payload: DeadStockAnalyzeRequest) -> DeadStockAnalyzeResponse:
    findings, total_locked = analyze_dead_stock(
        payload.items,
        no_sale_days_threshold=payload.no_sale_days_threshold,
        overstock_doh_threshold=payload.overstock_doh_threshold,
    )
    return DeadStockAnalyzeResponse(findings=findings, total_locked_capital=total_locked)
