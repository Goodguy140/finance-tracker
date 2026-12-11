/**
 * The `ui://` view `show_chart` is drawn in by an MCP Apps host (Claude on the web, desktop and
 * phone): one self-contained page, no outside script, font or request, so the host's default
 * sandbox policy (inline script and style only) is all it needs. It speaks the MCP Apps
 * postMessage protocol by hand (`ui/initialize`, then the tool result arrives as
 * `ui/notifications/tool-result`) rather than bundling the SDK's half-megabyte client.
 *
 * It draws a `ChartSpec` (`charts.ts`) and nothing else: the server shapes every number. Names in
 * the spec are the person's data, so they only ever reach the page as text (`textContent`).
 *
 * Colours: the host's style variables for text, lines and surfaces (with Claude's values as the
 * fallbacks), and two series hues checked for colour-blind separation in both themes.
 */

export const CHART_VIEW_URI = "ui://finance-tracker/chart.html";
export const CHART_VIEW_MIME_TYPE = "text/html;profile=mcp-app";

const STYLE = `
:root {
  color-scheme: light dark;
  --color-text-primary: light-dark(#141413, #faf9f5);
  --color-text-secondary: light-dark(#3d3d3a, #c2c0b6);
  --color-text-tertiary: light-dark(#73726c, #9c9a92);
  --color-text-danger: light-dark(#7f2c28, #ee8884);
  --color-border-secondary: light-dark(rgba(31, 30, 29, 0.3), rgba(222, 220, 209, 0.3));
  --color-border-tertiary: light-dark(rgba(31, 30, 29, 0.15), rgba(222, 220, 209, 0.15));
  --color-background-primary: light-dark(#ffffff, #30302e);
  --color-background-secondary: light-dark(#f5f4ed, #262624);
  --font-sans: system-ui, -apple-system, "Segoe UI", sans-serif;
  --font-text-xs-size: 12px;
  --font-text-sm-size: 14px;
  --font-heading-2xl-size: 28px;
  --font-weight-normal: 400;
  --font-weight-semibold: 600;
  --border-radius-xs: 4px;
  --border-radius-md: 8px;
  --series-1: #257de0;
  --series-2: #f47230;
  --critical: #dc3c3d;
}
:root[data-theme="dark"] { --series-1: #338ced; --series-2: #e76624; }
@media (prefers-color-scheme: dark) {
  :root:where(:not([data-theme="light"])) { --series-1: #338ced; --series-2: #e76624; }
}
* { box-sizing: border-box; }
html, body { margin: 0; background: transparent; }
body {
  padding: 12px;
  color: var(--color-text-primary);
  font-family: var(--font-sans);
  font-size: var(--font-text-sm-size);
  line-height: 1.4;
}
h1 { margin: 0; font-size: var(--font-text-sm-size); font-weight: var(--font-weight-semibold); }
.subtitle, .note { margin: 2px 0 0; color: var(--color-text-tertiary); font-size: var(--font-text-xs-size); }
.note { margin-top: 10px; }
.hero { margin: 10px 0 6px; }
.hero-label { display: block; color: var(--color-text-secondary); font-size: var(--font-text-xs-size); }
.hero-value { font-size: var(--font-heading-2xl-size); font-weight: var(--font-weight-semibold); line-height: 1.15; }
.hero-detail { margin-left: 8px; color: var(--color-text-secondary); font-size: var(--font-text-xs-size); }
.legend { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 6px 0 4px; padding: 0; list-style: none;
  color: var(--color-text-secondary); font-size: var(--font-text-xs-size); }
.legend li { display: inline-flex; align-items: center; gap: 6px; }
.plot { position: relative; margin-top: 4px; }
.plot svg { display: block; overflow: visible; touch-action: pan-y; }
.plot svg:focus { outline: none; }
.plot svg:focus-visible { outline: 2px solid var(--color-border-secondary); outline-offset: 2px; border-radius: var(--border-radius-xs); }
.grid { stroke: var(--color-border-tertiary); stroke-width: 1; shape-rendering: crispEdges; }
.axis { stroke: var(--color-border-secondary); stroke-width: 1; shape-rendering: crispEdges; }
.tick { fill: var(--color-text-tertiary); font-size: 11px; font-variant-numeric: tabular-nums; }
.s1 { stroke: var(--series-1); fill: var(--series-1); }
.s2 { stroke: var(--series-2); fill: var(--series-2); }
.line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.ref { fill: none; stroke: var(--color-text-tertiary); stroke-width: 1.5; stroke-dasharray: 6 4; }
.dot { stroke: var(--color-background-primary); stroke-width: 2; }
.crosshair { stroke: var(--color-border-secondary); stroke-width: 1; shape-rendering: crispEdges; }
.group { transition: opacity 120ms; }
.dim .group { opacity: 0.45; }
.dim .group.on { opacity: 1; }
.hit { fill: transparent; }
.tooltip { position: absolute; z-index: 1; pointer-events: none; min-width: 120px; padding: 8px 10px;
  background: var(--color-background-primary); border: 0.5px solid var(--color-border-secondary);
  border-radius: var(--border-radius-md); box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);
  font-size: var(--font-text-xs-size); }
.tooltip[hidden] { display: none; }
.tooltip-title { margin-bottom: 4px; color: var(--color-text-secondary); }
.tooltip-row { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
.tooltip-row strong { font-variant-numeric: tabular-nums; }
.tooltip-row span { color: var(--color-text-secondary); }
.key { display: inline-block; flex: none; width: 12px; }
.key-line { height: 0; border-top: 2px solid; }
.key-ref { height: 0; border-top: 1.5px dashed var(--color-text-tertiary); }
.key-rect { height: 10px; border-radius: 2px; }
.key-s1 { border-color: var(--series-1); background: var(--series-1); }
.key-s2 { border-color: var(--series-2); background: var(--series-2); }
.key-line.key-s1, .key-line.key-s2 { background: none; }
.rows { display: grid; grid-template-columns: minmax(5.5em, 32%) 1fr auto; gap: 6px 10px; align-items: center; margin-top: 8px; }
.row-label { color: var(--color-text-secondary); overflow-wrap: anywhere; }
.row-track { display: block; height: 14px; }
.row-bar { display: block; height: 100%; min-width: 0; background: var(--series-1); border-radius: 0 4px 4px 0; }
.row-value, .budget-value { font-variant-numeric: tabular-nums; text-align: right; }
.budgets { display: grid; gap: 10px; margin-top: 8px; }
.budget-top { display: flex; justify-content: space-between; gap: 12px; }
.budget-label { color: var(--color-text-secondary); overflow-wrap: anywhere; }
.budget-value { color: var(--color-text-primary); white-space: nowrap; }
.meter { position: relative; height: 8px; margin-top: 4px; border-radius: 4px;
  background: color-mix(in srgb, var(--series-1) 22%, transparent); overflow: hidden; }
.meter-fill { position: absolute; inset: 0 auto 0 0; background: var(--series-1); border-radius: 4px; }
.budget.over .meter { background: color-mix(in srgb, var(--critical) 22%, transparent); }
.budget.over .meter-fill { background: var(--critical); }
.over-text { margin-top: 2px; color: var(--color-text-danger); font-size: var(--font-text-xs-size); }
.switch { display: inline-flex; margin-top: 12px; padding: 2px; gap: 2px; border-radius: var(--border-radius-md);
  background: var(--color-background-secondary); }
.switch button { min-height: 32px; padding: 4px 12px; border: 0; border-radius: 6px; background: transparent;
  color: var(--color-text-secondary); font: inherit; font-size: var(--font-text-xs-size); cursor: pointer; }
.switch button[aria-pressed="true"] { background: var(--color-background-primary); color: var(--color-text-primary);
  font-weight: var(--font-weight-semibold); }
table { width: 100%; margin-top: 8px; border-collapse: collapse; font-size: var(--font-text-xs-size); }
th, td { padding: 4px 6px; border-bottom: 0.5px solid var(--color-border-tertiary); text-align: right; font-variant-numeric: tabular-nums; }
th:first-child, td:first-child { text-align: left; }
th { color: var(--color-text-secondary); font-weight: var(--font-weight-normal); }
.message { color: var(--color-text-secondary); }
.skeleton { height: 220px; border-radius: var(--border-radius-md); background: var(--color-background-secondary); }
`;

