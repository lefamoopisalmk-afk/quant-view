import { test } from "node:test";
import assert from "node:assert/strict";
import { viewRange, shouldSetView } from "../public/lib/view.js";
import { navigationRange, nearTimeAxis, replayFollowOffset, replayFollowRange } from "../public/lib/chart-navigation.js";

test("navigation zooms around the center and scrolls by a fraction of the view", () => {
  const range = { from: 100, to: 200 };
  assert.deepEqual(navigationRange(range, "in"), { from: 110, to: 190 });
  assert.deepEqual(navigationRange(range, "out"), { from: 87.5, to: 212.5 });
  assert.deepEqual(navigationRange(range, "left"), { from: 80, to: 180 });
  assert.deepEqual(navigationRange(range, "right"), { from: 120, to: 220 });
  assert.equal(navigationRange(null, "in"), null);
  assert.equal(navigationRange(range, "unknown"), null);
  assert.equal(navigationRange({ from: 0, to: 5 }, "in").to - navigationRange({ from: 0, to: 5 }, "in").from, 5);
});

test("the navigation hover strip spans the time axis but excludes the price scale and chart interior", () => {
  const rect = { left: 10, top: 0, bottom: 600 };
  assert.equal(nearTimeAxis(rect, 20, 570, 900, 28), true);
  assert.equal(nearTimeAxis(rect, 900, 570, 900, 28), true);
  assert.equal(nearTimeAxis(rect, 500, 490, 900, 28), false);
  assert.equal(nearTimeAxis(rect, 930, 570, 900, 28), false);
  assert.equal(nearTimeAxis(rect, 500, 601, 900, 28), false);
});

test("replay tracking preserves zoom and the selected candle's screen position", () => {
  const range = { from: 100, to: 200 };
  const offset = replayFollowOffset(range, 150);
  assert.equal(offset, 50);
  assert.deepEqual(replayFollowRange(range, 155, offset), { from: 105, to: 205 });
  assert.equal(replayFollowOffset(range, 300), 20);
  assert.equal(replayFollowRange(null, 155, offset), null);
});

test("replay preserves the user's viewport even at the latest visible bar", () => {
  assert.equal(shouldSetView(false, true, true), false);
  assert.equal(shouldSetView(false, false, true), false);
  assert.equal(shouldSetView(true, true, true), true);
  assert.equal(shouldSetView(false, true, false), true);
});

test("replay keeps future timestamps blank and advances common indicators in place", async (t) => {
  globalThis.window = { LightweightCharts: { LineSeries: {} } };
  t.after(() => { delete globalThis.window; });
  const { ChartPane } = await import("../public/js/chart.js");
  const { registerIndicator } = await import("../public/lib/indicators.js");
  const { default: noGaps } = await import("../custom/no-gaps-candles-colors.js");
  registerIndicator({ ...noGaps, id: "custom:no-gaps-candles-colors" });
  const series = () => ({ updates: [], data: [], update(p) { this.updates.push(p); }, setData(d) { this.data = d; } });
  const timeline = series(), options = [], removed = [];
  const bars = Array.from({ length: 25 }, (_, i) => ({ time: 100 + i * 60, open: 100 + i,
    high: 103 + i, low: 99 + i, close: 102 + i, volume: 10 + i }));
  const pane = Object.assign(Object.create(ChartPane.prototype), {
    bars, app: { settings: { utc: true } }, shown: bars.slice(0, 24), times: bars.slice(0, 24).map((b) => b.time),
    cfg: { type: "candles", tf: "1m", compare: [], indicators: [
      { uid: "e", id: "ema", params: { length: 3 } },
      { uid: "r", id: "rsi", params: { length: 3 } },
      { uid: "v", id: "volume", params: { maLength: 0 } },
      { uid: "g", id: "custom:no-gaps-candles-colors", params: { showPriceLine: "Yes" } },
    ] },
    mainType: "candles", replay: { index: 23 }, extraMarkers: [], indResults: {},
    indSeries: new Map([["e", [series()]], ["r", [series(), series()]],
      ["v", [series(), series()]], ["g", [series(), series()]]]),
    chart: { applyOptions: (o) => options.push(o), addSeries: () => timeline, removeSeries: (s) => removed.push(s) },
    main: series(), drawings: { update() {} }, updateLegend() {},
  });
  pane.ensureReplayTimeline();
  assert.deepEqual(timeline.data, bars.map((b) => ({ time: b.time })));
  assert.equal(options[0].timeScale.shiftVisibleRangeOnNewBar, false);
  pane.replay.index = 24;
  assert.equal(pane.advanceReplayFast(24), true);
  assert.equal(pane.shown.length, 25);
  assert.equal(pane.main.updates.at(-1).close, bars[24].close);
  assert.equal(pane.indSeries.get("e")[0].updates.at(-1).time, bars[24].time);
  assert.equal(pane.indSeries.get("g")[0].data.at(-1).value, bars[24].close);
  pane.clearReplayTimeline();
  assert.deepEqual(removed, [timeline]);
  assert.equal(options.at(-1).timeScale.shiftVisibleRangeOnNewBar, true);

  const calls = [], range = { from: 12.25, to: 37.25 };
  const selection = Object.assign(Object.create(ChartPane.prototype), {
    bars, times: [100], chart: { timeScale: () => ({ timeToIndex: () => 10, getVisibleLogicalRange: () => range,
      setVisibleLogicalRange: (r) => calls.push(r) }) },
    app: { onReplayStart() {}, setTool() {}, syncToolbar() {}, toast() {} },
    stopLive() {}, stopOrderFlow() {}, ensureReplayTimeline() {}, ensureReplayBar() {},
    updateReplayBar() {}, render() { calls.push("render"); },
  });
  selection.beginReplayPick();
  assert.equal(selection.replayPicking, true);
  assert.equal(selection.app.replayPickPane, selection);
  selection.startReplay(10);
  assert.equal(selection.replay.index, 10);
  assert.equal(selection.replayPicking, false);
  assert.deepEqual(calls, ["render", range]);
  assert.equal(selection.replay.following, true);
  selection.adjustReplayFollow({ from: 20, to: 50 });
  assert.equal(selection.replay.following, true);
  assert.equal(selection.followOffset, 40);
  selection.pauseReplayFollow();
  assert.equal(selection.replay.following, false);
});

test("default view: latest bar near the right edge", () => {
  assert.deepEqual(viewRange(1000, { reset: true }), { from: 840, to: 1008 });
  assert.deepEqual(viewRange(1000, { width: 100 }), { from: 908, to: 1008 });
});

test("centred view: the last 35 candles sit in the middle of the screen", () => {
  const r = viewRange(1000, { reset: true, centre: 35 });
  assert.deepEqual(r, { from: 930, to: 1035 });
  const mid = (r.from + r.to) / 2;
  assert.equal(mid, (965 + 1000) / 2); // middle of the screen = middle of bars 965..999
});

test("centred view stays centred when a new bar arrives or the user has zoomed", () => {
  for (const width of [105, 200, 60]) {
    const r = viewRange(1001, { width, centre: 35 });
    assert.equal(r.to - r.from, width);
    assert.equal((r.from + r.to) / 2, (966 + 1001) / 2);
  }
  // zoomed in tighter than 35 candles: still centred on them
  const r = viewRange(1001, { width: 20, centre: 35 });
  assert.equal((r.from + r.to) / 2, (966 + 1001) / 2);
});
