from __future__ import annotations

import hmac
import json
import os
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Literal, Optional

import joblib
import numpy as np
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import accuracy_score, f1_score

from app.features import FEATURE_NAMES, extract_features

APP_DIR = Path(__file__).resolve().parent
BUNDLED_MODEL_PATH = APP_DIR / "model.joblib"
_MODEL_DIR_ENV = os.environ.get("MODEL_DIR", "").strip()
MODEL_PATH = (Path(_MODEL_DIR_ENV) / "model.joblib") if _MODEL_DIR_ENV else BUNDLED_MODEL_PATH
METRICS_PATH = APP_DIR / "model_metrics.json"
BENCHMARK_PATH = APP_DIR / "benchmark_report.json"

_RETRAIN_LOCK = threading.Lock()

app = FastAPI(
    title="MedCare ML Alert Prioritization Service",
    description=(
        "Scikit-learn RandomForest service that decides whether to SEND, GROUP, or DEFER "
        "LOW and MEDIUM caregiver alerts. HIGH and CRITICAL alerts are always sent immediately "
        "by the backend rule engine and never pass through this service."
    ),
    version="2.0.0",
)

# ─── Load trained RandomForest artifact at startup (safe heuristic fallback) ──

_MODEL_ARTIFACT: Optional[dict] = None
_startup_model = MODEL_PATH if MODEL_PATH.exists() else BUNDLED_MODEL_PATH
if _startup_model.exists():
    try:
        _MODEL_ARTIFACT = joblib.load(_startup_model)
    except Exception as exc:  # pragma: no cover - defensive fallback
        print(f"⚠️  Failed to load {_startup_model}: {exc}. Falling back to heuristic.")
        _MODEL_ARTIFACT = None


# ─── Schemas ──────────────────────────────────────────────────────────────────

class AlertPrioritizationRequest(BaseModel):
    patientUsername: str
    alertSeverity: str  # validated in route handler; str here so we return 400 with explicit message
    triggerType: str
    medicationName: Optional[str] = None
    # Caregiver history features
    totalAlertsLast24h: int = 0
    unacknowledgedAlerts: int = 0
    lastAcknowledgedMinsAgo: Optional[int] = None
    # Patient context features
    adherenceRate7Day: float = 100.0
    missedDosesToday: int = 0
    hourOfDay: Optional[int] = None


class AlertPrioritizationResponse(BaseModel):
    recommendation: Literal["SEND", "GROUP", "DEFER"]
    confidence: float
    reasoning: str
    model_version: str
    probabilities: Optional[Dict[str, float]] = None


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str
    model_loaded: bool
    model_version: str
    timestamp: float


class FeedbackSample(BaseModel):
    alertSeverity: str
    triggerType: str = "MISSED_MEDICATION"
    label: Literal["acted", "not_acted", "not_relevant"]
    totalAlertsLast24h: int = 3
    unacknowledgedAlerts: int = 1
    lastAcknowledgedMinsAgo: Optional[int] = None
    responseTimeMins: Optional[int] = None
    adherenceRate7Day: float = 80.0
    missedDosesToday: int = 1
    hourOfDay: int = 14


class RetrainRequest(BaseModel):
    feedback_samples: List[FeedbackSample] = Field(default_factory=list, max_length=2000)
    min_macro_f1: float = Field(default=0.80, ge=0.0, le=1.0)
    persist: bool = True


# ─── Prediction Logic (RandomForest + Safety Guardrail + Heuristic Fallback) ──

def _heuristic_fallback(req: AlertPrioritizationRequest) -> AlertPrioritizationResponse:
    alert_fatigue = req.totalAlertsLast24h >= 5 or req.unacknowledgedAlerts >= 3
    patient_urgent = req.adherenceRate7Day < 60 or req.missedDosesToday >= 2

    if patient_urgent:
        return AlertPrioritizationResponse(
            recommendation="SEND",
            confidence=0.92,
            reasoning=(
                f"Patient has poor 7-day adherence ({req.adherenceRate7Day:.0f}%) "
                "or multiple missed doses today. Sending immediately."
            ),
            model_version="v1-heuristic-fallback",
        )
    if alert_fatigue and req.alertSeverity == "LOW":
        return AlertPrioritizationResponse(
            recommendation="DEFER",
            confidence=0.78,
            reasoning=(
                f"Alert fatigue detected ({req.totalAlertsLast24h} alerts in 24h, "
                f"{req.unacknowledgedAlerts} unacknowledged). Deferring LOW alert for digest."
            ),
            model_version="v1-heuristic-fallback",
        )
    if alert_fatigue and req.alertSeverity == "MEDIUM":
        return AlertPrioritizationResponse(
            recommendation="GROUP",
            confidence=0.74,
            reasoning="Alert fatigue detected. MEDIUM alert will be grouped with other pending alerts.",
            model_version="v1-heuristic-fallback",
        )
    return AlertPrioritizationResponse(
        recommendation="SEND",
        confidence=0.85,
        reasoning="Normal alert conditions. Sending immediately.",
        model_version="v1-heuristic-fallback",
    )


