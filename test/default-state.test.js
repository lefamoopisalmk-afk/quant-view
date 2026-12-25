import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultPane, migrateVolumeIndicator } from "../public/lib/default-state.js";
import noGaps from "../custom/no-gaps-candles-colors.js";

test("fresh local charts retain EMA and RSI with gapless candles, not personal timezone marks", () => {
  const pane = createDefaultPane();
  assert.deepEqual(
    pane.indicators.map((indicator) => indicator.id),
    ["ema", "rsi", "custom:no-gaps-candles-colors", "volume"],
  );
  assert.equal(pane.indicators[2].params.applyToDayOpenOnly, "No");
  assert.equal(pane.indicators[2].params.candleStyle, "Chart defaults");
});

test("legacy volume migrates once and removal remains permanent", () => {
  const legacy = { indicators: [{ id: "ema", uid: "e" }] };
  const migrated = migrateVolumeIndicator(legacy, true, (name) => name);
  assert.deepEqual(migrated.indicators.map((i) => i.id), ["ema", "volume"]);
  const removed = { ...migrated, indicators: legacy.indicators };
  assert.deepEqual(migrateVolumeIndicator(removed, true, (name) => name), removed);
  assert.equal(migrateVolumeIndicator(legacy, false, (name) => name).indicators.length, 1);
  const existing = { indicators: [{ id: "volume", uid: "v" }] };
  assert.equal(migrateVolumeIndicator(existing, true, (name) => name).indicators.length, 1);
});

test("public guest charts include the shared 714 Method settings by default", () => {
  const pane = createDefaultPane(undefined, { sharedStrategy: true });
  assert.equal(
    pane.indicators[2].params.candleStyle,
    "Teal/red with white edges",
  );
  assert.equal(pane.indicators[3].id, "custom:714-method-timezones");
  assert.deepEqual(pane.indicators[3].params, {
    show0102: "Off",
    show0203: "On",
    show0708: "Off",
    show0809: "On",
    show1314: "Off",
    show1415: "Off",
    showSunday: "Off",
    showMonday: "On",
    showTuesday: "On",
    showWednesday: "On",
    showThursday: "Off",
    showFriday: "Off",
    showSaturday: "Off",
  });
});

test("gapless defaults preserve chart colors and personal styling stays optional", () => {
  const bars = [
    { time: 0, open: 100, high: 101, low: 99, close: 100 },
    { time: 300, open: 110, high: 111, low: 109, close: 110 },
  ];
  const params = {
    applyToDayOpenOnly: "No",
    dayChangeHourThreshold: 6,
    showPriceLine: "No",
    candleStyle: "Chart defaults",
  };
  const normal = noGaps.calc(bars, params);
  assert.deepEqual(normal.barOpens, [null, 100]);
  assert.equal(normal.barColors, undefined);
  assert.equal(normal.barBorderColors, undefined);

  const personal = noGaps.calc(bars, {
    ...params,
    candleStyle: "Teal/red with white edges",
  });
  assert.deepEqual(personal.barColors, ["#00897B", "#00897B"]);
  assert.deepEqual(personal.barBorderColors, ["#FFFFFF", "#FFFFFF"]);
  assert.deepEqual(personal.barWickColors, ["#FFFFFF", "#FFFFFF"]);
});
