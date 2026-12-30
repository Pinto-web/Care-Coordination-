import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.features import FEATURE_NAMES, extract_features
from app.policy import choose_cost_sensitive_action

client = TestClient(app)


def test_feature_pipeline_v3_shape_and_bounds():
    vec = extract_features(
        alert_severity="MEDIUM",
        trigger_type="WELLNESS_SYMPTOM_ALERT",
        total_alerts_24h=99,
        unacknowledged_alerts=50,
        last_acknowledged_mins_ago=None,
        adherence_rate_7d=75.0,
        missed_doses_today=1,
        hour_of_day=23,
        adherence_rate_30d=90.0,
        is_quiet_hours=True,
        is_weekend=True,
        caregiver_acted_rate_30d=0.82,
    )
    assert len(FEATURE_NAMES) == 20
    assert vec.shape == (20,)
    # Clamping checks
    assert vec[6] == 30.0  # total_alerts_24h clamped to 30
    assert vec[7] == 20.0  # unacknowledged_alerts clamped to 20
    assert vec[10] == 0.0  # has_ack_history == 0 when None
    assert vec[13] == -15.0  # adherence_delta = 75 - 90
    assert vec[17] == 1.0  # is_quiet_hours
    assert vec[18] == 1.0  # is_weekend
    assert abs(float(vec[19]) - 0.82) < 1e-4


def test_cost_sensitive_policy_blocks_low_conf_defer_on_medium():
    # Cost matrix prefers DEFER (0.42*1.2=0.504 < 0.58*0.95=0.551),
    # but top_prob=0.58 < 0.60 on MEDIUM must trigger low_confidence_fallback -> GROUP
    action, costs, fallback = choose_cost_sensitive_action(
        {"SEND": 0.0, "GROUP": 0.42, "DEFER": 0.58},
        alert_severity="MEDIUM",
    )
    assert action == "GROUP"
    assert fallback is True
    assert set(costs.keys()) == {"SEND", "GROUP", "DEFER"}

    # Same probabilities on LOW allow DEFER (not blocked by MEDIUM guardrail)
    action_low, _, fallback_low = choose_cost_sensitive_action(
        {"SEND": 0.0, "GROUP": 0.42, "DEFER": 0.58},
        alert_severity="LOW",
    )
    assert action_low == "DEFER"
    assert fallback_low is False

    # High SEND probability vs DEFER: asymmetric 5x SEND->DEFER penalty pushes toward SEND/GROUP, never DEFER
    action2, _, _ = choose_cost_sensitive_action(
        {"SEND": 0.40, "GROUP": 0.20, "DEFER": 0.40},
        alert_severity="LOW",
    )
    assert action2 != "DEFER"


def test_health_check():
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "healthy"
    assert body["version"] == "3.0.0"
    assert body["model_loaded"] is True
    assert body["model_version"].startswith("v3-calibrated-")


def test_metrics_endpoint_exposes_v3_tournament_calibration_and_telemetry():
    res = client.get("/v1/metrics")
    assert res.status_code == 200
    body = res.json()
    assert body["model_loaded"] is True
    assert body["feature_count"] == 20
    assert "live_telemetry" in body

    eval_data = body["training_evaluation"]
    assert eval_data["feature_count"] == 20
    assert len(eval_data["model_tournament"]) == 4
    tm = eval_data["test_metrics"]
    assert tm["macro_f1"] >= 0.78
    assert tm["macro_pr_auc"] >= 0.88
    assert tm["send_recall"] >= 0.90
    assert tm["send_to_defer_rate"] <= 0.02
    assert tm["brier_score"] <= 0.25
    assert tm["ece"] <= 0.08

    bench = body["alert_fatigue_benchmark"]
    assert bench["safety_invariants"]["safety_immediate_delivery_pct"] == 100.0
    assert bench["notification_volume"]["reduction_vs_naive_pct"] > 30.0


def test_prioritize_low_alert_returns_v3_explainability_and_costs():
    res = client.post("/v1/prioritize", json={
        "patientUsername": "john",
        "alertSeverity": "LOW",
        "triggerType": "MISSED_MEDICATION",
        "totalAlertsLast24h": 1,
        "unacknowledgedAlerts": 0,
        "adherenceRate7Day": 90.0,
        "adherenceRate30Day": 92.0,
        "missedDosesToday": 0,
        "hourOfDay": 10,
        "isQuietHours": False,
        "isWeekend": False,
        "caregiverActedRate30d": 0.75,
    })
    assert res.status_code == 200
    data = res.json()
    assert data["recommendation"] in ("SEND", "GROUP", "DEFER")
    assert 0.0 <= data["confidence"] <= 1.0
    assert data["model_version"].startswith("v3-calibrated-")
    assert abs(sum(data["probabilities"].values()) - 1.0) < 0.02
    assert isinstance(data["expected_costs"], dict)
    assert set(data["expected_costs"].keys()) == {"SEND", "GROUP", "DEFER"}
    assert isinstance(data["top_factors"], list) and len(data["top_factors"]) == 3
    assert {"factor", "label", "impact", "direction"} <= set(data["top_factors"][0].keys())


