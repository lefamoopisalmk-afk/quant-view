import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DrawingLayer,
  constrain45,
  createPositionDrawing,
  drawingStyle,
  rectangleBounds,
  moveRectangleHandle,
  movePositionHandle,
  positionLevels,
  positionOutcome,
  snapToOHLC,
  withPositionTarget,
} from "../public/js/drawings.js";
import { bindDrawingPlacement, distinctDrawingPoint } from "../public/js/drawing-input.js";

const close = (a, b) => Math.abs(a - b) < 1e-9;

test("channels can be selected on either edge and paths on every segment", () => {
  const layer = new DrawingLayer({ timeToX: (t) => t });
  layer.attached({ series: { priceToCoordinate: (p) => p }, requestUpdate() {} });
  layer.setItems([{ type: "channel", points: [
    { time: 10, price: 10 }, { time: 90, price: 10 }, { time: 50, price: 40 },
  ] }]);
  assert.equal(layer.hitTest(30, 40), layer.items[0]);
  assert.equal(layer.hitTest(30, 25), layer.items[0]);
  layer.setItems([{ type: "path", points: [
    { time: 10, price: 10 }, { time: 30, price: 40 }, { time: 80, price: 10 },
  ] }]);
  assert.equal(layer.hitTest(55, 25), layer.items[0]);
});

test("rectangle extensions and all four corner handles preserve two anchors", () => {
  const d = { type: "rect", style: { extendLeft: true, extendRight: true },
    points: [{ time: 10, price: 20 }, { time: 50, price: 40 }] };
  assert.deepEqual(rectangleBounds({ x: 10, y: 20 }, { x: 50, y: 40 }, drawingStyle(d), 100),
    { left: 0, right: 100, top: 20, bottom: 40 });
  moveRectangleHandle(d, 2, { time: 15, price: 45 });
  assert.deepEqual(d.points, [{ time: 15, price: 20 }, { time: 50, price: 45 }]);
  moveRectangleHandle(d, 3, { time: 60, price: 25 });
  assert.deepEqual(d.points, [{ time: 15, price: 25 }, { time: 60, price: 45 }]);
});

test("Shift locks a line to the nearest 45° step and keeps its length", () => {
  const a = { x: 100, y: 100 };
  const flat = constrain45(a, { x: 200, y: 108 });
  assert.equal(flat.axis, "h");
  assert.ok(close(flat.y, 100));
  const up = constrain45(a, { x: 104, y: 20 });
  assert.equal(up.axis, "v");
  assert.ok(close(up.x, 100));
  const diag = constrain45(a, { x: 160, y: 50 });
  assert.equal(diag.axis, null);
  assert.ok(close(diag.x - 100, 100 - diag.y));
  assert.ok(close(Math.hypot(diag.x - 100, diag.y - 100), Math.hypot(60, 50)));
  assert.equal(constrain45(a, { x: 20, y: 103 }).axis, "h");
  assert.deepEqual(constrain45(a, a), { x: 100, y: 100, axis: null });
});

test("Ctrl snaps to the bar's nearest open, high, low or close", () => {
  const bar = { open: 10, high: 15, low: 8, close: 12 };
  assert.equal(snapToOHLC(bar, 14.2), 15);
  assert.equal(snapToOHLC(bar, 8.9), 8);
  assert.equal(snapToOHLC(bar, 11.3), 12);
  assert.equal(snapToOHLC(bar, 9.9), 10);
});

test("A drawing's points can be grabbed by their handles", () => {
  const layer = new DrawingLayer({ timeToX: (t) => t });
  layer.attached({ series: { priceToCoordinate: (p) => p }, requestUpdate() {} });
  const d = { type: "trend", points: [{ time: 10, price: 10 }, { time: 50, price: 90 }] };
  layer.setItems([d]);
  assert.equal(layer.handleAt(d, 12, 13), 0);
  assert.equal(layer.handleAt(d, 48, 88), 1);
  assert.equal(layer.handleAt(d, 30, 50), -1);
  assert.equal(layer.hitTest(30, 50), d);
});

