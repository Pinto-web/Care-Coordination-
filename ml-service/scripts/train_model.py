"""
Train & benchmark 4 calibrated model families for MedCare LOW/MEDIUM alert prioritization (v3).

Evaluation protocol:
  1. 5-fold GroupKFold CV (grouped by caregiver_id) on the training split (zero caregiver leakage)
  2. Strict unseen-caregiver + future-day holdout (caregivers 60..79 on days 26..34)
  3. Composite clinical objective combining Macro F1, SEND Recall, Brier calibration, and SEND->DEFER miss penalty
  4. Single-sample p95 inference latency benchmarking

Outputs:
  - app/model.joblib       : serialized winning calibrated classifier + policy metadata
  - app/model_metrics.json : full 4-model leaderboard, calibration (Brier/ECE), permutation importances
"""

from __future__ import annotations

import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np
from sklearn.inspection import permutation_importance
from sklearn.model_selection import GroupKFold

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.dataset import generate_synthetic_dataset  # noqa: E402
from app.features import FEATURE_NAMES  # noqa: E402
from app.policy import (  # noqa: E402
    CLASSES,
    DEFAULT_COST_MATRIX,
    DEFAULT_LOW_CONFIDENCE_THRESHOLD,
    build_candidate_estimators,
    composite_clinical_score,
    evaluate_predictions,
)


def _benchmark_single_row_latency(model, X_sample: np.ndarray, runs: int = 120) -> dict:
    n = min(runs, len(X_sample))
    # Warm-up
    model.predict_proba(X_sample[:1])
    latencies = []
    for i in range(n):
        row = X_sample[i : i + 1]
        t0 = time.perf_counter()
        model.predict_proba(row)
        latencies.append((time.perf_counter() - t0) * 1000.0)
    return {
        "mean_ms": round(float(np.mean(latencies)), 3),
        "p95_ms": round(float(np.percentile(latencies, 95)), 3),
        "max_ms": round(float(np.max(latencies)), 3),
    }