/**
 * Plain browser JavaScript, no modules and no build step. Kept free of backticks and `${` so it
 * can sit in this template literal unescaped.
 */
const SCRIPT = String.raw`
(function () {
  "use strict";
  var SVG = "http://www.w3.org/2000/svg";
  var root = document.documentElement;
  var app = document.getElementById("app");
  var spec = null;
  var mode = "chart";
  var lastWidth = 0;
  var nextId = 1;
  var pending = {};

  // --- The MCP Apps conversation with the host, over postMessage --------------------------
  function send(message) { window.parent.postMessage(message, "*"); }
  function request(method, params) {
    var id = nextId++;
    send({ jsonrpc: "2.0", id: id, method: method, params: params });
    return new Promise(function (resolve, reject) { pending[id] = { resolve: resolve, reject: reject }; });
  }
  function notify(method, params) { send({ jsonrpc: "2.0", method: method, params: params || {} }); }

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var m = event.data;
    if (!m || m.jsonrpc !== "2.0") return;
    if (m.method === undefined && m.id !== undefined && pending[m.id]) {
      var waiting = pending[m.id];
      delete pending[m.id];
      if (m.error) waiting.reject(m.error); else waiting.resolve(m.result);
      return;
    }
    if (m.method === "ui/notifications/tool-result") onResult(m.params || {});
    else if (m.method === "ui/notifications/tool-cancelled") showMessage("The chart was cancelled.");
    else if (m.method === "ui/notifications/host-context-changed") applyContext(m.params);
    else if ((m.method === "ui/resource-teardown" || m.method === "ping") && m.id !== undefined) {
      send({ jsonrpc: "2.0", id: m.id, result: {} });
    }
  });

  function applyContext(context) {
    if (!context) return;
    if (context.theme === "light" || context.theme === "dark") {
      root.setAttribute("data-theme", context.theme);
      root.style.colorScheme = context.theme;
    }
    var styles = context.styles || {};
    var variables = styles.variables || {};
    Object.keys(variables).forEach(function (name) {
      if (name.indexOf("--") === 0 && typeof variables[name] === "string") root.style.setProperty(name, variables[name]);
    });
    if (styles.css && typeof styles.css.fonts === "string" && !document.getElementById("host-fonts")) {
      var fonts = document.createElement("style");
      fonts.id = "host-fonts";
      fonts.textContent = styles.css.fonts;
      document.head.appendChild(fonts);
    }
    var insets = context.safeAreaInsets;
    if (insets) {
      document.body.style.padding = [insets.top, insets.right, insets.bottom, insets.left]
        .map(function (n) { return (12 + (Number(n) || 0)) + "px"; }).join(" ");
    }
  }

  function onResult(result) {
    var data = result.structuredContent;
    if (result.isError || !data || !data.plot) {
      var text = (result.content || []).filter(function (c) { return c && c.type === "text"; }).map(function (c) { return c.text; }).join(" ");
      showMessage(text || "There is no chart to show.");
      return;
    }
    spec = data;
    render();
  }

  // The host sizes the frame to the page: tell it whenever the page's height changes.
  var ready = false, sizeQueued = false, sentW = 0, sentH = 0;
  function reportSize() {
    if (!ready || sizeQueued) return;
    sizeQueued = true;
    requestAnimationFrame(function () {
      sizeQueued = false;
      var previous = root.style.height;
      root.style.height = "max-content";
      var h = Math.ceil(root.getBoundingClientRect().height);
      root.style.height = previous;
      var w = Math.ceil(window.innerWidth);
      if (w !== sentW || h !== sentH) { sentW = w; sentH = h; notify("ui/notifications/size-changed", { width: w, height: h }); }
    });
  }

  // --- Formatting -----------------------------------------------------------------------
  function formatter(options) {
    try { return new Intl.NumberFormat(undefined, Object.assign({ style: "currency", currency: spec.currency, currencyDisplay: "narrowSymbol" }, options)); }
    catch (e) { return new Intl.NumberFormat(undefined, Object.assign({ maximumFractionDigits: 2 }, options, { style: "decimal" })); }
  }
  function money(cents) { return cents === null || cents === undefined ? "—" : formatter({}).format(cents / 100); }
  function axisMoney(cents, compact) {
    var options = compact ? { notation: "compact", maximumFractionDigits: 1 } : { maximumFractionDigits: 0, minimumFractionDigits: 0 };
    return formatter(options).format(cents / 100);
  }

  // --- Small DOM helpers (names are data: text nodes only) -------------------------------
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function svg(tag, attrs) {
    var node = document.createElementNS(SVG, tag);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    return node;
  }
  function showMessage(text) {
    app.replaceChildren(el("p", "message", text));
    reportSize();
  }
  function seriesClass(series, index) { return series.style === "reference" ? "ref" : (index === 0 ? "s1" : "s2"); }
  function keyFor(series, index, shape) {
    if (series.style === "reference") return el("span", "key key-ref");
    return el("span", "key key-" + shape + " key-" + (index === 0 ? "s1" : "s2"));
  }

  // --- Page -----------------------------------------------------------------------------
  function render() {
    if (!spec) return;
    lastWidth = app.clientWidth;
    var parts = [el("h1", "", spec.title), el("p", "subtitle", spec.subtitle)];
    if (spec.headline) {
      var hero = el("div", "hero");
      hero.appendChild(el("span", "hero-label", spec.headline.label));
      hero.appendChild(el("span", "hero-value", money(spec.headline.cents)));
      if (spec.headline.detail) hero.appendChild(el("span", "hero-detail", spec.headline.detail));
      parts.push(hero);
    }
    var plot = spec.plot;
    var drawn = plot.series ? plot.series.filter(function (s) { return s.style !== "reference"; }) : [];
    if (plot.series && plot.series.length > 1) {
      var legend = el("ul", "legend");
      legend.setAttribute("aria-hidden", "true");
      plot.series.forEach(function (s) {
        var item = el("li");
        item.appendChild(keyFor(s, drawn.indexOf(s), plot.form === "columns" ? "rect" : "line"));
        item.appendChild(document.createTextNode(s.name));
        legend.appendChild(item);
      });
      parts.push(legend);
    }
    parts.push(mode === "table" ? tableView() : chartView());
    if (spec.note) parts.push(el("p", "note", spec.note));
    parts.push(modeSwitch());
    app.replaceChildren.apply(app, parts);
    reportSize();
  }

  function modeSwitch() {
    var bar = el("div", "switch");
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "Show as");
    [["chart", "Chart"], ["table", "Table"]].forEach(function (pair) {
      var b = el("button", "", pair[1]);
      b.type = "button";
      b.setAttribute("aria-pressed", String(mode === pair[0]));
      b.addEventListener("click", function () { if (mode !== pair[0]) { mode = pair[0]; render(); } });
      bar.appendChild(b);
    });
    return bar;
  }

  function chartView() {
    var plot = spec.plot;
    if (plot.form === "bars") return barsView(plot.rows);
    if (plot.form === "budgets") return budgetsView(plot.rows);
    return xyView(plot);
  }

  function barsView(rows) {
    var max = Math.max.apply(null, rows.map(function (r) { return r.cents; }).concat([1]));
    var box = el("div", "rows");
    rows.forEach(function (r) {
      box.appendChild(el("span", "row-label", r.label));
      var track = el("span", "row-track");
      var bar = el("span", "row-bar");
      bar.style.width = Math.max(0, (r.cents / max) * 100) + "%";
      track.appendChild(bar);
      box.appendChild(track);
      box.appendChild(el("span", "row-value", money(r.cents)));
    });
    return box;
  }

  function budgetsView(rows) {
    var box = el("div", "budgets");
    rows.forEach(function (r) {
      var over = r.spentCents > r.limitCents;
      var item = el("div", over ? "budget over" : "budget");
      var top = el("div", "budget-top");
      top.appendChild(el("span", "budget-label", r.label));
      top.appendChild(el("span", "budget-value", money(r.spentCents) + " of " + money(r.limitCents)));
      item.appendChild(top);
      var meter = el("div", "meter");
      meter.setAttribute("role", "meter");
      meter.setAttribute("aria-label", r.label);
      meter.setAttribute("aria-valuemin", "0");
      meter.setAttribute("aria-valuemax", String(Math.max(r.limitCents, 0)));
      meter.setAttribute("aria-valuenow", String(Math.max(r.spentCents, 0)));
      var fill = el("span", "meter-fill");
      var share = r.limitCents > 0 ? r.spentCents / r.limitCents : (r.spentCents > 0 ? 1 : 0);
      fill.style.width = Math.min(1, Math.max(0, share)) * 100 + "%";
      meter.appendChild(fill);
      item.appendChild(meter);
      if (over) item.appendChild(el("div", "over-text", "⚠ Over by " + money(r.spentCents - r.limitCents)));
      box.appendChild(item);
    });
    return box;
  }

  function niceStep(span) {
    var raw = span / 4;
    var power = Math.pow(10, Math.floor(Math.log10(raw)));
    var unit = raw / power;
    return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10) * power;
  }

  function xyView(plot) {
    var columns = plot.form === "columns";
    var n = plot.labels.length;
    var values = [];
    plot.series.forEach(function (s) { s.values.forEach(function (v) { if (v !== null && v !== undefined) values.push(v); }); });
    var lo = Math.min.apply(null, values), hi = Math.max.apply(null, values);
    // Columns and spending grow from zero; a balance line need not.
    if (columns || spec.chart === "spending_pace") { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    if (hi === lo) { var pad = Math.max(100, Math.abs(hi) * 0.1); hi += pad; lo -= pad; }
    var step = niceStep(hi - lo);
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;
    var ticks = [];
    for (var t = lo; t <= hi + step / 2; t += step) ticks.push(Math.round(t));
    var compact = Math.max(Math.abs(lo), Math.abs(hi)) >= 1000000; // $10,000 in cents
    var tickText = ticks.map(function (v) { return axisMoney(v, compact); });

    var width = Math.max(240, app.clientWidth);
    var height = width < 420 ? 180 : 220;
    var left = 8 + 6.5 * Math.max.apply(null, tickText.map(function (s) { return s.length; }));
    var right = 10, top = 8, bottom = 24;
    var plotW = width - left - right, plotH = height - top - bottom;
    function y(v) { return top + plotH - ((v - lo) / (hi - lo)) * plotH; }
    var band = plotW / Math.max(n, 1);
    function x(i) { return columns ? left + band * (i + 0.5) : left + (n === 1 ? plotW / 2 : (plotW * i) / (n - 1)); }

    var chart = svg("svg", { width: width, height: height, viewBox: "0 0 " + width + " " + height, role: "img", tabindex: "0" });
    chart.setAttribute("aria-label", spec.title + ", " + spec.subtitle + ". Use the arrow keys to read each value, or switch to the table.");
    ticks.forEach(function (v, i) {
      chart.appendChild(svg("line", { class: v === 0 ? "axis" : "grid", x1: left, x2: width - right, y1: y(v), y2: y(v) }));
      var label = svg("text", { class: "tick", x: left - 6, y: y(v) + 4, "text-anchor": "end" });
      label.textContent = tickText[i];
      chart.appendChild(label);
    });
    if (lo !== 0) chart.appendChild(svg("line", { class: "axis", x1: left, x2: width - right, y1: top + plotH, y2: top + plotH }));

    // Axis labels, thinned so they never overlap.
    var widest = Math.max.apply(null, plot.labels.map(function (s) { return String(s).length; }).concat([1])) * 6.5 + 8;
    var every = Math.max(1, Math.ceil((widest * n) / plotW));
    plot.labels.forEach(function (text, i) {
      if (i % every !== 0) return;
      var label = svg("text", { class: "tick", x: x(i), y: height - 6, "text-anchor": "middle" });
      label.textContent = text;
      chart.appendChild(label);
    });

    var drawn = plot.series.filter(function (s) { return s.style !== "reference"; });
    var groups = [];
    if (columns) {
      var k = drawn.length;
      var barW = Math.max(2, Math.min(24, (band * 0.72 - (k - 1) * 2) / k));
      var groupW = k * barW + (k - 1) * 2;
      for (var i = 0; i < n; i++) {
        var g = svg("g", { class: "group" });
        drawn.forEach(function (s, j) {
          var v = s.values[i];
          if (v === null || v === undefined || v === 0) return;
          var x0 = x(i) - groupW / 2 + j * (barW + 2);
          g.appendChild(svg("path", { class: seriesClass(s, j), d: columnPath(x0, barW, y(0), y(v)) }));
        });
        chart.appendChild(g);
        groups.push(g);
      }
      plot.series.forEach(function (s) {
        if (s.style !== "reference") return;
        var d = "";
        s.values.forEach(function (v, i) {
          if (v === null || v === undefined) return;
          d += "M" + (x(i) - band / 2 + 2) + " " + y(v) + "H" + (x(i) + band / 2 - 2);
        });
        chart.appendChild(svg("path", { class: "ref", d: d }));
      });
    } else {
      plot.series.forEach(function (s, j) {
        var d = "", open = false, last = -1;
        s.values.forEach(function (v, i) {
          if (v === null || v === undefined) { open = false; return; }
          d += (open ? "L" : "M") + x(i) + " " + y(v);
          open = true;
          last = i;
        });
        chart.appendChild(svg("path", { class: s.style === "reference" ? "ref" : "line " + seriesClass(s, drawn.indexOf(s)), d: d }));
        if (s.style !== "reference" && last >= 0) {
          chart.appendChild(svg("circle", { class: "dot " + seriesClass(s, drawn.indexOf(s)), cx: x(last), cy: y(s.values[last]), r: 4 }));
        }
      });
    }

    // Hover, touch and arrow keys all land on one index; the tooltip names every series there.
    var holder = el("div", "plot");
    var tip = el("div", "tooltip");
    tip.hidden = true;
    var cross = columns ? null : svg("line", { class: "crosshair", y1: top, y2: top + plotH, visibility: "hidden" });
    var marks = svg("g");
    if (cross) chart.appendChild(cross);
    chart.appendChild(marks);
    var current = -1;
    function show(i) {
      if (i < 0 || i >= n) return hide();
      current = i;
      if (columns) {
        chart.classList.add("dim");
        groups.forEach(function (g, gi) { g.classList.toggle("on", gi === i); });
      } else {
        cross.setAttribute("x1", x(i));
        cross.setAttribute("x2", x(i));
        cross.setAttribute("visibility", "visible");
        marks.replaceChildren();
        plot.series.forEach(function (s) {
          var v = s.values[i];
          if (s.style === "reference" || v === null || v === undefined) return;
          marks.appendChild(svg("circle", { class: "dot " + seriesClass(s, drawn.indexOf(s)), cx: x(i), cy: y(v), r: 4 }));
        });
      }
      tip.replaceChildren(el("div", "tooltip-title", plot.fullLabels[i] || plot.labels[i]));
      plot.series.forEach(function (s) {
        var row = el("div", "tooltip-row");
        row.appendChild(keyFor(s, drawn.indexOf(s), "line"));
        row.appendChild(el("strong", "", money(s.values[i])));
        row.appendChild(el("span", "", s.name));
        tip.appendChild(row);
      });
      tip.hidden = false;
      var tipW = tip.offsetWidth;
      var at = x(i) + 12;
      if (at + tipW > width) at = Math.max(0, x(i) - 12 - tipW);
      tip.style.left = at + "px";
      tip.style.top = top + "px";
    }
    function hide() {
      current = -1;
      tip.hidden = true;
      chart.classList.remove("dim");
      if (cross) cross.setAttribute("visibility", "hidden");
      marks.replaceChildren();
    }
    function indexAt(clientX) {
      var box = chart.getBoundingClientRect();
      var px = clientX - box.left;
      if (columns) return Math.min(n - 1, Math.max(0, Math.floor((px - left) / band)));
      return n === 1 ? 0 : Math.min(n - 1, Math.max(0, Math.round(((px - left) / plotW) * (n - 1))));
    }
    var hit = svg("rect", { class: "hit", x: left, y: top, width: plotW, height: plotH });
    chart.appendChild(hit);
    chart.addEventListener("pointermove", function (e) { show(indexAt(e.clientX)); });
    chart.addEventListener("pointerdown", function (e) { show(indexAt(e.clientX)); });
    chart.addEventListener("pointerleave", function (e) { if (e.pointerType === "mouse") hide(); });
    chart.addEventListener("blur", hide);
    chart.addEventListener("keydown", function (e) {
      if (e.key === "ArrowRight") { show(current < 0 ? 0 : Math.min(n - 1, current + 1)); e.preventDefault(); }
      else if (e.key === "ArrowLeft") { show(current < 0 ? n - 1 : Math.max(0, current - 1)); e.preventDefault(); }
      else if (e.key === "Escape") hide();
    });
    holder.appendChild(chart);
    holder.appendChild(tip);
    return holder;
  }

  // A column grows from the baseline, square there, with 4px rounded at its data end.
  function columnPath(x0, w, base, end) {
    var h = Math.abs(base - end);
    var r = Math.min(4, w / 2, h);
    if (end <= base) {
      return "M" + x0 + " " + base + "V" + (end + r) + "Q" + x0 + " " + end + " " + (x0 + r) + " " + end +
        "H" + (x0 + w - r) + "Q" + (x0 + w) + " " + end + " " + (x0 + w) + " " + (end + r) + "V" + base + "Z";
    }
    return "M" + x0 + " " + base + "V" + (end - r) + "Q" + x0 + " " + end + " " + (x0 + r) + " " + end +
      "H" + (x0 + w - r) + "Q" + (x0 + w) + " " + end + " " + (x0 + w) + " " + (end - r) + "V" + base + "Z";
  }

  function tableView() {
    var plot = spec.plot;
    var table = el("table");
    var head = el("tr");
    var rows = [];
    if (plot.form === "bars") {
      ["", "Amount"].forEach(function (h) { head.appendChild(el("th", "", h)); });
      rows = plot.rows.map(function (r) { return [r.label, money(r.cents)]; });
    } else if (plot.form === "budgets") {
      ["", "Spent", "Budget"].forEach(function (h) { head.appendChild(el("th", "", h)); });
      rows = plot.rows.map(function (r) { return [r.label, money(r.spentCents), money(r.limitCents)]; });
    } else {
      head.appendChild(el("th", "", ""));
      plot.series.forEach(function (s) { head.appendChild(el("th", "", s.name)); });
      rows = plot.labels.map(function (label, i) {
        return [plot.fullLabels[i] || label].concat(plot.series.map(function (s) { return money(s.values[i]); }));
      });
    }
    var thead = el("thead");
    thead.appendChild(head);
    table.appendChild(thead);
    var body = el("tbody");
    rows.forEach(function (cells) {
      var tr = el("tr");
      cells.forEach(function (c) { tr.appendChild(el("td", "", c)); });
      body.appendChild(tr);
    });
    table.appendChild(body);
    return table;
  }

  // --- Start --------------------------------------------------------------------------
  new ResizeObserver(function () {
    reportSize();
    if (spec && mode === "chart" && app.clientWidth !== lastWidth && (spec.plot.form === "lines" || spec.plot.form === "columns")) render();
  }).observe(document.body);
  request("ui/initialize", {
    appInfo: { name: "finance-tracker-chart", version: "1.0.0" },
    appCapabilities: { availableDisplayModes: ["inline"] },
    protocolVersion: "2026-01-26"
  }).then(function (result) {
    applyContext(result && result.hostContext);
    notify("ui/notifications/initialized");
    ready = true;
    reportSize();
  }, function () {
    showMessage("This app can't show the chart.");
  });
})();
`;

export const CHART_VIEW_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Finance Tracker chart</title>
<style>${STYLE}</style>
</head>
<body>
<main id="app" aria-live="polite"><div class="skeleton" aria-label="Loading the chart"></div></main>
<script>${SCRIPT}</script>
</body>
</html>
`;
