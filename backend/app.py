"""FastAPI wrapper around backend.service.

Run from the repo root:
    pip install fastapi uvicorn
    AIS_DB="/path/to/ais_lng.sqlite" uvicorn backend.app:app --reload --port 8000

If FastAPI won't install (e.g. on a very new Python), use the zero-install
server instead: python -m backend.devserver  (same endpoints, same JSON).
"""
from fastapi import Body, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from .service import Service

svc = Service.from_env()
app = FastAPI(title="LNG Arbitrage Navigator")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.get("/api/ships")
def ships():
    return svc.ships()


@app.get("/api/recommendations")
def get_recommendations(mmsi: int):
    return svc.recommendations(mmsi)


@app.get("/api/routes")
def get_routes():
    return svc.get_route_states()


@app.post("/api/routes")
def post_routes(states: dict[str, str] = Body(...)):
    try:
        return svc.set_route_states(states)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/contract")
def contract_pricing():
    res = svc.contract_pricing()
    if res is None:
        raise HTTPException(status_code=404, detail="needs data/prices_monthly.csv")
    return res


@app.get("/api/backtest")
def backtest():
    res = svc.backtest()
    if res is None:
        raise HTTPException(status_code=404, detail="needs data/prices_monthly.csv")
    return res


@app.get("/api/sync")
def sync():
    return svc.sync()


@app.get("/api/route_notes")
def route_notes():
    return svc.route_notes()


@app.get("/api/prices")
def prices():
    return svc.price_status()


@app.post("/api/prices")
def post_prices(shocks: dict = Body(...)):
    try:
        return svc.set_shocks(shocks)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/replay")
def replay():
    return svc.replay()


@app.get("/api/route_lines")
def route_lines():
    return svc.route_lines()


@app.get("/api/explain")
def explain(mmsi: int):
    return svc.explain(mmsi)


@app.get("/api/events/{event_id}")
def event(event_id: str):
    ev = svc.event(event_id)
    if ev is None:
        raise HTTPException(status_code=404, detail=f"no event {event_id!r} yet")
    return ev