def predict_strategy(req: AlertPrioritizationRequest) -> AlertPrioritizationResponse:
    """
    Safety invariants:
      1. HIGH and CRITICAL alerts are rejected with HTTP 400 before reaching this function.
      2. Even for LOW/MEDIUM alerts, patients with severe adherence drop (<60% 7d) or
         multiple missed doses today (>=2) are always escalated to SEND.
    """
    artifact = _MODEL_ARTIFACT
    if artifact is None:
        return _heuristic_fallback(req)

    clf = artifact["model"]
    classes = list(artifact["classes"])
    model_version = str(artifact.get("model_version", "v2-rf-sklearn"))

    features = extract_features(
        alert_severity=req.alertSeverity,
        trigger_type=req.triggerType,
        total_alerts_24h=req.totalAlertsLast24h,
        unacknowledged_alerts=req.unacknowledgedAlerts,
        last_acknowledged_mins_ago=req.lastAcknowledgedMinsAgo,
        adherence_rate_7d=req.adherenceRate7Day,
        missed_doses_today=req.missedDosesToday,
        hour_of_day=req.hourOfDay,
    ).reshape(1, -1)

    proba = clf.predict_proba(features)[0]
    prob_map = {str(cls): round(float(p), 4) for cls, p in zip(classes, proba)}

    # Hard clinical guardrail: poor adherence or >=2 missed doses today always SEND
    if req.adherenceRate7Day < 60.0 or req.missedDosesToday >= 2:
        return AlertPrioritizationResponse(
            recommendation="SEND",
            confidence=round(max(float(prob_map.get("SEND", 0.9)), 0.90), 4),
            reasoning=(
                f"Clinical priority guardrail: 7-day adherence is {req.adherenceRate7Day:.0f}% "
                f"with {req.missedDosesToday} missed dose(s) today — sending immediately."
            ),
            model_version=model_version,
            probabilities=prob_map,
        )

    best_idx = int(proba.argmax())
    recommendation = str(classes[best_idx])
    confidence = round(float(proba[best_idx]), 4)

    if recommendation == "DEFER":
        reasoning = (
            f"RandomForest ({confidence:.0%} conf): high caregiver load "
            f"({req.totalAlertsLast24h} alerts/24h, {req.unacknowledgedAlerts} unack) "
            f"with stable adherence ({req.adherenceRate7Day:.0f}%) — deferring {req.alertSeverity} alert to digest."
        )
    elif recommendation == "GROUP":
        reasoning = (
            f"RandomForest ({confidence:.0%} conf): batching {req.alertSeverity} alert into caregiver digest "
            f"({req.totalAlertsLast24h} recent alerts, {req.unacknowledgedAlerts} unack)."
        )
    else:
        reasoning = (
            f"RandomForest ({confidence:.0%} conf): caregiver responsive or elevated concern "
            f"(7d adherence {req.adherenceRate7Day:.0f}%) — sending {req.alertSeverity} alert now."
        )

    return AlertPrioritizationResponse(
        recommendation=recommendation,  # type: ignore[arg-type]
        confidence=confidence,
        reasoning=reasoning,
        model_version=model_version,
        probabilities=prob_map,
    )


# ─── Optional Shared-Secret Auth (protects public free-tier deployments) ─────

def verify_ml_api_key(x_ml_api_key: Optional[str] = Header(default=None, alias="X-ML-Api-Key")) -> None:
    expected = os.environ.get("ML_API_KEY", "").strip()
    if not expected:
        return
    if not x_ml_api_key or not hmac.compare_digest(x_ml_api_key.strip(), expected):
        raise HTTPException(status_code=401, detail="Invalid or missing X-ML-Api-Key header.")


# ─── Endpoints ────────────────────────────────────────────────────────────────

@app.get("/health", response_model=HealthResponse)
async def health_check():
    artifact = _MODEL_ARTIFACT
    return HealthResponse(
        status="healthy",
        service="MedCare ML Alert Prioritization",
        version="2.0.0",
        model_loaded=artifact is not None,
        model_version=(
            str(artifact.get("model_version", "v2-rf-sklearn"))
            if artifact is not None
            else "v1-heuristic-fallback"
        ),
        timestamp=time.time(),
    )


@app.get("/v1/metrics", dependencies=[Depends(verify_ml_api_key)])
async def get_metrics():
    """Return live model metadata plus offline training evaluation and alert-fatigue benchmark results."""
    artifact = _MODEL_ARTIFACT
    training = json.loads(METRICS_PATH.read_text()) if METRICS_PATH.exists() else None
    benchmark = json.loads(BENCHMARK_PATH.read_text()) if BENCHMARK_PATH.exists() else None
    return {
        "model_loaded": artifact is not None,
        "model_version": str(artifact.get("model_version", "v2-rf-sklearn")) if artifact is not None else "v1-heuristic-fallback",
        "trained_at": artifact.get("trained_at") if artifact is not None else None,
        "live_metrics": artifact.get("metrics") if artifact is not None else None,
        "training_evaluation": training,
        "alert_fatigue_benchmark": benchmark,
    }


