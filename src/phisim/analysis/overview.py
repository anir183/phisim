from __future__ import annotations

from collections import defaultdict
from datetime import UTC, datetime, timedelta
from math import ceil

from sqlalchemy.orm import Session as OrmSession

from phisim.analysis.engine import analyze_event
from phisim.analysis.schemas import (
    ActivityBucket,
    CaptureFieldCount,
    CaptureSummary,
    CountItem,
    FunnelStage,
    Indicator,
    IndicatorCount,
    OverviewResponse,
    OverviewTotals,
    SessionSummary,
)
from phisim.infra.sqlite.models.event import Event
from phisim.infra.sqlite.models.session import Session as SessionModel
from phisim.infra.sqlite.models.simulation_attack import SimulationAttack
from phisim.infra.sqlite.repos.event import EventRepository
from phisim.infra.sqlite.repos.sandbox_capture import (
    SandboxCaptureRepository,
)
from phisim.infra.sqlite.repos.session import SessionRepository
from phisim.infra.sqlite.repos.simulation_attack import (
    SimulationAttackRepository,
)
from phisim.simulation.capture import sandbox_capture_enabled
from phisim.simulation.catalog import CatalogSummary, catalog_summaries
from phisim.telemetry.schemas import EventResponse

MAX_SESSIONS = 200
MAX_EVENTS = 5000
SPARKLINE_BUCKETS = 12

_WINDOW_SECONDS = {"1h": 3600, "24h": 86400, "7d": 604800}
_WINDOW_BUCKET_SECONDS = {"1h": 300, "24h": 3600, "7d": 21600}

_TERMINAL_ATTACK_STATUSES = frozenset(
    {"COMPLETED", "ABANDONED", "EXPIRED", "BLOCKED"}
)
_DELIVERED_ATTACK_STATUSES = frozenset({"DELIVERED", "ENGAGED", "COMPLETED"})
_ENGAGED_ATTACK_STATUSES = frozenset({"ENGAGED", "COMPLETED"})

_STAGE_BY_EVENT_TYPE = {
    "message_delivered": "delivered",
    "website_viewed": "delivered",
    "qr_viewed": "delivered",
    "scenario_opened": "delivered",
    "mfa_prompt_displayed": "delivered",
    "message_opened": "engaged",
    "link_clicked": "engaged",
    "attachment_opened": "engaged",
    "qr_scan_simulated": "destination",
    "mfa_prompt_responded": "destination",
    "credential_submission_attempted": "destination",
    "victim_action_completed": "destination",
    "destination_reached": "destination",
    "scenario_completed": "ended",
    "attack_completed": "ended",
    "attack_abandoned": "ended",
}
_LIFECYCLE_STAGES = ("launched", "delivered", "engaged", "destination", "ended")
_FUNNEL_STAGES = (
    ("launched", "Launched"),
    ("delivered", "Delivered"),
    ("engaged", "Engaged"),
    ("destination", "Reached destination"),
    ("ended", "Ended"),
)

_CHANNEL_LABELS = {
    "website": "Website",
    "email": "Email",
    "sms": "SMS",
    "qr": "QR",
    "mfa": "MFA",
    "other": "Other",
}


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _event_response(event: Event) -> EventResponse:
    return EventResponse(
        id=event.id,
        event_id=event.event_id,
        timestamp=event.timestamp,
        session_id=event.session_id,
        scenario_id=event.scenario_id,
        event_type=event.event_type,
        source=event.source,
        metadata=event.metadata_,
    )


def _label(key: str) -> str:
    return key.replace("_", " ").replace("-", " ").title()


def _channel_label(key: str) -> str:
    return _CHANNEL_LABELS.get(key, _label(key))


def _event_metadata_value(events: list[Event], key: str) -> str | None:
    for event in events:
        metadata = event.metadata_ or {}
        value = metadata.get(key)
        if isinstance(value, str) and value:
            return value
    return None


def _stage_timestamp(event: Event) -> str | None:
    return _STAGE_BY_EVENT_TYPE.get(event.event_type)


