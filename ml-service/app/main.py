from __future__ import annotations

import hmac
import json
import os
import tempfile
import threading
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Deque, Dict, List, Literal, Optional

import joblib
import numpy as np
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

from app.features import FEATURE_NAMES, compute_local_attributions, extract_features
from app.policy import (
    DEFAULT_COST_MATRIX,
    DEFAULT_LOW_CONFIDENCE_THRESHOLD,
    build_adaptive_estimator,
    choose_cost_sensitive_action,
    evaluate_predictions,
)

APP_DIR = Path(__file__).resolve().parent
BUNDLED_MODEL_PATH = APP_DIR / "model.joblib"
_MODEL_DIR_ENV = os.environ.get("MODEL_DIR", "").strip()
MODEL_PATH = (Path(_MODEL_DIR_ENV) / "model.joblib") if _MODEL_DIR_ENV else BUNDLED_MODEL_PATH
METRICS_PATH = APP_DIR / "model_metrics.json"
BENCHMARK_PATH = APP_DIR / "benchmark_report.json"

_RETRAIN_LOCK = threading.Lock()
_TELEMETRY_LOCK = threading.Lock()

_TELEMETRY: Dict[str, Any] = {
    "requests_total": 0,
    "strategy_counts": {"SEND": 0, "GROUP": 0, "DEFER": 0},
    "clinical_guardrail_overrides": 0,
    "low_confidence_fallbacks": 0,
    "out_of_range_inputs": 0,
    "recent_latencies_ms": deque(maxlen=500),
}

app = FastAPI(
    title="MedCare ML Alert Prioritization Service",
    description=(
        "Calibrated multi-model ML service with asymmetric clinical cost optimization and "
        "local explainability that decides whether to SEND, GROUP, or DEFER LOW and MEDIUM "
        "caregiver alerts. HIGH, CRITICAL, and SOS alerts are always sent immediately by the "
        "backend deterministic rule engine and never pass through this service."
    ),
    version="3.0.0",
)

# ─── Load trained v3 calibrated artifact at startup (safe heuristic fallback) ─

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
    # v3 personalization & trend features (all optional for backward compatibility)
    adherenceRate30Day: Optional[float] = None
    adherenceDelta: Optional[float] = None
    isQuietHours: Optional[bool] = None
    isWeekend: bool = False
    caregiverActedRate30d: Optional[float] = None


class AlertPrioritizationResponse(BaseModel):
    recommendation: Literal["SEND", "GROUP", "DEFER"]
    confidence: float
    reasoning: str
    model_version: str
    probabilities: Optional[Dict[str, float]] = None
    expected_costs: Optional[Dict[str, float]] = None
    low_confidence_fallback: bool = False
    top_factors: List[Dict[str, Any]] = Field(default_factory=list)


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
    # v3 personalization & recency fields (optional)
    adherenceRate30Day: Optional[float] = None
    adherenceDelta: Optional[float] = None
    isQuietHours: Optional[bool] = None
    isWeekend: bool = False
    caregiverActedRate30d: Optional[float] = None
    ageDays: Optional[float] = None


class RetrainRequest(BaseModel):
    feedback_samples: List[FeedbackSample] = Field(default_factory=list, max_length=2000)
    min_macro_f1: float = Field(default=0.75, ge=0.0, le=1.0)
    min_send_recall: float = Field(default=0.90, ge=0.0, le=1.0)
    max_send_to_defer_rate: float = Field(default=0.02, ge=0.0, le=1.0)
    max_brier_score: float = Field(default=0.28, ge=0.0, le=2.0)
    persist: bool = True


class AdherenceForecastRequest(BaseModel):
    patientUsername: str
    adherenceRate7Day: float = Field(default=100.0, ge=0.0, le=100.0)
    adherenceDelta: float = Field(default=0.0, ge=-100.0, le=100.0)
    missedDosesLast72h: int = Field(default=0, ge=0, le=30)
    recentPainLevel: float = Field(default=0.0, ge=0.0, le=10.0)
    poorSleepDays7d: int = Field(default=0, ge=0, le=7)
    poorMoodDays7d: int = Field(default=0, ge=0, le=7)
    isWeekend: bool = False
    activeMedicationCount: int = Field(default=1, ge=0, le=30)
    minDaysUntilRefill: Optional[int] = Field(default=None, ge=0, le=365)