def test_prioritize_defer_low_on_alert_fatigue():
    res = client.post("/v1/prioritize", json={
        "patientUsername": "john",
        "alertSeverity": "LOW",
        "triggerType": "REFILL_NEEDED",
        "totalAlertsLast24h": 10,
        "unacknowledgedAlerts": 6,
        "lastAcknowledgedMinsAgo": 360,
        "adherenceRate7Day": 92.0,
        "adherenceRate30Day": 90.0,
        "missedDosesToday": 0,
        "hourOfDay": 23,
        "isQuietHours": True,
        "isWeekend": True,
        "caregiverActedRate30d": 0.20,
    })
    assert res.status_code == 200
    assert res.json()["recommendation"] == "DEFER"


def test_prioritize_group_medium_on_alert_fatigue():
    res = client.post("/v1/prioritize", json={
        "patientUsername": "john",
        "alertSeverity": "MEDIUM",
        "triggerType": "MISSED_MEDICATION",
        "totalAlertsLast24h": 8,
        "unacknowledgedAlerts": 5,
        "adherenceRate7Day": 85.0,
        "missedDosesToday": 1,
        "hourOfDay": 14,
        "caregiverActedRate30d": 0.35,
    })
    assert res.status_code == 200
    assert res.json()["recommendation"] in ("GROUP", "SEND")  # MEDIUM fatigue is batched, never dropped to DEFER


def test_prioritize_send_on_poor_adherence():
    res = client.post("/v1/prioritize", json={
        "patientUsername": "john",
        "alertSeverity": "MEDIUM",
        "triggerType": "MISSED_MEDICATION",
        "totalAlertsLast24h": 10,
        "unacknowledgedAlerts": 5,
        "adherenceRate7Day": 40.0,
        "missedDosesToday": 3,
    })
    assert res.status_code == 200
    body = res.json()
    assert body["recommendation"] == "SEND"
    assert body["confidence"] >= 0.90
    assert len(body["top_factors"]) == 3


def test_prioritize_rejects_high_severity():
    """Safety invariant: HIGH alerts must never be processed by ML service."""
    res = client.post("/v1/prioritize", json={
        "patientUsername": "john",
        "alertSeverity": "HIGH",
        "triggerType": "MISSED_MEDICATION",
    })
    assert res.status_code == 400
    assert "HIGH" in res.json()["detail"]


def test_prioritize_rejects_critical_severity():
    """Safety invariant: CRITICAL alerts must never be processed by ML service."""
    res = client.post("/v1/prioritize", json={
        "patientUsername": "john",
        "alertSeverity": "CRITICAL",
        "triggerType": "SOS",
    })
    assert res.status_code == 400


def test_retrain_blends_recency_weighted_feedback_and_dual_validation():
    """Adaptive retraining ingests LOW/MEDIUM v3 feedback, skips HIGH, runs chronological holdout when >=30, and passes all 4 gates."""
    import app.main as ml_main

    original_artifact = ml_main._MODEL_ARTIFACT
    try:
        samples = [
            {
                "alertSeverity": "LOW" if i % 2 == 0 else "MEDIUM",
                "triggerType": "REFILL_NEEDED" if i % 3 == 0 else "MISSED_MEDICATION",
                "label": "not_relevant" if i % 3 == 0 else ("acted" if i % 2 == 1 else "not_acted"),
                "totalAlertsLast24h": 8 if i % 3 == 0 else 2,
                "unacknowledgedAlerts": 4 if i % 3 == 0 else 0,
                "lastAcknowledgedMinsAgo": 240 if i % 3 == 0 else 10,
                "adherenceRate7Day": 90.0 if i % 3 == 0 else 72.0,
                "adherenceRate30Day": 88.0,
                "missedDosesToday": 0 if i % 3 == 0 else 1,
                "hourOfDay": 23 if i % 3 == 0 else 10,
                "isQuietHours": i % 3 == 0,
                "isWeekend": i % 4 == 0,
                "caregiverActedRate30d": 0.25 if i % 3 == 0 else 0.78,
                "ageDays": float(35 - i),
            }
            for i in range(32)
        ]
        # Include HIGH sample to prove it is strictly excluded
        samples.append({"alertSeverity": "HIGH", "triggerType": "SOS", "label": "acted"})

        res = client.post("/v1/retrain", json={
            "persist": False,
            "feedback_samples": samples,
        })
        assert res.status_code == 200
        body = res.json()
        assert body["promoted"] is True
        assert body["model_version"] == "v3-adaptive-hgb"
        assert body["feedback_samples_used"] == 32
        assert body["holdout_metrics"]["macro_f1"] >= 0.75
        assert body["holdout_metrics"]["send_recall"] >= 0.90
        assert body["holdout_metrics"]["send_to_defer_rate"] <= 0.02
        assert body["real_feedback_holdout"] is not None
        assert body["real_feedback_holdout"]["samples"] == 7

        # Live /v1/metrics reflects hot-reloaded artifact + telemetry
        metrics_res = client.get("/v1/metrics")
        assert metrics_res.status_code == 200
        mjson = metrics_res.json()
        assert mjson["model_version"] == "v3-adaptive-hgb"
        assert mjson["live_telemetry"]["requests_total"] >= 1

        # Safety invariant remains intact after hot-reload
        high_res = client.post("/v1/prioritize", json={
            "patientUsername": "john",
            "alertSeverity": "HIGH",
            "triggerType": "MISSED_MEDICATION",
        })
        assert high_res.status_code == 400
    finally:
        ml_main._MODEL_ARTIFACT = original_artifact


