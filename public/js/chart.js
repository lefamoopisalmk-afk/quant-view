// One chart: candles + volume + any number of indicators, drawings, compare symbols, replay and live data.
import {
  api,
  fmtPrice,
  fmtPct,
  esc,
  ticker,
  displayTicker,
  exchange,
} from "./api.js";
import { BY_ID, compute, periodKey } from "../lib/indicators.js";
import {
  parseTf,
  isIntraday,
  heikinAshi,
  renko,
  lineBreak,
  rangeBars,
  kagi,
  pointFigure,
  barCountdown,
} from "../lib/series.js";
import {
  DrawingLayer,
  TOOL_BY_ID,
  constrain45,
  createPositionDrawing,
  movePositionHandle,
  moveRectangleHandle,
  snapToOHLC,
  withPositionTarget,
} from "./drawings.js";
import { bindDrawingPlacement, distinctDrawingPoint } from "./drawing-input.js";
import { VolumeProfile, SessionVolumeProfile, RangeVolumeProfile } from "./volume-profile.js";
import { chartLook } from "../lib/look.js";
import { viewRange, shouldSetView } from "../lib/view.js";
import { BandFill } from "../lib/band-fill.js";
import { OrderFlowLayer } from "./order-flow.js";
import { ChartNavigation } from "./chart-navigation.js";
import { replayFollowOffset, replayFollowRange } from "../lib/chart-navigation.js";
import { GOLD_SYMBOL } from "../lib/default-state.js";

const LW = window.LightweightCharts;

export const CHART_TYPES = [
  ["candles", "Candles"],
  ["hollow", "Hollow candles"],
  ["bars", "Bars"],
  ["heikin", "Heikin Ashi"],
  ["line", "Line"],
  ["linemarkers", "Line with markers"],
  ["step", "Step line"],
  ["area", "Area"],
  ["baseline", "Baseline"],
  ["columns", "Columns"],
  ["renko", "Renko"],
  ["linebreak", "Line break"],
  ["range", "Range bars"],
  ["kagi", "Kagi"],
  ["pnf", "Point & figure"],
];
// Chart types built from price alone, with no meaningful volume per bar.
const PRICE_ONLY = ["renko", "linebreak", "kagi", "pnf"];
const BINANCE_WS_TF = {
  "1s": "1s",
  "1m": "1m",
  "3m": "3m",
  "5m": "5m",
  "15m": "15m",
  "30m": "30m",
  "1h": "1h",
  "2h": "2h",
  "4h": "4h",
  "6h": "6h",
  "8h": "8h",
  "12h": "12h",
  "1D": "1d",
  "3D": "3d",
  "1W": "1w",
  "1M": "1M",
};
const ICON = {
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};
const css = (name) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();
let uidSeq = 0;
export const newUid = () =>
  `i${Date.now().toString(36)}${(uidSeq++).toString(36)}`;

// A chart line can't skip a blank point: it joins the neighbours. A segment takes the colour of
// the point it starts from, so hiding a gap means making the point before it transparent and
// parking the gap's points (invisibly) at the next real value.
const CLEAR = "rgba(0,0,0,0)";
function lineData(vals, breaks, timeAt, n) {
  const out = [];
  const next = new Array(vals.length);
  let nv = NaN;
  for (let i = vals.length - 1; i >= 0; i--) { if (Number.isFinite(vals[i])) nv = vals[i]; next[i] = nv; }
  let started = false;
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i], time = timeAt(i);
    if (!Number.isFinite(v)) {
      if (i >= n) continue;
      out.push(started && Number.isFinite(next[i]) ? { time, value: next[i], color: CLEAR } : { time });
      continue;
    }
    started = true;
    const gapAhead = i + 1 < vals.length && (!Number.isFinite(vals[i + 1]) || breaks?.[i + 1]);
    out.push(gapAhead ? { time, value: v, color: CLEAR } : { time, value: v });
  }
  return out;
}
function histData(vals, colors, timeAt, n) {
  const out = [];
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i];
    if (i >= n && !Number.isFinite(v)) continue;
    if (!Number.isFinite(v)) out.push({ time: timeAt(i) });
    else out.push(colors ? { time: timeAt(i), value: v, color: colors[i] } : { time: timeAt(i), value: v });
  }
  return out;
}

// Higher-timeframe values onto chart bars. A chart bar sees a higher-timeframe bar only once that
// bar has finished, except inside the newest one, where it shows the still-forming value (as
// TradingView does in real time).
function mapToChart(res, hb, htf, cb, ctf) {
  const hSec = parseTf(htf).seconds, cSec = parseTf(ctf).seconds;
  const end = (j) => (j + 1 < hb.length ? hb[j + 1].time : hb[j].time + hSec);
  const idx = new Array(cb.length).fill(-1);
  let j = -1;
  for (let i = 0; i < cb.length; i++) {
    const cEnd = cb[i].time + cSec;
    while (j + 1 < hb.length && end(j + 1) <= cEnd) j++;
    idx[i] = j + 1 === hb.length - 1 && cb[i].time >= hb[hb.length - 1].time ? hb.length - 1 : j;
  }
  const out = {};
  for (const [k, v] of Object.entries(res)) {
    if (k === "markers") continue;
    out[k] = Array.isArray(v) && v.length >= hb.length ? idx.map((x) => (x >= 0 ? v[x] : NaN)) : v;
  }
  return out;
}

export class ChartPane {
  constructor(app, el, cfg) {
    this.app = app;
    this.el = el;
    this.cfg = {
      symbol: GOLD_SYMBOL,
      tf: "1D",
      type: "candles",
      indicators: [],
      compare: [],
      log: false,
      ...cfg,
    };
    this.bars = [];
    this.shown = [];
    this.times = [];
    this.indSeries = new Map();
    this.indResults = {};
    this.compareSeries = new Map();
    this.extraMarkers = [];
    this.replay = null;
    el.innerHTML =
      '<div class="chart"></div><div class="legend"></div><div class="pane-msg hidden"></div><div class="bar-countdown hidden"></div>' +
      '<div class="chart-credit"><button type="button" class="chart-credit-toggle" aria-label="Quant View" aria-expanded="true" title="Show or hide Quant View name"><img src="/quant-view-logo.png" alt="" width="24" height="24"><span>Quant View</span></button></div>' +
      '<div class="pane-timeframe-control"><select class="pane-timeframe" aria-label="Chart timeframe"></select></div>';
    this.chartEl = el.querySelector(".chart");
    this.legendEl = el.querySelector(".legend");
    this.msgEl = el.querySelector(".pane-msg");
    this.countEl = el.querySelector(".bar-countdown");
    const credit = el.querySelector(".chart-credit-toggle");
    const setCredit = (button, expanded) => {
      button.setAttribute("aria-expanded", String(expanded));
      button.querySelector("span").hidden = !expanded;
    };
    let expanded = true;
    try { expanded = localStorage.getItem("qt-chart-credit-expanded") !== "false"; } catch { /* storage off */ }
    setCredit(credit, expanded);
    credit.onclick = () => {
      const next = credit.getAttribute("aria-expanded") !== "true";
      document.querySelectorAll(".chart-credit-toggle").forEach((button) => setCredit(button, next));
      try { localStorage.setItem("qt-chart-credit-expanded", String(next)); } catch { /* storage off */ }
    };
    this.countTimer = setInterval(() => this.tickCountdown(), 1000);
    this.createChart();
    this.navigation = new ChartNavigation(this.el, this.chartEl, {
      getScale: () => this.chart.timeScale(),
      canNavigate: () => this.app.tool === "cursor",
      manual: () => this.pauseReplayFollow(),
      adjustFollow: (range) => this.adjustReplayFollow(range),
      getPriceScale: () => this.chart.priceScale("right"),
      getPaneHeight: () => this.chart.panes()[0]?.getHeight() || this.chartEl.clientHeight,
      isLogarithmic: () => !!this.cfg.log,
      reset: () => {
        this.chart.priceScale("right").applyOptions({ autoScale: true });
        if (!this.shown.length) return null;
        const range = viewRange(this.shown.length, { reset: true, centre: this.app.settings.centreLast || 0 });
        this.chart.timeScale().setVisibleLogicalRange(range);
        return range;
      },
    });
    this.setupDrawingSelectionTools();
    this.timeframeSelect = el.querySelector(".pane-timeframe");
    this.timeframeSelect.addEventListener("change", (event) => {
      this.app.setActive(this);
      this.app.setTf(event.target.value, this);
    });
    el.addEventListener("pointerdown", (event) => {
      if (event.isPrimary) app.setActive(this);
    }, true);
  }

  setupDrawingSelectionTools() {
    const tools = document.createElement("div");
    tools.className = "drawing-selection-tools";
    tools.hidden = true;
    tools.innerHTML = '<button type="button" data-settings title="Drawing settings">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM9 3l-1 3-3 1-2 4 2 2 1 4 4 3 3-1 4 1 3-4-1-3 2-3-2-4-4-1-2-2z"/></svg><span>Settings</span></button>' +
      '<button type="button" data-lock title="Lock drawing" aria-label="Lock drawing" aria-pressed="false">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5z"/></svg><span>Lock</span></button>' +
      '<button type="button" data-delete title="Delete selected drawing (Delete)" aria-label="Delete selected drawing">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>' +
      '<span>Delete drawing</span></button>';
    tools.querySelector("[data-settings]").addEventListener("click", () => {
      if (this.drawings.selected) this.app.openDrawingSettings(this, this.drawings.selected);
    });
    tools.querySelector("[data-lock]").addEventListener("click", () => {
      const drawing = this.drawings.selected;
      if (!drawing) return;
      drawing.locked = !drawing.locked;
      this.onDrawingSelectionChanged(drawing);
      this.drawings.update();
      this.app.saveDrawings(this.cfg.symbol, this.drawings.items);
    });
    tools.querySelector("[data-delete]").addEventListener("click", () => {
      this.app.setActive(this);
      this.deleteSelectedDrawing();
    });
    this.el.append(tools);
    this.selectionTools = tools;
    this.onDrawingSelectionChanged(this.drawings.selected);
  }

  onDrawingSelectionChanged(drawing) {
    if (this.selectionTools) this.selectionTools.hidden = !drawing;
    const lock = this.selectionTools?.querySelector("[data-lock]");
    if (lock) {
      const locked = !!drawing?.locked;
      lock.title = locked ? "Unlock drawing" : "Lock drawing";
      lock.setAttribute("aria-label", lock.title);
      lock.setAttribute("aria-pressed", String(locked));
      lock.querySelector("span").textContent = locked ? "Unlock" : "Lock";
      lock.querySelector("path").setAttribute("d", locked
        ? "M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5z"
        : "M7 10V7a5 5 0 0 1 9.2-2.8M5 10h14v11H5z");
    }
    this.updateTimeAxisHighlight();
  }

  isCandlestickAt(clientX, clientY) {
    if (this.cfg.type !== "candles" || !this.shown?.length) return false;
    const rect = this.chartEl.getBoundingClientRect();
    const x = clientX - rect.left, y = clientY - rect.top;
    const scale = this.chart.timeScale();
    const height = this.chart.panes()[0]?.getHeight() || rect.height;
    if (x < 0 || x > scale.width() || y < 0 || y > height) return false;
    let index = -1, center = null, distance = Infinity;
    for (let i = 0; i < this.shown.length; i++) {
      const xAt = scale.timeToCoordinate(this.toChart(this.shown[i].time));
      if (!Number.isFinite(xAt)) continue;
      const d = Math.abs(x - xAt);
      if (d < distance) { index = i; center = xAt; distance = d; }
    }
    if (index < 0) return false;
    const bar = this.shown[index];
    const spacing = [index - 1, index + 1]
      .filter((i) => i >= 0 && i < this.shown.length)
      .map((i) => scale.timeToCoordinate(this.toChart(this.shown[i].time)))
      .filter(Number.isFinite)
      .map((xAt) => Math.abs(xAt - center))
      .filter((distance) => distance > 0);
    const halfWidth = Math.max(3, Math.min(18, (spacing.length ? Math.min(...spacing) : 8) * 0.48));
    const high = this.main.priceToCoordinate(bar.high), low = this.main.priceToCoordinate(bar.low);
    return Number.isFinite(high) && Number.isFinite(low) && Math.abs(x - center) <= halfWidth &&
      y >= Math.min(high, low) - 5 && y <= Math.max(high, low) + 5;
  }