class AdherenceForecastResponse(BaseModel):
    risk_probability: float
    risk_level: Literal["LOW", "MODERATE", "HIGH"]
    horizon_hours: int = 48
    model_version: str = "v3-adherence-forecast-logit"
    top_drivers: List[Dict[str, Any]] = Field(default_factory=list)
    recommended_action: str


# ─── Telemetry Helpers ────────────────────────────────────────────────────────

def _is_out_of_range(req: AlertPrioritizationRequest) -> bool:
    if req.totalAlertsLast24h < 0 or req.totalAlertsLast24h > 30:
        return True
    if req.unacknowledgedAlerts < 0 or req.unacknowledgedAlerts > 20:
        return True
    if req.adherenceRate7Day < 0.0 or req.adherenceRate7Day > 100.0:
        return True
    if req.missedDosesToday < 0 or req.missedDosesToday > 10:
        return True
    if req.hourOfDay is not None and not (0 <= req.hourOfDay <= 23):
        return True
    if req.caregiverActedRate30d is not None and not (0.0 <= req.caregiverActedRate30d <= 1.0):
        return True
    return False


def _record_telemetry(
    recommendation: str,
    latency_ms: float,
    *,
    guardrail_override: bool = False,
    low_conf_fallback: bool = False,
    out_of_range: bool = False,
) -> None:
    with _TELEMETRY_LOCK:
        _TELEMETRY["requests_total"] += 1
        if recommendation in _TELEMETRY["strategy_counts"]:
            _TELEMETRY["strategy_counts"][recommendation] += 1
        if guardrail_override:
            _TELEMETRY["clinical_guardrail_overrides"] += 1
        if low_conf_fallback:
            _TELEMETRY["low_confidence_fallbacks"] += 1
        if out_of_range:
            _TELEMETRY["out_of_range_inputs"] += 1
        latencies: Deque[float] = _TELEMETRY["recent_latencies_ms"]
        latencies.append(round(latency_ms, 3))


def _telemetry_snapshot() -> Dict[str, Any]:
    with _TELEMETRY_LOCK:
        total = int(_TELEMETRY["requests_total"])
        counts = dict(_TELEMETRY["strategy_counts"])
        latencies = list(_TELEMETRY["recent_latencies_ms"])
        guardrail = int(_TELEMETRY["clinical_guardrail_overrides"])
        low_conf = int(_TELEMETRY["low_confidence_fallbacks"])
        oor = int(_TELEMETRY["out_of_range_inputs"])

    shares = {
        k: round(v / total, 4) if total > 0 else 0.0
        for k, v in counts.items()
    }
    if latencies:
        arr = np.array(latencies, dtype=np.float64)
        p50_ms = round(float(np.percentile(arr, 50)), 3)
        p95_ms = round(float(np.percentile(arr, 95)), 3)
    else:
        p50_ms = 0.0
        p95_ms = 0.0

    return {
        "requests_total": total,
        "strategy_counts": counts,
        "strategy_shares": shares,
        "clinical_guardrail_overrides": guardrail,
        "low_confidence_fallbacks": low_conf,
        "out_of_range_inputs": oor,
        "latency_ms": {"p50": p50_ms, "p95": p95_ms, "window_size": len(latencies)},
    }


