import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DrawingLayer,
  constrain45,
  movePositionHandle,
  positionLevels,
  snapToOHLC,
  withPositionTarget,
} from "../public/js/drawings.js";

const close = (a, b) => Math.abs(a - b) < 1e-9;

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
  assert.equal(fills.filter((color) => color === "rgba(8,153,129,0.28)").length, 2);
  assert.equal(fills.filter((color) => color === "rgba(242,54,69,0.28)").length, 2);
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
