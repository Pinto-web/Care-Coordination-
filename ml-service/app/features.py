"""Shared feature extraction for training, evaluation, and FastAPI inference."""

from __future__ import annotations

from typing import Optional
import numpy as np

FEATURE_NAMES = [
    "severity_is_medium",
    "trigger_code",
    "total_alerts_24h",
    "unacknowledged_alerts",
    "unack_ratio",
    "last_ack_mins",
    "adherence_rate_7d",
    "missed_doses_today",
    "hour_of_day",
    "is_quiet_hours",
]

TRIGGER_MAP = {
    "MISSED_MEDICATION": 0,
    "REFILL_NEEDED": 1,
    "CHECKIN_MISSED": 2,
    "HIGH_RISK_COMBINATION": 3,
    "WELLNESS_SYMPTOM_ALERT": 4,
}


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
) -> np.ndarray:
    """Return a 1D float32 numpy array of length len(FEATURE_NAMES)."""
    sev = 1.0 if alert_severity.upper() == "MEDIUM" else 0.0
    trig = float(TRIGGER_MAP.get(trigger_type.upper(), 0))
    total_24h = float(max(0, min(total_alerts_24h, 30)))
    unack = float(max(0, min(unacknowledged_alerts, 20)))
    unack_ratio = unack / max(total_24h, 1.0)
    last_ack = float(120 if last_acknowledged_mins_ago is None else max(0, min(last_acknowledged_mins_ago, 720)))
    adherence = float(max(0.0, min(adherence_rate_7d, 100.0)))
    missed = float(max(0, min(missed_doses_today, 10)))
    hour = float(12 if hour_of_day is None else max(0, min(hour_of_day, 23)))
    quiet = 1.0 if (hour < 7 or hour >= 22) else 0.0

    return np.array(
        [sev, trig, total_24h, unack, unack_ratio, last_ack, adherence, missed, hour, quiet],
        dtype=np.float32,
    )