# ─── Prediction Logic (Calibrated ML + Cost Matrix + Guardrails + Fallback) ───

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
      3. Expected-cost Bayes decision rule heavily penalizes SEND->DEFER (5.0x) and
         forbids DEFER on low-confidence MEDIUM alerts (<0.55 calibrated probability).
    """
    t0 = time.perf_counter()
    oor = _is_out_of_range(req)
    artifact = _MODEL_ARTIFACT
    if artifact is None:
        resp = _heuristic_fallback(req)
        _record_telemetry(resp.recommendation, (time.perf_counter() - t0) * 1000.0, out_of_range=oor)
        return resp

    clf = artifact["model"]
    classes = list(artifact["classes"])
    model_version = str(artifact.get("model_version", "v3-calibrated-clinical"))
    algorithm = str(artifact.get("algorithm", "CalibratedModel"))
    cost_matrix = artifact.get("cost_matrix", DEFAULT_COST_MATRIX)
    low_conf_threshold = float(artifact.get("low_confidence_threshold", DEFAULT_LOW_CONFIDENCE_THRESHOLD))

    features = extract_features(
        alert_severity=req.alertSeverity,
        trigger_type=req.triggerType,
        total_alerts_24h=req.totalAlertsLast24h,
        unacknowledged_alerts=req.unacknowledgedAlerts,
        last_acknowledged_mins_ago=req.lastAcknowledgedMinsAgo,
        adherence_rate_7d=req.adherenceRate7Day,
        missed_doses_today=req.missedDosesToday,
        hour_of_day=req.hourOfDay,
        adherence_rate_30d=req.adherenceRate30Day,
        adherence_delta=req.adherenceDelta,
        is_quiet_hours=req.isQuietHours,
        is_weekend=req.isWeekend,
        caregiver_acted_rate_30d=req.caregiverActedRate30d,
    ).reshape(1, -1)

    proba = clf.predict_proba(features)[0]
    prob_map = {str(cls): round(float(p), 4) for cls, p in zip(classes, proba)}

    # Hard clinical guardrail: poor adherence or >=2 missed doses today always SEND
    if req.adherenceRate7Day < 60.0 or req.missedDosesToday >= 2:
        top_factors = compute_local_attributions(clf, classes, features[0], "SEND", top_k=3)
        latency_ms = (time.perf_counter() - t0) * 1000.0
        _record_telemetry("SEND", latency_ms, guardrail_override=True, out_of_range=oor)
        return AlertPrioritizationResponse(
            recommendation="SEND",
            confidence=round(max(float(prob_map.get("SEND", 0.9)), 0.90), 4),
            reasoning=(
                f"Clinical priority guardrail: 7-day adherence is {req.adherenceRate7Day:.0f}% "
                f"with {req.missedDosesToday} missed dose(s) today — sending immediately."
            ),
            model_version=model_version,
            probabilities=prob_map,
            expected_costs=None,
            low_confidence_fallback=False,
            top_factors=top_factors,
        )

    recommendation, expected_costs, low_conf_fallback = choose_cost_sensitive_action(
        prob_map=prob_map,
        alert_severity=req.alertSeverity,
        cost_matrix=cost_matrix,
        low_conf_threshold=low_conf_threshold,
    )
    confidence = round(float(prob_map.get(recommendation, max(prob_map.values()))), 4)
    top_factors = compute_local_attributions(clf, classes, features[0], recommendation, top_k=3)

    lead_factor = top_factors[0]["label"].lower() if top_factors else "recent alert context"
    if low_conf_fallback:
        reasoning = (
            f"{algorithm} safety fallback ({confidence:.0%} cal. prob): low confidence on MEDIUM alert "
            f"blocked DEFER — batching into caregiver digest (top driver: {lead_factor})."
        )
    elif recommendation == "DEFER":
        reasoning = (
            f"{algorithm} ({confidence:.0%} cal. prob): high caregiver load "
            f"({req.totalAlertsLast24h} alerts/24h, {req.unacknowledgedAlerts} unack) with stable adherence "
            f"({req.adherenceRate7Day:.0f}%) — deferring {req.alertSeverity} alert (top driver: {lead_factor})."
        )
    elif recommendation == "GROUP":
        reasoning = (
            f"{algorithm} ({confidence:.0%} cal. prob): batching {req.alertSeverity} alert into caregiver digest "
            f"to prevent fatigue (top driver: {lead_factor})."
        )
    else:
        reasoning = (
            f"{algorithm} ({confidence:.0%} cal. prob): elevated concern or attentive caregiver window "
            f"— sending {req.alertSeverity} alert now (top driver: {lead_factor})."
        )

    latency_ms = (time.perf_counter() - t0) * 1000.0
    _record_telemetry(recommendation, latency_ms, low_conf_fallback=low_conf_fallback, out_of_range=oor)

    return AlertPrioritizationResponse(
        recommendation=recommendation,  # type: ignore[arg-type]
        confidence=confidence,
        reasoning=reasoning,
        model_version=model_version,
        probabilities=prob_map,
        expected_costs=expected_costs,
        low_confidence_fallback=low_conf_fallback,
        top_factors=top_factors,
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
        version="3.0.0",
        model_loaded=artifact is not None,
        model_version=(
            str(artifact.get("model_version", "v3-calibrated-clinical"))
            if artifact is not None
            else "v1-heuristic-fallback"
        ),
        timestamp=time.time(),
    )


@app.get("/v1/metrics", dependencies=[Depends(verify_ml_api_key)])
async def get_metrics():
    """Return live model metadata, rolling telemetry, offline tournament evaluation, and fatigue benchmark."""
    artifact = _MODEL_ARTIFACT
    training = json.loads(METRICS_PATH.read_text()) if METRICS_PATH.exists() else None
    benchmark = json.loads(BENCHMARK_PATH.read_text()) if BENCHMARK_PATH.exists() else None
    return {
        "model_loaded": artifact is not None,
        "model_version": (
            str(artifact.get("model_version", "v3-calibrated-clinical"))
            if artifact is not None
            else "v1-heuristic-fallback"
        ),
        "algorithm": str(artifact.get("algorithm", "Unknown")) if artifact is not None else "HeuristicFallback",
        "feature_count": len(artifact.get("feature_names", FEATURE_NAMES)) if artifact is not None else 0,
        "trained_at": artifact.get("trained_at") if artifact is not None else None,
        "live_metrics": artifact.get("metrics") if artifact is not None else None,
        "live_telemetry": _telemetry_snapshot(),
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


@app.post("/v1/forecast-adherence", response_model=AdherenceForecastResponse, dependencies=[Depends(verify_ml_api_key)])
def forecast_adherence(req: AdherenceForecastRequest):
    """
    Phase 21: Proactive 48-hour missed-dose risk forecaster using a calibrated logistic risk model.
    Enables caregivers to intervene BEFORE doses are missed (e.g., refill depletion, worsening adherence trend,
    elevated pain/poor sleep, polypharmacy burden, or weekend schedule disruption).
    """
    # Calibrated log-odds components (baseline log-odds = -2.15 -> ~10.4% base risk for stable patients)
    drivers: List[tuple[str, str, float]] = []

    adh_gap = max(0.0, (90.0 - req.adherenceRate7Day) / 100.0) * 3.1
    if adh_gap > 0.05:
        drivers.append(("adherence_7d", f"7-day adherence at {req.adherenceRate7Day:.0f}%", adh_gap))

    trend_drop = max(0.0, -req.adherenceDelta / 100.0) * 2.4
    if trend_drop > 0.05:
        drivers.append(("adherence_delta", f"Declining adherence trend ({req.adherenceDelta:+.0f}% vs 30d)", trend_drop))

    missed_72h = min(req.missedDosesLast72h, 6) * 0.55
    if missed_72h > 0.0:
        drivers.append(("missed_72h", f"{req.missedDosesLast72h} missed dose(s) in last 72h", missed_72h))

    pain_term = max(0.0, (req.recentPainLevel - 3.0) / 7.0) * 1.15
    if pain_term > 0.05:
        drivers.append(("pain", f"Recent elevated pain ({req.recentPainLevel:.0f}/10)", pain_term))

    sleep_mood = (min(req.poorSleepDays7d, 5) * 0.22) + (min(req.poorMoodDays7d, 5) * 0.25)
    if sleep_mood > 0.05:
        drivers.append(("wellness", f"Poor sleep/mood days ({req.poorSleepDays7d + req.poorMoodDays7d} in 7d)", sleep_mood))

    poly_term = max(0, req.activeMedicationCount - 4) * 0.16
    if poly_term > 0.05:
        drivers.append(("polypharmacy", f"Polypharmacy burden ({req.activeMedicationCount} active meds)", poly_term))

    refill_term = 0.0
    if req.minDaysUntilRefill is not None:
        if req.minDaysUntilRefill <= 2:
            refill_term = 1.65
            drivers.append(("refill", f"Medication supply runs out in {req.minDaysUntilRefill} day(s)", refill_term))
        elif req.minDaysUntilRefill <= 5:
            refill_term = 0.70
            drivers.append(("refill", f"Low pill supply ({req.minDaysUntilRefill} days left)", refill_term))

    weekend_term = 0.25 if req.isWeekend else 0.0
    if weekend_term > 0:
        drivers.append(("weekend", "Weekend routine disruption risk", weekend_term))

    logit = -2.15 + adh_gap + trend_drop + missed_72h + pain_term + sleep_mood + poly_term + refill_term + weekend_term
    prob = float(1.0 / (1.0 + np.exp(-max(-20.0, min(20.0, logit)))))
    prob = round(prob, 4)

    if prob >= 0.65:
        level: Literal["LOW", "MODERATE", "HIGH"] = "HIGH"
        action = "Proactively check in with patient today, confirm pill organizer supply, and verify upcoming evening/morning doses."
    elif prob >= 0.35:
        level = "MODERATE"
        action = "Send a gentle check-in reminder and review any low-supply medications before the next 48 hours."
    else:
        level = "LOW"
        action = "Routine adherence trajectory looks stable — no extra caregiver intervention needed."

    drivers.sort(key=lambda d: d[2], reverse=True)
    top_drivers = [
        {"factor": k, "label": lbl, "weight": round(w, 3)}
        for k, lbl, w in drivers[:3]
    ]

    return AdherenceForecastResponse(
        risk_probability=prob,
        risk_level=level,
        top_drivers=top_drivers,
        recommended_action=action,
    )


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
    Blends recency-decayed real caregiver feedback (LOW/MEDIUM only) with the v3 baseline training set,
    calibrates via Platt sigmoid scaling, validates against strict unseen-caregiver + future-day holdout
    (plus chronological real-feedback holdout when >=30 labels exist), and promotes only if ALL 4
    clinical safety & calibration gates pass.
    """
    global _MODEL_ARTIFACT
    from app.dataset import generate_synthetic_dataset

    with _RETRAIN_LOCK:
        X_base, y_base, cg_ids, day_ids = generate_synthetic_dataset(seed=42)
        train_mask = (cg_ids < 60) & (day_ids < 26)
        test_mask = (cg_ids >= 60) & (day_ids >= 26)

        X_train, y_train = X_base[train_mask], y_base[train_mask]
        X_test, y_test = X_base[test_mask], y_base[test_mask]
        test_severities = ["MEDIUM" if row[0] >= 0.5 else "LOW" for row in X_test]

        # Ingest only LOW/MEDIUM caregiver feedback (never HIGH/CRITICAL/SOS)
        fb_records: List[tuple[float, np.ndarray, str, str]] = []
        for sample in req.feedback_samples:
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
                adherence_rate_30d=sample.adherenceRate30Day,
                adherence_delta=sample.adherenceDelta,
                is_quiet_hours=sample.isQuietHours,
                is_weekend=sample.isWeekend,
                caregiver_acted_rate_30d=sample.caregiverActedRate30d,
            )
            age_days = max(0.0, float(sample.ageDays)) if sample.ageDays is not None else 0.0
            fb_records.append((age_days, vec, target_cls, sample.alertSeverity.upper()))

        # Dual validation: if >=30 real samples exist, chronologically hold out newest 20%
        real_holdout_X: Optional[np.ndarray] = None
        real_holdout_y: Optional[np.ndarray] = None
        real_holdout_sevs: Optional[List[str]] = None

        if len(fb_records) >= 30:
            # Oldest (largest age_days) -> train; newest (smallest age_days) -> chronological holdout
            fb_records.sort(key=lambda item: item[0], reverse=True)
            split_idx = int(len(fb_records) * 0.8)
            fb_train_recs = fb_records[:split_idx]
            fb_val_recs = fb_records[split_idx:]
            real_holdout_X = np.vstack([r[1] for r in fb_val_recs])
            real_holdout_y = np.array([r[2] for r in fb_val_recs])
            real_holdout_sevs = [r[3] for r in fb_val_recs]
        else:
            fb_train_recs = fb_records

        if fb_train_recs:
            X_fb = np.vstack([r[1] for r in fb_train_recs])
            y_fb = np.array([r[2] for r in fb_train_recs])
            n_fb = len(fb_train_recs)
            # Smooth batch-size scaling (prevents 1-3 samples from destabilizing calibration) + 21-day recency decay
            batch_scale = min(3.0, max(1.0, 2.5 * (n_fb / (n_fb + 15.0))))
            fb_weights = np.array(
                [batch_scale * (0.5 ** (r[0] / 21.0)) for r in fb_train_recs],
                dtype=np.float64,
            )
            X_combined = np.vstack([X_train, X_fb])
            y_combined = np.concatenate([y_train, y_fb])
            weights = np.concatenate([np.ones(len(X_train), dtype=np.float64), fb_weights])
        else:
            X_combined, y_combined = X_train, y_train
            weights = np.ones(len(X_train), dtype=np.float64)

        clf = build_adaptive_estimator(random_state=42)
        clf.fit(X_combined, y_combined, sample_weight=weights)

        classes = list(clf.classes_)
        y_proba_test = clf.predict_proba(X_test)
        holdout = evaluate_predictions(y_test, y_proba_test, classes, severities=test_severities)

        failed_gates: List[str] = []
        if holdout["macro_f1"] < req.min_macro_f1:
            failed_gates.append(f"macro_f1={holdout['macro_f1']} < {req.min_macro_f1}")
        if holdout["send_recall"] < req.min_send_recall:
            failed_gates.append(f"send_recall={holdout['send_recall']} < {req.min_send_recall}")
        if holdout["send_to_defer_rate"] > req.max_send_to_defer_rate:
            failed_gates.append(f"send_to_defer_rate={holdout['send_to_defer_rate']} > {req.max_send_to_defer_rate}")
        if holdout["brier_score"] > req.max_brier_score:
            failed_gates.append(f"brier_score={holdout['brier_score']} > {req.max_brier_score}")

        if failed_gates:
            raise HTTPException(
                status_code=422,
                detail="Candidate model rejected by clinical quality gates: " + "; ".join(failed_gates),
            )

        real_feedback_holdout = None
        if real_holdout_X is not None and real_holdout_y is not None:
            y_proba_real = clf.predict_proba(real_holdout_X)
            real_eval = evaluate_predictions(real_holdout_y, y_proba_real, classes, severities=real_holdout_sevs)
            real_feedback_holdout = {
                "samples": len(real_holdout_y),
                "accuracy": real_eval["accuracy"],
                "macro_f1": real_eval["macro_f1"],
                "send_recall": real_eval["send_recall"],
                "send_to_defer_rate": real_eval["send_to_defer_rate"],
                "brier_score": real_eval["brier_score"],
            }

        version_tag = "v3-adaptive-hgb" if fb_records else "v3-calibrated-hgb"
        trained_at = datetime.now(timezone.utc).isoformat()
        live_metrics = {
            "accuracy": holdout["accuracy"],
            "macro_f1": holdout["macro_f1"],
            "macro_pr_auc": holdout["macro_pr_auc"],
            "send_recall": holdout["send_recall"],
            "send_to_defer_rate": holdout["send_to_defer_rate"],
            "brier_score": holdout["brier_score"],
            "ece": holdout["ece"],
            "feedback_samples_used": len(fb_records),
            **({"real_feedback_holdout": real_feedback_holdout} if real_feedback_holdout else {}),
        }
        artifact = {
            "model": clf,
            "feature_names": FEATURE_NAMES,
            "classes": classes,
            "model_version": version_tag,
            "algorithm": "Calibrated(HistGradientBoosting)",
            "cost_matrix": DEFAULT_COST_MATRIX,
            "low_confidence_threshold": DEFAULT_LOW_CONFIDENCE_THRESHOLD,
            "trained_at": trained_at,
            "metrics": live_metrics,
        }

        if req.persist:
            _atomic_save_artifact(artifact, MODEL_PATH)
        _MODEL_ARTIFACT = artifact

        return {
            "promoted": True,
            "model_version": version_tag,
            "algorithm": "Calibrated(HistGradientBoosting)",
            "trained_at": trained_at,
            "feedback_samples_used": len(fb_records),
            "holdout_metrics": {
                "accuracy": holdout["accuracy"],
                "macro_f1": holdout["macro_f1"],
                "macro_pr_auc": holdout["macro_pr_auc"],
                "send_recall": holdout["send_recall"],
                "send_to_defer_rate": holdout["send_to_defer_rate"],
                "brier_score": holdout["brier_score"],
                "ece": holdout["ece"],
            },
            "real_feedback_holdout": real_feedback_holdout,
        }
