"""
Clinical decision policy, asymmetric expected-cost optimization, probability calibration metrics,
and candidate model builders shared by scripts/train_model.py and app/main.py.
"""

from __future__ import annotations

from typing import Dict, List, Optional, Tuple
import numpy as np
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import (
    ExtraTreesClassifier,
    HistGradientBoostingClassifier,
    RandomForestClassifier,
)
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    accuracy_score,
    average_precision_score,
    classification_report,
    confusion_matrix,
    f1_score,
    precision_score,
    recall_score,
)
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler, label_binarize

CLASSES = ["SEND", "GROUP", "DEFER"]

# Asymmetric clinical cost matrix: Cost[true_class][predicted_action]
# Missing a truly urgent SEND as DEFER carries 5x cost; grouping a DEFER is very cheap (0.7x).
DEFAULT_COST_MATRIX: Dict[str, Dict[str, float]] = {
    "SEND": {"SEND": 0.0, "GROUP": 1.8, "DEFER": 5.0},
    "GROUP": {"SEND": 1.0, "GROUP": 0.0, "DEFER": 1.2},
    "DEFER": {"SEND": 1.6, "GROUP": 0.95, "DEFER": 0.0},
}

DEFAULT_LOW_CONFIDENCE_THRESHOLD = 0.60


def choose_cost_sensitive_action(
    prob_map: Dict[str, float],
    alert_severity: str,
    cost_matrix: Dict[str, Dict[str, float]] = DEFAULT_COST_MATRIX,
    low_conf_threshold: float = DEFAULT_LOW_CONFIDENCE_THRESHOLD,
) -> Tuple[str, Dict[str, float], bool]:
    """
    Select Bayes-optimal delivery strategy minimizing expected asymmetric clinical cost.
    Applies uncertainty guardrail: if top calibrated probability < low_conf_threshold on a
    MEDIUM alert, DEFER is forbidden (falls back conservatively to GROUP).
    """
    expected_costs: Dict[str, float] = {}
    for action in CLASSES:
        cost = sum(
            float(prob_map.get(true_cls, 0.0)) * float(cost_matrix[true_cls][action])
            for true_cls in CLASSES
        )
        expected_costs[action] = round(cost, 4)

    chosen = min(CLASSES, key=lambda a: expected_costs[a])
    top_prob = max(float(v) for v in prob_map.values()) if prob_map else 0.0

    low_conf_fallback = False
    if alert_severity.upper() == "MEDIUM" and top_prob < low_conf_threshold and chosen == "DEFER":
        chosen = "GROUP"
        low_conf_fallback = True

    return chosen, expected_costs, low_conf_fallback


def apply_cost_sensitive_batch(
    y_proba: np.ndarray,
    classes: List[str],
    severities: Optional[List[str]] = None,
    cost_matrix: Dict[str, Dict[str, float]] = DEFAULT_COST_MATRIX,
    low_conf_threshold: float = DEFAULT_LOW_CONFIDENCE_THRESHOLD,
) -> np.ndarray:
    """Apply the exact serving cost-sensitive decision rule over a batch of calibrated probabilities."""
    preds: List[str] = []
    for i in range(len(y_proba)):
        pmap = {str(cls): float(y_proba[i, idx]) for idx, cls in enumerate(classes)}
        sev = severities[i] if severities is not None else "MEDIUM"
        action, _, _ = choose_cost_sensitive_action(pmap, sev, cost_matrix, low_conf_threshold)
        preds.append(action)
    return np.array(preds)


def multiclass_brier_score(y_true: np.ndarray, y_proba: np.ndarray, classes: List[str]) -> float:
    """Mean squared error between predicted probability vector and one-hot true class (lower is better)."""
    y_bin = label_binarize(y_true, classes=classes)
    if y_bin.shape[1] == 1 and len(classes) > 1:
        # Handle edge case if a split only contains 2 classes
        expanded = np.zeros((len(y_true), len(classes)), dtype=np.float64)
        for i, label in enumerate(y_true):
            if label in classes:
                expanded[i, classes.index(label)] = 1.0
        y_bin = expanded
    return round(float(np.mean(np.sum((y_proba - y_bin) ** 2, axis=1))), 4)


def expected_calibration_error(
    y_true: np.ndarray,
    y_proba: np.ndarray,
    classes: List[str],
    n_bins: int = 10,
) -> float:
    """Top-label Expected Calibration Error (ECE) across equal-width confidence bins (lower is better)."""
    confidences = np.max(y_proba, axis=1)
    pred_indices = np.argmax(y_proba, axis=1)
    pred_labels = np.array([classes[idx] for idx in pred_indices])
    accuracies = (pred_labels == y_true).astype(np.float64)

    bin_edges = np.linspace(0.0, 1.0, n_bins + 1)
    ece = 0.0
    n = max(len(y_true), 1)
    for b in range(n_bins):
        lo, hi = bin_edges[b], bin_edges[b + 1]
        mask = (confidences > lo) & (confidences <= hi) if b > 0 else (confidences >= lo) & (confidences <= hi)
        count = int(np.sum(mask))
        if count > 0:
            ece += (count / n) * abs(float(np.mean(accuracies[mask])) - float(np.mean(confidences[mask])))
    return round(float(ece), 4)


def send_to_defer_error_rate(y_true: np.ndarray, y_pred: np.ndarray) -> float:
    """Fraction of truly urgent SEND alerts that were erroneously suppressed to DEFER (critical miss rate)."""
    true_send_mask = y_true == "SEND"
    total_send = int(np.sum(true_send_mask))
    if total_send == 0:
        return 0.0
    missed_to_defer = int(np.sum(true_send_mask & (y_pred == "DEFER")))
    return round(float(missed_to_defer / total_send), 4)