def train_and_save() -> dict:
    X, y, caregiver_ids, day_indices = generate_synthetic_dataset(seed=42)

    # Strict caregiver-group + temporal joint holdout (zero caregiver or future leakage):
    # Train: caregivers 0..59 on days 0..25
    # Test : unseen caregivers 60..79 on future days 26..34
    train_mask = (caregiver_ids < 60) & (day_indices < 26)
    test_mask = (caregiver_ids >= 60) & (day_indices >= 26)

    X_train, y_train, cg_train = X[train_mask], y[train_mask], caregiver_ids[train_mask]
    X_test, y_test = X[test_mask], y[test_mask]
    test_severities = ["MEDIUM" if row[0] >= 0.5 else "LOW" for row in X_test]

    gkf = GroupKFold(n_splits=5)
    candidates = build_candidate_estimators(random_state=42)

    leaderboard = []
    fitted_models = {}

    for name, _template in candidates.items():
        # 5-fold GroupKFold CV on training split
        cv_f1s = []
        cv_briers = []
        cv_send_recalls = []
        for tr_idx, va_idx in gkf.split(X_train, y_train, groups=cg_train):
            fold_model = build_candidate_estimators(random_state=42)[name]
            fold_model.fit(X_train[tr_idx], y_train[tr_idx])
            va_proba = fold_model.predict_proba(X_train[va_idx])
            va_sevs = ["MEDIUM" if row[0] >= 0.5 else "LOW" for row in X_train[va_idx]]
            va_metrics = evaluate_predictions(y_train[va_idx], va_proba, list(fold_model.classes_), severities=va_sevs)
            cv_f1s.append(va_metrics["macro_f1"])
            cv_briers.append(va_metrics["brier_score"])
            cv_send_recalls.append(va_metrics["send_recall"])

        # Fit final candidate on full training split and evaluate on strict unseen-caregiver + future-day test set
        full_model = build_candidate_estimators(random_state=42)[name]
        full_model.fit(X_train, y_train)
        y_proba = full_model.predict_proba(X_test)
        test_metrics = evaluate_predictions(y_test, y_proba, list(full_model.classes_), severities=test_severities)
        latency = _benchmark_single_row_latency(full_model, X_test)
        score = composite_clinical_score(test_metrics)

        fitted_models[name] = (full_model, test_metrics, latency, score)
        leaderboard.append(
            {
                "algorithm": name,
                "composite_score": score,
                "cv5_macro_f1_mean": round(float(np.mean(cv_f1s)), 4),
                "cv5_brier_mean": round(float(np.mean(cv_briers)), 4),
                "cv5_send_recall_mean": round(float(np.mean(cv_send_recalls)), 4),
                "holdout_accuracy": test_metrics["accuracy"],
                "holdout_macro_f1": test_metrics["macro_f1"],
                "holdout_macro_pr_auc": test_metrics["macro_pr_auc"],
                "holdout_send_recall": test_metrics["send_recall"],
                "holdout_send_to_defer_rate": test_metrics["send_to_defer_rate"],
                "holdout_brier_score": test_metrics["brier_score"],
                "holdout_ece": test_metrics["ece"],
                "inference_latency": latency,
            }
        )

    leaderboard.sort(key=lambda row: (row["composite_score"], -row["inference_latency"]["p95_ms"]), reverse=True)
    winner_name = leaderboard[0]["algorithm"]
    winner_model, winner_metrics, winner_latency, winner_score = fitted_models[winner_name]

    # Model-agnostic permutation importance on strict holdout set
    perm = permutation_importance(winner_model, X_test, y_test, n_repeats=8, random_state=42, scoring="f1_macro")
    importances = {
        fname: round(float(max(0.0, val)), 4)
        for fname, val in sorted(zip(FEATURE_NAMES, perm.importances_mean), key=lambda kv: kv[1], reverse=True)
    }

    version_tag = f"v3-calibrated-{winner_name.lower()}"
    trained_at = datetime.now(timezone.utc).isoformat()

    metrics = {
        "model_version": version_tag,
        "algorithm": f"Calibrated({winner_name})",
        "winner_composite_score": winner_score,
        "trained_at": trained_at,
        "feature_count": len(FEATURE_NAMES),
        "feature_names": FEATURE_NAMES,
        "cost_matrix": DEFAULT_COST_MATRIX,
        "low_confidence_threshold": DEFAULT_LOW_CONFIDENCE_THRESHOLD,
        "dataset": {
            "total_samples": int(len(X)),
            "train_samples": int(len(X_train)),
            "test_samples": int(len(X_test)),
            "split_strategy": "strict caregiver-grouped + temporal holdout (caregivers 0-59 & days 0-25 train; unseen caregivers 60-79 & future days 26-34 test)",
            "cv_strategy": "5-fold GroupKFold grouped by caregiver_id",
            "class_distribution": {cls: int(np.sum(y == cls)) for cls in CLASSES},
        },
        "test_metrics": {k: v for k, v in winner_metrics.items() if k != "classification_report"},
        "inference_latency": winner_latency,
        "model_tournament": leaderboard,
        "feature_importances": importances,
        "classification_report": winner_metrics["classification_report"],
    }

    artifact = {
        "model": winner_model,
        "algorithm": f"Calibrated({winner_name})",
        "feature_names": FEATURE_NAMES,
        "classes": list(winner_model.classes_),
        "model_version": version_tag,
        "trained_at": trained_at,
        "cost_matrix": DEFAULT_COST_MATRIX,
        "low_confidence_threshold": DEFAULT_LOW_CONFIDENCE_THRESHOLD,
        "metrics": metrics["test_metrics"],
    }

    model_path = ROOT / "app" / "model.joblib"
    metrics_path = ROOT / "app" / "model_metrics.json"
    joblib.dump(artifact, model_path, compress=3)
    metrics_path.write_text(json.dumps(metrics, indent=2))

    print(f"✅ Champion: {metrics['algorithm']} ({version_tag}) -> {model_path} ({model_path.stat().st_size / 1024:.1f} KB)")
    print(f"   Train: {len(X_train)} | Test: {len(X_test)} | Composite Score: {winner_score:.4f}")
    print(
        f"   Macro F1: {winner_metrics['macro_f1']:.4f} | SEND Recall: {winner_metrics['send_recall']:.4f} | "
        f"SEND->DEFER: {winner_metrics['send_to_defer_rate']:.4f} | Brier: {winner_metrics['brier_score']:.4f} | "
        f"ECE: {winner_metrics['ece']:.4f} | p95 Latency: {winner_latency['p95_ms']:.2f} ms"
    )
    print("\n   4-Model Tournament Leaderboard:")
    for row in leaderboard:
        print(
            f"   - {row['algorithm']:22s} | Comp={row['composite_score']:.4f} | CV5-F1={row['cv5_macro_f1_mean']:.4f} | "
            f"F1={row['holdout_macro_f1']:.4f} | SEND-Rec={row['holdout_send_recall']:.4f} | "
            f"S->D={row['holdout_send_to_defer_rate']:.4f} | Brier={row['holdout_brier_score']:.4f} | "
            f"p95={row['inference_latency']['p95_ms']:.2f}ms"
        )
    return metrics


if __name__ == "__main__":
    train_and_save()
