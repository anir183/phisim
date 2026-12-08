"use strict";

(function () {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const SERIES_COLORS = 8;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgElement(tag, attributes) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attributes || {})) {
      node.setAttribute(name, String(value));
    }
    return node;
  }

  function seriesColor(index) {
    return `var(--chart-${(index % SERIES_COLORS) + 1})`;
  }

  function formatCount(value) {
    return new Intl.NumberFormat().format(Number(value) || 0);
  }

  function formatDuration(milliseconds) {
    const value = Math.max(0, Number(milliseconds) || 0);
    if (value < 1000) return "<1s";
    const seconds = Math.round(value / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    const remaining = seconds % 60;
    if (minutes < 60) {
      return remaining ? `${minutes}m ${remaining}s` : `${minutes}m`;
    }
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${minutes % 60}m`;
  }

  function formatTimestamp(value) {
    if (!value) return "—";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return String(value);
    return parsed.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }

  function dataTable(headers, rows, label) {
    const table = element("table", "chart-data-table");
    const caption = element("caption", null, label);
    table.appendChild(caption);
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const header of headers) {
      headRow.appendChild(element("th", null, header));
    }
    head.appendChild(headRow);
    table.appendChild(head);
    const body = document.createElement("tbody");
    for (const row of rows) {
      const tr = document.createElement("tr");
      for (const cell of row) {
        tr.appendChild(element("td", null, cell));
      }
      body.appendChild(tr);
    }
    table.appendChild(body);
    return table;
  }

  function chartFigure(label, visual, table) {
    const figure = element("figure", "chart-figure");
    const figcaption = element("figcaption", "chart-caption", label);
    figure.appendChild(figcaption);
    figure.appendChild(visual);
    if (table) {
      table.classList.add("visually-hidden");
      figure.appendChild(table);
    }
    return figure;
  }

  function kpiTile({ label, value, detail, tone }) {
    const tile = element("article", "kpi-tile");
    if (tone) tile.dataset.tone = tone;
    tile.appendChild(element("span", "kpi-label", label));
    tile.appendChild(element("strong", "kpi-value", formatCount(value)));
    if (detail) tile.appendChild(element("small", "kpi-detail", detail));
    return tile;
  }

  function donutChart(items, { label = "Distribution" } = {}) {
    const data = (items || []).filter((item) => Number(item.count) > 0);
    const total = data.reduce((sum, item) => sum + Number(item.count), 0);
    const wrapper = element("div", "donut-chart");
    const size = 168;
    const radius = 58;
    const circumference = 2 * Math.PI * radius;
    const svg = svgElement("svg", {
      viewBox: `0 0 ${size} ${size}`,
      role: "img",
      "aria-label": label,
      class: "donut-visual",
    });
    svg.appendChild(
      svgElement("circle", {
        cx: size / 2,
        cy: size / 2,
        r: radius,
        fill: "none",
        stroke: "var(--line)",
        "stroke-width": 24,
      }),
    );

    let offset = 0;
    data.forEach((item, index) => {
      const fraction = total ? Number(item.count) / total : 0;
      const circle = svgElement("circle", {
        cx: size / 2,
        cy: size / 2,
        r: radius,
        fill: "none",
        stroke: seriesColor(index),
        "stroke-width": 24,
        "stroke-dasharray": `${fraction * circumference} ${circumference}`,
        "stroke-dashoffset": -offset * circumference,
        transform: `rotate(-90 ${size / 2} ${size / 2})`,
      });
      const title = svgElement("title", {});
      title.textContent = `${item.label}: ${item.count}`;
      circle.appendChild(title);
      svg.appendChild(circle);
      offset += fraction;
    });

    const center = element("div", "donut-center");
    center.appendChild(element("strong", null, formatCount(total)));
    center.appendChild(element("span", null, "total"));
    const visual = element("div", "donut-visual-wrap");
    visual.appendChild(svg);
    visual.appendChild(center);

    const legend = element("ul", "chart-legend");
    data.forEach((item, index) => {
      const entry = document.createElement("li");
      const swatch = element("span", "chart-swatch");
      swatch.style.backgroundColor = seriesColor(index);
      entry.appendChild(swatch);
      entry.appendChild(element("span", null, item.label));
      entry.appendChild(element("strong", null, formatCount(item.count)));
      legend.appendChild(entry);
    });
    if (data.length === 0) {
      legend.appendChild(element("li", "chart-empty", "No data in this window."));
    }

    wrapper.appendChild(visual);
    wrapper.appendChild(legend);
    return chartFigure(
      label,
      wrapper,
      dataTable(
        ["Category", "Count"],
        data.map((item) => [item.label, item.count]),
        label,
      ),
    );
  }

  function barChart(items, { label = "Distribution", max } = {}) {
    const data = (items || []).filter((item) => Number(item.count) > 0);
    const peak = Math.max(
      Number(max) || 0,
      ...data.map((item) => Number(item.count) || 0),
      1,
    );
    const list = element("div", "bar-chart");
    data.forEach((item, index) => {
      const row = element("div", "bar-row");
      const head = element("div", "bar-row-head");
      head.appendChild(element("span", "bar-label", item.label));
      head.appendChild(element("strong", "bar-value", formatCount(item.count)));
      row.appendChild(head);
      const track = element("div", "bar-track");
      const fill = element("span", "bar-fill");
      fill.style.width = `${(Number(item.count) / peak) * 100}%`;
      fill.style.backgroundColor = seriesColor(index);
      track.appendChild(fill);
      row.appendChild(track);
      list.appendChild(row);
    });
    if (data.length === 0) {
      list.appendChild(element("p", "chart-empty", "No data in this window."));
    }
    return chartFigure(
      label,
      list,
      dataTable(
        ["Category", "Count"],
        data.map((item) => [item.label, item.count]),
        label,
      ),
    );
  }

  function funnelBars(items, { label = "Session funnel" } = {}) {
    const data = (items || []).slice();
    const peak = Math.max(...data.map((item) => Number(item.count) || 0), 1);
    const list = element("div", "funnel-chart");
    data.forEach((item, index) => {
      const row = element("div", "funnel-row");
      row.appendChild(element("span", "funnel-label", item.label));
      const track = element("div", "funnel-track");
      const fill = element("span", "funnel-fill");
      fill.style.width = `${(Number(item.count) / peak) * 100}%`;
      fill.style.backgroundColor = seriesColor(index);
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(element("strong", "funnel-value", formatCount(item.count)));
      list.appendChild(row);
    });
    return chartFigure(
      label,
      list,
      dataTable(
        ["Stage", "Count"],
        data.map((item) => [item.label, item.count]),
        label,
      ),
    );
  }

  function sparkline(values, { label = "Activity", width = 320, height = 72 } = {}) {
    const data = (values || []).map((value) => Number(value) || 0);
    const peak = Math.max(...data, 1);
    const step = data.length > 1 ? width / (data.length - 1) : width;
    const points = data.map((value, index) => {
      const x = index * step;
      const y = height - (value / peak) * (height - 8) - 4;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    });
    const svg = svgElement("svg", {
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": label,
      class: "sparkline-visual",
      preserveAspectRatio: "none",
    });
    if (points.length > 0) {
      const areaPoints = `0,${height} ${points.join(" ")} ${width},${height}`;
      svg.appendChild(
        svgElement("polygon", {
          points: areaPoints,
          fill: "var(--chart-1)",
          opacity: "0.14",
        }),
      );
      svg.appendChild(
        svgElement("polyline", {
          points: points.join(" "),
          fill: "none",
          stroke: "var(--chart-1)",
          "stroke-width": 2.5,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        }),
      );
    }
    const title = svgElement("title", {});
    title.textContent = `${label}: ${formatCount(
      data.reduce((sum, value) => sum + value, 0),
    )} events`;
    svg.appendChild(title);
    return chartFigure(label, svg, null);
  }

  function miniSparkline(values, { label = "Session activity" } = {}) {
    const data = (values || []).map((value) => Number(value) || 0);
    const width = 120;
    const height = 26;
    const peak = Math.max(...data, 1);
    const step = data.length > 1 ? width / (data.length - 1) : width;
    const points = data.map((value, index) => {
      const x = index * step;
      const y = height - (value / peak) * (height - 4) - 2;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    });
    const svg = svgElement("svg", {
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": label,
      class: "session-sparkline",
      preserveAspectRatio: "none",
    });
    if (points.length > 0) {
      svg.appendChild(
        svgElement("polygon", {
          points: `0,${height} ${points.join(" ")} ${width},${height}`,
          fill: "var(--chart-1)",
          opacity: "0.12",
        }),
      );
      svg.appendChild(
        svgElement("polyline", {
          points: points.join(" "),
          fill: "none",
          stroke: "var(--chart-1)",
          "stroke-width": 1.75,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        }),
      );
    }
    return svg;
  }

  function lifecycleBar(lifecycle, { label = "Attack lifecycle" } = {}) {
    const stages = [
      ["launched", "Launched"],
      ["delivered", "Delivered"],
      ["engaged", "Engaged"],
      ["destination", "Destination"],
      ["ended", "Ended"],
    ];
    const list = element("ol", "lifecycle-chart");
    let previous = null;
    for (const [key, stageLabel] of stages) {
      const timestamp = lifecycle ? lifecycle[key] : null;
      const item = element("li", "lifecycle-stage");
      item.dataset.done = String(Boolean(timestamp));
      const marker = element("span", "lifecycle-marker");
      marker.setAttribute("aria-hidden", "true");
      item.appendChild(marker);
      const body = element("div", "lifecycle-body");
      body.appendChild(element("strong", null, stageLabel));
      if (timestamp) {
        const current = new Date(timestamp);
        body.appendChild(element("time", null, formatTimestamp(timestamp)));
        if (previous instanceof Date && !Number.isNaN(previous.getTime())) {
          body.appendChild(
            element(
              "small",
              null,
              `+${formatDuration(current.getTime() - previous.getTime())}`,
            ),
          );
        }
        if (!Number.isNaN(current.getTime())) previous = current;
      } else {
        body.appendChild(element("small", null, "Not reached"));
      }
      item.appendChild(body);
      list.appendChild(item);
    }
    return chartFigure(
      label,
      list,
      dataTable(
        ["Stage", "Time"],
        stages.map(([key, stageLabel]) => [
          stageLabel,
          lifecycle && lifecycle[key] ? lifecycle[key] : "—",
        ]),
        label,
      ),
    );
  }

  function renderInto(target, figure) {
    if (!target) return;
    target.replaceChildren(figure);
  }

  window.PhiSimCharts = {
    barChart,
    donutChart,
    element,
    formatCount,
    formatDuration,
    formatTimestamp,
    funnelBars,
    kpiTile,
    lifecycleBar,
    miniSparkline,
    renderInto,
    sparkline,
  };
})();
