import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.window = { LightweightCharts: {} };
globalThis.document = { activeElement: null };
const { ChartPane } = await import("../public/js/chart.js");
const drawingModule = await import("../public/js/drawings.js");

test("indicator collapse keeps its button and preserves the indicator", () => {
  const pane = Object.create(ChartPane.prototype);
  pane.cfg = {
    symbol: "BINANCE:BTCUSDT", tf: "5m", compare: [],
    indicators: [{ uid: "ema1", id: "ema", params: { length: 21 } }],
  };
  pane.shown = [];
  pane.indResults = {};
  pane.legendEl = { querySelector: () => null, innerHTML: "" };
  let saves = 0;
  pane.app = { persist: () => saves++ };
  pane.updateLegend();
  assert.match(pane.legendEl.innerHTML, /aria-expanded="true"/);
  assert.match(pane.legendEl.innerHTML, /data-uid="ema1"/);
  pane.legendEl.onclick({ target: { closest: () => ({ dataset: { act: "fold" } }) } });
  assert.match(pane.legendEl.innerHTML, /aria-expanded="false"/);
  assert.match(pane.legendEl.innerHTML, /class="legend-studies"[^>]* hidden/);
  assert.match(pane.legendEl.innerHTML, /Show indicators/);
  assert.equal(pane.cfg.indicators.length, 1);
  assert.equal(saves, 1);
});

test("deleting a selected drawing keeps the other drawings", () => {
  const pane = Object.create(ChartPane.prototype);
  const first = { type: "trend" }, second = { type: "long" };
  let saved, changes = [];
  pane.cfg = { symbol: "DEMO" };
  pane.onDrawingSelectionChanged = drawing => changes.push(drawing);
  const { DrawingLayer } = drawingModule;
  pane.drawings = new DrawingLayer(pane);
  pane.drawings.items = [first, second];
  pane.drawings.selected = second;
  pane.app = { saveDrawings: (symbol, items) => { saved = { symbol, items }; } };
  assert.equal(pane.deleteSelectedDrawing(), true);
  assert.deepEqual(saved, { symbol: "DEMO", items: [first] });
  assert.deepEqual(changes, [null, second, null]);
});
