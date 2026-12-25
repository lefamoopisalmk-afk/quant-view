import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chartLook,
  PUBLIC_GUEST_LOOK_DEFAULTS,
} from '../public/lib/look.js';
import { readFileSync } from 'node:fs';

const theme = { up: '#089981', down: '#f23645', bg: '#131722' };

test('no settings follows the theme', () => {
  assert.deepEqual(chartLook(undefined, theme), {
    up: '#089981', down: '#f23645', bg: '#131722',
    vertGrid: false, horzGrid: false, borders: false, wicks: true, priceLine: true, countdown: true,
  });
});

test("public guest look removes gridlines and shows candle edges", () => {
  const look = chartLook(PUBLIC_GUEST_LOOK_DEFAULTS, theme);
  assert.equal(look.vertGrid || look.horzGrid, false);
  assert.equal(look.borders, true);
  assert.equal(look.wicks, true);
});

test('custom colours, grid and toggles apply', () => {
  const l = chartLook({ up: '#2962ff', down: '#ff9800', bg: '#000000', grid: 'horz', borders: true, wicks: false, priceLine: false }, theme);
  assert.equal(l.up, '#2962ff');
  assert.equal(l.down, '#ff9800');
  assert.equal(l.bg, '#000000');
  assert.equal(l.vertGrid, false);
  assert.equal(l.horzGrid, true);
  assert.equal(l.borders, true);
  assert.equal(l.wicks, false);
  assert.equal(l.priceLine, false);
  assert.equal(chartLook({ countdown: false }, theme).countdown, false);
});

test('bad values fall back instead of breaking the chart', () => {
  const l = chartLook({ up: 'red;', bg: 'javascript:', grid: 'diagonal' }, theme);
  assert.equal(l.up, '#089981');
  assert.equal(l.bg, '#131722');
  assert.equal(l.vertGrid || l.horzGrid, false);
  assert.equal(chartLook({ grid: 'none' }, theme).vertGrid, false);
});

test("charts show the Quant View logo and Help retains the TradingView credit link", () => {
  const chart = readFileSync(new URL("../public/js/chart.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const notice = readFileSync(new URL("../NOTICE", import.meta.url), "utf8");
  assert.match(chart, /class="chart-credit-toggle"[\s\S]*?quant-view-logo\.png[\s\S]*?<span>Quant View<\/span>/);
  assert.match(app, /Chart credits[\s\S]*?https:\/\/www\.tradingview\.com\//);
  assert.match(notice, /TradingView Lightweight Charts/);
});

test("on a phone the top bar wraps so Indicators, Replay and every timeframe stay on screen", () => {
  const css = readFileSync(new URL("../public/css/app.css", import.meta.url), "utf8");
  const phone = css.match(/@media \(max-width: 600px\) \{([\s\S]*?)\n\}/);
  assert.ok(phone, "no phone layout in app.css");
  assert.match(phone[1], /\.topbar \{[^}]*flex-wrap: wrap/, "top bar must wrap on a phone");
  assert.match(phone[1], /\.main[^{]*\{[^}]*flex: 1/, "chart area must fill what the top bar leaves");
});
