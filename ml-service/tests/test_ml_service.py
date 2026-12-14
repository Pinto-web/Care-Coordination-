import pytest
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)


def test_health_check():
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "healthy"
    assert body["model_loaded"] is True
    assert body["model_version"] == "v2-rf-sklearn"


def test_metrics_endpoint_exposes_rf_and_benchmark():
    res = client.get("/v1/metrics")
    assert res.status_code == 200
    body = res.json()
    assert body["model_loaded"] is True
    assert body["training_evaluation"]["test_metrics"]["accuracy"] >= 0.90
    assert body["training_evaluation"]["test_metrics"]["macro_pr_auc"] >= 0.90
    assert body["alert_fatigue_benchmark"]["safety_invariants"]["safety_immediate_delivery_pct"] == 100.0
    assert body["alert_fatigue_benchmark"]["notification_volume"]["reduction_vs_naive_pct"] > 30.0


def test_prioritize_low_alert_normal_conditions():
    res = client.post("/v1/prioritize", json={
        "patientUsername": "john",
        "alertSeverity": "LOW",
        "triggerType": "MISSED_MEDICATION",
        "totalAlertsLast24h": 1,
        "unacknowledgedAlerts": 0,
        "adherenceRate7Day": 90.0,
        "missedDosesToday": 0,
        "hourOfDay": 10,
    })
    assert res.status_code == 200
    data = res.json()
    assert data["recommendation"] in ("SEND", "GROUP", "DEFER")
    assert 0.0 <= data["confidence"] <= 1.0
    assert data["model_version"] == "v2-rf-sklearn"
    assert abs(sum(data["probabilities"].values()) - 1.0) < 0.02


def test_prioritize_defer_low_on_alert_fatigue():
    res = client.post("/v1/prioritize", json={
        "patientUsername": "john",
        "alertSeverity": "LOW",
        "triggerType": "MISSED_MEDICATION",
        "totalAlertsLast24h": 7,
        "unacknowledgedAlerts": 4,
        "adherenceRate7Day": 85.0,
        "missedDosesToday": 0,
        "hourOfDay": 15,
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
    })
    assert res.status_code == 200
    assert res.json()["recommendation"] == "GROUP"


def test_prioritize_send_on_poor_adherence():
    res = client.post("/v1/prioritize", json={
        "patientUsername": "john",
        "alertSeverity": "MEDIUM",
        "triggerType": "MISSED_MEDICATION",
        "totalAlertsLast24h": 10,
        "unacknowledgedAlerts": 5,
        "adherenceRate7Day": 40.0,  # very poor
        "missedDosesToday": 3,
    })
    assert res.status_code == 200
    # Safety: even with alert fatigue, poor adherence patient must get SEND
    assert res.json()["recommendation"] == "SEND"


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


def test_retrain_blends_feedback_and_preserves_guardrails():
    """Adaptive retraining ingests LOW/MEDIUM feedback, skips HIGH, and passes holdout gate."""
    import app.main as ml_main

    original_artifact = ml_main._MODEL_ARTIFACT
    try:
        res = client.post("/v1/retrain", json={
            "persist": False,
            "feedback_samples": [
                {"alertSeverity": "LOW", "triggerType": "REFILL_NEEDED", "label": "not_relevant"},
                {"alertSeverity": "MEDIUM", "triggerType": "MISSED_MEDICATION", "label": "acted", "lastAcknowledgedMinsAgo": 8},
                {"alertSeverity": "HIGH", "triggerType": "SOS", "label": "acted"},  # must be skipped
            ],
        })
        assert res.status_code == 200
        body = res.json()
        assert body["promoted"] is True
        assert body["model_version"] == "v2-rf-adaptive"
        assert body["feedback_samples_used"] == 2
        assert body["holdout_metrics"]["macro_f1"] >= 0.85

        # Live /v1/metrics reflects hot-reloaded artifact
        metrics_res = client.get("/v1/metrics")
        assert metrics_res.status_code == 200
        assert metrics_res.json()["model_version"] == "v2-rf-adaptive"

        # Safety invariant remains intact after hot-reload
        high_res = client.post("/v1/prioritize", json={
            "patientUsername": "john",
            "alertSeverity": "HIGH",
            "triggerType": "MISSED_MEDICATION",
        })
        assert high_res.status_code == 400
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
    """Phase 17 (C2/H12/H13): Atomic persistence writes via temp swap and ingests true lastAcknowledgedMinsAgo."""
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
                    "missedDosesToday": 1,
                    "hourOfDay": 9,
                }
            ],
        })
        assert res.status_code == 200
        assert target_model.exists()
        assert target_model.stat().st_size > 0
        # Ensure no leftover temp files remain in tmp_path
        assert list(tmp_path.glob("*.tmp")) == []
    finally:
        ml_main._MODEL_ARTIFACT = original_artifact
