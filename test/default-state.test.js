import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultPane } from "../public/lib/default-state.js";
import noGaps from "../custom/no-gaps-candles-colors.js";

test("fresh charts retain EMA and RSI and add gapless candles, not personal timezone marks", () => {
  const pane = createDefaultPane();
  assert.deepEqual(
    pane.indicators.map((indicator) => indicator.id),
    ["ema", "rsi", "custom:no-gaps-candles-colors"],
  );
  assert.equal(pane.indicators[2].params.applyToDayOpenOnly, "No");
  assert.equal(pane.indicators[2].params.candleStyle, "Chart defaults");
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
