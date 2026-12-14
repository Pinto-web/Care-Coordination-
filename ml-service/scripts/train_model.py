"""
Train the MedCare RandomForestClassifier for LOW/MEDIUM alert prioritization.

Uses a synthetic multi-caregiver, multi-day care interaction dataset evaluated
with caregiver-grouped + temporal holdout splits (zero caregiver or future leakage).

Outputs:
  - app/model.joblib       : serialized sklearn RandomForestClassifier + metadata
  - app/model_metrics.json : Accuracy, Precision, Recall, F1, PR-AUC, confusion matrix
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import (
    accuracy_score,
    average_precision_score,
    classification_report,
    confusion_matrix,
    f1_score,
    precision_score,
    recall_score,
)
from sklearn.preprocessing import label_binarize

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.dataset import generate_synthetic_dataset  # noqa: E402
from app.features import FEATURE_NAMES  # noqa: E402

CLASSES = ["SEND", "GROUP", "DEFER"]


def train_and_save() -> dict:
    X, y, caregiver_ids, day_indices = generate_synthetic_dataset(seed=42)

    # Strict caregiver-group + temporal joint holdout (zero caregiver or temporal leakage):
    # Train: caregivers 0..44 on days 0..21
    # Test : unseen caregivers 45..59 on future days 22..29
    train_mask = (caregiver_ids < 45) & (day_indices < 22)
    test_mask = (caregiver_ids >= 45) & (day_indices >= 22)

    X_train, y_train = X[train_mask], y[train_mask]
    X_test, y_test = X[test_mask], y[test_mask]

    clf = RandomForestClassifier(
        n_estimators=140,
        max_depth=12,
        min_samples_leaf=3,
        class_weight="balanced",
        random_state=42,
        n_jobs=-1,
    )
    clf.fit(X_train, y_train)

    y_pred = clf.predict(X_test)
    y_proba = clf.predict_proba(X_test)
    model_classes = list(clf.classes_)

    # PR-AUC per class and macro PR-AUC
    y_test_bin = label_binarize(y_test, classes=model_classes)
    pr_auc_per_class = {
        cls: round(float(average_precision_score(y_test_bin[:, idx], y_proba[:, idx])), 4)
        for idx, cls in enumerate(model_classes)
    }
    macro_pr_auc = round(float(np.mean(list(pr_auc_per_class.values()))), 4)

    cm = confusion_matrix(y_test, y_pred, labels=CLASSES)
    importances = {
        name: round(float(val), 4)
        for name, val in sorted(zip(FEATURE_NAMES, clf.feature_importances_), key=lambda kv: kv[1], reverse=True)
    }

    metrics = {
        "model_version": "v2-rf-sklearn",
        "algorithm": "RandomForestClassifier",
        "trained_at": datetime.now(timezone.utc).isoformat(),
        "dataset": {
            "total_samples": int(len(X)),
            "train_samples": int(len(X_train)),
            "test_samples": int(len(X_test)),
            "split_strategy": "strict caregiver-grouped + temporal holdout (caregivers 0-44 & days 0-21 train; caregivers 45-59 & days 22-29 test)",
            "class_distribution": {cls: int(np.sum(y == cls)) for cls in CLASSES},
        },
        "test_metrics": {
            "accuracy": round(float(accuracy_score(y_test, y_pred)), 4),
            "macro_precision": round(float(precision_score(y_test, y_pred, average="macro", zero_division=0)), 4),
            "macro_recall": round(float(recall_score(y_test, y_pred, average="macro", zero_division=0)), 4),
            "macro_f1": round(float(f1_score(y_test, y_pred, average="macro", zero_division=0)), 4),
            "macro_pr_auc": macro_pr_auc,
            "pr_auc_per_class": pr_auc_per_class,
            "confusion_matrix_labels": CLASSES,
            "confusion_matrix": cm.tolist(),
        },
        "feature_importances": importances,
        "classification_report": classification_report(y_test, y_pred, labels=CLASSES, output_dict=True, zero_division=0),
    }

    artifact = {
        "model": clf,
        "feature_names": FEATURE_NAMES,
        "classes": model_classes,
        "model_version": "v2-rf-sklearn",
        "trained_at": metrics["trained_at"],
        "metrics": metrics["test_metrics"],
    }

    model_path = ROOT / "app" / "model.joblib"
    metrics_path = ROOT / "app" / "model_metrics.json"
    joblib.dump(artifact, model_path, compress=3)
    metrics_path.write_text(json.dumps(metrics, indent=2))

    print(f"✅ Trained {metrics['algorithm']} ({metrics['model_version']}) -> {model_path}")
    print(f"   Train: {len(X_train)} | Test: {len(X_test)}")
    print(
        f"   Accuracy: {metrics['test_metrics']['accuracy']:.4f} | "
        f"Macro F1: {metrics['test_metrics']['macro_f1']:.4f} | "
        f"Macro PR-AUC: {metrics['test_metrics']['macro_pr_auc']:.4f}"
    )
    return metrics


if __name__ == "__main__":
    train_and_save()
