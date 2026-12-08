from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from phisim.analysis.overview import build_overview
from phisim.infra.sqlite.models.event import Event
from phisim.infra.sqlite.models.sandbox_capture import SandboxCapture


def _create_session(
    client: TestClient,
    *,
    scenario_id: str = "overview-scenario-001",
    session_id: str = "overview-session-001",
) -> str:
    scenario = client.post(
        "/api/scenarios",
        json={
            "scenario_id": scenario_id,
            "name": "Overview scenario",
            "scenario_type": "website",
            "description": "Local overview test.",
        },
    )
    assert scenario.status_code == 201
    session = client.post(
        "/api/sessions",
        json={"scenario_id": scenario_id, "session_id": session_id},
    )
    assert session.status_code == 201
    return session_id


def _create_event(
    client: TestClient,
    *,
    session_id: str,
    event_id: str,
    event_type: str,
    metadata: dict[str, object] | None = None,
) -> None:
    response = client.post(
        "/api/events",
        json={
            "event_id": event_id,
            "session_id": session_id,
            "scenario_id": "overview-scenario-001",
            "event_type": event_type,
            "source": "test",
            "metadata": metadata or {"channel": "website"},
        },
    )
    assert response.status_code == 201


def test_overview_is_empty_and_safe_on_an_empty_database(
    client: TestClient,
) -> None:
    response = client.get("/api/analysis/overview")

    assert response.status_code == 200
    body = response.json()
    assert body["window"] == "24h"
    assert body["scope"] == "portfolio"
    assert body["truncated"] is False
    assert body["totals"] == {
        "sessions": 0,
        "active": 0,
        "completed": 0,
        "attacks": 0,
        "events": 0,
        "indicators": 0,
        "captures": 0,
    }
    assert body["session"] is None
    assert body["sessions"] == []
    assert all(stage["count"] == 0 for stage in body["funnel"])


def test_overview_aggregates_sessions_events_and_indicators(
    client: TestClient,
) -> None:
    session_id = _create_session(client)
    _create_event(
        client,
        session_id=session_id,
        event_id="overview-event-001",
        event_type="scenario_opened",
        metadata={
            "channel": "website",
            "content": "Your account will be disabled today.",
            "requests_credentials": True,
        },
    )
    _create_event(
        client,
        session_id=session_id,
        event_id="overview-event-002",
        event_type="credential_submission_attempted",
        metadata={
            "channel": "website",
            "interaction_result": "submitted",
            "field_presence": {"username": True, "password": True},
        },
    )

    response = client.get("/api/analysis/overview?window=24h")

    assert response.status_code == 200
    body = response.json()
    assert body["totals"]["sessions"] == 1
    assert body["totals"]["active"] == 1
    assert body["totals"]["events"] == 2
    assert body["totals"]["indicators"] >= 2
    assert body["by_event_type"][0]["key"] in {
        "scenario_opened",
        "credential_submission_attempted",
    }
    indicator_keys = {item["key"] for item in body["by_indicator"]}
    assert {"credential_request", "urgent_language"} <= indicator_keys
    assert body["by_channel"] == [
        {"key": "website", "label": "Website", "count": 1}
    ]
    summary = body["sessions"][0]
    assert summary["session_id"] == session_id
    assert summary["event_count"] == 2
    assert summary["indicator_count"] >= 2
    assert len(summary["sparkline"]) == 12
    assert summary["lifecycle"]["launched"] is not None
    assert summary["lifecycle"]["destination"] is not None
    assert all(bucket["bucket"].endswith("Z") for bucket in body["activity"])


def test_overview_scopes_to_one_session_and_rejects_unknown(
    client: TestClient,
) -> None:
    session_id = _create_session(client)
    _create_event(
        client,
        session_id=session_id,
        event_id="overview-event-003",
        event_type="scenario_opened",
    )

    response = client.get(f"/api/analysis/overview?session_id={session_id}")

    assert response.status_code == 200
    body = response.json()
    assert body["scope"] == "session"
    assert body["totals"]["sessions"] == 1
    assert body["session"]["session_id"] == session_id

    missing = client.get("/api/analysis/overview?session_id=does-not-exist")
    assert missing.status_code == 404
    assert missing.json() == {"detail": "Session not found."}

    alias = client.get("/api/console/overview")
    assert alias.status_code == 200
    assert alias.json()["scope"] == "portfolio"


def test_overview_capture_summary_never_returns_values(
    client: TestClient,
    test_engine,
    monkeypatch,
) -> None:
    monkeypatch.setattr(
        "phisim.analysis.overview.sandbox_capture_enabled",
        lambda: True,
    )
    session_id = _create_session(client)
    with Session(test_engine) as database_session:
        database_session.add(
            SandboxCapture(
                capture_id="capture-001",
                session_id=session_id,
                scenario_id="overview-scenario-001",
                channel="website",
                step="1",
                values={"username": "student@example.com"},
                secret_digests={"password": "pbkdf2_sha256$180000$salt$digest"},
                created_at=datetime.now(UTC),
            )
        )
        database_session.commit()

    response = client.get("/api/analysis/overview")

    assert response.status_code == 200
    body = response.json()
    assert body["capture_summary"]["enabled"] is True
    assert body["capture_summary"]["captures"] == 1
    assert body["capture_summary"]["secrets"] == 1
    assert {field["name"] for field in body["capture_summary"]["fields"]} == {
        "username",
        "password",
    }
    assert "student@example.com" not in response.text
    assert "pbkdf2" not in response.text


def test_overview_window_excludes_old_events(
    client: TestClient,
    test_engine,
) -> None:
    session_id = _create_session(client)
    now = datetime.now(UTC)
    with Session(test_engine) as database_session:
        database_session.add(
            Event(
                event_id="old-event-001",
                timestamp=now - timedelta(hours=3),
                session_id=session_id,
                scenario_id="overview-scenario-001",
                event_type="scenario_opened",
                source="test",
                metadata_={"channel": "website"},
            )
        )
        database_session.commit()

        overview = build_overview(
            database_session,
            window="1h",
            now=now,
        )

    assert overview.totals.events == 0
    assert overview.totals.sessions == 1
