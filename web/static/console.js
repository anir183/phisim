"use strict";

const charts = window.PhiSimCharts;

const state = {
  sessions: [],
  overview: null,
  sessionOverview: null,
  selectedSession: "",
  events: new Map(),
  indicators: new Map(),
  captures: [],
  captureEnabled: false,
  selectedEvent: "",
  detailTab: "summary",
  tab: "overview",
  window: "24h",
  eventFilter: "",
  query: "",
  indicatorsOnly: false,
  followLive: true,
  newEventIds: new Set(),
  sessionAbort: null,
  socket: null,
  reconnectTimer: null,
  retryAttempt: 0,
  stopped: false,
  sessionsInitialized: false,
  sessionsRefreshInFlight: false,
  overviewRefreshInFlight: false,
  overviewRefreshedAt: 0,
  searchTimer: null,
  liveRefreshTimer: null,
  indicatorFilterKey: "",
  eventFilterKey: "",
};

const sessionFilter = document.getElementById("session-filter");
const channelFilter = document.getElementById("channel-filter");
const indicatorFilter = document.getElementById("indicator-filter");
const eventFilter = document.getElementById("event-filter");
const searchFilter = document.getElementById("search-filter");
const indicatorsOnly = document.getElementById("indicators-only");
const followLive = document.getElementById("follow-live");
const windowFilter = document.getElementById("window-filter");
const sessionList = document.getElementById("session-list");
const sessionCount = document.getElementById("session-count");
const timeline = document.getElementById("timeline");
const eventCount = document.getElementById("event-count");
const detail = document.getElementById("event-detail");
const sandboxCaptures = document.getElementById("sandbox-captures");
const sandboxCaptureState = document.getElementById("sandbox-capture-state");
const connectionState = document.getElementById("connection-state");
const refreshButton = document.getElementById("refresh-console");
const clearButton = document.getElementById("clear-console");
const exportJsonButton = document.getElementById("export-json");
const exportCsvButton = document.getElementById("export-csv");
const kpiGrid = document.getElementById("kpi-grid");
const analyticsSummary = document.getElementById("analytics-summary");
const channelChart = document.getElementById("channel-chart");
const attackTypeChart = document.getElementById("attack-type-chart");
const indicatorChart = document.getElementById("indicator-chart");
const eventTypeChart = document.getElementById("event-type-chart");
const funnelChart = document.getElementById("funnel-chart");
const activityChart = document.getElementById("activity-chart");
const activityWindowLabel = document.getElementById("activity-window-label");
const consoleTabs = [...document.querySelectorAll("[data-console-tab]")];
const consoleTabPanelIds = {
  overview: "console-panel-overview",
  timeline: "console-panel-timeline",
  captures: "console-panel-captures",
};

const captureEventTypes = new Set([
  "credential_submission_attempted",
  "victim_action_completed",
  "mfa_prompt_responded",
  "qr_scan_simulated",
]);

function text(value) {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return JSON.stringify(value);
}

function element(tag, value, className) {
  const node = document.createElement(tag);
  node.textContent = text(value);
  if (className) node.className = className;
  return node;
}

function badge(value, tone) {
  return element(
    "span",
    value,
    `badge${tone ? ` badge-${tone}` : ""}`,
  );
}

function setConnection(label, tone) {
  if (!connectionState) return;
  connectionState.replaceChildren(
    element("span", label, `badge badge-${tone}`),
  );
}

function showEmpty(parent, message) {
  if (!parent) return;
  parent.replaceChildren(element("div", message, "empty-state"));
}