def _lifecycle(
    session: SessionModel,
    events: list[Event],
    attacks: list[SimulationAttack],
) -> dict[str, datetime | None]:
    ordered = sorted(
        events,
        key=lambda event: (_as_utc(event.timestamp), event.id),
    )
    stage_times: dict[str, datetime | None] = {
        stage: None for stage in _LIFECYCLE_STAGES
    }
    stage_times["launched"] = _as_utc(session.started_at)

    for event in ordered:
        stage = _stage_timestamp(event)
        if stage is None:
            continue
        timestamp = _as_utc(event.timestamp)
        if stage_times[stage] is None and timestamp is not None:
            stage_times[stage] = timestamp

    for attack in attacks:
        if stage_times["delivered"] is None:
            stage_times["delivered"] = _as_utc(attack.delivered_at)
        if stage_times["engaged"] is None:
            stage_times["engaged"] = _as_utc(attack.engaged_at)
        if stage_times["ended"] is None:
            stage_times["ended"] = _as_utc(attack.completed_at)

    if stage_times["ended"] is None:
        stage_times["ended"] = _as_utc(session.completed_at)
    return stage_times


def _sparkline(
    events: list[Event],
    started_at: datetime,
    ended_at: datetime,
) -> list[int]:
    buckets = [0] * SPARKLINE_BUCKETS
    duration = max((ended_at - started_at).total_seconds(), 1.0)
    for event in events:
        timestamp = _as_utc(event.timestamp)
        if timestamp is None:
            continue
        ratio = (timestamp - started_at).total_seconds() / duration
        index = min(
            SPARKLINE_BUCKETS - 1,
            max(0, int(ratio * SPARKLINE_BUCKETS)),
        )
        buckets[index] += 1
    return buckets


def _session_summary(
    session: SessionModel,
    events: list[Event],
    attacks: list[SimulationAttack],
    *,
    indicators_by_event: dict[str, list[Indicator]],
    capture_count: int,
    now: datetime,
    catalog: dict[str, CatalogSummary],
) -> SessionSummary:
    scenario = catalog.get(session.scenario_id)
    channel = (
        scenario.channel
        if scenario is not None
        else _event_metadata_value(events, "channel") or "other"
    )
    attack_type = (
        scenario.attack_type
        if scenario is not None
        else _event_metadata_value(events, "attack_type") or "unknown"
    )
    codes: set[str] = set()
    for event in events:
        for indicator in indicators_by_event.get(event.event_id, []):
            codes.add(indicator.code)

    started_at = _as_utc(session.started_at) or now
    completed_at = _as_utc(session.completed_at)
    ended_at = completed_at or now
    duration_ms = max(
        0,
        int((ended_at - started_at).total_seconds() * 1000),
    )
    lifecycle = _lifecycle(session, events, attacks)

    return SessionSummary(
        session_id=session.session_id,
        scenario_id=session.scenario_id,
        scenario_title=(
            scenario.title if scenario is not None else session.scenario_id
        ),
        status=session.status,
        channel=channel,
        attack_type=attack_type,
        started_at=started_at,
        completed_at=completed_at,
        duration_ms=duration_ms,
        event_count=len(events),
        indicator_count=len(codes),
        capture_count=capture_count,
        sparkline=_sparkline(events, started_at, ended_at),
        lifecycle=lifecycle,
    )


def _indicator_counts(
    events: list[Event],
    indicators_by_event: dict[str, list[Indicator]],
) -> dict[str, IndicatorCount]:
    counts: dict[str, IndicatorCount] = {}
    for event in events:
        seen: set[str] = set()
        for indicator in indicators_by_event.get(event.event_id, []):
            if indicator.code in seen:
                continue
            seen.add(indicator.code)
            existing = counts.get(indicator.code)
            if existing is None:
                counts[indicator.code] = IndicatorCount(
                    key=indicator.code,
                    category=indicator.category,
                    severity=indicator.context,
                    count=1,
                )
            else:
                existing.count += 1
    return counts