def test_retrain_rejects_when_clinical_gate_fails_and_preserves_active_model():
    """If any of the 4 clinical promotion gates fail, /v1/retrain returns 422 and leaves active artifact untouched."""
    import app.main as ml_main

    original_artifact = ml_main._MODEL_ARTIFACT
    try:
        res = client.post("/v1/retrain", json={
            "persist": False,
            "min_macro_f1": 0.99,  # impossible threshold forces rejection
            "feedback_samples": [],
        })
        assert res.status_code == 422
        assert "quality gates" in res.json()["detail"].lower()
        assert ml_main._MODEL_ARTIFACT is original_artifact
    finally:
        ml_main._MODEL_ARTIFACT = original_artifact


def test_ml_api_key_enforced_when_configured(monkeypatch):
    """When ML_API_KEY is set (e.g. Render Free public web service), /v1/* requires X-ML-Api-Key while /health stays open."""
    monkeypatch.setenv("ML_API_KEY", "test-secret-key-123")

    assert client.get("/health").status_code == 200

    payload = {
        "patientUsername": "john",
        "alertSeverity": "LOW",
        "triggerType": "MISSED_MEDICATION",
    }
    assert client.post("/v1/prioritize", json=payload).status_code == 401
    assert client.post("/v1/prioritize", json=payload, headers={"X-ML-Api-Key": "wrong"}).status_code == 401
    assert client.post("/v1/prioritize", json=payload, headers={"X-ML-Api-Key": "test-secret-key-123"}).status_code == 200
    assert client.get("/v1/metrics").status_code == 401
    assert client.get("/v1/metrics", headers={"X-ML-Api-Key": "test-secret-key-123"}).status_code == 200
    assert client.post("/v1/retrain", json={"persist": False, "feedback_samples": []}).status_code == 401


def test_retrain_atomic_persist_and_true_context_features(tmp_path, monkeypatch):
    """Atomic persistence writes via temp swap and ingests full v3 context features."""
    import app.main as ml_main

    original_artifact = ml_main._MODEL_ARTIFACT
    target_model = tmp_path / "model.joblib"
    monkeypatch.setattr(ml_main, "MODEL_PATH", target_model)
    try:
        res = client.post("/v1/retrain", json={
            "persist": True,
            "feedback_samples": [
                {
                    "alertSeverity": "MEDIUM",
                    "triggerType": "HIGH_RISK_COMBINATION",
                    "label": "acted",
                    "totalAlertsLast24h": 2,
                    "unacknowledgedAlerts": 0,
                    "lastAcknowledgedMinsAgo": 12,
                    "adherenceRate7Day": 78.0,
                    "adherenceRate30Day": 88.0,
                    "adherenceDelta": -10.0,
                    "missedDosesToday": 1,
                    "hourOfDay": 9,
                    "isQuietHours": False,
                    "isWeekend": False,
                    "caregiverActedRate30d": 0.72,
                    "ageDays": 3.5,
                }
            ],
        })
        assert res.status_code == 200
        assert target_model.exists()
        assert target_model.stat().st_size > 0
        assert list(tmp_path.glob("*.tmp")) == []
    finally:
        ml_main._MODEL_ARTIFACT = original_artifact


def test_forecast_adherence_distinguishes_stable_vs_high_risk():
    stable = client.post("/v1/forecast-adherence", json={
        "patientUsername": "john",
        "adherenceRate7Day": 95.0,
        "adherenceDelta": 2.0,
        "missedDosesLast72h": 0,
        "recentPainLevel": 1.0,
        "poorSleepDays7d": 0,
        "poorMoodDays7d": 0,
        "isWeekend": False,
        "activeMedicationCount": 2,
        "minDaysUntilRefill": 18,
    })
    assert stable.status_code == 200
    sdata = stable.json()
    assert sdata["risk_level"] == "LOW"
    assert sdata["risk_probability"] < 0.35

    high = client.post("/v1/forecast-adherence", json={
        "patientUsername": "john",
        "adherenceRate7Day": 52.0,
        "adherenceDelta": -24.0,
        "missedDosesLast72h": 4,
        "recentPainLevel": 8.0,
        "poorSleepDays7d": 3,
        "poorMoodDays7d": 2,
        "isWeekend": True,
        "activeMedicationCount": 6,
        "minDaysUntilRefill": 1,
    })
    assert high.status_code == 200
    hdata = high.json()
    assert hdata["risk_level"] == "HIGH"
    assert hdata["risk_probability"] >= 0.65
    assert len(hdata["top_drivers"]) == 3

