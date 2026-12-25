// Drawing tools, rendered as a Lightweight Charts series primitive. Points are stored as
// { time (UTC seconds), price } so drawings stay put when you change timeframe.

export const TOOLS = [
  { id: "cursor", label: "Cursor", icon: '<path d="M5 3l14 7-6 2-2 6z"/>' },
  {
    id: "trend",
    label: "Trend line",
    points: 2,
    icon: '<path d="M4 19L20 5"/><circle cx="4" cy="19" r="1.6"/><circle cx="20" cy="5" r="1.6"/>',
  },
  {
    id: "hline",
    label: "Horizontal line",
    points: 1,
    icon: '<path d="M3 12h18"/><circle cx="12" cy="12" r="1.6"/>',
  },
  {
    id: "hray",
    label: "Horizontal ray",
    points: 1,
    icon: '<path d="M8 12h13"/><circle cx="8" cy="12" r="1.6"/>',
  },
  {
    id: "vline",
    label: "Vertical line",
    points: 1,
    icon: '<path d="M12 3v18"/><circle cx="12" cy="12" r="1.6"/>',
  },
  {
    id: "channel",
    label: "Parallel channel",
    points: 3,
    icon: '<path d="M3 15L15 5M9 21l12-10"/>',
  },
  {
    id: "path",
    label: "Path",
    points: Infinity,
    icon: '<path d="M3 18l5-9 5 6 8-11"/><circle cx="3" cy="18" r="1.5"/><circle cx="8" cy="9" r="1.5"/><circle cx="13" cy="15" r="1.5"/><circle cx="21" cy="4" r="1.5"/>',
  },
  {
    id: "rect",
    label: "Rectangle",
    points: 2,
    icon: '<rect x="4" y="6" width="16" height="12" rx="1"/>',
  },
  {
    id: "fib",
    label: "Fib retracement",
    points: 2,
    icon: '<path d="M3 5h18M3 10h18M3 14h18M3 19h18" stroke-dasharray="2 2"/>',
  },
  {
    id: "measure",
    label: "Price range / measure",
    points: 2,
    icon: '<path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4"/>',
  },
  {
    id: "long",
    label: "Long position",
    points: 1,
    icon: '<rect x="3" y="3" width="18" height="18" rx="4"/><text x="8.2" y="16.1" fill="currentColor" stroke="none" font-size="11" font-weight="700" font-family="Arial, sans-serif">L</text><path d="M16 16V8m-3 3 3-3 3 3"/>',
  },
  {
    id: "short",
    label: "Short position",
    points: 1,
    icon: '<rect x="3" y="3" width="18" height="18" rx="4"/><text x="7.8" y="16.1" fill="currentColor" stroke="none" font-size="11" font-weight="700" font-family="Arial, sans-serif">S</text><path d="M16 8v8m-3-3 3 3 3-3"/>',
  },
  {
    id: "text",
    label: "Text note",
    points: 1,
    icon: '<path d="M5 6h14M12 6v13"/>',
  },
];
export const TOOL_BY_ID = Object.fromEntries(TOOLS.map((t) => [t.id, t]));
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618];

// Shift: the end point `b` locked to the nearest 45° step from `a` (pixels). axis says when the
// result is flat ("h") or upright ("v"), so callers can copy the anchor's price or time exactly.
export function constrain45(a, b) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    r = Math.hypot(dx, dy);
  if (!r) return { x: b.x, y: b.y, axis: null };
  const k = ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
  const ang = (k * Math.PI) / 4;
  return {
    x: a.x + r * Math.cos(ang),
    y: a.y + r * Math.sin(ang),
    axis: k % 4 === 0 ? "h" : k % 4 === 2 ? "v" : null,
  };
}

// Ctrl (Cmd on Mac): the bar's open, high, low or close nearest to `price`.
export function snapToOHLC(bar, price) {
  return [bar.open, bar.high, bar.low, bar.close].reduce((best, v) =>
    Math.abs(v - price) < Math.abs(best - price) ? v : best,
  );
}

const COLORS = {
  line: "#2962ff",
  fib: "#787b86",
  up: "rgba(8,153,129,",
  down: "rgba(242,54,69,",
};

export function positionSpan(entryX, endX) {
  const end = entryX + (endX < entryX ? -1 : 1) * Math.max(Math.abs(endX - entryX), 40);
  return { left: Math.min(entryX, end), right: Math.max(entryX, end), end };
}