test("position tools keep the target at 2R initially and allow an independent target", () => {
  const layer = new DrawingLayer({
    timeToX: (time) => time,
    formatPrice: (price) => String(price),
  });
  layer.attached({ series: { priceToCoordinate: (price) => price }, requestUpdate() {} });
  layer.setItems([
    { type: "long", points: [{ time: 10, price: 100 }, { time: 20, price: 90 }] },
    { type: "short", points: [{ time: 10, price: 100 }, { time: 20, price: 110 }] },
  ]);
  const [long, short] = layer.items;
  assert.equal(long.points[2].price, 120);
  assert.equal(short.points[2].price, 80);
  assert.equal(layer.handleAt(long, 20, 120), 2);
  assert.equal(layer.handleAt(long, 30, 120), -1);
  assert.equal(layer.levelHandleAt(long, 30, 100), 0);
  assert.equal(layer.levelHandleAt(long, 30, 90), 1);
  assert.equal(layer.levelHandleAt(long, 30, 120), 2);

  const customTarget = withPositionTarget({
    type: "long",
    points: [
      { time: 10, price: 100 },
      { time: 20, price: 90 },
      { time: 20, price: 125 },
    ],
  });
  assert.equal(customTarget.points[1].price, 90);
  assert.equal(positionLevels(customTarget).target, 125);
  assert.equal(positionLevels(customTarget).rr, 2.5);

  movePositionHandle(customTarget, 2, { time: 30, price: 130 });
  assert.deepEqual(customTarget.points[1], { time: 20, price: 90 });
  assert.deepEqual(customTarget.points[2], { time: 20, price: 130 });

  movePositionHandle(customTarget, 1, { time: 30, price: 88 });
  assert.deepEqual(customTarget.points[1], { time: 30, price: 88 });
  assert.deepEqual(customTarget.points[2], { time: 30, price: 130 });

  const movedRisk = withPositionTarget({
    type: "long",
    points: [{ time: 10, price: 100 }, { time: 20, price: 90 }],
  });
  movePositionHandle(movedRisk, 1, { time: 20, price: 85 });
  assert.equal(positionLevels(movedRisk).stop, 85);
  assert.equal(positionLevels(movedRisk).target, 120);

  movePositionHandle(movedRisk, 0, { time: 10, price: 105 });
  assert.equal(positionLevels(movedRisk).stop, 85);
  assert.equal(positionLevels(movedRisk).target, 120);
  movePositionHandle(movedRisk, 0, { time: 10, price: 80 });
  assert.equal(positionLevels(movedRisk).stop, 85);
  assert.equal(positionLevels(movedRisk).target, 120);
  movePositionHandle(movedRisk, 0, { time: 30, price: 75 }, true);
  assert.equal(movedRisk.points[0].time, 10);
  assert.equal(positionLevels(movedRisk).stop, 85);
});

test("long and short position tools highlight both the target and stop areas", () => {
  const layer = new DrawingLayer({
    timeToX: (time) => time,
    formatPrice: (price) => String(price),
  });
  layer.attached({ series: { priceToCoordinate: (price) => price }, requestUpdate() {} });
  const fills = [];
  const ctx = {
    save() {},
    restore() {},
    fillRect() { fills.push(this.fillStyle); },
    measureText(text) { return { width: text.length * 5 }; },
    fillText() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    setLineDash() {},
  };
  layer.setItems([
    { type: "long", points: [{ time: 10, price: 100 }, { time: 20, price: 90 }] },
    { type: "short", points: [{ time: 30, price: 100 }, { time: 40, price: 110 }] },
  ]);
  layer.draw(ctx, { width: 100, height: 100 });
  assert.equal(fills.filter((color) => color === "rgba(76,175,80,0.18)").length, 2);
  assert.equal(fills.filter((color) => color === "rgba(239,83,80,0.18)").length, 2);
});

test("legacy position stop handles move to the red stop level", () => {
  const legacy = withPositionTarget({
    type: "long",
    points: [
      { time: 10, price: 100 },
      { time: 20, price: 101 },
      { time: 20, price: 102 },
    ],
  });
  assert.equal(legacy.points[1].price, 99);
  assert.equal(legacy.points[2].price, 102);
  assert.equal(positionLevels(legacy).stop, 99);
  assert.equal(legacy.positionVersion, 1);
});