def _attack_funnel(attacks: list[SimulationAttack]) -> list[FunnelStage]:
    reached = {stage: 0 for stage, _ in _FUNNEL_STAGES}
    for attack in attacks:
        state = attack.state or {}
        destination = bool(state.get("destination_reached")) or (
            attack.status == "COMPLETED"
        )
        flags = {
            "launched": True,
            "delivered": bool(attack.delivered_at)
            or attack.status in _DELIVERED_ATTACK_STATUSES
            or destination,
            "engaged": bool(attack.engaged_at)
            or attack.status in _ENGAGED_ATTACK_STATUSES
            or destination,
            "destination": destination,
            "ended": bool(attack.completed_at)
            or attack.status in _TERMINAL_ATTACK_STATUSES,
        }
        for stage, value in flags.items():
            if value:
                reached[stage] += 1
    return [
        FunnelStage(key=stage, label=label, count=reached[stage])
        for stage, label in _FUNNEL_STAGES
    ]


def _activity(
    events: list[Event],
    *,
    window: str,
    now: datetime,
    cutoff: datetime | None,
) -> list[ActivityBucket]:
    timestamps = [
        timestamp
        for timestamp in (_as_utc(event.timestamp) for event in events)
        if timestamp is not None
    ]
    if cutoff is not None:
        start = cutoff
    elif timestamps:
        start = min(timestamps)
    else:
        start = now - timedelta(hours=24)

    span = max((now - start).total_seconds(), 1.0)
    bucket_seconds = _WINDOW_BUCKET_SECONDS.get(window)
    if bucket_seconds is None:
        bucket_seconds = max(3600.0, span / 60)
    bucket_seconds = max(bucket_seconds, 60.0)
    bucket_count = min(60, max(1, ceil(span / bucket_seconds)))
    bucket_seconds = span / bucket_count

    buckets: list[ActivityBucket] = []
    events_per_bucket = [0] * bucket_count
    sessions_per_bucket: list[set[str]] = [set() for _ in range(bucket_count)]
    for event in events:
        timestamp = _as_utc(event.timestamp)
        if timestamp is None:
            continue
        offset = (timestamp - start).total_seconds()
        index = min(
            bucket_count - 1,
            max(0, int(offset / bucket_seconds)),
        )
        events_per_bucket[index] += 1
        sessions_per_bucket[index].add(event.session_id)

    for index in range(bucket_count):
        buckets.append(
            ActivityBucket(
                bucket=start + timedelta(seconds=index * bucket_seconds),
                events=events_per_bucket[index],
                sessions=len(sessions_per_bucket[index]),
            )
        )
    return buckets


