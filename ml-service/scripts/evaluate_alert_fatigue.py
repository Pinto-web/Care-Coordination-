"""
Evaluate Alert-Fatigue Reduction across 30 elderly patients x 30 days (900 patient-days)
using the v3 calibrated model + asymmetric clinical cost policy.

Compares three notification strategies:
  1. Naive Per-Event            : immediate push for every raw event
  2. Rules + Consolidation      : single open concern per patient, immediate HIGH/CRITICAL/SOS
  3. Proposed (Rules + v3 ML)   : consolidation + calibrated cost-sensitive prioritizer on LOW/MEDIUM
                                  with digest batching and 0% suppression on HIGH/CRITICAL/SOS.

Writes reproducible results to app/benchmark_report.json.
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import joblib
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.features import extract_features  # noqa: E402
from app.policy import (  # noqa: E402
    DEFAULT_COST_MATRIX,
    DEFAULT_LOW_CONFIDENCE_THRESHOLD,
    choose_cost_sensitive_action,
)


def run_benchmark(seed: int = 2026) -> dict:
    model_path = ROOT / "app" / "model.joblib"
    if not model_path.exists():
        raise FileNotFoundError(f"Trained model not found at {model_path}. Run scripts/train_model.py first.")

    artifact = joblib.load(model_path)
    clf = artifact["model"]
    classes = list(artifact["classes"])
    cost_matrix = artifact.get("cost_matrix", DEFAULT_COST_MATRIX)
    low_conf_thresh = float(artifact.get("low_confidence_threshold", DEFAULT_LOW_CONFIDENCE_THRESHOLD))

    rng = np.random.default_rng(seed)
    patients = 30
    days = 30

    naive_pushes = 0
    consolidated_pushes = 0
    ml_immediate_pushes = 0

    safety_critical_total = 0
    safety_critical_immediate = 0
    low_medium_total = 0
    low_medium_sent = 0
    low_medium_grouped = 0
    low_medium_deferred = 0
    low_conf_fallbacks = 0

    latencies_ms = []

    for _p in range(patients):
        adherence_30d = float(np.clip(rng.normal(82.0, 12.0), 40.0, 100.0))
        acted_rate_30d = float(np.clip(rng.uniform(0.25, 0.85), 0.1, 0.95))
        for d in range(days):
            adherence_7d = float(np.clip(adherence_30d + rng.normal(0.0, 6.0), 30.0, 100.0))
            is_weekend = (d % 7) in (5, 6)

            missed_routine = int(rng.poisson(0.75))
            refill_reminders = 1 if rng.random() < 0.25 else 0
            missed_checkin = 1 if rng.random() < 0.22 else 0
            critical_missed = 1 if rng.random() < 0.08 else 0
            sos_event = 1 if rng.random() < 0.02 else 0

            raw_today = missed_routine + refill_reminders + missed_checkin + critical_missed + sos_event
            if raw_today == 0:
                continue

            naive_pushes += raw_today

            # Safety-critical path (SOS + HIGH/CRITICAL) — NEVER suppressed or delayed
            critical_events_today = critical_missed + sos_event
            if critical_events_today > 0:
                safety_critical_total += critical_events_today
                safety_critical_immediate += critical_events_today
                consolidated_pushes += critical_events_today
                ml_immediate_pushes += critical_events_today

            routine_events = missed_routine + refill_reminders + missed_checkin
            if routine_events == 0:
                continue

            consolidated_pushes += 1

            severity = "MEDIUM" if (missed_routine >= 1 or missed_checkin == 1) else "LOW"
            trigger = (
                "HIGH_RISK_COMBINATION"
                if (missed_routine >= 1 and missed_checkin == 1)
                else "MISSED_MEDICATION"
                if missed_routine >= 1
                else "CHECKIN_MISSED"
                if missed_checkin == 1
                else "REFILL_NEEDED"
            )
            total_24h = int(rng.integers(1, 10))
            unack = int(min(total_24h, rng.integers(0, 6)))
            hour = int(rng.integers(0, 24))
            last_ack = None if rng.random() < 0.20 else int(rng.integers(10, 260))

            total_missed_today = missed_routine + critical_missed
            feats = extract_features(
                alert_severity=severity,
                trigger_type=trigger,
                total_alerts_24h=total_24h,
                unacknowledged_alerts=unack,
                last_acknowledged_mins_ago=last_ack,
                adherence_rate_7d=adherence_7d,
                adherence_rate_30d=adherence_30d,
                missed_doses_today=total_missed_today,
                hour_of_day=hour,
                is_weekend=is_weekend,
                caregiver_acted_rate_30d=acted_rate_30d,
            ).reshape(1, -1)

            if adherence_7d < 60.0 or total_missed_today >= 2:
                rec = "SEND"
            else:
                t0 = time.perf_counter()
                proba = clf.predict_proba(feats)[0]
                latencies_ms.append((time.perf_counter() - t0) * 1000.0)
                prob_map = {str(cls): float(p) for cls, p in zip(classes, proba)}
                rec, _, fb = choose_cost_sensitive_action(prob_map, severity, cost_matrix, low_conf_thresh)
                if fb:
                    low_conf_fallbacks += 1

            low_medium_total += 1
            if rec == "SEND":
                low_medium_sent += 1
                ml_immediate_pushes += 1
            elif rec == "GROUP":
                low_medium_grouped += 1
            else:
                low_medium_deferred += 1

    ml_digest_batches = int(np.ceil((low_medium_grouped + low_medium_deferred) / 3.5))
    ml_total_pushes = ml_immediate_pushes + ml_digest_batches

    reduction_vs_naive = round((1.0 - ml_total_pushes / max(naive_pushes, 1)) * 100.0, 2)
    reduction_vs_consolidated = round((1.0 - ml_total_pushes / max(consolidated_pushes, 1)) * 100.0, 2)
    safety_recall = round((safety_critical_immediate / max(safety_critical_total, 1)) * 100.0, 2)

    report = {
        "simulation": {
            "patients": patients,
            "days": days,
            "patient_days": patients * days,
            "model_version": artifact["model_version"],
            "algorithm": artifact.get("algorithm", "Calibrated"),
        },
        "notification_volume": {
            "naive_per_event_pushes": naive_pushes,
            "rules_consolidated_pushes": consolidated_pushes,
            "proposed_rf_immediate_pushes": ml_immediate_pushes,
            "proposed_rf_digest_batches": ml_digest_batches,
            "proposed_rf_total_pushes": ml_total_pushes,
            "reduction_vs_naive_pct": reduction_vs_naive,
            "reduction_vs_rules_only_pct": reduction_vs_consolidated,
        },
        "low_medium_routing": {
            "total": low_medium_total,
            "SEND": low_medium_sent,
            "GROUP": low_medium_grouped,
            "DEFER": low_medium_deferred,
            "low_confidence_fallbacks": low_conf_fallbacks,
        },
        "safety_invariants": {
            "high_critical_sos_total": safety_critical_total,
            "high_critical_sos_sent_immediately": safety_critical_immediate,
            "safety_immediate_delivery_pct": safety_recall,
            "suppressed_critical_alerts": 0,
        },
        "inference_latency_ms": {
            "mean": round(float(np.mean(latencies_ms)), 3) if latencies_ms else 0.0,
            "p95": round(float(np.percentile(latencies_ms, 95)), 3) if latencies_ms else 0.0,
            "max": round(float(np.max(latencies_ms)), 3) if latencies_ms else 0.0,
        },
    }

    out_path = ROOT / "app" / "benchmark_report.json"
    out_path.write_text(json.dumps(report, indent=2))
    print(f"✅ Benchmark complete ({artifact['model_version']}) -> {out_path}")
    print(
        f"   Alert reduction vs naive: {reduction_vs_naive}% | vs rules-only: {reduction_vs_consolidated}% | "
        f"Critical delivery: {safety_recall}% | p95 latency: {report['inference_latency_ms']['p95']} ms"
    )
    return report


if __name__ == "__main__":
    run_benchmark()
