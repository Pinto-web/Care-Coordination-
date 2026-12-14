"""Shared v3 feature extraction & local attribution helpers for training, evaluation, and FastAPI inference."""

from __future__ import annotations

import math
from typing import Dict, List, Optional, Tuple
import numpy as np

TRIGGER_TYPES = [
    "MISSED_MEDICATION",
    "REFILL_NEEDED",
    "CHECKIN_MISSED",
    "HIGH_RISK_COMBINATION",
    "WELLNESS_SYMPTOM_ALERT",
]

TRIGGER_MAP = {name: idx for idx, name in enumerate(TRIGGER_TYPES)}

FEATURE_NAMES = [
    "severity_is_medium",
    "trigger_missed_medication",
    "trigger_refill_needed",
    "trigger_checkin_missed",
    "trigger_high_risk_combination",
    "trigger_wellness_symptom",
    "total_alerts_24h",
    "unacknowledged_alerts",
    "unack_ratio",
    "fatigue_pressure",
    "has_ack_history",
    "log_last_ack_mins",
    "adherence_rate_7d",
    "adherence_delta",
    "missed_doses_today",
    "hour_sin",
    "hour_cos",
    "is_quiet_hours",
    "is_weekend",
    "caregiver_acted_rate_30d",
]

# Neutral population reference vector used for fast local sensitivity explainability
NEUTRAL_BASELINE = np.array(
    [
        0.5,                       # severity_is_medium
        0.2, 0.2, 0.2, 0.2, 0.2,   # one-hot triggers (uniform neutral)
        2.5,                       # total_alerts_24h
        1.0,                       # unacknowledged_alerts
        0.4,                       # unack_ratio
        1.0 * math.log1p(2.5),     # fatigue_pressure
        0.75,                      # has_ack_history
        math.log1p(90.0),          # log_last_ack_mins
        80.0,                      # adherence_rate_7d
        0.0,                       # adherence_delta
        0.5,                       # missed_doses_today
        0.0,                       # hour_sin
        0.0,                       # hour_cos
        0.0,                       # is_quiet_hours
        0.28,                      # is_weekend
        0.55,                      # caregiver_acted_rate_30d (Bayesian prior)
    ],
    dtype=np.float32,
)

# Grouped semantic factors for clean, human-readable per-prediction explanations
EXPLAIN_GROUPS: List[Tuple[str, str, List[int]]] = [
    ("severity", "Alert severity (LOW vs MEDIUM)", [0]),
    ("trigger_type", "Trigger clinical category", [1, 2, 3, 4, 5]),
    ("caregiver_fatigue", "24h caregiver alert load & unacknowledged backlog", [6, 7, 8, 9]),
    ("ack_recency", "Caregiver recent acknowledgement responsiveness", [10, 11]),
    ("adherence_7d", "Patient 7-day medication adherence", [12]),
    ("adherence_trend", "7-day vs 30-day adherence trend", [13]),
    ("missed_doses_today", "Missed doses today", [14]),
    ("time_of_day", "Time-of-day & circadian window", [15, 16]),
    ("quiet_hours", "Caregiver quiet-hours window", [17]),
    ("weekend", "Weekend vs weekday schedule", [18]),
    ("caregiver_acted_rate", "Caregiver 30-day action history", [19]),
]


def extract_features(
    *,
    alert_severity: str,
    trigger_type: str,
    total_alerts_24h: int,
    unacknowledged_alerts: int,
    last_acknowledged_mins_ago: Optional[int],
    adherence_rate_7d: float,
    missed_doses_today: int,
    hour_of_day: Optional[int] = None,
    adherence_rate_30d: Optional[float] = None,
    adherence_delta: Optional[float] = None,
    is_quiet_hours: Optional[bool] = None,
    is_weekend: bool = False,
    caregiver_acted_rate_30d: Optional[float] = None,
) -> np.ndarray:
    """Return a 1D float32 numpy array of length len(FEATURE_NAMES) (20 features)."""
    sev = 1.0 if alert_severity.upper() == "MEDIUM" else 0.0

    trig_key = (trigger_type or "MISSED_MEDICATION").upper()
    trig_one_hot = [1.0 if trig_key == t else 0.0 for t in TRIGGER_TYPES]
    if sum(trig_one_hot) == 0.0:
        trig_one_hot[0] = 1.0

    total_24h = float(max(0, min(total_alerts_24h, 30)))
    unack = float(max(0, min(unacknowledged_alerts, 20)))
    unack_ratio = min(1.0, unack / max(total_24h, 1.0))
    fatigue_pressure = unack * math.log1p(total_24h)

    has_ack_history = 0.0 if last_acknowledged_mins_ago is None else 1.0
    last_ack_clamped = 120.0 if last_acknowledged_mins_ago is None else float(max(0, min(last_acknowledged_mins_ago, 720)))
    log_last_ack = math.log1p(last_ack_clamped)

    adherence = float(max(0.0, min(adherence_rate_7d, 100.0)))
    if adherence_delta is not None:
        delta = float(max(-50.0, min(adherence_delta, 50.0)))
    elif adherence_rate_30d is not None:
        adh30 = float(max(0.0, min(adherence_rate_30d, 100.0)))
        delta = float(max(-50.0, min(adherence - adh30, 50.0)))
    else:
        delta = 0.0

    missed = float(max(0, min(missed_doses_today, 10)))
    hour = float(12 if hour_of_day is None else max(0, min(hour_of_day, 23)))
    angle = 2.0 * math.pi * (hour / 24.0)
    hour_sin = math.sin(angle)
    hour_cos = math.cos(angle)

    if is_quiet_hours is not None:
        quiet = 1.0 if is_quiet_hours else 0.0
    else:
        quiet = 1.0 if (hour < 7 or hour >= 22) else 0.0

    weekend = 1.0 if is_weekend else 0.0
    acted_rate = 0.55 if caregiver_acted_rate_30d is None else float(max(0.0, min(caregiver_acted_rate_30d, 1.0)))

    return np.array(
        [
            sev,
            *trig_one_hot,
            total_24h,
            unack,
            unack_ratio,
            fatigue_pressure,
            has_ack_history,
            log_last_ack,
            adherence,
            delta,
            missed,
            hour_sin,
            hour_cos,
            quiet,
            weekend,
            acted_rate,
        ],
        dtype=np.float32,
    )


def compute_local_attributions(
    model,
    classes: List[str],
    vec: np.ndarray,
    target_class: str,
    top_k: int = 3,
) -> List[Dict[str, object]]:
    """
    Model-agnostic fast local sensitivity explainability:
    Perturbs each semantic feature group to its neutral baseline in a single batched predict_proba()
    call and reports the top_k drivers of P(target_class).
    """
    if target_class not in classes:
        return []
    target_idx = classes.index(target_class)

    batch = np.repeat(vec.reshape(1, -1), len(EXPLAIN_GROUPS) + 1, axis=0)
    for row_i, (_key, _label, idxs) in enumerate(EXPLAIN_GROUPS, start=1):
        batch[row_i, idxs] = NEUTRAL_BASELINE[idxs]

    probs = model.predict_proba(batch)
    base_prob = float(probs[0, target_idx])

    attributions = []
    for row_i, (key, label, _idxs) in enumerate(EXPLAIN_GROUPS, start=1):
        delta = round(base_prob - float(probs[row_i, target_idx]), 4)
        attributions.append(
            {
                "factor": key,
                "label": label,
                "impact": delta,
                "direction": "supports" if delta >= 0 else "opposes",
            }
        )

    attributions.sort(key=lambda item: abs(float(item["impact"])), reverse=True)
    return attributions[:top_k]