test("indicator rays extend right and vertical lines span the chart", () => {
  const layer = new DrawingLayer({ timeToX: (t) => t });
  layer.attached({ series: { priceToCoordinate: (p) => p }, requestUpdate() {} });
  const points = [];
  const ctx = {
    save() {},
    restore() {},
    setLineDash() {},
    beginPath() {},
    moveTo(x, y) { points.push(["move", x, y]); },
    lineTo(x, y) { points.push(["line", x, y]); },
    stroke() {},
  };
  layer.setIndicatorLines({
    rays: [{ time: 10, price: 20, color: "#2962ff" }],
    verticals: [{ time: 30, color: "#f23645" }],
  });
  layer.drawIndicatorLines(ctx, { width: 100, height: 50 });
  assert.deepEqual(points, [
    ["move", 10, 20],
    ["line", 100, 20],
    ["move", 30, 0],
    ["line", 30, 50],
  ]);
});


test("position handles cannot cross the entry, stop or target", () => {
  for (const [type, stop, target] of [["long", 90, 120], ["short", 110, 80]]) {
    const drawing = withPositionTarget({
      type,
      positionVersion: 1,
      points: [
        { time: 10, price: 100 },
        { time: 20, price: stop },
        { time: 20, price: target },
      ],
    });
    const before = structuredClone(drawing.points);
    movePositionHandle(drawing, 0, { time: 10, price: stop });
    movePositionHandle(drawing, 1, { time: 30, price: 100 });
    movePositionHandle(drawing, 2, { time: 30, price: 100 });
    assert.deepEqual(drawing.points, before);
    movePositionHandle(drawing, 2, { time: 30, price: target + (type === "long" ? 1 : -1) });
    assert.equal(drawing.points[2].time, 20);
    assert.notEqual(drawing.points[2].price, target);
  }
});

test("position overlays draw dashed entry and target guides", () => {
  const layer = new DrawingLayer({
    timeToX: (time) => time,
    formatPrice: (price) => String(price),
    positionBars: () => ({ count: 2, bars: [
      { time: 10, open: 100, high: 101, low: 99, close: 100 },
      { time: 20, open: 101, high: 120, low: 100, close: 105 },
    ] }),
  });
  layer.attached({ series: { priceToCoordinate: (price) => 200 - price }, requestUpdate() {} });
  const dashes = [];
  const labels = [];
  const ctx = {
    save() {}, restore() {}, fillRect() {},
    measureText(text) { return { width: text.length * 5 }; },
    fillText(text) { labels.push(text); },
    beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, strokeRect() {}, arc() {}, fill() {},
    setLineDash(pattern) { dashes.push([...pattern]); },
  };
  layer.setItems([{ type: "long", positionVersion: 1, points: [
    { time: 10, price: 100 }, { time: 80, price: 90 }, { time: 80, price: 120 },
  ] }]);
  layer.draw(ctx, { width: 200, height: 200 });
  assert.ok(dashes.some((d) => d.join(",") === "5,4"));
  assert.ok(dashes.some((d) => d.join(",") === "3,4"));
  assert.deepEqual(labels, []);
  layer.setHovered(layer.items[0]);
  layer.draw(ctx, { width: 200, height: 200 });
  assert.ok(labels.some((s) => s.startsWith("Entry 100")));
  assert.ok(labels.some((s) => s.startsWith("TP 120")));
  assert.ok(labels.some((s) => s.startsWith("SL 90")));
  assert.ok(labels.some((s) => s.includes("TP hit")));
  labels.length = 0;
  layer.setHovered(null);
  layer.draw(ctx, { width: 200, height: 200 });
  assert.deepEqual(labels, []);
  layer.selected = layer.items[0];
  layer.draw(ctx, { width: 200, height: 200 });
  assert.ok(labels.some((s) => s.includes("TP hit")));
});

test("one-click positions start with fixed levels and resize independently", () => {
  for (const [type, stop, target] of [["long", 90, 120], ["short", 110, 80]]) {
    const drawing = createPositionDrawing(type, { time: 10, price: 100 }, 30, 10, "id");
    assert.deepEqual(positionLevels(drawing), { stop, target, rr: 2 });
    movePositionHandle(drawing, 3, { time: 50, price: 999 });
    assert.deepEqual(positionLevels(drawing), { stop, target, rr: 2 });
    movePositionHandle(drawing, 1, { time: 50, price: stop + (type === "long" ? -2 : 2) }, true);
    assert.equal(positionLevels(drawing).target, target);
    assert.equal(drawing.points[0].price, 100);
  }
});