export function drawingStyle(d) {
  const style = {
    lineWidth: 2, lineStyle: "solid", arrowheads: "none", borderVisible: true, fillVisible: true,
    fillOpacity: 12, fillColor: d.color || "#2962ff", extendLeft: false, extendRight: false,
    textColor: d.color || "#2962ff", textSize: 13, ...d.style,
  };
  if (d.type === "path" && !["none", "end"].includes(style.arrowheads)) style.arrowheads = "none";
  if (d.type === "fib") {
    const saved = Array.isArray(style.fibLevels) ? style.fibLevels : [];
    const fallback = /^#[0-9a-f]{6}$/i.test(d.color || "") ? d.color : COLORS.fib;
    style.fibLevels = FIB_LEVELS.map((level) => {
      const item = saved.find((entry) => Number(entry.level) === level);
      const color = /^#[0-9a-f]{6}$/i.test(item?.color || "") ? item.color : fallback;
      return { level, visible: item?.visible !== false, color };
    });
    style.fibLabelSide = style.fibLabelSide === "right" ? "right" : "left";
    style.fibShowPrice = style.fibShowPrice !== false;
  }
  return style;
}

export function pipSize(symbol) {
  const code = String(symbol || "").split(":").at(-1).replace(/[^a-z]/gi, "").toUpperCase();
  if (code.includes("XAU") || code.includes("GOLD") || code.includes("PAXG")) return 0.01;
  if (/^[A-Z]{6}$/.test(code)) return code.endsWith("JPY") ? 0.01 : 0.0001;
  return 0.01;
}

// Screen-space arrowheads follow the first and last nonzero path segments.
export function pathArrowSegments(points, mode, width = 2) {
  const result = [];
  const add = (tip, inside) => {
    const angle = Math.atan2(tip.y - inside.y, tip.x - inside.x);
    const length = 9 + Math.max(1, width) * 1.5;
    const wing = (offset) => ({ x: tip.x - length * Math.cos(angle + offset), y: tip.y - length * Math.sin(angle + offset) });
    result.push([wing(Math.PI / 6), tip, wing(-Math.PI / 6)]);
  };
  if (points.length < 2) return result;
  const first = points[0], last = points.at(-1);
  const different = (a, b) => a.x !== b.x || a.y !== b.y;
  if (mode === "start" || mode === "both") {
    const next = points.find((p) => different(p, first));
    if (next) add(first, next);
  }
  if (mode === "end" || mode === "both") {
    const previous = [...points].reverse().find((p) => different(p, last));
    if (previous) add(last, previous);
  }
  return result;
}

export function rectangleBounds(a, b, style, width) {
  return {
    left: style.extendLeft ? 0 : Math.min(a.x, b.x),
    right: style.extendRight ? width : Math.max(a.x, b.x),
    top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y),
  };
}

export function moveRectangleHandle(d, handle, p) {
  if (handle === 0 || handle === 1) d.points[handle] = p;
  else if (handle === 2) {
    d.points[0] = { ...d.points[0], time: p.time };
    d.points[1] = { ...d.points[1], price: p.price };
  } else if (handle === 3) {
    d.points[1] = { ...d.points[1], time: p.time };
    d.points[0] = { ...d.points[0], price: p.price };
  }
}

export function positionLevels(drawing) {
  const [entry, stopPoint, targetPoint] = drawing.points;
  const direction = drawing.type === "long" ? 1 : -1;
  const markerRisk =
    Math.abs(entry.price - stopPoint.price) || Math.abs(entry.price) * 0.01;
  // Older drawings stored a risk marker; version 1 stores the stop as an absolute price.
  const stop =
    drawing.positionVersion === 1
      ? stopPoint.price
      : entry.price - direction * markerRisk;
  const risk = Math.abs(entry.price - stop) || Math.abs(entry.price) * 0.01;
  const target = targetPoint
    ? targetPoint.price
    : entry.price + direction * risk * (drawing.rr || 2);
  return {
    stop,
    target,
    rr: ((target - entry.price) * direction) / risk,
  };
}

// A position is placed with one click. Its price levels stay fixed until edited.
export function createPositionDrawing(type, entry, endTime, risk, id) {
  const direction = type === "long" ? 1 : -1;
  return {
    id, type, positionVersion: 1,
    points: [
      { ...entry },
      { time: endTime, price: entry.price - direction * risk },
      { time: endTime, price: entry.price + direction * risk * 2 },
    ],
  };
}

