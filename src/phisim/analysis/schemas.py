from pydantic import BaseModel, Field

from phisim.utils.datetime import UtcDateTime


class Indicator(BaseModel):
    code: str = Field(description="Stable identifier for the indicator type")
    category: str = Field(description="General category of the indicator")
    context: str = Field(description="Severity or contextual weight")
    evidence: str = Field(
        description="The specific string or value that triggered the rule"
    )
    explanation: str = Field(
        description="Why this is considered an indicator of phishing"
    )


class CountItem(BaseModel):
    key: str
    label: str
    count: int


class IndicatorCount(BaseModel):
    key: str
    category: str
    severity: str
    count: int


class FunnelStage(BaseModel):
    key: str
    label: str
    count: int


class ActivityBucket(BaseModel):
    bucket: UtcDateTime
    events: int
    sessions: int


class LifecycleStage(BaseModel):
    stage: str
    timestamp: UtcDateTime | None = None


class SessionSummary(BaseModel):
    session_id: str
    scenario_id: str
    scenario_title: str
    status: str
    channel: str
    attack_type: str
    started_at: UtcDateTime
    completed_at: UtcDateTime | None = None
    duration_ms: int
    event_count: int
    indicator_count: int
    capture_count: int
    sparkline: list[int] = Field(default_factory=list)
    lifecycle: dict[str, UtcDateTime | None] = Field(default_factory=dict)


class CaptureFieldCount(BaseModel):
    name: str
    count: int


class CaptureSummary(BaseModel):
    enabled: bool
    captures: int
    secrets: int
    fields: list[CaptureFieldCount] = Field(default_factory=list)


class OverviewTotals(BaseModel):
    sessions: int
    active: int
    completed: int
    attacks: int
    events: int
    indicators: int
    captures: int


class OverviewResponse(BaseModel):
    generated_at: UtcDateTime
    window: str
    scope: str
    truncated: bool
    totals: OverviewTotals
    by_channel: list[CountItem] = Field(default_factory=list)
    by_attack_type: list[CountItem] = Field(default_factory=list)
    by_indicator: list[IndicatorCount] = Field(default_factory=list)
    by_event_type: list[CountItem] = Field(default_factory=list)
    funnel: list[FunnelStage] = Field(default_factory=list)
    activity: list[ActivityBucket] = Field(default_factory=list)
    sessions: list[SessionSummary] = Field(default_factory=list)
    capture_summary: CaptureSummary
    session: SessionSummary | None = None