def evaluate_predictions(
    y_true: np.ndarray,
    y_proba: np.ndarray,
    classes: List[str],
    severities: Optional[List[str]] = None,
) -> dict:
    """Compute comprehensive clinical, ranking, and probability-calibration metrics."""
    y_pred_cost = apply_cost_sensitive_batch(y_proba, classes, severities=severities)
    y_pred_argmax = np.array([classes[int(i)] for i in np.argmax(y_proba, axis=1)])

    y_bin = np.zeros((len(y_true), len(classes)), dtype=np.int32)
    for i, lbl in enumerate(y_true):
        if lbl in classes:
            y_bin[i, classes.index(lbl)] = 1

    pr_auc_per_class = {}
    for idx, cls in enumerate(classes):
        if int(np.sum(y_bin[:, idx])) > 0:
            pr_auc_per_class[cls] = round(float(average_precision_score(y_bin[:, idx], y_proba[:, idx])), 4)
        else:
            pr_auc_per_class[cls] = 0.0
    macro_pr_auc = round(float(np.mean(list(pr_auc_per_class.values()))), 4)

    send_mask = y_true == "SEND"
    send_recall = (
        round(float(np.sum(send_mask & (y_pred_cost == "SEND")) / np.sum(send_mask)), 4)
        if int(np.sum(send_mask)) > 0
        else 1.0
    )
    send_to_defer = send_to_defer_error_rate(y_true, y_pred_cost)
    brier = multiclass_brier_score(y_true, y_proba, classes)
    ece = expected_calibration_error(y_true, y_proba, classes)

    cm = confusion_matrix(y_true, y_pred_cost, labels=CLASSES)
    macro_f1_cost = round(float(f1_score(y_true, y_pred_cost, average="macro", zero_division=0)), 4)
    macro_f1_argmax = round(float(f1_score(y_true, y_pred_argmax, average="macro", zero_division=0)), 4)

    return {
        "accuracy": round(float(accuracy_score(y_true, y_pred_cost)), 4),
        "argmax_accuracy": round(float(accuracy_score(y_true, y_pred_argmax)), 4),
        "macro_precision": round(float(precision_score(y_true, y_pred_cost, average="macro", zero_division=0)), 4),
        "macro_recall": round(float(recall_score(y_true, y_pred_cost, average="macro", zero_division=0)), 4),
        "macro_f1": macro_f1_cost,
        "argmax_macro_f1": macro_f1_argmax,
        "macro_pr_auc": macro_pr_auc,
        "pr_auc_per_class": pr_auc_per_class,
        "send_recall": send_recall,
        "send_to_defer_rate": send_to_defer,
        "brier_score": brier,
        "ece": ece,
        "confusion_matrix_labels": CLASSES,
        "confusion_matrix": cm.tolist(),
        "classification_report": classification_report(
            y_true, y_pred_cost, labels=CLASSES, output_dict=True, zero_division=0
        ),
    }


def composite_clinical_score(metrics: dict) -> float:
    """
    Composite model-selection objective balancing classification quality, clinical SEND recall,
    probability calibration, and severe penalty on SEND->DEFER errors.
    """
    return round(
        0.45 * float(metrics["macro_f1"])
        + 0.30 * float(metrics["send_recall"])
        + 0.25 * max(0.0, 1.0 - float(metrics["brier_score"]))
        - 0.60 * float(metrics["send_to_defer_rate"]),
        4,
    )


def build_candidate_estimators(random_state: int = 42) -> Dict[str, object]:
    """
    Return 4 calibrated model families for GroupKFold tournament benchmarking.
    Uses ensemble=False in CalibratedClassifierCV so Platt calibration is learned via 3-fold CV
    while serving a single full-data estimator (3x smaller artifact & 3x lower single-row latency).
    """
    return {
        "HistGradientBoosting": CalibratedClassifierCV(
            estimator=HistGradientBoostingClassifier(
                max_iter=140,
                max_depth=5,
                learning_rate=0.07,
                min_samples_leaf=15,
                l2_regularization=1.0,
                class_weight="balanced",
                random_state=random_state,
            ),
            method="sigmoid",
            cv=3,
            ensemble=False,
        ),
        "RandomForest": CalibratedClassifierCV(
            estimator=RandomForestClassifier(
                n_estimators=120,
                max_depth=12,
                min_samples_leaf=3,
                class_weight="balanced",
                random_state=random_state,
                n_jobs=1,
            ),
            method="sigmoid",
            cv=3,
            ensemble=False,
        ),
        "ExtraTrees": CalibratedClassifierCV(
            estimator=ExtraTreesClassifier(
                n_estimators=120,
                max_depth=14,
                min_samples_leaf=3,
                class_weight="balanced",
                random_state=random_state,
                n_jobs=1,
            ),
            method="sigmoid",
            cv=3,
            ensemble=False,
        ),
        "LogisticRegression": CalibratedClassifierCV(
            estimator=make_pipeline(
                StandardScaler(),
                LogisticRegression(
                    solver="newton-cg",
                    max_iter=500,
                    C=1.0,
                    class_weight="balanced",
                    random_state=random_state,
                ),
            ),
            method="sigmoid",
            cv=3,
            ensemble=False,
        ),
    }


def build_adaptive_estimator(random_state: int = 42):
    """Fast, calibrated HistGradientBoosting estimator used by online /v1/retrain."""
    return CalibratedClassifierCV(
        estimator=HistGradientBoostingClassifier(
            max_iter=120,
            max_depth=5,
            learning_rate=0.07,
            min_samples_leaf=14,
            l2_regularization=1.0,
            class_weight="balanced",
            random_state=random_state,
        ),
        method="sigmoid",
        cv=3,
        ensemble=False,
    )
