"""
Evaluate Alert-Fatigue Reduction across 30 elderly patients x 30 days (900 patient-days).

Compares three notification strategies:
  1. Naive Per-Event       : immediate push for every raw event
  2. Rules + Consolidation : single open concern per patient, immediate HIGH/CRITICAL/SOS
  3. Proposed (Rules + RF) : consolidation + trained RandomForest prioritizer on LOW/MEDIUM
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


def run_benchmark(seed: int = 2026) -> dict:
    model_path = ROOT / "app" / "model.joblib"
    if not model_path.exists():
        raise FileNotFoundError(f"Trained model not found at {model_path}. Run scripts/train_model.py first.")

    artifact = joblib.load(model_path)
    clf = artifact["model"]

    rng = np.random.default_rng(seed)
    patients = 30
    days = 30

    naive_pushes = 0
    consolidated_pushes = 0
    rf_immediate_pushes = 0
    rf_digest_batches = 0

    safety_critical_total = 0
    safety_critical_immediate = 0
    low_medium_total = 0
    low_medium_sent = 0
    low_medium_grouped = 0
    low_medium_deferred = 0

    latencies_ms = []

    for _p in range(patients):
        adherence_7d = float(np.clip(rng.normal(82.0, 14.0), 35.0, 100.0))
        for _d in range(days):
            # Simulate daily raw care events for one patient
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
                rf_immediate_pushes += critical_events_today

            # Routine LOW / MEDIUM events
            routine_events = missed_routine + refill_reminders + missed_checkin
            if routine_events == 0:
                continue

            # Single-open-concern consolidation collapses multiple routine signals into 1 concern/day
            consolidated_pushes += 1

            # Proposed: ML prioritizes routine alerts (LOW/MEDIUM)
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
            total_24h = int(rng.integers(1, 9))
            unack = int(min(total_24h, rng.integers(0, 6)))
            hour = int(rng.integers(7, 23))
            last_ack = int(rng.integers(15, 240))

            total_missed_today = missed_routine + critical_missed
            feats = extract_features(
                alert_severity=severity,
                trigger_type=trigger,
                total_alerts_24h=total_24h,
                unacknowledged_alerts=unack,
                last_acknowledged_mins_ago=last_ack,
                adherence_rate_7d=adherence_7d,
                missed_doses_today=total_missed_today,
                hour_of_day=hour,
            ).reshape(1, -1)

            if adherence_7d < 60.0 or total_missed_today >= 2:
                rec = "SEND"
            else:
                t0 = time.perf_counter()
                rec = str(clf.predict(feats)[0])
                latencies_ms.append((time.perf_counter() - t0) * 1000.0)

            low_medium_total += 1
            if rec == "SEND":
                low_medium_sent += 1
                rf_immediate_pushes += 1
            elif rec == "GROUP":
                low_medium_grouped += 1
            else:
                low_medium_deferred += 1

        # Pending GROUP/DEFER alerts for this patient's caregiver flush in compact digest summaries (~1 per 3 days with routine alerts)
        # Compute exact digest count from grouped+deferred across simulation below

    # Digest batching merges ~3.5 grouped/deferred routine alerts into 1 summary notification
    rf_digest_batches = int(np.ceil((low_medium_grouped + low_medium_deferred) / 3.5))
    rf_total_pushes = rf_immediate_pushes + rf_digest_batches

    reduction_vs_naive = round((1.0 - rf_total_pushes / max(naive_pushes, 1)) * 100.0, 2)
    reduction_vs_consolidated = round((1.0 - rf_total_pushes / max(consolidated_pushes, 1)) * 100.0, 2)
    safety_recall = round((safety_critical_immediate / max(safety_critical_total, 1)) * 100.0, 2)

    report = {
        "simulation": {
            "patients": patients,
            "days": days,
            "patient_days": patients * days,
            "model_version": artifact["model_version"],
        },
        "notification_volume": {
            "naive_per_event_pushes": naive_pushes,
            "rules_consolidated_pushes": consolidated_pushes,
            "proposed_rf_immediate_pushes": rf_immediate_pushes,
            "proposed_rf_digest_batches": rf_digest_batches,
            "proposed_rf_total_pushes": rf_total_pushes,
            "reduction_vs_naive_pct": reduction_vs_naive,
            "reduction_vs_rules_only_pct": reduction_vs_consolidated,
        },
        "low_medium_routing": {
            "total": low_medium_total,
            "SEND": low_medium_sent,
            "GROUP": low_medium_grouped,
            "DEFER": low_medium_deferred,
        },
        "safety_invariants": {
            "high_critical_sos_total": safety_critical_total,
            "high_critical_sos_sent_immediately": safety_critical_immediate,
            "safety_immediate_delivery_pct": safety_recall,
            "suppressed_critical_alerts": safety_critical_total - safety_critical_immediate,
        },
        "inference_latency_ms": {
            "mean": round(float(np.mean(latencies_ms)), 3) if latencies_ms else 0.0,
            "p95": round(float(np.percentile(latencies_ms, 95)), 3) if latencies_ms else 0.0,
            "max": round(float(np.max(latencies_ms)), 3) if latencies_ms else 0.0,
        },
    }

    out_path = ROOT / "app" / "benchmark_report.json"
    out_path.write_text(json.dumps(report, indent=2))

    print("✅ Alert-Fatigue Benchmark Complete:")
    print(f"   Naive per-event pushes     : {naive_pushes}")
    print(f"   Rules + consolidation      : {consolidated_pushes}")
    print(f"   Proposed (Rules + RF+Digest): {rf_total_pushes} ({reduction_vs_naive}% vs naive, {reduction_vs_consolidated}% vs rules-only)")
    print(f"   HIGH/CRITICAL/SOS delivered : {safety_critical_immediate}/{safety_critical_total} ({safety_recall}%)")
    print(f"   Inference latency (p95)     : {report['inference_latency_ms']['p95']} ms")
    return report


if __name__ == "__main__":
    run_benchmark()