function activateConsoleTab(name, syncUrl = true) {
  if (!Object.hasOwn(consoleTabPanelIds, name)) name = "overview";
  state.tab = name;
  for (const button of consoleTabs) {
    const selected = button.dataset.consoleTab === name;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  for (const [key, panelId] of Object.entries(consoleTabPanelIds)) {
    const panel = document.getElementById(panelId);
    if (panel) panel.hidden = key !== name;
  }
  if (syncUrl) updateUrl();
}

function getJson(url, signal) {
  return fetch(url, {
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal,
  }).then((response) => {
    if (!response.ok) {
      throw new Error(`Request failed (${response.status})`);
    }
    return response.json();
  });
}

function channelFor(event) {
  return event.metadata && typeof event.metadata.channel === "string"
    ? event.metadata.channel
    : "other";
}

function labelFor(value) {
  return text(value).replaceAll("_", " ").replaceAll("-", " ");
}

function titleFor(value) {
  return labelFor(value)
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

function formatWhen(value) {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  return parsed.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function overviewSummaryFor(sessionId) {
  if (!state.overview || !Array.isArray(state.overview.sessions)) {
    return null;
  }
  return (
    state.overview.sessions.find(
      (session) => session.session_id === sessionId,
    ) || null
  );
}

function indicatorListFor(event) {
  return state.indicators.get(event.event_id) || event.indicators || [];
}

function renderAnalytics() {
  if (!kpiGrid || !analyticsSummary) return;
  const overview = state.overview;
  if (!overview) {
    kpiGrid.replaceChildren();
    analyticsSummary.textContent = "Local analytics are unavailable.";
    return;
  }
  const totals = overview.totals || {};
  const completion = totals.sessions
    ? Math.round((totals.completed / totals.sessions) * 100)
    : 0;
  analyticsSummary.textContent = `${totals.sessions || 0} sessions · ${totals.events || 0} events · ${totals.indicators || 0} indicator types · ${totals.captures || 0} captures${overview.truncated ? " · truncated to the local cap" : ""}`;
  if (activityWindowLabel) {
    activityWindowLabel.textContent = overview.window || state.window;
  }
  if (charts) {
    kpiGrid.replaceChildren(
      charts.kpiTile({
        label: "Sessions",
        value: totals.sessions || 0,
        detail: `${totals.active || 0} active`,
      }),
      charts.kpiTile({
        label: "Completed",
        value: totals.completed || 0,
        detail: `${completion}% of sessions`,
        tone: "success",
      }),
      charts.kpiTile({
        label: "Events",
        value: totals.events || 0,
        detail: "safe telemetry facts",
      }),
      charts.kpiTile({
        label: "Attacks",
        value: totals.attacks || 0,
        detail: "local delivery instances",
      }),
      charts.kpiTile({
        label: "Indicator types",
        value: totals.indicators || 0,
        detail: "distinct explainable codes",
        tone: "warning",
      }),
      charts.kpiTile({
        label: "Captures",
        value: totals.captures || 0,
        detail: overview.capture_summary?.enabled
          ? "sandbox enabled"
          : "sandbox disabled",
      }),
    );
    renderChart(
      channelChart,
      overview.by_channel,
      () =>
        charts.donutChart(overview.by_channel, {
          label: "Sessions by channel",
        }),
      "Channel mix",
    );
    renderChart(
      attackTypeChart,
      overview.by_attack_type,
      () =>
        charts.barChart(
          overview.by_attack_type.map((item) => ({
            ...item,
            label: titleFor(item.label),
          })),
          { label: "Sessions by attack type" },
        ),
      "Attack types",
    );
    renderChart(
      indicatorChart,
      overview.by_indicator,
      () =>
        charts.barChart(
          overview.by_indicator.slice(0, 8).map((item) => ({
            key: item.key,
            label: titleFor(item.key),
            count: item.count,
          })),
          { label: "Indicator frequency" },
        ),
      "Indicator frequency",
    );
    renderChart(
      eventTypeChart,
      overview.by_event_type,
      () =>
        charts.barChart(
          overview.by_event_type.slice(0, 8).map((item) => ({
            key: item.key,
            label: titleFor(item.key),
            count: item.count,
          })),
          { label: "Event type mix" },
        ),
      "Event mix",
    );
    if (funnelChart) {
      funnelChart.replaceChildren(
        charts.funnelBars(overview.funnel, { label: "Session funnel" }),
      );
    }
    if (activityChart) {
      const values = (overview.activity || []).map((bucket) => bucket.events);
      activityChart.replaceChildren(
        charts.sparkline(values, {
          label: `Activity in the last ${overview.window || state.window}`,
        }),
      );
    }
  }
}

function renderChart(target, data, build, emptyMessage) {
  if (!target) return;
  if (!charts) {
    target.replaceChildren(element("p", "chart-empty", emptyMessage));
    return;
  }
  if (!Array.isArray(data) || data.length === 0) {
    target.replaceChildren(element("p", "chart-empty", "No data in this window."));
    return;
  }
  target.replaceChildren(build());
}

function renderSessions() {
  if (!sessionFilter || !sessionList) return;
  sessionFilter.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Choose a session";
  sessionFilter.appendChild(placeholder);
  for (const session of state.sessions) {
    const option = document.createElement("option");
    option.value = session.session_id;
    option.textContent = `${session.session_id.slice(0, 8)} · ${session.status}`;
    option.selected = session.session_id === state.selectedSession;
    sessionFilter.appendChild(option);
  }
  if (sessionCount) {
    sessionCount.textContent = String(state.sessions.length);
  }
  sessionList.replaceChildren();
  if (state.sessions.length === 0) {
    showEmpty(sessionList, "No Sessions are available yet.");
    return;
  }
  for (const session of state.sessions) {
    const summary = overviewSummaryFor(session.session_id);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "session-item";
    button.setAttribute(
      "aria-current",
      String(session.session_id === state.selectedSession),
    );
    const head = element("div", "row-between");
    head.appendChild(
      element(
        "strong",
        summary ? summary.scenario_title : session.session_id.slice(0, 12),
      ),
    );
    head.appendChild(
      badge(labelFor(summary ? summary.channel : "other"), "accent"),
    );
    button.appendChild(head);
    button.appendChild(
      element(
        "span",
        `${session.scenario_id} · ${session.session_id.slice(0, 10)}`,
      ),
    );
    const badges = element("div", "session-badges");
    badges.appendChild(
      badge(
        session.status,
        session.status === "completed" ? "success" : "warning",
      ),
    );
    if (summary) {
      badges.appendChild(badge(labelFor(summary.attack_type)));
    }
    button.appendChild(badges);
    if (summary) {
      const counts = element("div", "session-counts");
      counts.appendChild(
        element("span", null, `${summary.event_count} events`),
      );
      counts.appendChild(
        element("span", null, `${summary.indicator_count} indicators`),
      );
      counts.appendChild(
        element("span", null, `${summary.capture_count} captures`),
      );
      counts.appendChild(
        element("span", null, charts ? charts.formatDuration(summary.duration_ms) : ""),
      );
      button.appendChild(counts);
      if (charts && Array.isArray(summary.sparkline)) {
        button.appendChild(
          charts.miniSparkline(summary.sparkline, {
            label: `Activity for ${summary.scenario_title}`,
          }),
        );
      }
    }
    button.appendChild(element("span", null, formatWhen(session.started_at)));
    button.addEventListener("click", () => selectSession(session.session_id));
    sessionList.appendChild(button);
  }
}

function renderSandboxCaptures() {
  if (!sandboxCaptures || !sandboxCaptureState) return;
  sandboxCaptures.replaceChildren();
  if (!state.captureEnabled) {
    sandboxCaptureState.textContent = "Disabled";
    showEmpty(
      sandboxCaptures,
      "Sandbox capture is disabled for this local run.",
    );
    return;
  }
  sandboxCaptureState.textContent = `${state.captures.length} capture${state.captures.length === 1 ? "" : "s"}`;
  if (state.captures.length === 0) {
    showEmpty(
      sandboxCaptures,
      state.selectedSession
        ? "No accepted synthetic values were submitted for this Session."
        : "Select a session to inspect accepted demo values.",
    );
    return;
  }
  for (const capture of state.captures) {
    const record = document.createElement("article");
    record.className = "sandbox-console-record";
    const heading = document.createElement("header");
    heading.appendChild(element("strong", `Step ${capture.step || "—"}`));
    heading.appendChild(
      element(
        "span",
        `${capture.channel || "local"} · ${capture.scenario_id || "unknown"}`,
      ),
    );
    record.appendChild(heading);
    const fields = document.createElement("dl");
    for (const field of capture.fields || []) {
      const row = document.createElement("div");
      row.appendChild(element("dt", field.name || "value"));
      const value = document.createElement("dd");
      value.textContent =
        field.value === null || field.value === undefined
          ? "Active-session value unavailable"
          : String(field.value);
      if (field.storage === "active-session") {
        value.className = "sandbox-active-value";
      }
      row.appendChild(value);
      fields.appendChild(row);
    }
    record.appendChild(fields);
    sandboxCaptures.appendChild(record);
  }
}

function renderEventCapture(event, container) {
  if (!captureEventTypes.has(event.event_type)) return;
  const section = document.createElement("section");
  section.className = "console-event-capture";
  section.appendChild(element("h3", "Synthetic sandbox capture"));
  section.appendChild(
    element(
      "p",
      "These accepted demo values are kept separate from normal Event metadata. The credential_submission_attempted JSON intentionally shows field_presence only.",
    ),
  );

  if (!state.captureEnabled) {
    section.appendChild(
      element(
        "p",
        "Capture is disabled for this run. Set PHISIM_SANDBOX_CAPTURE=true, use a loopback development host, and restart the app.",
      ),
    );
    container.appendChild(section);
    return;
  }

  const captures = state.captures.filter(
    (capture) => capture.scenario_id === event.scenario_id,
  );
  if (captures.length === 0) {
    section.appendChild(
      element(
        "p",
        "No accepted sandbox capture is associated with this event yet. Values may be unavailable when the active session cache has expired.",
      ),
    );
    container.appendChild(section);
    return;
  }

  for (const capture of captures) {
    const record = document.createElement("article");
    record.className = "console-event-capture-record";
    const heading = document.createElement("header");
    heading.appendChild(element("strong", `Step ${capture.step || "—"}`));
    heading.appendChild(element("span", capture.channel || "local"));
    record.appendChild(heading);
    const fields = document.createElement("dl");
    for (const field of capture.fields || []) {
      const row = document.createElement("div");
      row.appendChild(element("dt", field.name || "value"));
      const value = document.createElement("dd");
      value.textContent =
        field.value === null || field.value === undefined
          ? "Active-session value unavailable"
          : String(field.value);
      if (field.storage === "active-session") {
        value.className = "sandbox-active-value";
      }
      row.appendChild(value);
      fields.appendChild(row);
    }
    record.appendChild(fields);
    section.appendChild(record);
  }
  container.appendChild(section);
}

function rememberLiveSession(event) {
  if (!event || typeof event.session_id !== "string") return;
  const existing = state.sessions.find(
    (session) => session.session_id === event.session_id,
  );
  let changed = false;
  if (!existing) {
    state.sessions.push({
      session_id: event.session_id,
      scenario_id: event.scenario_id || "unknown",
      started_at: event.timestamp || "",
      completed_at: null,
      status: "active",
    });
    changed = true;
  }
  if (!state.selectedSession) {
    state.selectedSession = event.session_id;
    state.events.clear();
    state.indicators.clear();
    state.selectedEvent = "";
    changed = true;
  }
  if (changed) renderSessions();
}

function renderIndicatorFilter() {
  if (!indicatorFilter) return;
  const current = indicatorFilter.value;
  const codes = new Set();
  for (const indicators of state.indicators.values()) {
    for (const indicator of indicators) {
      if (indicator && typeof indicator.code === "string") {
        codes.add(indicator.code);
      }
    }
  }
  if (state.overview && Array.isArray(state.overview.by_indicator)) {
    for (const item of state.overview.by_indicator) {
      if (item && typeof item.key === "string") codes.add(item.key);
    }
  }
  const key = [...codes].sort().join("\u0000");
  if (key === state.indicatorFilterKey) return;
  state.indicatorFilterKey = key;
  indicatorFilter.replaceChildren();
  const all = document.createElement("option");
  all.value = "";
  all.textContent = "All indicators";
  indicatorFilter.appendChild(all);
  for (const code of [...codes].sort()) {
    const option = document.createElement("option");
    option.value = code;
    option.textContent = labelFor(code);
    option.selected = code === current;
    indicatorFilter.appendChild(option);
  }
}

function renderEventFilter() {
  if (!eventFilter) return;
  const current = eventFilter.value;
  const types = new Set();
  for (const event of state.events.values()) {
    if (typeof event.event_type === "string") types.add(event.event_type);
  }
  if (state.overview && Array.isArray(state.overview.by_event_type)) {
    for (const item of state.overview.by_event_type) {
      if (item && typeof item.key === "string") types.add(item.key);
    }
  }
  const key = [...types].sort().join("\u0000");
  if (key === state.eventFilterKey) return;
  state.eventFilterKey = key;
  eventFilter.replaceChildren();
  const all = document.createElement("option");
  all.value = "";
  all.textContent = "All event types";
  eventFilter.appendChild(all);
  for (const type of [...types].sort()) {
    const option = document.createElement("option");
    option.value = type;
    option.textContent = labelFor(type);
    option.selected = type === current;
    eventFilter.appendChild(option);
  }
}

function eventHaystack(event) {
  const parts = [
    event.event_type,
    event.scenario_id,
    event.session_id,
    event.source,
    channelFor(event),
  ];
  for (const indicator of indicatorListFor(event)) {
    if (!indicator) continue;
    parts.push(indicator.code, indicator.evidence, indicator.explanation);
  }
  return parts.join(" ").toLowerCase();
}

function visibleEvents() {
  const channel = channelFilter ? channelFilter.value : "";
  const indicator = indicatorFilter ? indicatorFilter.value : "";
  const type = state.eventFilter;
  const query = state.query.trim().toLowerCase();
  return [...state.events.values()]
    .filter((event) => !channel || channelFor(event) === channel)
    .filter((event) => !type || event.event_type === type)
    .filter((event) => {
      if (!indicator) return true;
      return indicatorListFor(event).some(
        (item) => item && item.code === indicator,
      );
    })
    .filter((event) => {
      if (!state.indicatorsOnly) return true;
      return indicatorListFor(event).length > 0;
    })
    .filter((event) => !query || eventHaystack(event).includes(query))
    .sort((left, right) => {
      const leftTime = Date.parse(left.timestamp || "") || 0;
      const rightTime = Date.parse(right.timestamp || "") || 0;
      return rightTime - leftTime;
    });
}

function renderTimeline() {
  if (!timeline) return;
  const events = visibleEvents();
  timeline.replaceChildren();
  if (eventCount) {
    eventCount.textContent = `${events.length} event${events.length === 1 ? "" : "s"}`;
  }
  if (events.length === 0) {
    showEmpty(
      timeline,
      state.selectedSession
        ? "No Events match these filters."
        : "Select a session to inspect its timeline.",
    );
    renderDetail();
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const event of events) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "timeline-item";
    if (state.newEventIds.has(event.event_id)) {
      button.classList.add("is-new");
    }
    button.setAttribute(
      "aria-current",
      String(event.event_id === state.selectedEvent),
    );
    button.appendChild(element("strong", labelFor(event.event_type)));
    button.appendChild(element("span", formatWhen(event.timestamp)));
    const meta = document.createElement("span");
    meta.className = "timeline-meta";
    meta.appendChild(element("span", event.scenario_id || ""));
    meta.appendChild(element("span", channelFor(event)));
    for (const indicator of indicatorListFor(event)) {
      if (indicator && typeof indicator.code === "string") {
        meta.appendChild(
          element("span", labelFor(indicator.code), "indicator-chip"),
        );
      }
    }
    button.appendChild(meta);
    button.addEventListener("click", () => {
      state.selectedEvent = event.event_id;
      state.detailTab = "summary";
      updateUrl();
      renderTimeline();
      renderDetail();
    });
    fragment.appendChild(button);
  }
  timeline.appendChild(fragment);
  renderDetail();
}

function detailTabButton(key, label) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "console-detail-tab";
  button.textContent = label;
  button.setAttribute("role", "tab");
  button.setAttribute("aria-selected", String(state.detailTab === key));
  button.addEventListener("click", () => {
    state.detailTab = key;
    renderDetail();
  });
  return button;
}

function renderDetail() {
  if (!detail) return;
  const event = state.events.get(state.selectedEvent);
  detail.replaceChildren();
  if (!event) {
    showEmpty(detail, "Select an Event to see its evidence.");
    return;
  }

  const tabs = element("div", "console-detail-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Event detail views");
  tabs.appendChild(detailTabButton("summary", "Summary"));
  tabs.appendChild(detailTabButton("indicators", "Indicators"));
  tabs.appendChild(detailTabButton("raw", "Raw JSON"));
  detail.appendChild(tabs);

  const body = element("div", "console-detail-body");
  detail.appendChild(body);

  if (state.detailTab === "raw") {
    const metadata = document.createElement("pre");
    metadata.textContent = JSON.stringify(event.metadata || {}, null, 2);
    body.appendChild(metadata);
    return;
  }

  if (state.detailTab === "indicators") {
    const indicators = indicatorListFor(event);
    if (indicators.length === 0) {
      body.appendChild(
        element("p", "console-empty", "No indicators were detected for this Event."),
      );
      return;
    }
    for (const indicator of indicators) {
      if (!indicator || typeof indicator.code !== "string") continue;
      const block = document.createElement("div");
      block.className = "evidence-list";
      const item = document.createElement("li");
      item.appendChild(element("strong", labelFor(indicator.code)));
      item.appendChild(
        element("span", indicator.evidence || "No evidence text supplied."),
      );
      item.appendChild(element("p", indicator.explanation || ""));
      block.appendChild(item);
      body.appendChild(block);
    }
    return;
  }

  body.appendChild(element("h3", labelFor(event.event_type)));
  body.appendChild(
    element("p", `${event.scenario_id} · ${event.session_id}`),
  );
  const meta = element("p", formatWhen(event.timestamp));
  meta.className = "help-text";
  body.appendChild(meta);

  const badges = element("div", "session-badges");
  badges.appendChild(badge(channelFor(event), "accent"));
  badges.appendChild(badge(event.source || "local"));
  body.appendChild(badges);

  const indicators = indicatorListFor(event);
  if (indicators.length > 0) {
    const chips = element("div", "timeline-meta");
    for (const indicator of indicators) {
      if (!indicator || typeof indicator.code !== "string") continue;
      chips.appendChild(element("span", labelFor(indicator.code), "indicator-chip"));
    }
    body.appendChild(chips);
  }

  renderEventCapture(event, body);

  const sessionSummary = state.sessionOverview
    ? state.sessionOverview.session
    : null;
  if (charts && sessionSummary) {
    const section = element("section", "console-session-signal");
    const heading = element("div", "console-session-signal-head");
    heading.appendChild(
      element("h3", sessionSummary.scenario_title || event.session_id),
    );
    heading.appendChild(badge(labelFor(sessionSummary.attack_type)));
    heading.appendChild(badge(labelFor(sessionSummary.channel), "accent"));
    section.appendChild(heading);

    const counts = element("div", "session-counts");
    counts.appendChild(
      element("span", null, `${sessionSummary.event_count} events`),
    );
    counts.appendChild(
      element(
        "span",
        null,
        `${sessionSummary.indicator_count} indicator types`,
      ),
    );
    counts.appendChild(
      element("span", null, `${sessionSummary.capture_count} captures`),
    );
    counts.appendChild(
      element("span", null, charts.formatDuration(sessionSummary.duration_ms)),
    );
    counts.appendChild(
      element("span", null, formatWhen(sessionSummary.started_at)),
    );
    section.appendChild(counts);

    if (Array.isArray(sessionSummary.sparkline)) {
      const activity = element("div", "console-session-activity");
      const spark = charts.miniSparkline(sessionSummary.sparkline, {
        label: `Activity for ${sessionSummary.scenario_title || event.session_id}`,
      });
      spark.classList.add("console-session-signal-spark");
      activity.appendChild(spark);
      section.appendChild(activity);
    }

    if (sessionSummary.lifecycle) {
      section.appendChild(
        charts.lifecycleBar(sessionSummary.lifecycle, {
          label: `Lifecycle for ${event.session_id}`,
        }),
      );
    }
    body.appendChild(section);
  }

  const actions = element("div", "console-detail-actions");
  const copyButton = document.createElement("button");
  copyButton.type = "button";
  copyButton.textContent = "Copy JSON";
  copyButton.addEventListener("click", () => copyEventJson(event, copyButton));
  actions.appendChild(copyButton);
  const events = visibleEvents();
  const index = events.findIndex((item) => item.event_id === event.event_id);
  if (index > 0) {
    const newer = document.createElement("button");
    newer.type = "button";
    newer.textContent = "Newer event";
    newer.addEventListener("click", () => {
      state.selectedEvent = events[index - 1].event_id;
      state.detailTab = "summary";
      updateUrl();
      renderTimeline();
    });
    actions.appendChild(newer);
  }
  if (index >= 0 && index < events.length - 1) {
    const older = document.createElement("button");
    older.type = "button";
    older.textContent = "Older event";
    older.addEventListener("click", () => {
      state.selectedEvent = events[index + 1].event_id;
      state.detailTab = "summary";
      updateUrl();
      renderTimeline();
    });
    actions.appendChild(older);
  }
  body.appendChild(actions);
}

function copyEventJson(event, button) {
  const payload = JSON.stringify(event, null, 2);
  const done = () => {
    button.textContent = "Copied";
    window.setTimeout(() => {
      button.textContent = "Copy JSON";
    }, 1600);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(payload).then(done, () => {
      button.textContent = "Copy unavailable";
    });
    return;
  }
  button.textContent = "Copy unavailable";
}

function updateUrl() {
  const url = new URL(window.location.href);
  if (state.selectedSession) {
    url.searchParams.set("session", state.selectedSession);
  } else {
    url.searchParams.delete("session");
  }
  if (state.selectedEvent) {
    url.searchParams.set("event", state.selectedEvent);
  } else {
    url.searchParams.delete("event");
  }
  if (state.tab && state.tab !== "overview") {
    url.searchParams.set("tab", state.tab);
  } else {
    url.searchParams.delete("tab");
  }
  window.history.replaceState(null, "", url);
}

async function loadOverview() {
  if (state.overviewRefreshInFlight) return;
  state.overviewRefreshInFlight = true;
  try {
    const overview = await getJson(
      `/api/analysis/overview?window=${encodeURIComponent(state.window)}`,
    );
    state.overview = overview;
    state.overviewRefreshedAt = Date.now();
    renderAnalytics();
    renderSessions();
    renderEventFilter();
    renderIndicatorFilter();
  } catch (_error) {
    if (analyticsSummary) {
      analyticsSummary.textContent = "Unable to load local analytics.";
    }
  } finally {
    state.overviewRefreshInFlight = false;
  }
}

async function loadSessionOverview(sessionId, signal) {
  try {
    const overview = await getJson(
      `/api/analysis/overview?window=${encodeURIComponent(state.window)}&session_id=${encodeURIComponent(sessionId)}`,
      signal,
    );
    if (state.selectedSession === sessionId) {
      state.sessionOverview = overview;
      renderDetail();
    }
  } catch (_error) {
    if (state.selectedSession === sessionId) state.sessionOverview = null;
  }
}

async function loadSessions(force = false) {
  if (state.sessionsRefreshInFlight) return;
  state.sessionsRefreshInFlight = true;
  try {
    const sessions = await getJson("/api/sessions");
    if (!Array.isArray(sessions)) throw new Error("Unexpected Session response");
    const fetchedIds = new Set(sessions.map((session) => session.session_id));
    const liveOnlySessions = state.sessions.filter(
      (session) => !fetchedIds.has(session.session_id),
    );
    state.sessions = [...sessions, ...liveOnlySessions];
    const previousSelection = state.selectedSession;
    if (!state.selectedSession && state.sessions.length > 0) {
      state.selectedSession = state.sessions[state.sessions.length - 1].session_id;
    } else if (
      state.selectedSession &&
      !state.sessions.some((session) => session.session_id === state.selectedSession)
    ) {
      state.selectedSession = state.sessions[0]?.session_id || "";
    }
    renderSessions();
    const selectionChanged = previousSelection !== state.selectedSession;
    const shouldRefreshSelection =
      force ||
      !state.sessionsInitialized ||
      !previousSelection ||
      selectionChanged;
    state.sessionsInitialized = true;
    if (state.selectedSession && shouldRefreshSelection) {
      await selectSession(state.selectedSession, !selectionChanged);
    }
  } catch (_error) {
    showEmpty(sessionList, "Unable to load Sessions.");
    setConnection("API error", "danger");
  } finally {
    state.sessionsRefreshInFlight = false;
  }
}

async function selectSession(sessionId, preserve = false) {
  const changed = state.selectedSession !== sessionId;
  state.selectedSession = sessionId;
  if (state.sessionAbort) state.sessionAbort.abort();
  state.sessionAbort = new AbortController();
  const signal = state.sessionAbort.signal;
  if (!preserve || changed) {
    state.events.clear();
    state.indicators.clear();
    state.captures = [];
    state.captureEnabled = false;
    state.selectedEvent = "";
    state.sessionOverview = null;
    state.eventFilter = "";
    state.query = "";
    if (searchFilter) searchFilter.value = "";
    if (eventFilter) eventFilter.value = "";
  }
  renderSessions();
  renderTimeline();
  renderSandboxCaptures();
  updateUrl();
  if (!sessionId) return;
  setConnection("Loading", "warning");
  try {
    const encoded = encodeURIComponent(sessionId);
    const [events, analysis, captureResponse] = await Promise.all([
      getJson(`/api/events?session_id=${encoded}`, signal),
      getJson(`/api/analysis/sessions/${encoded}`, signal),
      getJson(`/api/sandbox/captures?session_id=${encoded}`, signal).catch(
        () => ({
          enabled: false,
          captures: [],
        }),
      ),
    ]);
    if (!Array.isArray(events) || !analysis || !Array.isArray(analysis.timeline)) {
      throw new Error("Unexpected Event response");
    }
    if (!captureResponse || !Array.isArray(captureResponse.captures)) {
      throw new Error("Unexpected sandbox capture response");
    }
    if (state.selectedSession !== sessionId) return;
    state.captureEnabled = captureResponse.enabled === true;
    state.captures = captureResponse.captures;
    for (const entry of analysis.timeline) {
      if (entry && typeof entry.event_id === "string") {
        state.indicators.set(entry.event_id, entry.indicators || []);
      }
    }
    for (const event of events) {
      if (event && typeof event.event_id === "string") {
        state.events.set(event.event_id, event);
      }
    }
    renderIndicatorFilter();
    renderEventFilter();
    renderTimeline();
    renderSandboxCaptures();
    setConnection("Live", "success");
    await loadSessionOverview(sessionId, signal);
  } catch (error) {
    if (error && error.name === "AbortError") return;
    showEmpty(timeline, "Unable to load this Session.");
    setConnection("Session error", "danger");
  }
}

function scheduleLiveRefresh() {
  if (state.liveRefreshTimer !== null) return;
  state.liveRefreshTimer = window.setTimeout(() => {
    state.liveRefreshTimer = null;
    void refreshLiveIndicators();
  }, 300);
}

async function refreshLiveIndicators() {
  if (!state.selectedSession) return;
  const sessionId = state.selectedSession;
  try {
    const encoded = encodeURIComponent(sessionId);
    const [analysis, captureResponse] = await Promise.all([
      getJson(`/api/analysis/sessions/${encoded}`),
      getJson(`/api/sandbox/captures?session_id=${encoded}`).catch(() => ({
        enabled: false,
        captures: [],
      })),
    ]);
    if (state.selectedSession !== sessionId) return;
    let indicatorsChanged = false;
    if (Array.isArray(analysis.timeline)) {
      for (const entry of analysis.timeline) {
        if (!entry || typeof entry.event_id !== "string") continue;
        if (!state.events.has(entry.event_id)) continue;
        const next = entry.indicators || [];
        const current = state.indicators.get(entry.event_id);
        if (JSON.stringify(current) === JSON.stringify(next)) continue;
        state.indicators.set(entry.event_id, next);
        indicatorsChanged = true;
      }
    }
    if (indicatorsChanged) {
      renderIndicatorFilter();
      renderTimeline();
    }
    if (captureResponse && Array.isArray(captureResponse.captures)) {
      state.captureEnabled = captureResponse.enabled === true;
      state.captures = captureResponse.captures;
      renderSandboxCaptures();
    }
    await loadSessionOverview(sessionId);
  } catch (_error) {
    setConnection("Live; analysis pending", "warning");
  }
}

function rememberLiveEvent(event) {
  if (!event || typeof event.event_id !== "string") return;
  rememberLiveSession(event);
  if (state.selectedSession && event.session_id !== state.selectedSession) {
    return;
  }
  state.events.set(event.event_id, event);
  state.newEventIds.add(event.event_id);
  const newEventId = event.event_id;
  window.setTimeout(() => {
    if (state.newEventIds.delete(newEventId)) renderTimeline();
  }, 4000);
  if (Array.isArray(event.indicators)) {
    state.indicators.set(event.event_id, event.indicators);
  }
  if (state.followLive) {
    state.selectedEvent = event.event_id;
  }
  renderIndicatorFilter();
  renderEventFilter();
  renderTimeline();
  if (Date.now() - state.overviewRefreshedAt > 2500) {
    void loadOverview();
  }
  scheduleLiveRefresh();
}

function scheduleReconnect() {
  if (state.stopped || state.reconnectTimer !== null) return;
  if (state.retryAttempt >= 8) {
    setConnection("Offline", "danger");
    return;
  }
  const delay = Math.min(30000, 1000 * (2 ** state.retryAttempt));
  state.retryAttempt += 1;
  state.reconnectTimer = window.setTimeout(() => {
    state.reconnectTimer = null;
    connect();
  }, delay);
}

function connect() {
  if (state.stopped) return;
  if (
    state.socket &&
    (state.socket.readyState === WebSocket.OPEN ||
      state.socket.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${protocol}//${window.location.host}/api/events/ws`);
  state.socket = socket;
  socket.addEventListener("open", () => {
    state.retryAttempt = 0;
    setConnection("Live", "success");
  });
  socket.addEventListener("message", (message) => {
    try {
      const event = JSON.parse(message.data);
      if (!event || typeof event.event_id !== "string") {
        throw new Error("Malformed Event");
      }
      rememberLiveEvent(event);
    } catch (_error) {
      setConnection("Malformed frame ignored", "warning");
    }
  });
  socket.addEventListener("error", () => setConnection("Connection error", "danger"));
  socket.addEventListener("close", () => {
    if (state.socket === socket) state.socket = null;
    setConnection("Reconnecting", "warning");
    scheduleReconnect();
  });
}

function csvCell(value) {
  return `"${text(value).replaceAll('"', '""')}"`;
}

function downloadFile(name, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function exportSessionJson() {
  const events = [...state.events.values()];
  const payload = {
    exported_at: new Date().toISOString(),
    session_id: state.selectedSession,
    session: state.sessionOverview ? state.sessionOverview.session : null,
    events: events.map((event) => ({
      ...event,
      indicators: indicatorListFor(event),
    })),
  };
  downloadFile(
    `phisim-session-${state.selectedSession || "empty"}.json`,
    JSON.stringify(payload, null, 2),
    "application/json",
  );
}

function exportEventsCsv() {
  const rows = [
    ["timestamp", "event_type", "scenario_id", "session_id", "source", "indicators"],
  ];
  for (const event of visibleEvents()) {
    rows.push([
      event.timestamp,
      event.event_type,
      event.scenario_id,
      event.session_id,
      event.source,
      indicatorListFor(event)
        .map((indicator) => (indicator ? indicator.code : ""))
        .filter(Boolean)
        .join(" "),
    ]);
  }
  downloadFile(
    `phisim-events-${state.selectedSession || "all"}.csv`,
    rows.map((row) => row.map(csvCell).join(",")).join("\n"),
    "text/csv",
  );
}

function primeSelectionFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const session = params.get("session");
  const event = params.get("event");
  const tab = params.get("tab");
  if (session) state.selectedSession = session;
  if (event) state.selectedEvent = event;
  if (Object.hasOwn(consoleTabPanelIds, tab)) {
    state.tab = tab;
  } else if (session) {
    state.tab = "timeline";
  }
}

for (const button of consoleTabs) {
  button.addEventListener("click", () => {
    const name = button.dataset.consoleTab;
    activateConsoleTab(name);
    if (name === "timeline") renderTimeline();
    if (name === "captures") renderSandboxCaptures();
  });
  button.addEventListener("keydown", (keyboardEvent) => {
    if (keyboardEvent.key !== "ArrowLeft" && keyboardEvent.key !== "ArrowRight") {
      return;
    }
    keyboardEvent.preventDefault();
    const direction = keyboardEvent.key === "ArrowRight" ? 1 : -1;
    const index = consoleTabs.indexOf(button);
    const next = consoleTabs[(index + direction + consoleTabs.length) % consoleTabs.length];
    next.focus();
    activateConsoleTab(next.dataset.consoleTab);
  });
}
if (sessionFilter) {
  sessionFilter.addEventListener("change", () => selectSession(sessionFilter.value));
}
if (channelFilter) channelFilter.addEventListener("change", renderTimeline);
if (indicatorFilter) indicatorFilter.addEventListener("change", renderTimeline);
if (eventFilter) {
  eventFilter.addEventListener("change", () => {
    state.eventFilter = eventFilter.value;
    renderTimeline();
  });
}
if (searchFilter) {
  searchFilter.addEventListener("input", () => {
    if (state.searchTimer !== null) window.clearTimeout(state.searchTimer);
    state.searchTimer = window.setTimeout(() => {
      state.query = searchFilter.value;
      renderTimeline();
    }, 140);
  });
}
if (indicatorsOnly) {
  indicatorsOnly.addEventListener("change", () => {
    state.indicatorsOnly = indicatorsOnly.checked;
    renderTimeline();
  });
}
if (followLive) {
  followLive.addEventListener("change", () => {
    state.followLive = followLive.checked;
  });
}
if (windowFilter) {
  windowFilter.addEventListener("change", () => {
    state.window = windowFilter.value;
    if (state.selectedSession) {
      void loadSessionOverview(state.selectedSession);
    }
    void loadOverview();
  });
}
if (refreshButton) {
  refreshButton.addEventListener("click", () => {
    void loadSessions(true);
    void loadOverview();
  });
}
if (clearButton) {
  clearButton.addEventListener("click", () => {
    state.events.clear();
    state.indicators.clear();
    state.captures = [];
    state.captureEnabled = false;
    state.selectedEvent = "";
    state.newEventIds.clear();
    state.sessionOverview = null;
    updateUrl();
    renderTimeline();
    renderSandboxCaptures();
  });
}
if (exportJsonButton) {
  exportJsonButton.addEventListener("click", exportSessionJson);
}
if (exportCsvButton) {
  exportCsvButton.addEventListener("click", exportEventsCsv);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    void loadSessions();
    void loadOverview();
  }
});
window.addEventListener("beforeunload", () => {
  state.stopped = true;
  if (state.reconnectTimer !== null) window.clearTimeout(state.reconnectTimer);
  if (state.socket) state.socket.close();
});

primeSelectionFromUrl();
activateConsoleTab(state.tab, false);
loadSessions();
loadOverview();
setInterval(() => loadSessions(), 10000);
setInterval(() => {
  if (!document.hidden) void loadOverview();
}, 15000);
connect();