test("position selection follows the drawn span when extending left", () => {
  const layer = new DrawingLayer({ timeToX: (time) => time });
  layer.attached({ series: { priceToCoordinate: (price) => price }, requestUpdate() {} });
  layer.setItems([{ type: "long", positionVersion: 1, points: [
    { time: 100, price: 100 }, { time: 90, price: 90 }, { time: 90, price: 120 },
  ] }]);
  assert.equal(layer.hitTest(65, 100), layer.items[0]);
  assert.equal(layer.hitTest(130, 100), null);
  assert.equal(layer.levelHandleAt(layer.items[0], 65, 120), 2);
});

const position = (type = "long") => ({
  type, positionVersion: 1,
  points: [
    { time: 10, price: 100 },
    { time: 50, price: type === "long" ? 90 : 110 },
    { time: 50, price: type === "long" ? 120 : 80 },
  ],
});
const candle = (time, open, high, low, close = open) => ({ time, open, high, low, close });

test("position outcomes use wicks and stop at the first hit", () => {
  const bars = [
    candle(10, 100, 102, 98),
    candle(20, 102, 119, 101, 105),
    candle(30, 105, 120, 103, 106),
    candle(40, 100, 103, 89),
    candle(50, 100, 103, 98),
  ];
  assert.deepEqual(positionOutcome(position(), bars),
    { kind: "target", entryTime: 10, time: 30, price: 120 });
  assert.equal(positionOutcome(position(), bars, 2).kind, "open");
  assert.equal(positionOutcome(position(), bars, 2).time, 20);
  const shortBars = [
    candle(10, 100, 102, 98),
    candle(20, 103, 110, 101, 104),
    candle(30, 100, 101, 79),
  ];
  assert.deepEqual(positionOutcome(position("short"), shortBars),
    { kind: "stop", entryTime: 10, time: 20, price: 110 });
});

test("same-candle hits preserve uncertainty unless the open resolves it", () => {
  const entry = candle(10, 100, 101, 99);
  assert.equal(positionOutcome(position(), [entry, candle(20, 100, 121, 89)]).kind, "both");
  assert.equal(positionOutcome(position(), [entry, candle(20, 121, 122, 89)]).kind, "target");
  assert.equal(positionOutcome(position(), [entry, candle(20, 89, 122, 88)]).kind, "stop");
  assert.equal(positionOutcome(position("short"), [entry, candle(20, 80, 111, 79)]).kind, "target");
});

test("no hit is inferred before entry, on the entry candle, or outside the drawing", () => {
  const bars = [candle(10, 95, 99, 94), candle(20, 100, 125, 95),
    candle(30, 101, 110, 95), candle(60, 100, 121, 95)];
  assert.deepEqual(positionOutcome(position(), bars),
    { kind: "open", entryTime: 20, time: 30, price: 101 });
  assert.equal(positionOutcome(position(), [candle(10, 95, 99, 94)]), null);
  assert.equal(positionOutcome(position(), bars, 1), null);
});

test("position highlight updates when a live candle changes", () => {
  const bars = [candle(10, 100, 102, 98), candle(20, 104, 115, 102)];
  const layer = new DrawingLayer({ positionBars: () => ({ bars, count: bars.length }) });
  const d = position();
  assert.equal(layer.outcomeFor(d).kind, "open");
  bars[1] = candle(20, 104, 120, 102);
  assert.equal(layer.outcomeFor(d).kind, "target");
});

