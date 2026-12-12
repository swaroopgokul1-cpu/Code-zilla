"""
main.py  —  VaakSetu FastAPI entry point (owner: Rithvik)

Run from inside the backend/ folder:
    uvicorn app.main:app --reload
Then open http://127.0.0.1:8000/docs
"""

from pathlib import Path

from dotenv import load_dotenv

# Load backend/.env BEFORE importing services, so they can read the keys.
load_dotenv(Path(__file__).resolve().parents[1] / ".env")

from contextlib import asynccontextmanager  # noqa: E402

from fastapi import FastAPI  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402

from app.routes import ai_bridge  # noqa: E402
from app.routes.api_routes import router  # noqa: E402
from app.services import firebase_service  # noqa: E402


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Runs once when the server starts.
    mode = firebase_service.init_firebase()
    print(f"[main] VaakSetu backend ready — storage mode: {mode.upper()}")
    print("[main] Open http://127.0.0.1:8000/docs to test the API")
    yield
    # (nothing to clean up on shutdown)


app = FastAPI(
    title="VaakSetu API",
    description="Voice bridge for people with dysarthria — HackOdisha 6.0, Gnani Voice AI track",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)


@app.get("/")
def root():
    return {"app": "VaakSetu", "status": "running", "docs": "/docs"}


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "storage_mode": firebase_service.get_mode(),
        "ai_modules_loaded": ai_bridge.status(),
    }