def build_overview(
    database_session: OrmSession,
    *,
    window: str = "24h",
    session_id: str | None = None,
    now: datetime | None = None,
) -> OverviewResponse:
    """Aggregate read-only analytics without exposing captured values."""
    generated_at = _as_utc(now) or datetime.now(UTC)
    cutoff = (
        None
        if window == "all"
        else generated_at
        - timedelta(seconds=_WINDOW_SECONDS.get(window, 86400))
    )

    all_sessions = SessionRepository(database_session).list_recent(MAX_SESSIONS)
    truncated = len(all_sessions) == MAX_SESSIONS
    catalog = {summary.scenario_id: summary for summary in catalog_summaries()}

    all_events = EventRepository(database_session).list_recent(MAX_EVENTS)
    truncated = truncated or len(all_events) == MAX_EVENTS
    if cutoff is not None:
        events = [
            event
            for event in all_events
            if (_as_utc(event.timestamp) or generated_at) >= cutoff
        ]
    else:
        events = all_events

    if session_id is not None:
        sessions = [
            session
            for session in all_sessions
            if session.session_id == session_id
        ]
        events = [event for event in events if event.session_id == session_id]
    else:
        event_session_ids = {event.session_id for event in events}
        sessions = [
            session
            for session in all_sessions
            if session.session_id in event_session_ids
            or session.status == "active"
            or cutoff is None
            or (_as_utc(session.started_at) or generated_at) >= cutoff
        ]

    session_ids = {session.session_id for session in sessions}
    events = [event for event in events if event.session_id in session_ids]
    indicators_by_event = {
        event.event_id: analyze_event(_event_response(event))
        for event in events
    }

    all_attacks = SimulationAttackRepository(database_session).list_recent(
        MAX_SESSIONS
    )
    truncated = truncated or len(all_attacks) == MAX_SESSIONS
    if session_id is not None:
        attacks = [
            attack
            for attack in all_attacks
            if attack.operator_session_id == session_id
        ]
    else:
        attacks = [
            attack
            for attack in all_attacks
            if attack.operator_session_id in session_ids
            or attack.victim_session_id in session_ids
        ]

    all_captures = SandboxCaptureRepository(database_session).list_recent(
        MAX_EVENTS
    )
    truncated = truncated or len(all_captures) == MAX_EVENTS
    captures = [
        capture for capture in all_captures if capture.session_id in session_ids
    ]
    if cutoff is not None:
        captures = [
            capture
            for capture in captures
            if (_as_utc(capture.created_at) or generated_at) >= cutoff
        ]

    events_by_session: dict[str, list[Event]] = defaultdict(list)
    for event in events:
        events_by_session[event.session_id].append(event)
    attacks_by_session: dict[str, list[SimulationAttack]] = defaultdict(list)
    for attack in attacks:
        attacks_by_session[attack.operator_session_id].append(attack)
    captures_by_session: dict[str, int] = defaultdict(int)
    for capture in captures:
        captures_by_session[capture.session_id] += 1

    summaries = [
        _session_summary(
            session,
            events_by_session.get(session.session_id, []),
            attacks_by_session.get(session.session_id, []),
            indicators_by_event=indicators_by_event,
            capture_count=captures_by_session.get(session.session_id, 0),
            now=generated_at,
            catalog=catalog,
        )
        for session in sessions
    ]
    summaries.sort(key=lambda summary: summary.started_at, reverse=True)

    by_channel: dict[str, int] = defaultdict(int)
    by_attack_type: dict[str, int] = defaultdict(int)
    by_event_type: dict[str, int] = defaultdict(int)
    for summary in summaries:
        by_channel[summary.channel] += 1
        by_attack_type[summary.attack_type] += 1
    for event in events:
        by_event_type[event.event_type] += 1

    indicator_counts = _indicator_counts(events, indicators_by_event)
    indicator_total = len(indicator_counts)

    capture_fields: dict[str, int] = defaultdict(int)
    secret_count = 0
    for capture in captures:
        for name in capture.values:
            capture_fields[str(name)] += 1
        for name in capture.secret_digests:
            capture_fields[str(name)] += 1
            secret_count += 1

    capture_summary = CaptureSummary(
        enabled=sandbox_capture_enabled(),
        captures=len(captures),
        secrets=secret_count,
        fields=[
            CaptureFieldCount(name=name, count=count)
            for name, count in sorted(
                capture_fields.items(),
                key=lambda item: (-item[1], item[0]),
            )
        ],
    )

    totals = OverviewTotals(
        sessions=len(sessions),
        active=sum(1 for session in sessions if session.status == "active"),
        completed=sum(
            1 for session in sessions if session.status == "completed"
        ),
        attacks=len(attacks),
        events=len(events),
        indicators=indicator_total,
        captures=len(captures),
    )

    selected_summary = (
        summaries[0] if session_id is not None and summaries else None
    )

    return OverviewResponse(
        generated_at=generated_at,
        window=window,
        scope="session" if session_id is not None else "portfolio",
        truncated=truncated,
        totals=totals,
        by_channel=[
            CountItem(key=key, label=_channel_label(key), count=count)
            for key, count in sorted(
                by_channel.items(), key=lambda item: (-item[1], item[0])
            )
        ],
        by_attack_type=[
            CountItem(key=key, label=_label(key), count=count)
            for key, count in sorted(
                by_attack_type.items(), key=lambda item: (-item[1], item[0])
            )
        ],
        by_indicator=[
            count
            for count in sorted(
                indicator_counts.values(),
                key=lambda item: (-item.count, item.key),
            )
        ],
        by_event_type=[
            CountItem(key=key, label=_label(key), count=count)
            for key, count in sorted(
                by_event_type.items(), key=lambda item: (-item[1], item[0])
            )
        ],
        funnel=_attack_funnel(attacks),
        activity=_activity(
            events,
            window=window,
            now=generated_at,
            cutoff=cutoff,
        ),
        sessions=summaries,
        capture_summary=capture_summary,
        session=selected_summary,
    )


def overview_has_unknown_session(
    database_session: OrmSession,
    session_id: str,
) -> bool:
    return (
        SessionRepository(database_session).get_by_session_id(session_id)
        is None
    )
