"""
Probabilistic multi-caregiver dataset generator (v3) shared by training script and adaptive /v1/retrain.

Models realistic caregiver heterogeneity (4 personas), circadian response curves, non-linear alert
fatigue saturation, adherence trend deterioration, weekend availability, and irreducible behavioral
stochasticity via latent utility softmax sampling — while preserving the hard clinical guardrail
(poor 7d adherence < 60% or >= 2 missed doses today always SEND).
"""

from __future__ import annotations

import math
import numpy as np

from app.features import TRIGGER_TYPES, extract_features

CLASSES = ["SEND", "GROUP", "DEFER"]


def _softmax(logits: np.ndarray, temperature: float = 0.65) -> np.ndarray:
    scaled = (logits - np.max(logits)) / max(temperature, 1e-6)
    exps = np.exp(scaled)
    return exps / np.sum(exps)


def _in_quiet_window(hour: int, start: int, end: int) -> bool:
    if start == end:
        return False
    if start < end:
        return start <= hour < end
    return hour >= start or hour < end


def generate_synthetic_dataset(seed: int = 42):
    """
    Generate 5,600 realistic LOW/MEDIUM alert events across 80 caregivers and 35 days.

    Strict holdout split convention:
      - Train: caregivers 0..59 on days 0..25
      - Test : unseen caregivers 60..79 on future days 26..34
    """
    rng = np.random.default_rng(seed)
    X_rows = []
    y_rows = []
    caregiver_ids = []
    day_indices = []

    num_caregivers = 80
    days = 35
    alerts_per_cg_day = 2  # 80 * 35 * 2 = 5,600 samples

    personas = ["attentive", "daytime_worker", "overloaded", "night_owl"]
    persona_probs = [0.30, 0.35, 0.25, 0.10]

    for cg in range(num_caregivers):
        persona = str(rng.choice(personas, p=persona_probs))
        if persona == "attentive":
            busy_bias = float(rng.uniform(0.05, 0.35))
            base_acted_rate = float(rng.uniform(0.68, 0.92))
            q_start, q_end = 22, 7
        elif persona == "daytime_worker":
            busy_bias = float(rng.uniform(0.30, 0.65))
            base_acted_rate = float(rng.uniform(0.45, 0.72))
            q_start, q_end = 22, 7
        elif persona == "overloaded":
            busy_bias = float(rng.uniform(0.65, 1.00))
            base_acted_rate = float(rng.uniform(0.18, 0.48))
            q_start, q_end = 21, 7
        else:  # night_owl
            busy_bias = float(rng.uniform(0.25, 0.60))
            base_acted_rate = float(rng.uniform(0.42, 0.75))
            q_start, q_end = 1, 9

        patient_baseline_adherence = float(np.clip(rng.normal(80.0, 14.0), 35.0, 99.0))

        for day in range(days):
            is_weekend = (day % 7) in (5, 6)
            # Slow patient adherence drift over the 35-day window
            drift = float(rng.normal(0.0, 8.0))
            adherence_30d = float(np.clip(patient_baseline_adherence + rng.normal(0.0, 3.0), 25.0, 100.0))
            adherence_7d = float(np.clip(adherence_30d + drift, 20.0, 100.0))
            adherence_delta = adherence_7d - adherence_30d

            # Observed Bayesian-smoothed 30d caregiver acted rate (noisy realization around true propensity)
            observed_acted_rate = float(np.clip(base_acted_rate + rng.normal(0.0, 0.06), 0.05, 0.98))

            for _ in range(alerts_per_cg_day):
                severity = "MEDIUM" if rng.random() < 0.55 else "LOW"
                trigger = str(rng.choice(TRIGGER_TYPES, p=[0.34, 0.20, 0.18, 0.16, 0.12]))

                lam = 1.4 + 5.2 * busy_bias + (0.8 if not is_weekend and persona == "daytime_worker" else 0.0)
                total_24h = int(min(25, rng.poisson(lam=lam)))
                unack_p = float(np.clip(0.22 + 0.52 * busy_bias - 0.15 * base_acted_rate, 0.05, 0.92))
                unack = int(min(total_24h, rng.binomial(max(total_24h, 1), unack_p)))

                # Caregivers with low history or overloaded sometimes have no recent acknowledgement
                no_ack_prob = float(np.clip(0.10 + 0.30 * busy_bias, 0.08, 0.45))
                if rng.random() < no_ack_prob:
                    last_ack = None
                else:
                    mean_ack = 18.0 + 160.0 * busy_bias
                    last_ack = int(np.clip(rng.exponential(scale=mean_ack), 3, 600))

                missed_today = int(rng.choice([0, 1, 2, 3], p=[0.44, 0.35, 0.15, 0.06]))
                hour = int(rng.integers(0, 24))
                quiet_hours = _in_quiet_window(hour, q_start, q_end)

                feats = extract_features(
                    alert_severity=severity,
                    trigger_type=trigger,
                    total_alerts_24h=total_24h,
                    unacknowledged_alerts=unack,
                    last_acknowledged_mins_ago=last_ack,
                    adherence_rate_7d=adherence_7d,
                    adherence_rate_30d=adherence_30d,
                    missed_doses_today=missed_today,
                    hour_of_day=hour,
                    is_quiet_hours=quiet_hours,
                    is_weekend=is_weekend,
                    caregiver_acted_rate_30d=observed_acted_rate,
                )

                # Hard clinical urgency invariant: always SEND
                if adherence_7d < 60.0 or missed_today >= 2:
                    label = "SEND"
                else:
                    fatigue_pressure = unack * math.log1p(total_24h)
                    unack_ratio = unack / max(total_24h, 1)
                    is_work_hours = (not is_weekend) and (9 <= hour <= 17) and persona == "daytime_worker"
                    fast_responder = last_ack is not None and last_ack <= 35
                    stale_responder = last_ack is None or last_ack >= 150

                    # Continuous latent utilities for SEND, GROUP, DEFER
                    u_send = (
                        (1.75 if severity == "MEDIUM" else -0.75)
                        + (0.95 if trigger in ("HIGH_RISK_COMBINATION", "WELLNESS_SYMPTOM_ALERT") else 0.0)
                        + (0.40 if trigger == "MISSED_MEDICATION" else 0.0)
                        - (1.25 if trigger == "REFILL_NEEDED" else 0.0)
                        + (0.045 * max(0.0, 82.0 - adherence_7d))
                        + (0.075 * max(0.0, -adherence_delta - 4.0))  # deteriorating adherence trend!
                        + (0.70 if missed_today == 1 else -0.20)
                        + (1.85 * (observed_acted_rate - 0.50))
                        + (0.75 if fast_responder else 0.0)
                        - (0.45 * fatigue_pressure)
                        - (1.45 if quiet_hours else 0.0)
                        - (0.55 if is_work_hours else 0.0)
                        + (0.25 if is_weekend and not quiet_hours else 0.0)
                    )

                    u_group = (
                        0.55
                        + (0.55 if severity == "MEDIUM" else 0.35)
                        + (0.95 if trigger in ("REFILL_NEEDED", "CHECKIN_MISSED") else 0.0)
                        + (0.30 * min(fatigue_pressure, 5.0))
                        + (0.55 * unack_ratio)
                        + (0.65 if quiet_hours and severity == "MEDIUM" else 0.0)
                        + (0.60 if is_work_hours else 0.0)
                        - (0.55 if observed_acted_rate > 0.75 and not quiet_hours and fatigue_pressure < 1.5 else 0.0)
                    )

                    u_defer = (
                        (-2.40 if severity == "MEDIUM" else 0.35)
                        + (0.75 if trigger == "REFILL_NEEDED" else 0.0)
                        + (0.50 * max(0.0, fatigue_pressure - 2.0))
                        + (0.85 * unack_ratio)
                        + (1.45 if quiet_hours and severity == "LOW" else 0.0)
                        + (0.60 if stale_responder and severity == "LOW" else 0.0)
                        + (0.03 * max(0.0, adherence_7d - 75.0))
                        - (1.70 * (observed_acted_rate - 0.45))
                        - (0.90 if adherence_delta < -8.0 else 0.0)
                        - (1.20 if missed_today >= 1 else 0.0)
                    )

                    probs = _softmax(np.array([u_send, u_group, u_defer], dtype=np.float64), temperature=0.55)
                    label = str(rng.choice(CLASSES, p=probs))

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
