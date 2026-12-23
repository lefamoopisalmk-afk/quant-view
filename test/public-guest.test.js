import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.QT_OFFLINE = "1";
process.env.QT_PUBLIC_GUEST = "1";
process.env.NODE_ENV = "test";
process.env.HOST = "127.0.0.1";
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qt-guest-test-"));
process.env.QT_DATA_DIR = dataDir;

const { start, configurePublicGuest } = await import("../server.js");
const store = await import("../lib/store.js");
let server;
let base;

before(async () => {
  const started = await start(0);
  server = started.server;
  base = `http://127.0.0.1:${server.address().port}`;
  configurePublicGuest({ publicOrigin: base });
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const get = (url, headers = {}) =>
  fetch(`${base}${url}`, { headers });
const post = (url, body, origin = base) =>
  fetch(`${base}${url}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-qt": "1",
      Origin: origin,
    },
    body: JSON.stringify(body),
  });

test("public guest mode serves the app and advertises no account requirement", async () => {
  const page = await get("/");
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.equal(
    (await get("/js/app.js")).headers.get("cache-control"),
    "no-store",
  );
  const session = await (await get("/api/auth/session")).json();
  assert.deepEqual(session, {
    enabled: false,
    authenticated: true,
    user: null,
    guest: true,
  });
});

test("public visitors receive only the published shared indicators", async () => {
  const indicators = await (await get("/api/custom")).json();
  assert.deepEqual(
    indicators.map((indicator) => indicator.file).sort(),
    ["714-method-timezones.js", "no-gaps-candles-colors.js"],
  );
  const source = await get("/custom/714-method-timezones.js");
  assert.equal(source.status, 200);
  assert.match(await source.text(), /Africa\/Maseru/);
  assert.equal((await get("/custom/private.js")).status, 404);
});

test("public guest mode never reads or writes shared server state", async () => {
  store.write("state", { layout: "private-server-state" });
  assert.deepEqual(await (await get("/api/state")).json(), {});
  assert.equal((await fetch(`${base}/api/state`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "x-qt": "1", Origin: base },
    body: JSON.stringify({ layout: "attacker-state" }),
  })).status, 403);
  assert.deepEqual(store.read("state", {}), { layout: "private-server-state" });
});

test("public guest mode blocks shared writes and local-only services", async () => {
  for (const [url, body] of [
    ["/api/alerts", { symbol: "BINANCE:PAXGUSDT" }],
    ["/api/custom", { name: "shared", code: "export default {}" }],
    ["/api/import/bars?name=uploaded", "ignored"],
    ["/api/webhook-test", { url: "https://example.com" }],
    ["/api/shutdown", {}],
    ["/api/ptq/kill-switch", {}],
  ]) {
    const response = await post(url, body);
    assert.equal(response.status, 403, url);
  }
  assert.deepEqual(await (await get("/api/alerts")).json(), []);
  assert.deepEqual(await (await get("/api/imports")).json(), []);
});

test("public guest mode allows chart analysis but locks market data to gold", async () => {
  const scan = await post("/api/scan", { symbols: [], rules: [] });
  assert.equal(scan.status, 200);
  assert.deepEqual(await scan.json(), []);
  const otherSymbol = await get("/api/candles?symbol=BTCUSDT&tf=1D");
  assert.equal(otherSymbol.status, 403);
});

test("public guest mode rejects requests from a different site origin", async () => {
  assert.equal(
    (await get("/api/health", { Origin: "https://attacker.example" })).status,
    403,
  );
  assert.equal(
    (await post("/api/scan", { symbols: [], rules: [] }, "https://attacker.example")).status,
    403,
  );
});