  // ---------- setup ----------
  look() {
    return chartLook(this.app.settings.look, { up: css("--up"), down: css("--down"), bg: css("--bg") });
  }

  candleStyleOptions() {
    const L = this.look();
    const saved = this.cfg.candleStyle || {};
    const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value || "") ? value : fallback;
    return {
      upColor: color(saved.upColor, L.up),
      downColor: color(saved.downColor, L.down),
      wickUpColor: color(saved.wickUpColor, L.up),
      wickDownColor: color(saved.wickDownColor, L.down),
      borderUpColor: color(saved.borderUpColor, L.up),
      borderDownColor: color(saved.borderDownColor, L.down),
      wickVisible: typeof saved.wickVisible === "boolean" ? saved.wickVisible : L.wicks,
      borderVisible: typeof saved.borderVisible === "boolean" ? saved.borderVisible : L.borders,
    };
  }

  themeOptions() {
    const L = this.look();
    return {
      layout: {
        background: { type: "solid", color: L.bg },
        textColor: css("--text"),
        fontSize: 11,
        panes: {
          separatorColor: css("--border"),
          separatorHoverColor: css("--accent-soft"),
          enableResize: true,
        },
      },
      grid: {
        vertLines: { color: css("--grid"), visible: L.vertGrid },
        horzLines: { color: css("--grid"), visible: L.horzGrid },
      },
      rightPriceScale: { borderColor: css("--border") },
      timeScale: { borderColor: css("--border") },
    };
  }

  createChart() {
    const theme = this.themeOptions();
    this.chart = LW.createChart(this.chartEl, {
      autoSize: true,
      ...theme,
      layout: { ...theme.layout, attributionLogo: false },
      crosshair: { mode: LW.CrosshairMode.Normal },
      timeScale: {
        borderColor: css("--border"),
        rightOffset: 8,
        timeVisible: true,
        secondsVisible: false,
      },
      localization: { priceFormatter: (p) => fmtPrice(p) },
    });
    this.chart.subscribeCrosshairMove((p) => this.onCrosshair(p));
    this.chart.subscribeClick((p) => {
      if (this.app.tool === "cursor") this.onClick(p);
    });
    this.unbindDrawingPlacement?.();
    this.unbindDrawingPlacement = bindDrawingPlacement(this.chartEl, {
      getTool: () => this.app.tool,
      getPoint: (event) => {
        const r = this.chartEl.getBoundingClientRect();
        const x = event.clientX - r.left, y = event.clientY - r.top;
        if (x < 0 || x > this.chart.timeScale().width() ||
            y < 0 || y > this.chart.panes()[0].getHeight()) return null;
        return { point: { x, y }, logical: this.chart.timeScale().coordinateToLogical(x),
          paneIndex: 0, mods: event };
      },
      place: (point) => {
        this.app.setActive(this);
        this.onClick(point);
      },
      preview: (point) => this.previewDrawing(point),
      isPathActive: () => this.drawings?.temp?.type === "path",
      finishPath: () => { if (!this.finishPath()) this.cancelPath(); },
    });
    this.chartEl.addEventListener("mousemove", (e) => (this.mods = e), true);
    this.chartEl.addEventListener("pointerdown", (e) => this.startDrag(e), true);
    for (const type of ["touchstart", "touchmove"]) {
      this.chartEl.addEventListener(type, (e) => {
        if (this.drawingTouchPointerId == null && this.chartSettingsTouchPointerId == null) return;
        e.preventDefault();
        e.stopImmediatePropagation();
      }, { capture: true, passive: false });
    }
    this.chartEl.addEventListener("pointerleave", () => this.drawings.setHovered(null));
    const selectAtEvent = (e) => {
      const r = this.chartEl.getBoundingClientRect();
      const item = this.drawings.hitTest(e.clientX - r.left, e.clientY - r.top);
      if (!item) return null;
      this.app.setActive(this);
      this.drawings.selected = item;
      this.drawings.update();
      return item;
    };
    let chartTap = null;
    let chartTouchCandidate = null;
    this.chartEl.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "touch" || this.app.tool !== "cursor" || e.button !== 0) {
        chartTap = null;
        return;
      }
      const now = performance.now();
      const maybeDouble = chartTap && now - chartTap.time < 450 &&
        Math.hypot(e.clientX - chartTap.x, e.clientY - chartTap.y) < 24;
      const rect = this.chartEl.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      const onPriceScale = x > this.chart.timeScale().width();
      const onDrawing = !!this.drawings.hitTest(x, y);
      const onCandle = !!maybeDouble && this.isCandlestickAt(e.clientX, e.clientY);
      chartTouchCandidate = {
        pointerId: e.pointerId, x: e.clientX, y: e.clientY,
        maybeDouble: !!maybeDouble, canOpenSettings: !!(onPriceScale || onDrawing || onCandle), moved: false,
      };
      if (maybeDouble && chartTouchCandidate.canOpenSettings) {
        this.chartSettingsTouchPointerId = e.pointerId;
        e.preventDefault();
        e.stopImmediatePropagation();
        this.chartEl.setPointerCapture?.(e.pointerId);
      }
    }, true);
    this.chartEl.addEventListener("pointermove", (e) => {
      const candidate = chartTouchCandidate;
      if (!candidate || candidate.pointerId !== e.pointerId) return;
      if (Math.hypot(e.clientX - candidate.x, e.clientY - candidate.y) >= 6) candidate.moved = true;
    }, true);
    this.chartEl.addEventListener("pointerup", (e) => {
      const candidate = chartTouchCandidate;
      if (!candidate || candidate.pointerId !== e.pointerId) return;
      chartTouchCandidate = null;
      this.chartSettingsTouchPointerId = null;
      if (candidate.maybeDouble && !candidate.moved) {
        const chartRect = this.chartEl.getBoundingClientRect();
        if (e.clientX - chartRect.left > this.chart.timeScale().width()) {
          chartTap = null;
          e.preventDefault();
          e.stopPropagation();
          this.navigation?.act("reset");
          return;
        }
        const item = selectAtEvent(e);
        const onCandle = this.isCandlestickAt(e.clientX, e.clientY);
        if (item || onCandle) {
          chartTap = null;
          e.preventDefault();
          e.stopPropagation();
          this.mobileSettingsOpenedAt = performance.now();
          if (item) this.app.openDrawingSettings(this, item);
          else this.app.openCandlestickSettings(this);
        } else chartTap = null;
      } else {
        chartTap = candidate.moved ? null : { time: performance.now(), x: e.clientX, y: e.clientY };
      }
    }, true);
    this.chartEl.addEventListener("pointercancel", (e) => {
      if (chartTouchCandidate?.pointerId !== e.pointerId) return;
      chartTouchCandidate = null;
      this.chartSettingsTouchPointerId = null;
      chartTap = null;
    }, true);
    this.chartEl.addEventListener("dblclick", (e) => {
      if (this.app.tool !== "cursor") return;
      if (this.mobileSettingsOpenedAt && performance.now() - this.mobileSettingsOpenedAt < 600) return;
      const chartRect = this.chartEl.getBoundingClientRect();
      if (e.clientX - chartRect.left > this.chart.timeScale().width()) {
        e.preventDefault();
        e.stopPropagation();
        this.navigation?.act("reset");
        return;
      }
      const item = selectAtEvent(e);
      if (!item && !this.isCandlestickAt(e.clientX, e.clientY)) return;
      e.preventDefault();
      e.stopPropagation();
      if (item) this.app.openDrawingSettings(this, item);
      else this.app.openCandlestickSettings(this);
    }, true);
    this.chartEl.addEventListener("contextmenu", (e) => {
      if (this.app.tool === "cursor" && selectAtEvent(e)) e.preventDefault();
    });
    this.drawings = new DrawingLayer(this);
    this.makeMainSeries();
    this.setupPriceScaleActions();
    this.setupTimeAxisHighlights();
  }

  setupTimeAxisHighlights() {
    const highlight = document.createElement("div");
    highlight.className = "time-axis-highlight-layer";
    highlight.hidden = true;
    this.el.append(highlight);
    this.timeAxisHighlightEl = highlight;
    this.timeAxisRangeHandler = () => this.updateTimeAxisHighlight();
    this.chart.timeScale().subscribeVisibleLogicalRangeChange(this.timeAxisRangeHandler);
    if (typeof ResizeObserver === "function") {
      this.timeAxisResizeObserver = new ResizeObserver(() => this.updateTimeAxisHighlight());
      this.timeAxisResizeObserver.observe(this.el);
    }
  }

  updateTimeAxisHighlight() {
    const highlight = this.timeAxisHighlightEl;
    if (!highlight || !this.drawings) return;
    const plotWidth = this.chart.timeScale().width();
    const markers = [
      ...this.drawings.items
        .filter((drawing) => drawing.type === "vline" && drawing.points?.length)
        .map((drawing) => ({ time: drawing.points[0].time, color: drawing.color })),
      ...(this.drawings.indicatorVerticals || []).map((line) => ({ ...line })),
    ].map((marker) => ({ ...marker, x: this.timeToX(marker.time) }))
      .filter((marker) => Number.isFinite(marker.x) && marker.x >= 0 && marker.x <= plotWidth)
      .sort((a, b) => a.x - b.x || String(a.label || "").localeCompare(String(b.label || "")));
    if (!markers.length) {
      highlight.hidden = true;
      highlight.replaceChildren();
      return;
    }
    const utc = !!this.app.settings.utc;
    if (!this.timeAxisFormatters || this.timeAxisFormatters.utc !== utc) {
      const timeZone = utc ? "UTC" : undefined;
      this.timeAxisFormatters = {
        utc,
        day: new Intl.DateTimeFormat(undefined, {
          weekday: "short", month: "short", day: "numeric", timeZone,
        }),
        time: new Intl.DateTimeFormat(undefined, {
          hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone,
        }),
      };
    }
    highlight.innerHTML = markers.map((marker) => {
      const date = new Date(marker.time * 1000);
      const day = this.timeAxisFormatters.day.format(date);
      const time = this.timeAxisFormatters.time.format(date);
      return `<div class="time-axis-label" style="--time-axis-marker:${esc(marker.color || css("--accent"))}">` +
        (marker.label ? `<span class="time-axis-zone">${esc(marker.label)}</span>` : "") +
        `<span class="time-axis-day">${esc(day)}</span><span class="time-axis-time">${esc(time)}</span></div>`;
    }).join("");
    highlight.hidden = false;
    const laneEnds = [];
    [...highlight.children].forEach((label, index) => {
      const marker = markers[index];
      label.style.maxWidth = `${Math.max(40, Math.min(280, plotWidth - 8))}px`;
      const width = label.getBoundingClientRect().width;
      const left = Math.max(0, Math.min(plotWidth - width, marker.x - width / 2));
      let lane = laneEnds.findIndex((end) => left >= end + 3);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = left + width;
      label.style.left = `${left}px`;
      label.style.bottom = `${2 + lane * 20}px`;
    });
    highlight.style.height = `${Math.max(24, laneEnds.length * 20 + 4)}px`;
  }

  setupPriceScaleActions() {
    const add = document.createElement("button");
    add.type = "button";
    add.className = "price-scale-add";
    add.setAttribute("aria-label", "Add price action");
    add.textContent = "+";
    add.hidden = true;
    const menu = document.createElement("div");
    menu.className = "price-scale-menu hidden";
    menu.setAttribute("role", "menu");
    const alarmTag = document.createElement("div");
    alarmTag.className = "chart-alarm-tag";
    alarmTag.hidden = true;
    this.el.append(add, menu, alarmTag);
    this.priceScaleAdd = add;
    this.priceScaleMenu = menu;
    this.alarmTagEl = alarmTag;
    this.chartEl.addEventListener("pointermove", (event) => {
      const rect = this.chartEl.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const paneHeight = this.chart.panes()[0]?.getHeight() || rect.height;
      this.updateAlarmHover(y, paneHeight);
      if (this.app.tool !== "cursor" || x < 0 || x > rect.width) {
        this.hidePriceScaleAction();
        return;
      }
      this.showPriceScaleActionAt(y);
    }, true);
    this.chartEl.addEventListener("pointerleave", (event) => {
      if (add.contains(event.relatedTarget) || menu.contains(event.relatedTarget) || alarmTag.contains(event.relatedTarget)) return;
      if (!this.coarsePointer()) this.hidePriceScaleAction();
      alarmTag.hidden = true;
    });
    add.addEventListener("pointerdown", (event) => { event.stopPropagation(); });
    add.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!Number.isFinite(this.scaleActionPrice)) return;
      if (this.coarsePointer()) {
        this.addHorizontalLineAtPrice(this.scaleActionPrice);
        this.hidePriceScaleAction();
        return;
      }
      const r = this.el.getBoundingClientRect();
      const y = Number.parseFloat(add.style.top) || 0;
      const label = this.scaleActionPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      menu.innerHTML = `<button type="button" role="menuitem" data-scale-action="horizontal">Draw horizontal line at ${label}</button>`;
      menu.classList.remove("hidden");
      const menuHeight = menu.offsetHeight || 172;
      menu.style.top = `${Math.max(6, Math.min(r.height - menuHeight - 6, y + 18))}px`;
      add.hidden = true;
    });
    menu.addEventListener("pointerdown", (event) => { event.stopPropagation(); });
    alarmTag.addEventListener("pointerdown", (event) => { event.stopPropagation(); });
    alarmTag.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-delete-alarm]");
      if (!button) return;
      button.disabled = true;
      try {
        await api.del(`/api/alerts/${encodeURIComponent(button.dataset.deleteAlarm)}`);
        alarmTag.hidden = true;
        await this.app.refreshChartAlerts();
      } catch {
        button.disabled = false;
      }
    });
    menu.addEventListener("click", (event) => {
      const action = event.target.closest("[data-scale-action]")?.dataset.scaleAction;
      if (!action) return;
      const price = this.scaleActionPrice;
      this.hidePriceScaleAction();
      this.app.setActive(this);
      if (action !== "horizontal") return;
      this.addHorizontalLineAtPrice(price);
    });
    this.closeScaleMenuHandler = (event) => {
      if (event.target !== add && !add.contains(event.target) && !menu.contains(event.target))
        this.hidePriceScaleAction();
    };
    document.addEventListener("pointerdown", this.closeScaleMenuHandler);
  }

  coarsePointer() {
    return typeof matchMedia === "function" && matchMedia("(hover: none), (pointer: coarse)").matches;
  }

  showPriceScaleActionAt(y) {
    const add = this.priceScaleAdd;
    const rect = this.chartEl.getBoundingClientRect();
    const paneHeight = this.chart.panes()[0]?.getHeight() || rect.height;
    const price = this.main?.coordinateToPrice(y);
    if (!add || !Number.isFinite(y) || y < 0 || y > paneHeight || !Number.isFinite(price)) {
      this.hidePriceScaleAction();
      return;
    }
    const plotWidth = this.chart.timeScale().width();
    this.scaleActionPrice = Math.round(price * 100) / 100;
    const size = this.coarsePointer() ? 32 : 20;
    add.style.left = `${Math.max(0, plotWidth - size - 6)}px`;
    add.style.top = `${Math.max(0, Math.min(rect.height - size - 2, y - size / 2))}px`;
    add.title = `Add a horizontal line at ${this.scaleActionPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    add.classList.toggle("touch-action", this.coarsePointer());
    add.hidden = false;
    clearTimeout(this.priceActionTimer);
    this.priceActionTimer = this.coarsePointer()
      ? setTimeout(() => this.hidePriceScaleAction(), 2000)
      : null;
  }

  hidePriceScaleAction() {
    clearTimeout(this.priceActionTimer);
    this.priceActionTimer = null;
    if (this.priceScaleAdd) {
      this.priceScaleAdd.hidden = true;
      this.priceScaleAdd.classList.remove("touch-action");
    }
    this.priceScaleMenu?.classList.add("hidden");
  }

  addHorizontalLineAtPrice(price) {
    if (!Number.isFinite(price)) return false;
    const item = {
      id: newUid(), type: "hline", color: css("--accent"),
      points: [{ time: this.shown.at(-1)?.time ?? this.bars.at(-1)?.time ?? 0, price }],
    };
    this.drawings.items.push(item);
    this.drawings.selected = item;
    this.drawings.update();
    this.app.saveDrawings(this.cfg.symbol, this.drawings.items);
    return true;
  }

  updateAlarmHover(y, paneHeight) {
    const tag = this.alarmTagEl;
    if (!tag || this.app.tool !== "cursor" || y < 0 || y > paneHeight) {
      if (tag) tag.hidden = true;
      return;
    }
    const hit = (this.drawings.alerts || [])
      .map((alert) => ({ alert, y: this.main?.priceToCoordinate(alert.price) }))
      .filter((entry) => Number.isFinite(entry.y) && Math.abs(entry.y - y) <= 7)
      .sort((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y))[0];
    if (!hit) {
      tag.hidden = true;
      return;
    }
    tag.innerHTML = `<span>${esc(hit.alert.label)}</span><button type="button" data-delete-alarm="${esc(hit.alert.alertId)}" title="Delete alarm" aria-label="Delete alarm"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>`;
    const plotWidth = this.chart.timeScale().width();
    tag.style.maxWidth = `${Math.max(80, Math.min(340, plotWidth - 16))}px`;
    tag.style.top = `${Math.max(3, Math.min(paneHeight - 25, hit.y - 12))}px`;
    tag.hidden = false;
    tag.style.left = `${Math.max(8, plotWidth - tag.getBoundingClientRect().width - 10)}px`;
  }

  applyTheme() {
    this.chart.applyOptions(this.themeOptions());
    this.mainType = null;
    this.render(false);
  }

  makeMainSeries() {
    this.stopOrderFlow();
    for (const vp of this.vpPrims || []) { try { this.main?.detachPrimitive(vp); } catch { /* gone */ } }
    this.vpPrims = [];
    if (this.main) {
      this.main.detachPrimitive(this.drawings);
      this.chart.removeSeries(this.main);
    }
    const L = this.look();
    const candle = this.candleStyleOptions();
    const { up, down } = L,
      accent = css("--accent");
    const t = this.cfg.type;
    const common = { priceLineVisible: L.priceLine, lastValueVisible: true };
    if (t === "bars")
      this.main = this.chart.addSeries(LW.BarSeries, {
        ...common,
        upColor: candle.upColor,
        downColor: candle.downColor,
      });
    else if (["line", "linemarkers", "step", "kagi"].includes(t))
      this.main = this.chart.addSeries(LW.LineSeries, {
        ...common,
        color: accent,
        lineWidth: 2,
        lineType: t === "step" || t === "kagi" ? 1 : 0,
        pointMarkersVisible: t === "linemarkers",
      });
    else if (t === "area")
      this.main = this.chart.addSeries(LW.AreaSeries, {
        ...common,
        lineColor: accent,
        topColor: "rgba(41,98,255,0.35)",
        bottomColor: "rgba(41,98,255,0.02)",
        lineWidth: 2,
      });
    else if (t === "baseline")
      this.main = this.chart.addSeries(LW.BaselineSeries, {
        ...common,
        topLineColor: up,
        bottomLineColor: down,
        topFillColor1: "rgba(8,153,129,0.25)",
        topFillColor2: "rgba(8,153,129,0.02)",
        bottomFillColor1: "rgba(242,54,69,0.02)",
        bottomFillColor2: "rgba(242,54,69,0.25)",
      });
    else if (t === "columns")
      this.main = this.chart.addSeries(LW.HistogramSeries, { ...common });
    else if (t === "hollow")
      this.main = this.chart.addSeries(LW.CandlestickSeries, {
        ...common,
        upColor: "rgba(0,0,0,0)",
        downColor: candle.downColor,
        borderUpColor: candle.borderUpColor,
        borderDownColor: candle.borderDownColor,
        wickUpColor: candle.wickUpColor,
        wickDownColor: candle.wickDownColor,
        borderVisible: candle.borderVisible,
        wickVisible: candle.wickVisible,
      });
    else
      this.main = this.chart.addSeries(LW.CandlestickSeries, {
        ...common,
        upColor: candle.upColor,
        downColor: candle.downColor,
        borderVisible: candle.borderVisible,
        borderUpColor: candle.borderUpColor,
        borderDownColor: candle.borderDownColor,
        wickVisible: candle.wickVisible,
        wickUpColor: candle.wickUpColor,
        wickDownColor: candle.wickDownColor,
      });
    this.main.attachPrimitive(this.drawings);
    this.markers = LW.createSeriesMarkers(this.main, []);
    this.mainType = t;
  }

  // ---------- time helpers (drawings, legend, markers all go through these) ----------
  get shift() {
    return isIntraday(this.cfg.tf) && !this.app.settings.utc
      ? -new Date().getTimezoneOffset() * 60
      : 0;
  }
  get step() {
    return this.times.length > 1
      ? this.times.at(-1) - this.times.at(-2)
      : parseTf(this.cfg.tf).seconds;
  }
  toChart(t) {
    return t + this.shift;
  }

  logicalOf(utc) {
    const T = this.times,
      t = utc + this.shift,
      n = T.length;
    if (!n) return null;
    if (t <= T[0]) return (t - T[0]) / this.step;
    if (t >= T[n - 1]) return n - 1 + (t - T[n - 1]) / this.step;
    let lo = 0,
      hi = n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (T[m] <= t) lo = m;
      else hi = m;
    }
    return lo + (t - T[lo]) / (T[hi] - T[lo]);
  }

  timeOfLogical(l) {
    const T = this.times,
      n = T.length;
    if (!n) return null;
    let t;
    if (l <= 0) t = T[0] + l * this.step;
    else if (l >= n - 1) t = T[n - 1] + (l - (n - 1)) * this.step;
    else {
      const i = Math.floor(l);
      t = T[i] + (l - i) * (T[i + 1] - T[i]);
    }
    return t - this.shift;
  }

  timeToX(utc) {
    const l = this.logicalOf(utc);
    return l == null ? null : this.chart.timeScale().logicalToCoordinate(l);
  }

  formatPrice(v) {
    return fmtPrice(v);
  }

  // ---------- data ----------
  async load({ keepView = false } = {}) {
    if (this.app.replayPickPane === this) this.app.setTool("cursor");
    this.stopFollowAnimation();
    this.followOffset = null;
    this.stopOrderFlow();
    this.stopReplayAnimation();
    this.clearReplayTimeline();
    this.replay = null;
    this.replayBar?.remove();
    this.replayBar = null;
    if (this.app.active === this) this.app.syncToolbar();
    const token = (this.loadToken = {});
    this.stopLive();
    this.showMsg(`Loading ${displayTicker(this.cfg.symbol)}…`);
    try {
      const limit = Math.min(
        this.app.settings.bars || this.app.barLimit,
        this.app.barLimit,
      );
      const r = await api.candles(this.cfg.symbol, this.cfg.tf, limit);
      if (token !== this.loadToken) return;
      this.cfg.symbol = r.symbol;
      this.provider = r.provider;
      this.notes = r.notes || [];
      this.bars = r.candles;
      this.mtf = {};
      this.stopReplayAnimation();
      this.clearReplayTimeline();
      this.replay = null;
      this.replayBar?.remove();
      this.replayBar = null;
      if (this.app.active === this) this.app.syncToolbar();
      this.drawings.setItems(this.app.getDrawings(r.symbol));
      this.showMsg(
        this.bars.length ? "" : "No data for this symbol and timeframe.",
      );
      await this.loadCompare();
      this.render(!keepView);
      this.startLive();
      this.app.onPaneLoaded(this);
    } catch (e) {
      if (token !== this.loadToken) return;
      this.bars = [];
      this.render(true);
      this.showMsg(
        `Couldn't load ${esc(displayTicker(this.cfg.symbol))} on ${esc(this.cfg.tf)}.\n${esc(e.message)}`,
      );
    }
  }

  async loadCompare() {
    this.compareData = {};
    await Promise.all(
      this.cfg.compare.map(async (sym) => {
        try {
          this.compareData[sym] = (
            await api.candles(
              sym,
              this.cfg.tf,
              Math.min(
                this.app.settings.bars || this.app.barLimit,
                this.app.barLimit,
              ),
            )
          ).candles;
        } catch {
          this.compareData[sym] = [];
        }
      }),
    );
  }

  showMsg(text) {
    this.msgEl.classList.toggle("hidden", !text);
    this.msgEl.innerHTML = esc(text).replace(/\n/g, "<br>");
  }

  positionBars() {
    if (this.replay?.drawingBars) {
      return { bars: this.replay.drawingBars, count: this.replay.drawingBars.length };
    }
    return { bars: this.bars, count: this.replay ? Math.min(this.bars.length, this.replay.index + 1) : this.bars.length };
  }

  visibleBars() {
    const raw = this.replay
      ? this.replay.currentBar
        ? [...this.bars.slice(0, this.replay.index + 1), this.replay.currentBar]
        : this.bars.slice(0, this.replay.index + 1)
      : this.bars;
    switch (this.cfg.type) {
      case "heikin":
        return heikinAshi(raw);
      case "renko":
        return renko(raw);
      case "linebreak":
        return lineBreak(raw);
      case "range":
        return rangeBars(raw);
      case "kagi":
        return kagi(raw);
      case "pnf":
        return pointFigure(raw);
      default:
        return raw;
    }
  }

  pointFor(b) {
    const time = this.toChart(b.time);
    switch (this.mainType) {
      case "line":
      case "linemarkers":
      case "step":
      case "area":
      case "baseline":
        return { time, value: b.close };
      case "kagi":
        return { time, value: b.close, color: b.color };
      case "columns":
        return {
          time,
          value: b.close,
          color: b.close >= b.open ? this.lookNow.up : this.lookNow.down,
        };
      default: {
        const c = this.barColorAt?.get(b.time);
        const borderColor = this.barBorderAt?.get(b.time) || c;
        const wickColor = this.barWickAt?.get(b.time) || c;
        const overrideOpen = this.barOpenAt?.get(b.time);
        const open = Number.isFinite(overrideOpen) ? overrideOpen : b.open;
        return {
          time,
          open,
          high: Number.isFinite(overrideOpen)
            ? Math.max(b.high, open, b.close)
            : b.high,
          low: Number.isFinite(overrideOpen)
            ? Math.min(b.low, open, b.close)
            : b.low,
          close: b.close,
          ...(c ? { color: c } : {}),
          ...(this.mainType !== "bars" && borderColor ? { borderColor } : {}),
          ...(this.mainType !== "bars" && wickColor ? { wickColor } : {}),
        };
      }
    }
  }

  volPoint(b) {
    return {
      time: this.toChart(b.time),
      value: b.volume || 0,
      color: (b.close >= b.open ? this.lookNow.up : this.lookNow.down) + "73",
    };
  }

  render(resetView) {
    this.lookNow = this.look();
    const prevRange = this.chart.timeScale().getVisibleLogicalRange();
    const atEnd =
      prevRange && this.shown.length && prevRange.to >= this.shown.length - 3;
    if (this.mainType !== this.cfg.type)
      this.makeMainSeries();
    this.shown = this.visibleBars();
    this.times = this.shown.map((b) => this.toChart(b.time));
    const last = this.shown.at(-1)?.close || 1;
    const precision = last >= 100 ? 2 : last >= 1 ? 4 : last >= 0.01 ? 6 : 8;
    this.main.applyOptions({
      priceFormat: { type: "price", precision, minMove: 1 / 10 ** precision },
    });
    if (this.cfg.type === "baseline" && this.shown.length)
      this.main.applyOptions({
        baseValue: {
          type: "price",
          price: this.shown[Math.max(0, this.shown.length - 150)].close,
        },
      });
    this.main.setData(this.shown.map((b) => this.pointFor(b)));
    this.chart.applyOptions({
      timeScale: {
        timeVisible: isIntraday(this.cfg.tf),
        secondsVisible: parseTf(this.cfg.tf).seconds < 60,
      },
    });
    this.chart.priceScale("right").applyOptions({
      mode: this.cfg.compare.length
        ? LW.PriceScaleMode.Percentage
        : this.cfg.log
          ? LW.PriceScaleMode.Logarithmic
          : LW.PriceScaleMode.Normal,
    });
    this.renderCompare();
    this.renderIndicators();
    this.drawings.update();
    const centre = this.app.settings.centreLast || 0;
    if (this.shown.length && shouldSetView(resetView, atEnd, !!this.replay))
      this.chart.timeScale().setVisibleLogicalRange(
        viewRange(this.shown.length, {
          reset: resetView,
          width: prevRange ? prevRange.to - prevRange.from : 160,
          centre,
        }),
      );
    if (resetView) this.navigation?.markReset();
    this.navigation?.position();
    this.updateLegend();
  }

  renderCompare() {
    for (const s of this.compareSeries.values()) this.chart.removeSeries(s);
    this.compareSeries.clear();
    const palette = ["#ff9800", "#e91e63", "#00bcd4", "#8bc34a", "#9c27b0"];
    this.cfg.compare.forEach((sym, k) => {
      const data = (this.compareData?.[sym] || []).filter(
        (b) => !this.replay || b.time <= this.shown.at(-1)?.time,
      );
      const s = this.chart.addSeries(LW.LineSeries, {
        color: palette[k % palette.length],
        lineWidth: 2,
        priceLineVisible: false,
        title: displayTicker(sym),
      });
      s.setData(
        data.map((b) => ({ time: this.toChart(b.time), value: b.close })),
      );
      this.compareSeries.set(sym, s);
    });
  }

  // Indicator values for one instance: on the chart's bars, on another indicator's output
  // (source "ind:<uid>:<output>"), or on a higher timeframe mapped back without look-ahead.
  computeIndicator(ind, bars) {
    const src = String(ind.params?.source || "");
    if (ind.tf && ind.tf !== this.cfg.tf) {
      const h = this.mtf[ind.tf];
      if (!h) { this.loadMtf(ind.tf); return { pending: true }; }
      if (h.error) return { error: h.error };
      let hb = h.bars;
      if (this.replay && bars.length) {
        // replay: only higher-timeframe bars that had finished by the replayed bar
        const cEnd = bars.at(-1).time + parseTf(this.cfg.tf).seconds, hs = parseTf(ind.tf).seconds;
        hb = hb.filter((x, j) => (j + 1 < hb.length ? hb[j + 1].time : x.time + hs) <= cEnd);
      }
      if (!hb.length) return {};
      const res = compute(ind.id, hb, src.startsWith("ind:") ? { ...ind.params, source: "close" } : ind.params);
      return mapToChart(res, hb, ind.tf, bars, this.cfg.tf);
    }
    if (src.startsWith("ind:")) {
      const [, uid, key] = src.split(":");
      const vals = this.indResults[uid]?.[key];
      if (!Array.isArray(vals)) return { error: "Its source indicator is missing" };
      const synth = bars.map((x, i) => { const v = vals[i]; return { ...x, open: v, high: v, low: v, close: v }; });
      return compute(ind.id, synth, { ...ind.params, source: "close" });
    }
    return compute(ind.id, bars, ind.params);
  }

  async loadMtf(tf) {
    this.mtfLoading ||= {};
    if (this.mtfLoading[tf]) return;
    this.mtfLoading[tf] = true;
    try {
      if (parseTf(tf).seconds < parseTf(this.cfg.tf).seconds) throw new Error(`Pick a timeframe at or above the chart's (${this.cfg.tf})`);
      const r = await api.candles(
        this.cfg.symbol,
        tf,
        Math.min(2000, this.app.barLimit),
      );
      this.mtf[tf] = { bars: r.candles, at: Date.now() };
    } catch (e) {
      this.mtf[tf] = { error: e.message, at: Date.now() };
    }
    delete this.mtfLoading[tf];
    this.render(false);
  }

  orderFlowAvailability(ind) {
    const def = BY_ID[ind.id];
    if (!def?.orderFlow) return "";
    if (def.orderFlowOverlay) {
      if (this.replay) return "Unavailable in replay";
      if (this.provider !== "Binance" || !/^BINANCE:[A-Z0-9]{4,24}$/i.test(this.cfg.symbol))
        return "Requires Binance spot data";
      if (!["candles", "hollow", "bars"].includes(this.cfg.type)) return "Use a standard candle chart";
      const kind = "trades";
      return `${this.flowLayer?.status[kind] || "Connecting"} · ${kind === "trades" ? "recent + live" : "session only"}`;
    }
    return this.shown.some((b) => Number.isFinite(b.takerBuyVolume)) ? "Taker volume" : "Taker data unavailable";
  }

  stopOrderFlow() {
    if (!this.flowLayer) return;
    this.flowLayer.destroy();
    try { this.main?.detachPrimitive(this.flowLayer); } catch { /* series removed */ }
    this.flowLayer = null;
  }

  syncOrderFlow() {
    // Availability includes the current stream status, so check the feed directly here.
    const supported = !this.replay && this.bars.length && this.provider === "Binance" &&
      /^BINANCE:[A-Z0-9]{4,24}$/i.test(this.cfg.symbol) && ["candles", "hollow", "bars"].includes(this.cfg.type);
    const active = supported ? this.cfg.indicators.filter((ind) => !ind.hidden && BY_ID[ind.id]?.orderFlowOverlay) : [];
    if (!active.length) return this.stopOrderFlow();
    if (this.flowLayer && this.flowLayer.symbol !== this.cfg.symbol) this.stopOrderFlow();
    if (!this.flowLayer) {
      this.flowLayer = new OrderFlowLayer(this, this.cfg.symbol);
      this.main.attachPrimitive(this.flowLayer);
    }
    const footprint = active.find((ind) => ind.id === "volume-footprint");
    this.flowLayer.configure({ footprint: !!footprint,
      rowSize: Number(footprint?.params?.rowSize) || 0 });
  }

  renderIndicators() {
    this.volume = null;
    for (const list of this.indSeries.values())
      for (const s of list) {
        try { this.chart.removeSeries(s); } catch { /* already gone */ }
      }
    this.indSeries.clear();
    for (const vp of this.vpPrims || []) { try { this.main.detachPrimitive(vp); } catch { /* gone with the series */ } }
    this.vpPrims = [];
    while (this.chart.panes().length > 1) this.chart.removePane(this.chart.panes().length - 1);
    this.indResults = {};
    this.mtf ||= {};
    const bars = this.shown, n = bars.length;
    const timeAt = (i) => (i < n ? this.times[i] : this.times[n - 1] + (i - n + 1) * this.step);
    // indicators built on another indicator's output go after their source
    const byUid = new Map(this.cfg.indicators.map((x) => [x.uid, x]));
    const depth = (x, seen = new Set()) => {
      const src = String(x.params?.source || "");
      if (!src.startsWith("ind:") || seen.has(x.uid)) return 0;
      seen.add(x.uid);
      const parent = byUid.get(src.split(":")[1]);
      return parent ? 1 + depth(parent, seen) : 0;
    };
    const ordered = [...this.cfg.indicators].sort((x, y) => depth(x) - depth(y));
    let paneIdx = 0;
    const paneOf = {};
    const markers = [];
    const usesCandleData = ["candles", "hollow", "bars"].includes(this.cfg.type);
    const barOpenAt = new Map();
    const barColorAt = new Map();
    const barBorderAt = new Map();
    const barWickAt = new Map();
    const indicatorRays = [];
    const indicatorVerticals = [];
    for (const ind of ordered) {
      const def = BY_ID[ind.id];
      if (!def) continue;
      let res;
      try {
        res = def.orderFlow && !def.orderFlowOverlay && !bars.some((b) => Number.isFinite(b.takerBuyVolume))
          ? { error: "Taker volume is unavailable for this chart" }
          : ind.id === "volume" && PRICE_ONLY.includes(this.cfg.type)
          ? { error: "Volume is unavailable for this chart type" }
          : n ? this.computeIndicator(ind, bars) : {};
      } catch (e) { res = { error: e.message }; }
      this.indResults[ind.uid] = res;
      if (ind.hidden || !n) continue;
      if (res.markers && !ind.tf) markers.push(...res.markers);
      if (res.rays && !ind.tf) indicatorRays.push(...res.rays);
      if (res.verticalLines && !ind.tf)
        indicatorVerticals.push(...res.verticalLines);
      if (Array.isArray(res.barOpens) && !ind.tf && usesCandleData)
        res.barOpens.forEach((open, i) => Number.isFinite(open) && i < n && barOpenAt.set(bars[i].time, open));
      if (Array.isArray(res.barColors) && !ind.tf && usesCandleData)
        res.barColors.forEach((c, i) => c && i < n && barColorAt.set(bars[i].time, c));
      if (Array.isArray(res.barBorderColors) && !ind.tf && usesCandleData)
        res.barBorderColors.forEach((c, i) => c && i < n && barBorderAt.set(bars[i].time, c));
      if (Array.isArray(res.barWickColors) && !ind.tf && usesCandleData)
        res.barWickColors.forEach((c, i) => c && i < n && barWickAt.set(bars[i].time, c));
      if (res.volumeProfile) {
        const vp = new VolumeProfile(this, res.volumeProfile);
        this.main.attachPrimitive(vp);
        this.vpPrims.push(vp);
      }
      if (res.rangeProfile) {
        const rp = new RangeVolumeProfile(this, res.rangeProfile);
        this.main.attachPrimitive(rp);
        this.vpPrims.push(rp);
      }
      if (res.sessionProfile) {
        const sp = new SessionVolumeProfile(this, res.sessionProfile);
        sp.keyOf = periodKey;
        sp.tfSeconds = parseTf(this.cfg.tf).seconds;
        this.main.attachPrimitive(sp);
        this.vpPrims.push(sp);
      }
      const outs = def.outputs.filter((o) => Array.isArray(res[o.key]));
      if (!outs.length) continue;
      const src = String(ind.params?.source || "");
      const parentPane = src.startsWith("ind:") ? paneOf[src.split(":")[1]] : undefined;
      const pane = ind.id === "volume" ? 0 : parentPane !== undefined ? parentPane : def.overlay ? 0 : ++paneIdx;
      paneOf[ind.uid] = pane;
      const list = [];
      for (const out of outs) {
        const color = ind.colors?.[out.key] || out.color;
        const opts = {
          ...(ind.id === "volume" ? { priceScaleId: "vol", lastValueVisible: false } : {}),
          ...(def.noAutoscale ? { autoscaleInfoProvider: () => null } : {}),
          ...(def.volumeFormat ? { priceFormat: { type: "volume" } } : {}),
          color,
          priceLineVisible: false,
          lastValueVisible: out.lastValueVisible ? false : pane > 0,
          crosshairMarkerVisible: false,
          title: "",
        };
        const s = out.kind === "histogram"
          ? this.chart.addSeries(LW.HistogramSeries, opts, pane)
          : this.chart.addSeries(LW.LineSeries, { ...opts, lineWidth: out.lineWidth || 1, ...(out.dots ? { lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 1.5 } : {}) }, pane);
        if (ind.id === "volume") {
          this.chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
          if (out.kind === "histogram" && !this.volume) this.volume = s;
        }
        const vals = res[out.key];
        s.setData(out.kind === "histogram" ? histData(vals, res.colors, timeAt, n) : lineData(vals, res.breaks, timeAt, n));
        if (out.lastValueVisible) {
          let lastValue;
          for (let i = vals.length - 1; i >= 0; i--) {
            if (Number.isFinite(vals[i])) {
              lastValue = vals[i];
              break;
            }
          }
          if (lastValue !== undefined)
            s.createPriceLine({
              price: lastValue,
              color,
              lineVisible: false,
              lineWidth: out.lineWidth || 1,
              axisLabelVisible: true,
              title: out.label || out.key,
            });
        }
        list.push(s);
      }
      if (def.fill && Array.isArray(res[def.fill.a]) && Array.isArray(res[def.fill.b])) {
        const ts = this.chart.timeScale();
        const xOf = (i) => {
          const x0 = ts.timeToCoordinate(timeAt(Math.floor(i)));
          if (Number.isInteger(i) || x0 == null) return x0;
          const x1 = ts.timeToCoordinate(timeAt(Math.ceil(i)));
          return x1 == null ? null : x0 + (x1 - x0) * (i - Math.floor(i));
        };
        const bf = new BandFill(xOf, res[def.fill.a], res[def.fill.b], def.fill.up, def.fill.down);
        list[0].attachPrimitive(bf);
      }
      if (parentPane === undefined)
        for (const lv of def.levels || [])
          list[0].createPriceLine({ price: lv, color: css("--muted"), lineWidth: 1, lineStyle: LW.LineStyle.Dashed, axisLabelVisible: false });
      this.indSeries.set(ind.uid, list);
    }
    this.drawings.setIndicatorLines({
      rays: indicatorRays,
      verticals: indicatorVerticals,
    });
    // candle colours from indicators (Pine's barcolor), only on charts drawn from the real bars
    const recolor = usesCandleData ? barColorAt : new Map();
    if (barOpenAt.size || recolor.size || barBorderAt.size || barWickAt.size || this.barOpenAt?.size || this.barColorAt?.size || this.barBorderAt?.size || this.barWickAt?.size) {
      this.barOpenAt = barOpenAt;
      this.barColorAt = recolor;
      this.barBorderAt = barBorderAt;
      this.barWickAt = barWickAt;
      this.main.setData(bars.map((b) => this.pointFor(b)));
    }
    this.chart.panes().forEach((p, i) => p.setStretchFactor(i === 0 ? 1 : 0.28));
    const all = [...markers, ...this.extraMarkers]
      .map((m) => ({ ...m, time: this.toChart(m.time) }))
      .filter((m) => !this.replay || m.time <= this.times.at(-1));
    all.sort((x, y) => x.time - y.time);
    this.markers.setMarkers(all);
    this.syncOrderFlow();
    this.app.panels?.syncMarketTools?.();
  }

  // "14 on RSI 14 (1D)": the numeric inputs, what it's built on, and its timeframe.
  indicatorParamsLabel(ind) {
    const def = BY_ID[ind.id];
    if (!def) return "";
    const nums = (def.inputs || [])
      .filter((x) => x.type !== "source")
      .map((x) => {
        const v = ind.params?.[x.key] ?? x.default;
        if (x.type !== "time") return v;
        return v ? new Date(v * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : x.key === "to" ? "latest" : "pick a bar";
      })
      .join(" ");
    const src = String(ind.params?.source || "");
    let on = "";
    if (src.startsWith("ind:")) {
      const parent = this.cfg.indicators.find((x) => x.uid === src.split(":")[1]);
      const pd = parent && BY_ID[parent.id];
      on = pd ? ` on ${(/\(([^)]+)\)$/.exec(pd.name)?.[1].split(" / ")[0] || pd.name)} ${this.indicatorParamsLabel(parent)}` : " on (missing)";
    }
    return `${nums}${on}${ind.tf && ind.tf !== this.cfg.tf ? ` (${ind.tf})` : ""}`;
  }

  previewDrawing(p) {
    const pts = this.drawings.temp?.points;
    if (!pts) return;
    const pt = this.adjustPoint(this.pointAt(p), pts.at(-2), p.mods);
    if (pt) {
      pts[pts.length - 1] = pt;
      this.drawings.update();
    }
  }

  // ---------- legend ----------
  onCrosshair(p) {
    if (this.coarsePointer() && this.app.tool === "cursor" && p.point && !p.paneIndex)
      this.showPriceScaleActionAt(p.point.y);
    const hit = this.app.tool === "cursor" && p.point && !p.paneIndex
      ? this.drawings.hitTest(p.point.x, p.point.y) : null;
    this.chartEl.classList.toggle("drawing-hover", !!hit && !hit.locked);
    this.drawings.setHovered(hit && ["long", "short"].includes(hit.type) ? hit : null);
    const i =
      p.logical != null && p.point
        ? Math.max(0, Math.min(this.shown.length - 1, Math.round(p.logical)))
        : null;
    if ((i ?? this.shown.length - 1) !== this.legendIndex) this.updateLegend(i);
    if (this.app.settings.syncCrosshair && p.time && p.point)
      this.app.syncCrosshair(this, p);
  }

  updateLegend(index = null, barOverride = null) {
    const n = this.shown.length;
    const i = index ?? n - 1;
    this.legendIndex = i;
    const b = barOverride || this.shown[i],
      prev = this.shown[i - 1];
    const chg = b && prev ? ((b.close - prev.close) / prev.close) * 100 : null;
    const cls = chg == null ? "" : chg >= 0 ? "up" : "down";
    const name = `${displayTicker(this.cfg.symbol)} · ${this.cfg.tf}`;
    let html = `<div class="row"><span class="title" data-act="symbol">${esc(name)}</span>`;
    if (b)
      html += `<span class="ohlc ${cls}"><span><b>O</b>${fmtPrice(b.open)}</span><span><b>H</b>${fmtPrice(b.high)}</span><span><b>L</b>${fmtPrice(b.low)}</span><span><b>C</b>${fmtPrice(b.close)}</span><span>${fmtPct(chg)}</span></span>`;
    const nInd = this.cfg.indicators.length;
    html += "</div>";
    for (const sym of this.cfg.compare) {
      html += `<div class="row ind" data-compare="${esc(sym)}"><span class="name">${esc(displayTicker(sym))} (compare)</span><span class="acts"><button data-act="rmcompare" title="Remove">${ICON.x}</button></span></div>`;
    }
    if (nInd) {
      this.legendListId ||= "indicator-list-" + newUid();
      html += `<div class="legend-studies" id="${this.legendListId}"${this.cfg.legendFolded ? " hidden" : ""}>`;
    }
    for (const ind of this.cfg.indicators) {
      const def = BY_ID[ind.id];
      if (!def) continue;
      const res = this.indResults[ind.uid] || {};
      const params = this.indicatorParamsLabel(ind);
      const flowInfo = def.orderFlow && !ind.hidden ? this.orderFlowAvailability(ind) : "";
      html += `<div class="row ind" data-uid="${ind.uid}" style="${ind.hidden ? "opacity:.45" : ""}"><span class="name" title="${esc([params, flowInfo, res.error || (res.pending ? "Loading" : "")].filter(Boolean).join(" · "))}">${esc(def.name)}</span><span class="acts"><button data-act="settings" title="Settings" aria-label="Indicator settings">${ICON.gear}</button><button data-act="hide" title="${ind.hidden ? "Show" : "Hide"}" aria-label="${ind.hidden ? "Show" : "Hide"} indicator" aria-pressed="${!ind.hidden}">${ICON.eye}</button><button data-act="remove" title="Remove" aria-label="Remove indicator">${ICON.x}</button></span></div>`;
    }
    if (nInd) {
      const action = this.cfg.legendFolded ? "Show indicators" : "Hide indicators";
      html += `</div><button type="button" class="fold" data-act="fold" aria-label="${action}" title="${action}" aria-expanded="${!this.cfg.legendFolded}" aria-controls="${this.legendListId}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4"/></svg></button>`;
    }
    for (const note of this.notes || []) {
      if (ticker(this.cfg.symbol) === "XAUUSD" && /Spot XAU\/USD from BiQuote/i.test(note)) continue;
      html += `<div class="row note">${esc(note)}</div>`;
    }
    const foldFocused = this.legendEl.querySelector('[data-act="fold"]') === document.activeElement;
    this.legendEl.innerHTML = html;
    if (foldFocused) this.legendEl.querySelector('[data-act="fold"]')?.focus({ preventScroll: true });
    this.legendEl.onclick = (e) => {
      const btn = e.target.closest("[data-act]");
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === "symbol") return this.app.openSymbolSearch();
      if (act === "fold") {
        this.cfg.legendFolded = !this.cfg.legendFolded;
        this.app.persist();
        return this.updateLegend(index);
      }
      if (act === "rmcompare") {
        this.cfg.compare = this.cfg.compare.filter(
          (s) => s !== btn.closest("[data-compare]").dataset.compare,
        );
        this.app.persist();
        return this.load({ keepView: true });
      }
      const uid = btn.closest("[data-uid]")?.dataset.uid;
      const ind = this.cfg.indicators.find((x) => x.uid === uid);
      if (!ind) return;
      if (act === "remove") this.removeIndicator(uid);
      if (act === "hide") {
        ind.hidden = !ind.hidden;
        this.render(false);
        this.app.persist();
      }
      if (act === "settings") this.app.openIndicatorSettings(this, ind);
    };
  }

  // ---------- indicators ----------
  addIndicator(id, params = {}) {
    const uid = newUid();
    this.cfg.indicators.push({ uid, id, params });
    this.render(false);
    this.app.persist();
    return uid;
  }
  removeIndicator(uid) {
    this.cfg.indicators = this.cfg.indicators.filter((x) => x.uid !== uid);
    this.render(false);
    this.app.persist();
  }

  // ---------- drawing tools ----------
  pointAt(p) {
    if (p.paneIndex) return null; // drawings live on the price pane only
    if (!p.point || p.logical == null) return null;
    const logical =
      this.chart.timeScale().coordinateToLogical(p.point.x) ?? p.logical;
    const price = this.main.coordinateToPrice(p.point.y);
    const time = this.timeOfLogical(logical);
    return price == null || time == null ? null : { time, price };
  }

  onClick(p) {
    const tool = this.app.tool;
    if (tool === "anchor-pick") {
      const pick = this.app.pendingAnchor;
      const ind = pick?.pane === this && this.cfg.indicators.find((x) => x.uid === pick.uid);
      const pt = this.pointAt(p);
      if (!ind || !pt) return;
      // Snap to the raw bar under the click (works on Renko/Heikin Ashi too).
      let i = this.bars.findIndex((b) => b.time > pt.time) - 1;
      if (i < 0) i = this.bars.length - 1;
      ind.params = { ...ind.params, [pick.key]: this.bars[i].time };
      this.app.pendingAnchor = null;
      this.app.setTool("cursor");
      this.render(false);
      this.app.persist();
      return;
    }
    if (tool === "replay-pick") {
      const pt = this.pointAt(p);
      if (!pt) return;
      // map the clicked time back to the raw bars (works for Renko/Heikin Ashi too)
      let i = this.bars.findIndex((b) => b.time > pt.time) - 1;
      if (i < 0) i = this.bars.length - 1;
      this.startReplay(Math.max(1, i));
      this.app.setTool("cursor");
      return;
    }
    if (tool === "cursor") {
      if (!p.point) return;
      this.drawings.selected = this.drawings.hitTest(p.point.x, p.point.y);
      this.drawings.update();
      return;
    }
    const def = TOOL_BY_ID[tool];
    const d = this.drawings;
    const pt = this.adjustPoint(this.pointAt(p), d.temp?.points.at(-2), p.mods);
    if (!def || !pt) return;
    if (["long", "short"].includes(tool)) {
      const y = this.main.priceToCoordinate(pt.price);
      const direction = tool === "long" ? 1 : -1;
      const nearby = y == null ? null : this.main.coordinateToPrice(y + direction * 40);
      let risk = Math.abs(nearby - pt.price);
      if (nearby == null || !Number.isFinite(risk) || risk <= 0)
        risk = Math.max(Math.abs(pt.price) * 0.01, Number.EPSILON);
      if (pt.price > 0) risk = Math.min(risk, pt.price * 0.49);
      const endTime = this.timeOfLogical(this.logicalOf(pt.time) + 16) ?? pt.time + this.step * 16;
      const drawing = createPositionDrawing(tool, pt, endTime, risk, newUid());
      d.temp = null;
      d.items.push(drawing);
      d.selected = null;
      this.app.saveDrawings(this.cfg.symbol, d.items);
      if (!this.app.settings.stayInDrawMode) this.app.setTool("cursor");
      d.update();
      return;
    }
    if (tool === "path") {
      const now = performance.now();
      const last = this.lastPathPress;
      if (p.mods?.pointerType !== "touch" && d.temp?.type === "path" && last &&
          now - last.time < 400 && Math.hypot(p.point.x - last.x, p.point.y - last.y) < 6) {
        if (!this.finishPath()) this.cancelPath();
        return;
      }
      if (!d.temp) d.temp = { id: newUid(), type: "path", points: [pt, { ...pt }] };
      else {
        d.temp.points[d.temp.points.length - 1] = pt;
        d.temp.points.push({ ...pt });
      }
      this.lastPathPress = p.mods?.pointerType === "touch" ? null : { time: now, x: p.point.x, y: p.point.y };
      d.update();
      return;
    }
    if (d.temp && !distinctDrawingPoint(d.temp.points.at(-2), pt,
      (time) => this.timeToX(time), (price) => this.main.priceToCoordinate(price))) return;
    if (!d.temp) {
      d.temp = { id: newUid(), type: tool, points: [pt] };
      if (def.points > 1) d.temp.points.push({ ...pt });
    } else {
      d.temp.points[d.temp.points.length - 1] = pt;
      if (d.temp.points.length < def.points) d.temp.points.push({ ...pt });
      else d.temp.done = true;
    }
    if (def.points === 1) d.temp.done = true;
    if (d.temp.done) {
      const item = d.temp;
      delete item.done;
      d.temp = null;
      if (item.type === "text") item.text = "Text";
      const drawing = withPositionTarget(item);
      d.items.push(drawing);
      d.selected = drawing;
      this.app.saveDrawings(this.cfg.symbol, d.items);
      if (!this.app.settings.stayInDrawMode) this.app.setTool("cursor");
      if (item.type === "text") this.app.openDrawingSettings(this, drawing);
    }
    d.update();
  }

  cancelPath() {
    const d = this.drawings;
    if (d.temp?.type !== "path") return false;
    d.temp = null;
    this.lastPathPress = null;
    d.update();
    if (!this.app.settings.stayInDrawMode) this.app.setTool("cursor");
    return true;
  }
  finishPath() {
    const d = this.drawings;
    if (d.temp?.type !== "path" || d.temp.points.length < 3) return false;
    const item = d.temp;
    item.points.pop();
    d.temp = null;
    this.lastPathPress = null;
    d.items.push(item);
    d.selected = item;
    this.app.saveDrawings(this.cfg.symbol, d.items);
    if (!this.app.settings.stayInDrawMode) this.app.setTool("cursor");
    d.update();
    return true;
  }

  // Shift locks the line to 45° steps from `anchor`; Ctrl (Cmd on Mac) snaps to the bar's open, high, low or close.
  adjustPoint(pt, anchor, mods) {
    if (!pt || !mods) return pt;
    let { time, price } = pt;
    if (mods.shiftKey && anchor) {
      const a = { x: this.timeToX(anchor.time), y: this.main.priceToCoordinate(anchor.price) };
      const b = { x: this.timeToX(time), y: this.main.priceToCoordinate(price) };
      if (a.x != null && a.y != null && b.x != null && b.y != null) {
        const c = constrain45(a, b);
        const t = this.timeOfLogical(this.chart.timeScale().coordinateToLogical(c.x));
        const pr = this.main.coordinateToPrice(c.y);
        if (t != null) time = c.axis === "v" ? anchor.time : t;
        if (pr != null) price = c.axis === "h" ? anchor.price : pr;
      }
    }
    if ((mods.ctrlKey || mods.metaKey) && this.shown.length) {
      const l = this.logicalOf(time);
      const bar = this.shown[Math.max(0, Math.min(this.shown.length - 1, Math.round(l)))];
      time = bar.time;
      price = snapToOHLC(bar, price);
    }
    return { ...pt, time, price };
  }

  // Cursor tool: drag a drawing to move it, or drag one of its points to resize it.
  startDrag(e) {
    if (this.app.tool !== "cursor" || e.button !== 0 || e.isPrimary === false) return;
    const r = this.chartEl.getBoundingClientRect();
    const x0 = e.clientX - r.left,
      y0 = e.clientY - r.top;
    if (y0 > this.chart.panes()[0].getHeight()) return;
    const d = this.drawings;
    let item = d.selected;
    let handle = item ? d.handleAt(item, x0, y0) : -1;
    if (handle < 0) {
      item = d.hitTest(x0, y0);
      handle = item ? d.handleAt(item, x0, y0) : -1;
    }
    if (!item) return;
    if (item.locked) {
      this.app.setActive?.(this);
      d.selected = item;
      d.update();
      return;
    }
    let priceLevelHandle = ["long", "short"].includes(item.type) && (handle === 1 || handle === 2);
    if (handle < 0) {
      handle = d.levelHandleAt(item, x0, y0);
      priceLevelHandle = handle >= 0;
    }
    this.drawingTouchPointerId = e.pointerType === "touch" ? e.pointerId : null;
    this.chartEl.setPointerCapture?.(e.pointerId);
    e.stopImmediatePropagation(); // keeps the chart from panning while the drawing moves
    e.preventDefault();
    this.app.setActive?.(this);
    d.selected = item;
    d.update();
    const orig = item.points.map((p) => ({ ...p }));
    const ts = this.chart.timeScale();
    const position = ["long", "short"].includes(item.type);
    let frame = null, latest = null, moved = false;
    const applyMove = () => {
      frame = null;
      if (!latest) return;
      const ev = latest;
      const x = ev.clientX - r.left,
        y = ev.clientY - r.top;
      if (!moved && Math.hypot(x - x0, y - y0) < 3) return;
      moved = true;
      item.points = orig.map((p) => ({ ...p }));
      if (position) {
        if (handle >= 0) {
          const anchor = orig[handle === 3 ? 0 : handle];
          const ax = this.timeToX(handle === 3 ? orig[1].time : anchor.time);
          const ay = this.main.priceToCoordinate(anchor.price);
          if (ax == null || ay == null) return;
          const time = handle === 1 || handle === 2 || priceLevelHandle
            ? (handle === 3 ? orig[1].time : anchor.time)
            : this.timeOfLogical(ts.coordinateToLogical(ax + x - x0));
          const price = handle === 3 ? anchor.price : this.main.coordinateToPrice(ay + y - y0);
          if (time != null && price != null)
            movePositionHandle(item, handle, { time, price }, handle === 1 || handle === 2 || priceLevelHandle);
        } else {
          const entryY = this.main.priceToCoordinate(orig[0].price);
          const newEntry = entryY == null ? null : this.main.coordinateToPrice(entryY + y - y0);
          const l0 = ts.coordinateToLogical(x0), l1 = ts.coordinateToLogical(x);
          if (newEntry == null || l0 == null || l1 == null) return;
          const deltaPrice = newEntry - orig[0].price;
          item.points = orig.map((p) => {
            const logical = this.logicalOf(p.time);
            const time = logical == null ? null : this.timeOfLogical(logical + l1 - l0);
            return { time: time ?? p.time, price: p.price + deltaPrice };
          });
        }
        d.update();
        return;
      }
      if (handle >= 0) {
        const pt = this.pointAt({ point: { x, y }, logical: ts.coordinateToLogical(x) });
        const anchor = orig[handle === 0 ? 1 : 0];
        if (pt && item.type === "rect") moveRectangleHandle(item, handle, this.adjustPoint(pt, anchor, ev));
        else if (pt)
          movePositionHandle(
            item,
            handle,
            this.adjustPoint(pt, anchor, ev),
            priceLevelHandle,
          );
      } else {
        item.points = orig.map((p) => {
          const time = this.timeOfLogical(ts.coordinateToLogical(this.timeToX(p.time) + x - x0));
          const price = this.main.coordinateToPrice(this.main.priceToCoordinate(p.price) + y - y0);
          return time == null || price == null ? p : { ...p, time, price };
        });
      }
      d.update();
    };
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      ev.preventDefault();
      latest = ev;
      if (frame == null) frame = requestAnimationFrame(applyMove);
    };
    const up = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      if (this.drawingTouchPointerId === ev.pointerId) this.drawingTouchPointerId = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      if (frame != null) cancelAnimationFrame(frame);
      if (moved || Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) >= 3) {
        latest = ev;
        applyMove();
      }
      if (item.points.some((p, i) => p.time !== orig[i].time || p.price !== orig[i].price))
        this.app.saveDrawings(this.cfg.symbol, d.items);
    };
    const cancel = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      if (this.drawingTouchPointerId === ev.pointerId) this.drawingTouchPointerId = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      if (frame != null) cancelAnimationFrame(frame);
      item.points = orig;
      d.update();
    };
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  }

  deleteSelectedDrawing() {
    const d = this.drawings;
    if (!d.selected) return false;
    d.items = d.items.filter((x) => x !== d.selected);
    d.selected = null;
    d.update();
    this.app.saveDrawings(this.cfg.symbol, d.items);
    return true;
  }

  moveSelectedDrawingWithKey(key, larger = false) {
    const drawing = this.drawings.selected;
    if (!drawing || this.app.tool !== "cursor") return false;
    const direction = {
      a: [-1, 0], arrowleft: [-1, 0],
      d: [1, 0], arrowright: [1, 0],
      w: [0, -1], arrowup: [0, -1],
      s: [0, 1], arrowdown: [0, 1],
    }[String(key).toLowerCase()];
    if (!direction) return false;
    if (drawing.locked) return true;
    const [dx, dy] = direction, amount = larger ? 5 : 1;
    const points = drawing.points.map((point) => {
      const logical = this.logicalOf(point.time);
      const time = logical == null ? point.time : this.timeOfLogical(logical + dx * amount);
      const y = this.main.priceToCoordinate(point.price);
      const price = y == null ? point.price : this.main.coordinateToPrice(y + dy * amount);
      return {
        ...point,
        time: Number.isFinite(time) ? time : point.time,
        price: Number.isFinite(price) ? price : point.price,
      };
    });
    drawing.points = points;
    this.drawings.update();
    this.app.saveDrawings(this.cfg.symbol, this.drawings.items);
    return true;
  }

  clearDrawings() {
    this.drawings.items = [];
    this.drawings.selected = null;
    this.drawings.temp = null;
    this.drawings.update();
    this.app.saveDrawings(this.cfg.symbol, []);
  }

  setInteractive(on) {
    this.chart.applyOptions({ handleScroll: on, handleScale: on });
    this.chartEl.classList.toggle("can-pan", on);
    if (!on) this.chartEl.classList.remove("is-panning", "drawing-hover");
    this.lastPathPress = null;
    if (this.drawings.temp) {
      this.drawings.temp = null;
      this.drawings.update();
    }
  }

  // ---------- live updates ----------
  startLive() {
    this.stopLive();
    if (this.replay || !this.bars.length) return;
    const ex = exchange(this.cfg.symbol);
    const wsTf = BINANCE_WS_TF[this.cfg.tf];
    if (ex === "BINANCE" && this.provider === "Binance" && wsTf)
      this.openSocket(ticker(this.cfg.symbol).toLowerCase(), wsTf, 0);
    else if (ex === "BINANCE" && this.provider === "Binance futures" && wsTf && wsTf !== "1s")
      this.openSocket(ticker(this.cfg.symbol).toLowerCase().replace(/\.p$/, ""), wsTf, 0, ["wss://fstream.binance.com/ws/"]);
    else this.poll();
  }

  openSocket(sym, interval, hostIdx, hosts = [
    "wss://stream.binance.com:9443/ws/",
    "wss://data-stream.binance.vision/ws/",
  ]) {
    if (hostIdx >= hosts.length) return this.poll();
    let opened = false;
    const ws = new WebSocket(`${hosts[hostIdx]}${sym}@kline_${interval}`);
    this.ws = ws;
    ws.onopen = () => {
      opened = true;
      this.app.setStatus("ok");
    };
    ws.onmessage = (m) => {
      const k = JSON.parse(m.data).k;
      if (k)
        this.merge([
          {
            time: k.t / 1000,
            open: +k.o,
            high: +k.h,
            low: +k.l,
            close: +k.c,
            volume: +k.v,
            ...(k.V != null && Number.isFinite(+k.V) ? { takerBuyVolume: +k.V } : {}),
          },
        ]);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (!opened) this.openSocket(sym, interval, hostIdx + 1, hosts);
      else this.liveTimer = setTimeout(() => this.startLive(), 3000);
    };
  }

  poll() {
    const kind = ["BINANCE", "COINBASE", "KRAKEN", "BYBIT", "BLOFIN"].includes(
      exchange(this.cfg.symbol),
    )
      ? 3000
      : 10000;
    const tick = async () => {
      try {
        const r = await api.candles(this.cfg.symbol, this.cfg.tf, 5);
        this.merge(r.candles);
      } catch {
        /* keep trying */
      }
      this.liveTimer = setTimeout(tick, kind);
    };
    this.liveTimer = setTimeout(tick, kind);
  }

  stopLive() {
    clearTimeout(this.liveTimer);
    this.liveTimer = null;
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.close();
    }
  }

  merge(newBars) {
    if (!this.bars.length || this.replay) return;
    let changed = false;
    for (const b of newBars) {
      const last = this.bars.at(-1);
      if (b.time === last.time) {
        this.bars[this.bars.length - 1] = b;
        changed = true;
      } else if (b.time > last.time) {
        this.bars.push(b);
        changed = true;
      }
    }
    if (!changed) return;
    const last = this.bars.at(-1);
    this.app.onPrice(this.cfg.symbol, last.close);
    const simple = [
      "candles",
      "hollow",
      "bars",
      "line",
      "linemarkers",
      "step",
      "area",
      "baseline",
      "columns",
    ].includes(this.cfg.type);
    if (simple) {
      this.shown = this.bars;
      if (this.times.at(-1) !== this.toChart(last.time))
        this.times.push(this.toChart(last.time));
      this.main.update(this.pointFor(last));
      this.volume?.update(this.volPoint(last));
      this.drawings.update();
    }
    const now = Date.now();
    if (now - (this.mtfCheckedAt || 0) > 60000) {
      this.mtfCheckedAt = now;
      for (const [tf, h] of Object.entries(this.mtf || {})) if (now - h.at > 60000) this.loadMtf(tf);
    }
    if (!simple || now - (this.lastFull || 0) > 1500) {
      this.lastFull = now;
      if (simple) {
        this.renderIndicators();
        this.updateLegend();
      } else this.render(false);
    }
  }

  // ---------- bar replay ----------
  replayLogical() {
    const time = this.times.at(-1);
    return time == null ? null : this.chart.timeScale().timeToIndex(time, true);
  }

  stopFollowAnimation() {
    if (this.followFrame != null) cancelAnimationFrame(this.followFrame);
    this.followFrame = null;
  }

  updateFollowButton() {
    const button = this.replayBar?.querySelector('[data-r="follow"]');
    if (button) button.setAttribute("aria-pressed", String(!!this.replay?.following));
  }

  pauseReplayFollow() {
    if (!this.replay?.following) return;
    this.replay.following = false;
    this.stopFollowAnimation();
    this.updateFollowButton();
  }

  adjustReplayFollow(range) {
    if (!range || !this.replay?.following) return;
    const logical = this.replayLogical();
    if (!Number.isFinite(logical)) return;
    this.stopFollowAnimation();
    // Toolbar navigation changes the tracking offset without switching tracking off.
    this.followOffset = range.to - logical;
  }

  prepareReplayFollow() {
    const scale = this.chart.timeScale();
    this.followOffset = replayFollowOffset(scale.getVisibleLogicalRange(), this.replayLogical());
  }

  followReplayView() {
    if (!this.replay?.following) return;
    const scale = this.chart.timeScale(), range = scale.getVisibleLogicalRange(), logical = this.replayLogical();
    if (this.followOffset == null) this.prepareReplayFollow();
    const target = replayFollowRange(range, logical, this.followOffset);
    if (!target || Math.abs(target.to - range.to) < 0.01) return;
    this.stopFollowAnimation();
    const start = performance.now(), duration = Math.min(160, 650 / (this.replay.speed || 2));
    const frame = (now) => {
      if (!this.replay?.following) return;
      const t = Math.min(1, (now - start) / duration), eased = 1 - (1 - t) ** 3;
      scale.setVisibleLogicalRange({ from: range.from + (target.from - range.from) * eased,
        to: range.to + (target.to - range.to) * eased });
      this.followFrame = t < 1 ? requestAnimationFrame(frame) : null;
    };
    this.followFrame = requestAnimationFrame(frame);
  }

  ensureReplayTimeline() {
    if (this.replayTimeline) return;
    // Whitespace preserves the time scale for unrevealed candles without exposing prices.
    this.chart.applyOptions({ timeScale: { shiftVisibleRangeOnNewBar: false } });
    this.replayTimeline = this.chart.addSeries(LW.LineSeries, {
      visible: false, priceLineVisible: false, lastValueVisible: false,
      crosshairMarkerVisible: false, autoscaleInfoProvider: () => null,
    }, 0);
    this.replayTimeline.setData(this.bars.map((b) => ({ time: this.toChart(b.time) })));
  }

  clearReplayTimeline() {
    if (!this.replayTimeline) return;
    this.chart.removeSeries(this.replayTimeline);
    this.replayTimeline = null;
    this.chart.applyOptions({ timeScale: { shiftVisibleRangeOnNewBar: true } });
  }

  // Reuse chart series for common causal indicators during forward playback.
  // Complex indicators and backward jumps use the full renderer.
  advanceReplayFast(next, replacingCurrent = false) {
    const supported = ["candles", "hollow", "bars", "line", "linemarkers", "step", "area", "columns"];
    const simpleIndicators = new Set(["ema", "rsi", "volume", "custom:no-gaps-candles-colors"]);
    if (!this.replay || !this.replayTimeline || this.shown.length !== next + (replacingCurrent ? 1 : 0) ||
        !supported.includes(this.cfg.type) || this.mainType !== this.cfg.type ||
        this.cfg.compare.length || this.extraMarkers.length ||
        this.cfg.indicators.some((i) => !simpleIndicators.has(i.id) ||
          (i.tf && i.tf !== this.cfg.tf) || String(i.params?.source || "").startsWith("ind:"))) return false;
    const bars = this.bars.slice(0, next + 1), updates = [];
    try {
      for (const ind of this.cfg.indicators) {
        const def = BY_ID[ind.id], res = this.computeIndicator(ind, bars);
        const outs = def.outputs.filter((o) => Array.isArray(res[o.key]));
        const series = this.indSeries.get(ind.uid);
        if (res.error || res.pending || (!ind.hidden && (!series || series.length !== outs.length))) return false;
        updates.push({ ind, res, outs, series });
      }
      this.shown = bars;
      const bar = bars.at(-1), time = this.toChart(bar.time);
      this.times = bars.map((b) => this.toChart(b.time));
      for (const { ind, res, outs, series } of updates) {
        this.indResults[ind.uid] = res;
        if (ind.hidden) continue;
        const i = bars.length - 1;
        for (const [field, prop] of [["barOpens", "barOpenAt"], ["barColors", "barColorAt"],
          ["barBorderColors", "barBorderAt"], ["barWickColors", "barWickAt"]]) {
          if (res[field]?.[i] != null) {
            this[prop] ||= new Map();
            this[prop].set(bar.time, res[field][i]);
          }
        }
        outs.forEach((out, j) => {
          const vals = res[out.key];
          if (ind.id === "custom:no-gaps-candles-colors") {
            // The current-price line is horizontal. Two points cover the visible history.
            const value = vals[i];
            series[j].setData(Number.isFinite(value) ? (i ? [{ time: this.times[0], value }, { time, value }] : [{ time, value }]) : []);
          } else {
            const value = vals[i];
            series[j].update(Number.isFinite(value) ? { time, value,
              ...(out.kind === "histogram" && res.colors ? { color: res.colors[i] } : {}) } : { time });
          }
        });
      }
      this.main.update(this.pointFor(bar));
      this.drawings.update();
      this.updateLegend();
      return true;
    } catch {
      // Restore all series through the normal renderer if an update cannot be applied.
      return false;
    }
  }

  replayCandleAt(index, progress) {
    const bar = this.bars[index], p = Math.max(0, Math.min(1, progress));
    // OHLC history does not contain the original ticks. Walk through the known
    // extremes in a consistent order so replay reveals the open and both wicks.
    const path = bar.close >= bar.open
      ? [bar.open, bar.low, bar.high, bar.close]
      : [bar.open, bar.high, bar.low, bar.close];
    const scaled = p * 3, segment = Math.min(2, Math.floor(scaled));
    const part = scaled - segment;
    const close = path[segment] + (path[segment + 1] - path[segment]) * part;
    const visited = path.slice(0, segment + 1);
    visited.push(close);
    return {
      ...bar,
      high: Math.max(...visited),
      low: Math.min(...visited),
      close,
      volume: (bar.volume || 0) * p,
    };
  }

  updateReplayFrame(index, progress, now) {
    const current = this.replayCandleAt(index, progress);
    const wasForming = !!this.replay.currentBar;
    this.replay.currentBar = current;
    const simple = ["candles", "hollow", "bars", "line", "linemarkers", "step", "area", "baseline", "columns"];
    if (simple.includes(this.cfg.type) && this.mainType === this.cfg.type) {
      if (this.shown.length === index) this.shown.push(current);
      else this.shown[index] = current;
      const time = this.toChart(current.time);
      if (this.times.length === index) this.times.push(time);
      else this.times[index] = time;
      this.main.update(this.pointFor(current));
      this.volume?.update(this.volPoint(current));
      if (!wasForming || now - (this.replay.legendAt || 0) >= 100) {
        this.replay.legendAt = now;
        this.updateLegend();
      }
      if (!wasForming && this.replay.following) this.followReplayView();
      return;
    }
    // Derived chart types need their transformed data rebuilt. Keep that work
    // bounded on slower phones while still revealing the forming bar.
    if (!wasForming || now - (this.replay.renderAt || 0) >= 50) {
      this.replay.renderAt = now;
      this.render(false);
      if (!wasForming && this.replay.following) this.followReplayView();
    }
  }

  stopReplayAnimation() {
    if (this.replayFrame != null) cancelAnimationFrame(this.replayFrame);
    this.replayFrame = null;
  }

  animateReplay(now) {
    this.replayFrame = null;
    const replay = this.replay;
    if (!replay?.playing) return;
    const next = replay.index + 1;
    if (next >= this.bars.length) {
      this.toggleReplay();
      return;
    }
    if (replay.barStartedAt == null) replay.barStartedAt = now;
    const duration = 1000 / Math.max(0.5, replay.speed || 2);
    const progress = (now - replay.barStartedAt) / duration;
    if (progress >= 1) {
      const hadCurrent = !!replay.currentBar;
      replay.currentBar = null;
      replay.index = next;
      replay.barStartedAt = null;
      if (!this.advanceReplayFast(next, hadCurrent)) this.render(false);
      this.app.onReplayBar?.(this, this.bars[next]);
      // Start the next candle from this rendered frame. A delayed frame never
      // skips several historical candles to catch up.
      replay.barStartedAt = now;
    } else {
      this.updateReplayFrame(next, progress, now);
    }
    if (replay.playing) this.replayFrame = requestAnimationFrame((time) => this.animateReplay(time));
  }

  beginReplayPick() {
    if (this.bars.length < 2) return;
    if (this.replay?.playing) this.toggleReplay();
    this.replayPicking = true;
    this.ensureReplayBar();
    this.updateReplayBar();
    this.app.replayPickPane = this;
    this.app.setTool("replay-pick");
    this.app.syncToolbar();
  }

  cancelReplayPick() {
    this.replayPicking = false;
    if (!this.replay) {
      this.replayBar?.remove();
      this.replayBar = null;
    } else this.updateReplayBar();
    if (this.app.active === this) this.app.syncToolbar();
  }

  ensureReplayBar() {
    let bar = this.replayBar;
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "replay-bar";
      bar.innerHTML = `<span class="hint">Replay</span>
        <button data-r="back" title="Step back" aria-label="Step back">&#9664;&#9664;</button>
        <button data-r="play" title="Play" aria-label="Play">&#9654;</button>
        <button data-r="fwd" title="Step forward" aria-label="Step forward">&#9654;&#9654;</button>
        <select data-r="speed" title="Speed" aria-label="Replay speed"><option value="0.5">0.5x</option><option value="1">1x</option><option value="2" selected>2x</option><option value="5">5x</option><option value="10">10x</option></select>
        <button data-r="follow" title="Follow latest replay candle" aria-label="Follow replay" aria-pressed="true">Follow</button>
        <button data-r="pick" title="Pick a new start bar">Jump to…</button>
        ${this.app.panes.length > 1 ? `<label class="hint" title="Replay every chart in the layout to the same moment"><input type="checkbox" data-r="sync" ${this.app.settings.syncReplay ? "checked" : ""}> All charts</label>` : ""}
        <button data-r="exit" title="Back to live">Exit</button>`;
      this.replayBar = bar;
      bar.addEventListener("click", (e) => {
        const r = e.target.closest("[data-r]")?.dataset.r;
        if (r === "back") this.replayStep(-1);
        if (r === "fwd") this.replayStep(1);
        if (r === "play") this.toggleReplay();
        if (r === "follow" && this.replay) {
          if (this.replay.following) this.pauseReplayFollow();
          else {
            this.replay.following = true;
            this.prepareReplayFollow();
            this.updateFollowButton();
            if (this.replay.playing) this.followReplayView();
          }
        }
        if (r === "pick") this.beginReplayPick();
        if (r === "exit") {
          if (this.replayPicking) this.app.setTool("cursor");
          if (this.replay) this.stopReplay();
        }
      });
      const sync = bar.querySelector('[data-r="sync"]');
      if (sync)
        sync.onchange = (e) => {
          this.app.settings.syncReplay = e.target.checked;
          this.app.persist();
          if (e.target.checked) this.app.onReplayStart?.(this);
          else this.app.onReplayStop?.(this, { keepSelf: true });
        };
      const speed = bar.querySelector('[data-r="speed"]');
      speed.value = String(this.replaySpeed || 2);
      speed.onchange = (e) => {
        const nextSpeed = Number(e.target.value);
        const replay = this.replay;
        const now = replay?.playing ? performance.now() : replay?.pausedAt;
        if (replay && replay.barStartedAt != null && Number.isFinite(now)) {
          const oldDuration = 1000 / Math.max(0.5, replay.speed || 2);
          const progress = Math.max(0, Math.min(1, (now - replay.barStartedAt) / oldDuration));
          replay.barStartedAt = now - progress * (1000 / nextSpeed);
        }
        this.replaySpeed = nextSpeed;
        if (!this.replay) return;
        this.replay.speed = nextSpeed;
      };
    }
  }

  updateReplayBar() {
    const bar = this.replayBar;
    if (!bar || this.replay?.follower) return;
    for (const button of bar.querySelectorAll('[data-r="back"], [data-r="play"], [data-r="fwd"], [data-r="pick"], [data-r="follow"]'))
      button.disabled = !!this.replayPicking;
    const sync = bar.querySelector('[data-r="sync"]');
    if (sync) sync.disabled = !!this.replayPicking;
    bar.querySelector(".hint").textContent = this.replayPicking ? "Select bar" : "Replay";
    this.updateFollowButton();
  }

  startReplay(index) {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    this.stopLive();
    this.stopOrderFlow();
    this.stopReplayAnimation();
    this.ensureReplayTimeline();
    this.replay = {
      index: Math.max(1, Math.min(index, this.bars.length - 1)),
      playing: false,
      speed: this.replaySpeed || 2,
      following: true,
    };
    this.ensureReplayBar();
    this.replayPicking = false;
    this.updateReplayBar();
    this.render(false);
    // Keep the cut at the same horizontal position and retain the user's zoom.
    if (range) this.chart.timeScale().setVisibleLogicalRange(range);
    this.followOffset = replayFollowOffset(range, this.replayLogical());
    this.app.onReplayStart?.(this);
  }

  // Follow another chart's replay: show only the bars that had finished by `endTime`.
  replayTo(endTime) {
    const sec = parseTf(this.cfg.tf).seconds;
    let i = this.bars.length - 1;
    while (i > 0 && this.bars[i].time + sec > endTime) i--;
    if (!this.replay) {
      this.stopLive();
      this.stopOrderFlow();
      this.ensureReplayTimeline();
      this.replay = { index: i, playing: false, speed: 2, follower: true, following: true };
      this.replayBar?.remove();
      const tag = document.createElement("div");
      tag.className = "replay-bar follower";
      tag.innerHTML = '<span class="hint">Synced replay</span>';
      this.replayBar = tag;
      if (this.app.active === this) this.app.syncToolbar();
    } else {
      const previous = this.replay.index;
      if (i === previous) return;
      this.replay.index = i;
      if (i === previous + 1 && this.advanceReplayFast(i)) { this.followReplayView(); return; }
    }
    this.render(false);
    if (this.replay.follower) {
      if (this.followOffset == null) this.prepareReplayFollow();
      else this.followReplayView();
    }
  }

  replayStep(dir) {
    if (!this.replay) return;
    if (this.replay.playing) this.toggleReplay();
    if (this.replay.currentBar) {
      this.replay.currentBar = null;
      this.replay.barStartedAt = null;
      this.render(false);
    }
    const next = this.replay.index + dir;
    if (next < 1 || next >= this.bars.length) {
      if (this.replay.playing) this.toggleReplay();
      return;
    }
    this.replay.index = next;
    if (dir !== 1 || !this.advanceReplayFast(next)) this.render(false);
    if (this.replay.playing && this.replay.following) this.followReplayView();
    this.app.onReplayBar?.(this, this.bars[next]);
  }

  toggleReplay() {
    if (!this.replay) return;
    if (this.replay.playing) {
      this.replay.playing = false;
      this.replay.pausedAt = performance.now();
      this.stopReplayAnimation();
      this.stopFollowAnimation();
    } else {
      this.replay.playing = true;
      if (this.replay.pausedAt != null && this.replay.barStartedAt != null)
        this.replay.barStartedAt += performance.now() - this.replay.pausedAt;
      this.replay.pausedAt = null;
      this.replayFrame = requestAnimationFrame((now) => this.animateReplay(now));
    }
    const btn = this.replayBar?.querySelector('[data-r="play"]');
    if (btn) {
      btn.innerHTML = this.replay.playing ? "&#10074;&#10074;" : "&#9654;";
      btn.title = this.replay.playing ? "Pause" : "Play";
      btn.setAttribute("aria-label", btn.title);
    }
  }

  stopReplay() {
    if (this.app.replayPickPane === this) this.app.setTool("cursor");
    this.stopReplayAnimation();
    this.stopFollowAnimation();
    this.followOffset = null;
    const wasFollower = this.replay?.follower;
    this.replay = null;
    this.replayBar?.remove();
    this.replayBar = null;
    this.render(true);
    this.clearReplayTimeline();
    this.startLive();
    if (!wasFollower) this.app.onReplayStop?.(this);
    else if (this.app.active === this) this.app.syncToolbar();
  }

  // ---------- export ----------
  screenshot() {
    const canvas = this.chart.takeScreenshot(true);
    const ctx = canvas.getContext("2d");
    ctx.font = "600 14px -apple-system, Segoe UI, Roboto, sans-serif";
    ctx.fillStyle = css("--text");
    ctx.fillText(`${displayTicker(this.cfg.symbol)} · ${this.cfg.tf}`, 12, 22);
    return canvas;
  }

  // Time left on the forming candle, under the last price on the price scale (like TradingView).
  tickCountdown() {
    const last = this.bars.at(-1);
    const text = last && !this.replay && this.look().countdown && !PRICE_ONLY.includes(this.cfg.type)
      ? barCountdown(last.time, this.cfg.tf, Date.now() / 1000) : "";
    const y = text ? this.main?.priceToCoordinate(this.shown.at(-1)?.close ?? last.close) : null;
    if (y == null || y < 0 || y > this.chart.panes()[0].getHeight() - 10) return this.countEl.classList.add("hidden");
    this.countEl.textContent = text;
    this.countEl.style.top = `${y + 10}px`;
    this.countEl.style.width = `${this.chart.priceScale("right").width()}px`;
    this.countEl.style.right = "0px";
    const b = this.shown.at(-1) ?? last, L = this.look();
    this.countEl.style.background = b.close >= b.open ? L.up : L.down;
    this.countEl.classList.remove("hidden");
  }

  destroy() {
    if (this.closeScaleMenuHandler) document.removeEventListener("pointerdown", this.closeScaleMenuHandler);
    this.hidePriceScaleAction();
    this.priceScaleAdd?.remove();
    this.priceScaleMenu?.remove();
    this.alarmTagEl?.remove();
    this.timeAxisHighlightEl?.remove();
    this.timeAxisResizeObserver?.disconnect();
    if (this.timeAxisRangeHandler)
      this.chart.timeScale().unsubscribeVisibleLogicalRangeChange(this.timeAxisRangeHandler);
    this.navigation?.destroy();
    this.stopFollowAnimation();
    clearInterval(this.countTimer);
    this.stopLive();
    this.stopOrderFlow();
    this.stopReplayAnimation();
    this.replayBar?.remove();
    this.chart.remove();
  }
}