test("drawing placement accepts single primary presses and ignores cursor and secondary presses", () => {
  const listeners = {};
  const element = {
    addEventListener(type, handler) { listeners[type] = handler; },
    removeEventListener(type) { delete listeners[type]; },
  };
  let tool = "trend";
  const placed = [], previews = [];
  const unbind = bindDrawingPlacement(element, {
    getTool: () => tool,
    getPoint: (e) => e.valid ? { x: e.x } : null,
    place: (p) => placed.push(p), preview: (p) => previews.push(p),
  });
  const event = (x, extra = {}) => ({
    x, valid: true, button: 0, isPrimary: true,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; }, ...extra,
  });
  const first = event(10);
  listeners.pointerdown(first);
  assert.ok(first.prevented && first.stopped);
  listeners.pointermove(event(30));
  listeners.pointerdown(event(30));
  listeners.pointerdown(event(40, { button: 2 }));
  listeners.pointerdown(event(50, { valid: false }));
  tool = "cursor";
  listeners.pointerdown(event(60));
  assert.deepEqual(placed, [{ x: 10 }, { x: 30 }]);
  assert.deepEqual(previews, [{ x: 30 }]);
  unbind();
  assert.deepEqual(listeners, {});
});

test("a second press at the same spot does not finish a line", () => {
  const x = (t) => t, y = (p) => p;
  assert.equal(distinctDrawingPoint({ time: 10, price: 20 }, { time: 11, price: 20 }, x, y), false);
  assert.equal(distinctDrawingPoint({ time: 10, price: 20 }, { time: 50, price: 30 }, x, y), true);
});

test("position edge handle resizes time without changing levels", () => {
  const d = position();
  movePositionHandle(d, 3, { time: 70, price: 500 });
  assert.deepEqual(d.points, [
    { time: 10, price: 100 }, { time: 70, price: 90 }, { time: 70, price: 120 },
  ]);
  const layer = new DrawingLayer({ timeToX: (t) => t });
  layer.attached({ series: { priceToCoordinate: (p) => p }, requestUpdate() {} });
  assert.equal(layer.handleAt(d, 70, 100), 3);
  assert.equal(layer.handleAt(d, 10, 90), 1);
  assert.equal(layer.handleAt(d, 10, 120), 2);
});

test("position dragging is frame-batched and adjusts only the grabbed level", async () => {
  const old = { window: globalThis.window, request: globalThis.requestAnimationFrame,
    cancel: globalThis.cancelAnimationFrame };
  const listeners = {}, frames = new Map();
  let frameId = 0;
  globalThis.window = {
    LightweightCharts: {},
    addEventListener(type, fn) { listeners[type] = fn; },
    removeEventListener(type) { delete listeners[type]; },
  };
  globalThis.requestAnimationFrame = (fn) => { frames.set(++frameId, fn); return frameId; };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  try {
    const { ChartPane } = await import("../public/js/chart.js");
    const pane = Object.create(ChartPane.prototype);
    let saves = 0;
    Object.assign(pane, {
      app: { tool: "cursor", saveDrawings() { saves++; } }, cfg: { symbol: "TEST" },
      chartEl: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
      chart: { panes: () => [{ getHeight: () => 300 }],
        timeScale: () => ({ coordinateToLogical: (x) => x }) },
      main: { priceToCoordinate: (p) => 200 - p, coordinateToPrice: (y) => 200 - y },
      timeToX: (t) => t, logicalOf: (t) => t, timeOfLogical: (l) => l,
    });
    pane.drawings = new DrawingLayer(pane);
    pane.drawings.attached({ series: pane.main, requestUpdate() {} });
    pane.drawings.setItems([createPositionDrawing("long", { time: 10, price: 100 }, 80, 10, "id")]);
    const event = (x, y) => ({ clientX: x, clientY: y, button: 0, pointerId: 1,
      preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
    pane.startDrag(event(45, 80));
    listeners.pointermove(event(45, 75));
    listeners.pointermove(event(45, 70));
    assert.equal(frames.size, 1);
    const [id, run] = frames.entries().next().value;
    frames.delete(id);
    run();
    const item = pane.drawings.items[0];
    assert.deepEqual(positionLevels(item), { stop: 90, target: 130, rr: 3 });
    listeners.pointerup(event(45, 70));
    assert.equal(saves, 1);
    pane.startDrag(event(80, 100));
    listeners.pointerup(event(100, 115));
    assert.equal(item.points[1].time, 100);
    assert.deepEqual(positionLevels(item), { stop: 90, target: 130, rr: 3 });
    assert.equal(saves, 2);
  } finally {
    globalThis.window = old.window;
    globalThis.requestAnimationFrame = old.request;
    globalThis.cancelAnimationFrame = old.cancel;
  }
});
