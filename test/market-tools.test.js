import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDefaultPane, GOLD_SYMBOL } from "../public/lib/default-state.js";
import { parseDepthSnapshot, spotDepthStream } from "../public/lib/order-book.js";
import { pathArrowSegments } from "../public/js/drawings.js";

test("new charts start on the gold instrument", () => {
  assert.equal(GOLD_SYMBOL, "FX:XAUUSD");
  assert.equal(createDefaultPane().symbol, GOLD_SYMBOL);
});

test("book snapshots sort levels and accumulate size from the best price", () => {
  const book = parseDepthSnapshot({ bids: [["99", "2"], ["100", "3"], ["0", "1"]], asks: [["102", "4"], ["101", "1"]] });
  assert.deepEqual(book.bids, [{ price: 100, quantity: 3, total: 3 }, { price: 99, quantity: 2, total: 5 }]);
  assert.deepEqual(book.asks, [{ price: 101, quantity: 1, total: 1 }, { price: 102, quantity: 4, total: 5 }]);
  assert.equal(book.spread, 1);
  assert.equal(parseDepthSnapshot({ bids: [], asks: [] }), null);
  assert.equal(spotDepthStream(GOLD_SYMBOL), null);
  assert.equal(spotDepthStream("BINANCE:PAXGUSDT"), "paxgusdt@depth20@1000ms");
  assert.equal(spotDepthStream("YAHOO:GC=F"), null);
});

test("path arrows follow nonzero segments and respect end selection", () => {
  const points = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 30, y: 0 }];
  assert.deepEqual(pathArrowSegments(points, "none"), []);
  const [start, end] = pathArrowSegments(points, "both");
  assert.deepEqual(start[1], points[0]);
  assert.deepEqual(end[1], points[2]);
  assert.ok(start[0].x > 0 && end[0].x < 30);
  assert.equal(pathArrowSegments(points, "end").length, 1);
  assert.deepEqual(pathArrowSegments(points.slice(0, 2), "both"), []);
});

test("market tools are directly available and the academy banner is absent", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const id of ["marketHeatmapBtn", "orderBookBtn", "replayBtn"])
    assert.match(html, new RegExp(`id="${id}"`));
  assert.doesNotMatch(html, /bookHeatmapBtn/);
  assert.doesNotMatch(html, /skool\.com|id="ribbon"|Join the Academy/);
});
