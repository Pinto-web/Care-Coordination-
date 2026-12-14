"""Synthetic multi-caregiver dataset generator shared by training script and adaptive /v1/retrain."""

from __future__ import annotations

import numpy as np

from app.features import TRIGGER_MAP, extract_features

CLASSES = ["SEND", "GROUP", "DEFER"]
TRIGGERS = list(TRIGGER_MAP.keys())


def generate_synthetic_dataset(seed: int = 42):
    """Generate 3,600 realistic LOW/MEDIUM alert events across 60 caregivers and 30 days."""
    rng = np.random.default_rng(seed)
    X_rows = []
    y_rows = []
    caregiver_ids = []
    day_indices = []

    num_caregivers = 60
    days = 30
    alerts_per_cg_day = 2  # 60 * 30 * 2 = 3,600 samples

    for cg in range(num_caregivers):
        cg_busy_bias = rng.uniform(0.0, 1.0)
        for day in range(days):
            for _ in range(alerts_per_cg_day):
                severity = "MEDIUM" if rng.random() < 0.55 else "LOW"
                trigger = str(rng.choice(TRIGGERS, p=[0.35, 0.20, 0.20, 0.15, 0.10]))

                total_24h = int(rng.poisson(lam=2.0 + 4.5 * cg_busy_bias))
                unack = int(min(total_24h, rng.binomial(max(total_24h, 1), 0.35 + 0.45 * cg_busy_bias)))
                last_ack = None if rng.random() < 0.25 else int(rng.integers(5, 360))
                adherence = float(np.clip(rng.normal(loc=78.0, scale=18.0), 20.0, 100.0))
                missed_today = int(rng.choice([0, 1, 2, 3], p=[0.42, 0.35, 0.16, 0.07]))
                hour = int(rng.integers(0, 24))

                feats = extract_features(
                    alert_severity=severity,
                    trigger_type=trigger,
                    total_alerts_24h=total_24h,
                    unacknowledged_alerts=unack,
                    last_acknowledged_mins_ago=last_ack,
                    adherence_rate_7d=adherence,
                    missed_doses_today=missed_today,
                    hour_of_day=hour,
                )

                quiet_hours = hour < 7 or hour >= 22
                patient_urgent = adherence < 60.0 or missed_today >= 2
                high_fatigue = total_24h >= 5 or unack >= 3
                moderate_fatigue = total_24h >= 3 or unack >= 2
                responsive = last_ack is not None and last_ack < 30

                if patient_urgent:
                    label = "SEND"
                elif severity == "LOW":
                    if high_fatigue or (quiet_hours and adherence >= 75.0):
                        label = "DEFER"
                    elif moderate_fatigue or trigger == "REFILL_NEEDED":
                        label = "GROUP"
                    elif responsive and not quiet_hours:
                        label = "SEND"
                    else:
                        label = "GROUP"
                else:
                    if high_fatigue:
                        label = "GROUP"
                    elif quiet_hours and adherence >= 80.0 and missed_today == 0:
                        label = "GROUP"
                    elif responsive or adherence < 75.0 or trigger in ("HIGH_RISK_COMBINATION", "WELLNESS_SYMPTOM_ALERT"):
                        label = "SEND"
                    elif moderate_fatigue:
                        label = "GROUP"
                    else:
                        label = "SEND"

                if not patient_urgent and rng.random() < 0.04:
                    label = str(rng.choice(CLASSES))

                X_rows.append(feats)
                y_rows.append(label)
                caregiver_ids.append(cg)
                day_indices.append(day)

    return (
        np.vstack(X_rows),
        np.array(y_rows),
        np.array(caregiver_ids),
        np.array(day_indices),
    )