@app.post("/v1/prioritize", response_model=AlertPrioritizationResponse, dependencies=[Depends(verify_ml_api_key)])
def prioritize_alert(req: AlertPrioritizationRequest):
    """
    Accepts LOW/MEDIUM alert context and returns SEND, GROUP, or DEFER.
    HIGH and CRITICAL alerts must NEVER be sent here — enforced both here and in backend-v2.
    """
    if req.alertSeverity not in ("LOW", "MEDIUM"):
        raise HTTPException(
            status_code=400,
            detail=(
                f"This endpoint only handles LOW and MEDIUM alerts. Received: {req.alertSeverity}. "
                "HIGH/CRITICAL are handled by the backend rule engine."
            ),
        )

    return predict_strategy(req)


_FEEDBACK_TO_CLASS = {
    "acted": "SEND",
    "not_acted": "GROUP",
    "not_relevant": "DEFER",
}


def _atomic_save_artifact(artifact: dict, target_path: Path) -> None:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(target_path.parent), prefix=".model-", suffix=".tmp")
    os.close(fd)
    try:
        joblib.dump(artifact, tmp_name, compress=3)
        os.replace(tmp_name, target_path)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise


@app.post("/v1/retrain", dependencies=[Depends(verify_ml_api_key)])
def retrain_model(req: RetrainRequest):
    """
    Closed-loop adaptive retraining endpoint (runs in FastAPI worker threadpool under _RETRAIN_LOCK).
    Blends real labeled caregiver feedback (LOW/MEDIUM only) with the baseline training set,
    evaluates on the strict unseen-caregiver + future-day holdout split, and promotes the new
    model only if macro-F1 passes the quality gate (default >= 0.80).
    """
    global _MODEL_ARTIFACT
    from app.dataset import generate_synthetic_dataset

    with _RETRAIN_LOCK:
        X_base, y_base, cg_ids, day_ids = generate_synthetic_dataset(seed=42)
        train_mask = (cg_ids < 45) & (day_ids < 22)
        test_mask = (cg_ids >= 45) & (day_ids >= 22)

        X_train, y_train = X_base[train_mask], y_base[train_mask]
        X_test, y_test = X_base[test_mask], y_base[test_mask]

        fb_X = []
        fb_y = []
        for sample in req.feedback_samples:
            # Safety invariant: never ingest HIGH/CRITICAL alerts into ML training
            if sample.alertSeverity not in ("LOW", "MEDIUM"):
                continue
            target_cls = _FEEDBACK_TO_CLASS[sample.label]
            vec = extract_features(
                alert_severity=sample.alertSeverity,
                trigger_type=sample.triggerType,
                total_alerts_24h=sample.totalAlertsLast24h,
                unacknowledged_alerts=sample.unacknowledgedAlerts,
                last_acknowledged_mins_ago=sample.lastAcknowledgedMinsAgo,
                adherence_rate_7d=sample.adherenceRate7Day,
                missed_doses_today=sample.missedDosesToday,
                hour_of_day=sample.hourOfDay,
            )
            fb_X.append(vec)
            fb_y.append(target_cls)

        if fb_X:
            X_fb = np.vstack(fb_X)
            y_fb = np.array(fb_y)
            X_combined = np.vstack([X_train, X_fb])
            y_combined = np.concatenate([y_train, y_fb])
            weights = np.concatenate([np.ones(len(X_train)), np.full(len(X_fb), 3.0)])
        else:
            X_combined, y_combined = X_train, y_train
            weights = np.ones(len(X_train))

        clf = RandomForestClassifier(
            n_estimators=140,
            max_depth=12,
            min_samples_leaf=3,
            class_weight="balanced",
            random_state=42,
            n_jobs=-1,
        )
        clf.fit(X_combined, y_combined, sample_weight=weights)

        y_pred = clf.predict(X_test)
        acc = round(float(accuracy_score(y_test, y_pred)), 4)
        macro_f1 = round(float(f1_score(y_test, y_pred, average="macro", zero_division=0)), 4)

        if macro_f1 < req.min_macro_f1:
            raise HTTPException(
                status_code=422,
                detail=f"Candidate model rejected by quality gate: macro_f1={macro_f1} < {req.min_macro_f1}",
            )

        version_tag = "v2-rf-adaptive" if fb_X else "v2-rf-sklearn"
        trained_at = datetime.now(timezone.utc).isoformat()
        artifact = {
            "model": clf,
            "feature_names": FEATURE_NAMES,
            "classes": list(clf.classes_),
            "model_version": version_tag,
            "trained_at": trained_at,
            "metrics": {"accuracy": acc, "macro_f1": macro_f1, "feedback_samples_used": len(fb_X)},
        }

        if req.persist:
            _atomic_save_artifact(artifact, MODEL_PATH)
        _MODEL_ARTIFACT = artifact

        return {
            "promoted": True,
            "model_version": version_tag,
            "trained_at": trained_at,
            "feedback_samples_used": len(fb_X),
            "holdout_metrics": {"accuracy": acc, "macro_f1": macro_f1},
        }
