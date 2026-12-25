import { test } from "node:test";
import assert from "node:assert/strict";
import { automaticRowSize, buildFootprint, mergeTrades, normalizeTrade, takerDelta } from "../public/lib/order-flow.js";
import { resample } from "../public/lib/series.js";

test("trade sides, deduplication and price rows use executed trades", () => {
  const buy = normalizeTrade({ a: 1, T: 11000, p: "100.25", q: "3", m: false });
  const sell = normalizeTrade({ a: 2, T: 12000, p: "100.75", q: "2", m: true });
  assert.equal(buy.side, "buy");
  assert.equal(sell.side, "sell");
  assert.equal(normalizeTrade({ a: 3, T: 12000, p: "100", q: "1" }), null);
  const trades = mergeTrades([buy], [buy, sell]);
  assert.equal(trades.length, 2);
  const rows = buildFootprint(trades, [{ time: 10 }, { time: 20 }], 1, 10);
  assert.deepEqual(rows.get(10).get(100), { price: 100, buy: 3, sell: 2 });
  assert.equal(buildFootprint(trades, [{ time: 20 }], 1, 10).size, 0);
  assert.ok(automaticRowSize([{ high: 100, low: 100, close: 100 }]) > 0);
});

test("taker delta never fabricates missing data and CVD resets across gaps", () => {
  const bars = [{ volume: 10, takerBuyVolume: 7 }, { volume: 10 },
    { volume: 8, takerBuyVolume: 2 }, { volume: 5, takerBuyVolume: 4 }];
  assert.deepEqual(takerDelta(bars), [4, NaN, -4, 3]);
  assert.deepEqual(takerDelta(bars, true), [4, NaN, -4, -1]);
  assert.ok(Number.isNaN(takerDelta([{ volume: 1, takerBuyVolume: 2 }])[0]));
});

test("resampling preserves taker volume only for complete buckets", () => {
  const b = (time, takerBuyVolume) => ({ time, open: 1, high: 2, low: 1, close: 2, volume: 10,
    ...(takerBuyVolume == null ? {} : { takerBuyVolume }) });
  const complete = resample([b(0, 3), b(60, 4)], "5m");
  assert.equal(complete[0].takerBuyVolume, 7);
  assert.equal(resample([b(0, 3), b(60)], "5m")[0].takerBuyVolume, undefined);
});
