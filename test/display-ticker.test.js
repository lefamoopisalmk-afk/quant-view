import { test } from "node:test";
import assert from "node:assert/strict";
import { displayTicker, ticker } from "../public/js/api.js";

test("gold display label does not change the market symbol used for data", () => {
  assert.equal(displayTicker("FX:XAUUSD"), "GOLD");
  assert.equal(ticker("FX:XAUUSD"), "XAUUSD");
  assert.equal(displayTicker("BINANCE:PAXGUSDT"), "GOLD");
  assert.equal(ticker("BINANCE:PAXGUSDT"), "PAXGUSDT");
  assert.equal(displayTicker("BINANCE:BTCUSDT"), "BTCUSDT");
});