// Find the first post-entry candle that reaches a level. OHLC cannot always
// establish which level came first when both occur in the same candle.
export function positionOutcome(drawing, bars, count = bars.length) {
  if (!["long", "short"].includes(drawing.type) || drawing.points.length < 2 || !count) return null;
  const [entry, end] = drawing.points;
  if (end.time <= entry.time) return null;
  const { stop, target } = positionLevels(drawing);
  const nearest = (time) => {
    let lo = 0, hi = count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time < time) lo = mid + 1;
      else hi = mid;
    }
    if (lo === count) return count - 1;
    if (lo > 0 && time - bars[lo - 1].time <= bars[lo].time - time) return lo - 1;
    return lo;
  };
  // Never attach a future drawing to the last available candle.
  if (entry.time > bars[count - 1].time || end.time < bars[0].time) return null;
  const first = nearest(entry.time);
  let lo = 0, hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time <= end.time) lo = mid + 1;
    else hi = mid;
  }
  const last = lo - 1;
  if (last < first) return null;
  let entered = -1;
  const long = drawing.type === "long";
  for (let i = first; i <= last; i++) {
    const bar = bars[i];
    if (![bar.open, bar.high, bar.low, bar.close].every(Number.isFinite)) continue;
    if (entered < 0) {
      if (bar.low <= entry.price && bar.high >= entry.price) entered = i;
      // The entry candle's intrabar ordering is unknown.
      continue;
    }
    const targetHit = long ? bar.high >= target : bar.low <= target;
    const stopHit = long ? bar.low <= stop : bar.high >= stop;
    if (!targetHit && !stopHit) continue;
    const openTarget = long ? bar.open >= target : bar.open <= target;
    const openStop = long ? bar.open <= stop : bar.open >= stop;
    const kind = openTarget ? "target" : openStop ? "stop" :
      targetHit && stopHit ? "both" : targetHit ? "target" : "stop";
    return {
      kind, entryTime: bars[entered].time, time: bar.time,
      price: kind === "target" ? target : kind === "stop" ? stop : entry.price,
    };
  }
  if (entered < 0) return null;
  const bar = bars[last];
  return { kind: "open", entryTime: bars[entered].time, time: bar.time, price: bar.close };
}

export function withPositionTarget(drawing) {
  if (
    !["long", "short"].includes(drawing.type) ||
    !Array.isArray(drawing.points) ||
    drawing.points.length < 2
  ) return drawing;
  const { stop, target } = positionLevels(drawing);
  const points = [...drawing.points];
  points[1] = { ...points[1], price: stop };
  if (points.length === 2) points.push({ ...points[1], price: target });
  return {
    ...drawing,
    positionVersion: 1,
    points,
  };
}

export function movePositionHandle(drawing, handle, point, keepTime = false) {
  if (keepTime && drawing.points[handle]) {
    point = { ...point, time: drawing.points[handle].time };
  }
  if (!["long", "short"].includes(drawing.type)) {
    drawing.points[handle] = point;
    return;
  }
  if (handle === 3 && drawing.points[2]) {
    drawing.points[1] = { ...drawing.points[1], time: point.time };
    drawing.points[2] = { ...drawing.points[2], time: point.time };
    return;
  }
  const direction = drawing.type === "long" ? 1 : -1;
  const [entry, stopPoint, targetPoint] = drawing.points;
  if (handle === 0 && (
    (point.price - stopPoint.price) * direction <= 0 ||
    (targetPoint && (targetPoint.price - point.price) * direction <= 0)
  )) return;
  if (handle === 1 && (entry.price - point.price) * direction <= 0) return;
  if (handle === 2 && (point.price - entry.price) * direction <= 0) return;
  drawing.positionVersion = 1;
  if (handle === 2 && drawing.points[1]) {
    drawing.points[2] = { ...point, time: drawing.points[1].time };
    return;
  }
  drawing.points[handle] = point;
  if (handle === 1 && drawing.points[2]) {
    drawing.points[2] = { ...drawing.points[2], time: point.time };
  }
}

export class DrawingLayer {
  constructor(pane) {
    this.pane = pane;
    this.items = [];
    this.temp = null;
    this.selected = null;
    this.hovered = null;
    this.indicatorRays = [];
    this.indicatorVerticals = [];
    this.alerts = [];
    this.axisPriceLines = new Map();
    this.positionCache = new WeakMap();
    this._view = {
      zOrder: () => "top",
      renderer: () => ({
        draw: (target) =>
          target.useMediaCoordinateSpace(({ context, mediaSize }) =>
            this.draw(context, mediaSize),
          ),
      }),
    };
  }

  get selected() {
    return this._selected;
  }
  set selected(drawing) {
    this._selected = drawing;
    this.pane.onDrawingSelectionChanged?.(drawing);
  }

  // --- ISeriesPrimitive ---
  attached({ series, requestUpdate }) {
    this.series = series;
    this.requestUpdate = requestUpdate;
  }
  detached() {
    for (const { line } of this.axisPriceLines.values()) {
      try { this.series?.removePriceLine(line); } catch { /* series is already detached */ }
    }
    this.axisPriceLines.clear();
    this.series = null;
  }
  updateAllViews() {}
  paneViews() {
    return [this._view];
  }
  update() {
    this.pane.updateTimeAxisHighlight?.();
    this.requestUpdate?.();
  }

  setHovered(drawing) {
    if (this.hovered === drawing) return;
    this.hovered = drawing;
    this.update();
  }

  x(t) {
    return this.pane.timeToX(t);
  }
  y(p) {
    return this.series?.priceToCoordinate(p) ?? null;
  }

  setItems(items) {
    this.items = (items || []).map(withPositionTarget);
    this.hovered = null;
    this.selected = null;
    this.update();
  }

  setIndicatorLines({ rays = [], verticals = [] } = {}) {
    this.indicatorRays = rays;
    this.indicatorVerticals = verticals;
    this.update();
  }

  setAlerts(alerts = []) {
    this.alerts = Array.isArray(alerts) ? alerts : [];
    this.update();
  }

  draw(ctx, size) {
    this.syncAxisPriceLines(size);
    ctx.save();
    ctx.font = "11px -apple-system, Segoe UI, Roboto, sans-serif";
    this.drawIndicatorLines(ctx, size);
    this.drawAlerts(ctx, size);
    for (const d of [...this.items, ...(this.temp ? [this.temp] : [])]) {
      ctx.save();
      try {
        this.drawOne(ctx, size, d, d === this.selected || d === this.temp);
      } catch {
        /* off-screen */
      } finally {
        ctx.restore();
      }
    }
    ctx.restore();
  }

  drawAlerts(ctx, size) {
    ctx.save();
    for (const alert of this.alerts) {
      const y = this.y(alert.price);
      if (!Number.isFinite(y) || y < 0 || y > size.height || size.width < 8) continue;
      const color = alert.active ? "#b9bec8" : "#737985";
      ctx.globalAlpha = alert.active ? 0.9 : 0.45;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size.width - 7, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(size.width - 7, y - 4);
      ctx.lineTo(size.width - 1, y);
      ctx.lineTo(size.width - 7, y + 4);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  // Keep drawing coordinates on the chart's price scale, where they stay aligned with the grid.
  // A diagonal ray's marker follows the price where its projected line meets the right edge.
  syncAxisPriceLines(size) {
    if (!this.series?.createPriceLine) return;
    const wanted = new Map();
    for (const d of this.items) {
      if (!["hline", "hray", "ray"].includes(d.type) || !d.points?.length) continue;
      const [a, b] = d.points;
      let price = a.price;
      if (d.type === "ray") {
        if (!b) continue;
        const ax = this.x(a.time), bx = this.x(b.time);
        const ay = this.y(a.price), by = this.y(b.price);
        if (ax == null || bx == null || ay == null || by == null || bx <= ax || ax > size.width) continue;
        const yAtScale = ay + ((size.width - ax) * (by - ay)) / (bx - ax);
        if (yAtScale < 0 || yAtScale > size.height) continue;
        price = this.series.coordinateToPrice(yAtScale);
      } else if (d.type === "hray") {
        const ax = this.x(a.time);
        if (ax == null || ax > size.width) continue;
      }
      if (!Number.isFinite(price)) continue;
      wanted.set(d.id, { price, color: d.color || COLORS.line });
    }

    for (const [id, previous] of this.axisPriceLines) {
      if (!wanted.has(id)) {
        try { this.series.removePriceLine(previous.line); } catch { /* already removed */ }
        this.axisPriceLines.delete(id);
      }
    }
    for (const [id, marker] of wanted) {
      const options = {
        price: marker.price,
        color: marker.color,
        lineVisible: false,
        axisLabelVisible: true,
        axisLabelColor: marker.color,
        axisLabelTextColor: "#ffffff",
      };
      const previous = this.axisPriceLines.get(id);
      if (previous) {
        if (previous.price !== marker.price || previous.color !== marker.color) {
          previous.line.applyOptions(options);
          this.axisPriceLines.set(id, { ...marker, line: previous.line });
        }
      } else {
        const line = this.series.createPriceLine(options);
        this.axisPriceLines.set(id, { ...marker, line });
      }
    }
  }

  drawIndicatorLines(ctx, size) {
    ctx.save();
    for (const ray of this.indicatorRays) {
      const x = this.x(ray.time);
      const y = this.y(ray.price);
      if (x == null || y == null || x > size.width || y < 0 || y > size.height)
        continue;
      ctx.strokeStyle = ray.color;
      ctx.lineWidth = ray.width || 1;
      ctx.setLineDash(ray.style === "dashed" ? [4, 3] : []);
      ctx.beginPath();
      ctx.moveTo(Math.max(0, x), y);
      ctx.lineTo(size.width, y);
      ctx.stroke();
    }
    for (const vertical of this.indicatorVerticals) {
      const x = this.x(vertical.time);
      if (x == null || x < 0 || x > size.width) continue;
      ctx.strokeStyle = vertical.color;
      ctx.lineWidth = vertical.width || 1;
      ctx.setLineDash(vertical.style === "dashed" ? [4, 3] : []);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, size.height);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  outcomeFor(d) {
    const data = this.pane.positionBars?.();
    if (!data?.count) return null;
    const { bars, count } = data;
    const last = bars[count - 1];
    const signature = [
      d.type, ...d.points.flatMap((p) => [p.time, p.price]),
      d.positionVersion, count, last.time, last.open, last.high, last.low, last.close,
    ].join("|");
    const cached = this.positionCache.get(d);
    if (cached?.bars === bars && cached.signature === signature) return cached.outcome;
    const outcome = positionOutcome(d, bars, count);
    this.positionCache.set(d, { bars, signature, outcome });
    return outcome;
  }

  drawOne(ctx, size, d, active) {
    const pts = d.points.map((p) => ({
      x: this.x(p.time),
      y: this.y(p.price),
      ...p,
    }));
    if (pts.some((p) => p.x == null || p.y == null)) return;
    const color = d.color || COLORS.line;
    const style = drawingStyle(d);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = style.lineWidth;
    ctx.setLineDash(style.lineStyle === "dashed" ? [6, 4] : style.lineStyle === "dotted" ? [2, 3] : []);
    const [a, b, c] = pts;
    const line = (x1, y1, x2, y2) => {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };
    const label = (txt, x, y, align = "left", bg = null) => {
      ctx.textAlign = align;
      ctx.textBaseline = "middle";
      if (bg) {
        const w = ctx.measureText(txt).width + 10;
        ctx.fillStyle = bg;
        ctx.fillRect(
          align === "center" ? x - w / 2 : align === "right" ? x - w : x,
          y - 9,
          w,
          18,
        );
        ctx.fillStyle = "#fff";
        ctx.fillText(
          txt,
          align === "center" ? x : align === "right" ? x - 5 : x + 5,
          y,
        );
        ctx.fillStyle = color;
      } else ctx.fillText(txt, x, y);
    };
    const extend = (p, q, both) => {
      const dx = q.x - p.x,
        dy = q.y - p.y;
      if (dx === 0 && dy === 0) return [p, q];
      const far = 1e5;
      const len = Math.hypot(dx, dy);
      const e2 = { x: p.x + (dx / len) * far, y: p.y + (dy / len) * far };
      const e1 = both
        ? { x: p.x - (dx / len) * far, y: p.y - (dy / len) * far }
        : p;
      return [e1, e2];
    };
    const price = (v) => this.pane.formatPrice(v);

    switch (d.type) {
      case "trend":
        line(a.x, a.y, b.x, b.y);
        break;
      case "path":
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
        ctx.stroke();
        ctx.save();
        ctx.setLineDash([]);
        for (const head of pathArrowSegments(pts, style.arrowheads, style.lineWidth)) {
          ctx.beginPath();
          ctx.moveTo(head[0].x, head[0].y);
          ctx.lineTo(head[1].x, head[1].y);
          ctx.lineTo(head[2].x, head[2].y);
          ctx.stroke();
        }
        ctx.restore();
        break;
      case "ray": {
        const [p, q] = extend(a, b, false);
        line(p.x, p.y, q.x, q.y);
        break;
      }
      case "extended": {
        const [p, q] = extend(a, b, true);
        line(p.x, p.y, q.x, q.y);
        break;
      }
      case "hline":
        line(0, a.y, size.width, a.y);
        if (d.orderLine) label(d.orderLine, 6, a.y - 11, "left", color);
        break;
      case "hray":
        line(a.x, a.y, size.width, a.y);
        break;
      case "vline":
        line(a.x, 0, a.x, size.height);
        break;
      case "channel": {
        line(a.x, a.y, b.x, b.y);
        if (c) {
          const off =
            c.y - (a.y + ((b.y - a.y) * (c.x - a.x)) / (b.x - a.x || 1));
          line(a.x, a.y + off, b.x, b.y + off);
          ctx.globalAlpha = 0.08;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.lineTo(b.x, b.y + off);
          ctx.lineTo(a.x, a.y + off);
          ctx.closePath();
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        break;
      }
      case "rect": {
        const { left, right, top, bottom } = rectangleBounds(a, b, style, size.width);
        if (right < left) break;
        if (style.fillVisible) {
          ctx.fillStyle = style.fillColor;
          ctx.globalAlpha = Math.max(0, Math.min(100, style.fillOpacity)) / 100;
          ctx.fillRect(left, top, right - left, bottom - top);
          ctx.globalAlpha = 1;
        }
        if (style.borderVisible) {
          line(left, top, right, top);
          line(left, bottom, right, bottom);
          if (!style.extendLeft) line(left, top, left, bottom);
          if (!style.extendRight) line(right, top, right, bottom);
        }
        if (d.text && right > left && bottom > top) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(left + 3, top + 3, Math.max(0, right - left - 6), Math.max(0, bottom - top - 6));
          ctx.clip();
          ctx.fillStyle = style.textColor;
          ctx.font = `${style.textSize}px -apple-system, Segoe UI, sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          const lines = String(d.text).split("\n");
          lines.forEach((text, i) => ctx.fillText(text, (left + right) / 2,
            (top + bottom) / 2 + (i - (lines.length - 1) / 2) * (style.textSize + 2), Math.max(1, right - left - 10)));
          ctx.restore();
        }
        break;
      }
      case "fib": {
        const x1 = Math.min(a.x, b.x),
          x2 = Math.max(a.x, b.x);
        for (const item of style.fibLevels) {
          if (!item.visible) continue;
          const p = b.price + (a.price - b.price) * item.level;
          const y = this.y(p);
          if (y == null) continue;
          ctx.strokeStyle = item.color;
          line(x1, y, x2, y);
          ctx.fillStyle = item.color;
          const text = style.fibShowPrice ? String(item.level) + " (" + price(p) + ")" : String(item.level);
          if (style.fibLabelSide === "right") label(text, x2 - 2, y - 8, "right");
          else label(text, x1 + 2, y - 8);
        }
        ctx.strokeStyle = d.color || COLORS.fib;
        ctx.setLineDash([3, 3]);
        line(a.x, a.y, b.x, b.y);
        ctx.setLineDash([]);
        break;
      }
      case "measure": {
        const up = b.price >= a.price;
        ctx.fillStyle = (up ? COLORS.up : COLORS.down) + "0.15)";
        ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
        ctx.strokeStyle = (up ? COLORS.up : COLORS.down) + "1)";
        line((a.x + b.x) / 2, a.y, (a.x + b.x) / 2, b.y);
        const bars = Math.round(
          this.pane.logicalOf(b.time) - this.pane.logicalOf(a.time),
        );
        const diff = b.price - a.price,
          pct = (diff / a.price) * 100;
        const pips = Math.round(diff / pipSize(this.pane.cfg?.symbol));
        const pipLabel = (pips >= 0 ? "+" : "") + pips + " pips";
        ctx.fillStyle = (up ? COLORS.up : COLORS.down) + "1)";
        label(
          (diff >= 0 ? "+" : "") + price(diff) + " (" + (pct >= 0 ? "+" : "") + pct.toFixed(2) + "%)  " + pipLabel + "  " + bars + " bars",
          (a.x + b.x) / 2,
          b.y + (up ? -14 : 14),
          "center",
          (up ? COLORS.up : COLORS.down) + "0.9)",
        );
        break;
      }
      case "long":
      case "short": {
        const showDetails = active || d === this.hovered;
        const { stop, target, rr } = positionLevels(d);
        const ys = this.y(stop);
        const yt = this.y(target);
        if (ys == null || yt == null) break;
        const span = positionSpan(a.x, b.x);
        const { left, right } = span;
        const width = right - left;
        const zone = (y, fill, border) => {
          ctx.fillStyle = fill;
          ctx.fillRect(left, Math.min(a.y, y), width, Math.abs(y - a.y));
          ctx.strokeStyle = border;
          ctx.lineWidth = 1;
          line(left, y, right, y);
          line(left, a.y, left, y);
          line(right, a.y, right, y);
        };
        zone(yt, "rgba(76,175,80,0.18)", "rgba(76,175,80,0.5)");
        zone(ys, "rgba(239,83,80,0.18)", "rgba(239,83,80,0.5)");

        const outcome = this.outcomeFor(d);
        if (outcome) {
          const start = this.x(outcome.entryTime);
          const end = this.x(outcome.time);
          const hitY = this.y(outcome.price);
          if (start != null && end != null && hitY != null) {
            const from = Math.max(left, Math.min(right, start));
            const to = Math.max(left, Math.min(right, end));
            if (outcome.kind !== "both") {
              const isProfit = outcome.kind === "target" ||
                (outcome.kind === "open" && (outcome.price - a.price) * (d.type === "long" ? 1 : -1) >= 0);
              const progressColor = isProfit ? "#66bb6a" : "#ef5350";
              const progressFill = isProfit ? "rgba(76,175,80,0.38)" : "rgba(239,83,80,0.34)";
              const verticalTop = Math.min(yt, ys, a.y);
              const verticalBottom = Math.max(yt, ys, a.y);

              // Shade the portion of the position that has progressed up to the latest
              // candle, then mark that candle across the full position grid.
              if (Math.abs(hitY - a.y) > 0.5 && Math.abs(to - from) > 0.5) {
                ctx.fillStyle = progressFill;
                ctx.fillRect(Math.min(from, to), Math.min(a.y, hitY), Math.abs(to - from), Math.abs(hitY - a.y));
                ctx.strokeStyle = progressColor;
                ctx.lineWidth = 1;
                line(to, Math.min(a.y, hitY), to, Math.max(a.y, hitY));
                line(Math.min(from, to), hitY, Math.max(from, to), hitY);
              }
              ctx.strokeStyle = progressColor;
              ctx.globalAlpha = 0.75;
              ctx.setLineDash([3, 3]);
              line(to, verticalTop, to, verticalBottom);
              ctx.setLineDash([]);
              ctx.globalAlpha = 1;
            }
            ctx.strokeStyle = outcome.kind === "both" ? "#ffb74d" : "rgba(178,181,190,0.8)";
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 4]);
            line(from, a.y, to, hitY);
            ctx.setLineDash([]);
            if (showDetails && (outcome.kind === "target" || outcome.kind === "stop")) {
              ctx.beginPath();
              ctx.arc(to, hitY, 3, 0, Math.PI * 2);
              ctx.fillStyle = outcome.kind === "target" ? "#66bb6a" : "#ef5350";
              ctx.fill();
            }
          }
        }

        // The entry is the shared boundary between the two shaded areas.
        ctx.strokeStyle = "#b2b5be";
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 4]);
        line(left, a.y, right, a.y);
        ctx.setLineDash([]);

        if (!showDetails) break;
        const percent = (v, sign) => a.price === 0 ? "" :
          " (" + sign + (Math.abs((v - a.price) / a.price) * 100).toFixed(2) + "%)";
        const occupied = [];
        const positionLabel = (text, desiredY, background) => {
          const halfWidth = Math.min((ctx.measureText(text).width + 10) / 2, size.width / 2);
          const x = Math.max(halfWidth, Math.min(left + width / 2, size.width - halfWidth));
          const clampY = (y) => Math.max(10, Math.min(size.height - 10, y));
          const candidates = [
            clampY(desiredY), 10, size.height - 10,
            ...occupied.flatMap((y) => [y - 20, y + 20]),
          ].filter((y) => y >= 10 && y <= size.height - 10 &&
            occupied.every((other) => Math.abs(other - y) >= 19));
          const y = candidates.sort((a, b) => Math.abs(a - desiredY) - Math.abs(b - desiredY))[0] ?? clampY(desiredY);
          occupied.push(y);
          label(text, x, y, "center", background);
        };
        const targetAbove = yt < a.y;
        positionLabel("TP " + price(target) + percent(target, "+"),
          yt + (targetAbove ? -11 : 11), "rgba(8,122,104,0.96)");
        positionLabel("SL " + price(stop) + percent(stop, "-"),
          ys + (targetAbove ? 11 : -11), "rgba(190,40,54,0.96)");
        const status = outcome?.kind === "target" ? " | TP hit" :
          outcome?.kind === "stop" ? " | SL hit" :
          outcome?.kind === "both" ? " | Both hit, order unknown" : "";
        positionLabel("Entry " + price(a.price) + "  |  R:R " + rr.toFixed(2) + status,
          a.y - 11, outcome?.kind === "target" ? "rgba(8,122,104,0.96)" :
            outcome?.kind === "stop" ? "rgba(190,40,54,0.96)" :
            outcome?.kind === "both" ? "rgba(133,87,23,0.96)" : "rgba(55,61,73,0.96)");
        break;
      }
      case "text": {
        ctx.font = `${style.textSize}px -apple-system, Segoe UI, Roboto, sans-serif`;
        ctx.fillStyle = style.textColor;
        label(d.text || "Note", a.x, a.y);
        break;
      }
      default:
        break;
    }
    if (!d.locked && (active || (d === this.hovered && ["long", "short"].includes(d.type)))) {
      if (["long", "short"].includes(d.type)) {
        const end = positionSpan(a.x, b.x).end;
        const { stop, target } = positionLevels(d);
        const handles = [
          { x: a.x, y: a.y, round: true }, { x: end, y: a.y },
          { x: a.x, y: this.y(stop) }, { x: a.x, y: this.y(target) },
        ];
        ctx.fillStyle = "#171b24";
        ctx.strokeStyle = "#2962ff";
        ctx.lineWidth = 1.5;
        for (const h of handles) {
          if (h.y == null) continue;
          if (h.round) {
            ctx.beginPath();
            ctx.arc(h.x, h.y, 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          } else {
            ctx.fillRect(h.x - 4, h.y - 4, 8, 8);
            ctx.strokeRect(h.x - 4, h.y - 4, 8, 8);
          }
        }
      } else if (d.type === "rect") {
        ctx.fillStyle = "#fff";
        ctx.strokeStyle = "#2962ff";
        for (const p of [a, b, { x: a.x, y: b.y }, { x: b.x, y: a.y }]) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      } else {
        ctx.fillStyle = "#fff";
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        for (const p of pts) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
  }

  // Index of the drawing's point under (x, y), or -1, for resizing by its handles.
  handleAt(d, x, y) {
    if (d.type === "rect" && d.points.length >= 2) {
      const [a, b] = d.points.map((p) => ({ x: this.x(p.time), y: this.y(p.price) }));
      if (a.x == null || a.y == null || b.x == null || b.y == null) return -1;
      return [a, b, { x: a.x, y: b.y }, { x: b.x, y: a.y }]
        .findIndex((p) => Math.hypot(p.x - x, p.y - y) <= 7);
    }
    if (["long", "short"].includes(d.type) && d.points.length >= 2) {
      const [entry, stopPoint] = d.points;
      const entryX = this.x(entry.time), stopX = this.x(stopPoint.time);
      if (entryX == null || stopX == null) return -1;
      const end = positionSpan(entryX, stopX).end;
      const { stop, target } = positionLevels(d);
      const handles = [
        [entryX, this.y(entry.price), 0], [end, this.y(entry.price), 3],
        [entryX, this.y(stop), 1], [entryX, this.y(target), 2],
        [stopX, this.y(stop), 1], [stopX, this.y(target), 2],
      ];
      return handles.find(([px, py]) => px != null && py != null && Math.hypot(px - x, py - y) <= 7)?.[2] ?? -1;
    }
    return d.points.findIndex((p) => {
      const px = this.x(p.time), py = this.y(p.price);
      return px != null && py != null && Math.hypot(px - x, py - y) <= 7;
    });
  }

  levelHandleAt(d, x, y) {
    if (!["long", "short"].includes(d.type) || d.points.length < 3) return -1;
    const [entry, stopPoint] = d.points;
    const entryX = this.x(entry.time);
    const stopX = this.x(stopPoint.time);
    if (entryX == null || stopX == null) return -1;
    const { left, right } = positionSpan(entryX, stopX);
    if (x < left - 4 || x > right + 4) return -1;
    const { stop, target } = positionLevels(d);
    const entryY = this.y(entry.price);
    const stopY = this.y(stop);
    const targetY = this.y(target);
    if (targetY != null && Math.abs(targetY - y) <= 7) return 2;
    if (stopY != null && Math.abs(stopY - y) <= 7) return 1;
    if (entryY != null && Math.abs(entryY - y) <= 7) return 0;
    return -1;
  }

  // Nearest drawing within a few pixels of (x, y), for selecting.
  hitTest(x, y) {
    let best = null,
      bestD = 7;
    const segDist = (p, q) => {
      const dx = q.x - p.x,
        dy = q.y - p.y,
        l2 = dx * dx + dy * dy;
      const t = l2
        ? Math.max(0, Math.min(1, ((x - p.x) * dx + (y - p.y) * dy) / l2))
        : 0;
      return Math.hypot(x - (p.x + t * dx), y - (p.y + t * dy));
    };
    for (const d of this.items) {
      const pts = d.points.map((p) => ({
        x: this.x(p.time),
        y: this.y(p.price),
      }));
      if (pts.some((p) => p.x == null || p.y == null)) continue;
      const [a, b] = pts;
      let dist = Infinity;
      if (d.type === "hline") dist = Math.abs(y - a.y);
      else if (d.type === "hray")
        dist = x >= a.x - 4 ? Math.abs(y - a.y) : Infinity;
      else if (d.type === "vline") dist = Math.abs(x - a.x);
      else if (d.type === "text")
        dist =
          x >= a.x - 4 && x <= a.x + 120 && Math.abs(y - a.y) < 12
            ? 0
            : Infinity;
      else if (d.type === "channel" && b) {
        dist = segDist(a, b);
        if (pts[2]) {
          const off = pts[2].y - (a.y + (b.y - a.y) * (pts[2].x - a.x) / (b.x - a.x || 1));
          const c = { x: a.x, y: a.y + off }, q = { x: b.x, y: b.y + off };
          dist = Math.min(dist, segDist(c, q));
          const t = (x - a.x) / (b.x - a.x || 1);
          const midY = a.y + (b.y - a.y) * t;
          if (t >= 0 && t <= 1 && y >= Math.min(midY, midY + off) && y <= Math.max(midY, midY + off))
            dist = Math.min(dist, 3);
        }
      } else if (d.type === "path") {
        for (let i = 1; i < pts.length; i++) dist = Math.min(dist, segDist(pts[i - 1], pts[i]));
      } else if (["rect", "fib", "measure", "long", "short"].includes(d.type)) {
        const bounds = ["long", "short"].includes(d.type) ? pts : [a, b];
        const span = ["long", "short"].includes(d.type)
          ? positionSpan(a.x, b.x)
          : { left: Math.min(...bounds.map((p) => p.x)), right: Math.max(...bounds.map((p) => p.x)) };
        const padding = ["long", "short"].includes(d.type) ? 12 : 40;
        const style = drawingStyle(d);
        const inside =
          x >= (d.type === "rect" && style.extendLeft ? -Infinity : span.left - 4) &&
          x <= (d.type === "rect" && style.extendRight ? Infinity : span.right + 4) &&
          y >= Math.min(...bounds.map((p) => p.y)) - padding &&
          y <= Math.max(...bounds.map((p) => p.y)) + padding;
        dist = inside ? 3 : Infinity;
      } else if (b) {
        const far = (p, q, both) => {
          const dx = q.x - p.x,
            dy = q.y - p.y,
            len = Math.hypot(dx, dy) || 1;
          return [
            both ? { x: p.x - (dx / len) * 1e5, y: p.y - (dy / len) * 1e5 } : p,
            { x: p.x + (dx / len) * 1e5, y: p.y + (dy / len) * 1e5 },
          ];
        };
        const [p, q] =
          d.type === "ray"
            ? far(a, b, false)
            : d.type === "extended"
              ? far(a, b, true)
              : [a, b];
        dist = segDist(p, q);
      }
      if (dist < bestD) {
        bestD = dist;
        best = d;
      }
    }
    return best;
  }
}
