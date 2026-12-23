import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { newDb } from "pg-mem";

process.env.QT_OFFLINE = "1";
process.env.QT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "qv-account-test-"));
const { createPostgresStore } = await import("../lib/postgres.js");
const { start, configureAccountStore } = await import("../server.js");
const pool = new (newDb({ autoCreateForeignKeyIndices: true }).adapters.createPg().Pool)();
const store = createPostgresStore(pool);
let server;
let base;

const password = "correct horse battery";
const fullName = "Ada Example";
const originHeader = () => ({ Origin: base });
const headers = (cookie, json = true) => ({
  ...originHeader(),
  ...(cookie ? { Cookie: cookie } : {}),
  ...(json ? { "Content-Type": "application/json" } : {}),
  "x-qt": "1",
});
const request = (url, cookie, method = "GET", body) =>
  fetch(`${base}${url}`, {
    method,
    headers: headers(cookie, body !== undefined),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

before(async () => {
  await store.initialize();
  const port = 42000 + Math.floor(Math.random() * 1000);
  configureAccountStore(store, {
    publicOrigin: `http://127.0.0.1:${port}`,
    secureCookies: false,
  });
  const started = await start(port);
  server = started.server;
  base = `http://127.0.0.1:${started.port}`;
  if (started.port !== port)
    configureAccountStore(store, { publicOrigin: base, secureCookies: false });
});

after(async () => {
  server.close();
  await store.close();
});

test("accounts authenticate with hashed passwords and private sessions", async () => {
  const missing = await request("/api/state");
  assert.equal(missing.status, 401);

  const registered = await request("/api/auth/register", null, "POST", {
    fullName,
    password,
  });
  assert.equal(registered.status, 201);
  const firstCookie = registered.headers.get("set-cookie").split(";")[0];
  assert.match(registered.headers.get("set-cookie"), /HttpOnly/);
  assert.match(registered.headers.get("set-cookie"), /SameSite=Strict/);

  const duplicate = await request("/api/auth/register", null, "POST", {
    fullName: "  ADA   EXAMPLE ",
    password,
  });
  assert.equal(duplicate.status, 409);

  const login = await request("/api/auth/login", null, "POST", {
    fullName: "ada example",
    password,
  });
  assert.equal(login.status, 200);
  const loginCookie = login.headers.get("set-cookie").split(";")[0];
  assert.notEqual(loginCookie, firstCookie);
  assert.equal(
    (await (await request("/api/auth/session", loginCookie)).json()).user.fullName,
    fullName,
  );
  assert.equal(
    (await request("/api/auth/login", null, "POST", {
      fullName,
      password: "incorrect password value",
    })).status,
    401,
  );

  const stored = await pool.query(
    "SELECT password_hash FROM qt_users WHERE full_name_key = $1",
    ["ada example"],
  );
  assert.notEqual(stored.rows[0].password_hash, password);
  assert.equal(stored.rows[0].password_hash.length, 128);

  const logout = await request("/api/auth/logout", loginCookie, "POST", {});
  assert.equal(logout.status, 200);
  assert.equal(
    (await (await request("/api/auth/session", loginCookie)).json()).authenticated,
    false,
  );
});

test("chart state, alerts, imports and custom indicators stay private per account", async () => {
  const first = await request("/api/auth/login", null, "POST", {
    fullName,
    password,
  });
  const firstCookie = first.headers.get("set-cookie").split(";")[0];
  const second = await request("/api/auth/register", null, "POST", {
    fullName: "Grace Example",
    password,
  });
  const secondCookie = second.headers.get("set-cookie").split(";")[0];

  assert.equal(
    (
      await request("/api/state", firstCookie, "PUT", {
        layout: "4",
        watchlists: { Main: ["BTCUSDT"] },
      })
    ).status,
    200,
  );
  const ownState = await (await request("/api/state", firstCookie)).json();
  assert.equal(ownState.layout, "4");
  assert.deepEqual(ownState.watchlists, { Main: ["BINANCE:PAXGUSDT"] });
  assert.equal(
    (await (await request("/api/state", secondCookie)).json()).layout,
    undefined,
  );

  const alert = await request("/api/alerts", firstCookie, "POST", {
    symbol: "BINANCE:PAXGUSDT",
    tf: "1D",
    left: "close",
    op: ">",
    right: 1,
  });
  assert.equal(alert.status, 200);
  assert.equal((await (await request("/api/alerts", firstCookie)).json()).length, 1);
  assert.deepEqual(await (await request("/api/alerts", secondCookie)).json(), []);
  assert.equal((await request("/api/alerts/check", firstCookie, "POST", {})).status, 200);
  assert.ok((await (await request("/api/alerts/log", firstCookie)).json()).length > 0);
  assert.deepEqual(await (await request("/api/alerts/log", secondCookie)).json(), []);

  const code =
    "export default { name: 'Private', calc: (bars) => ({ value: bars.map((b) => b.close) }) };";
  assert.equal(
    (
      await request("/api/custom", firstCookie, "POST", {
        name: "Private indicator",
        code,
      })
    ).status,
    200,
  );
  assert.ok(
    (await (await request("/api/custom", firstCookie)).json()).some(
      (item) => item.file === "no-gaps-candles-colors.js",
    ),
  );
  assert.ok(
    !(await (await request("/api/custom", firstCookie)).json()).some(
      (item) => item.file === "714-method-timezones.js",
    ),
  );
  assert.equal(
    (await request("/custom/714-method-timezones.js", firstCookie)).status,
    404,
  );
  assert.ok(
    (await (await request("/api/custom", firstCookie)).json()).some(
      (item) => item.file === "private-indicator.js",
    ),
  );
  assert.ok(
    !(await (await request("/api/custom", secondCookie)).json()).some(
      (item) => item.file === "private-indicator.js",
    ),
  );
  assert.equal(
    await (
      await request("/custom/private-indicator.js", firstCookie)
    ).text(),
    code,
  );
  assert.equal(
    (await request("/custom/private-indicator.js", secondCookie)).status,
    404,
  );

  const csv = [
    "time,open,high,low,close,volume",
    ...Array.from(
      { length: 12 },
      (_, i) =>
        `${1700000000 + i * 60},${i + 1},${i + 2},${i},${i + 1.5},100`,
    ),
  ].join("\n");
  const imported = await fetch(`${base}/api/import/bars?name=private-bars`, {
    method: "POST",
    headers: { ...headers(firstCookie, false), "Content-Type": "text/csv" },
    body: csv,
  });
  assert.equal(imported.status, 200);
  assert.equal((await (await request("/api/imports", firstCookie)).json()).length, 1);
  assert.deepEqual(await (await request("/api/imports", secondCookie)).json(), []);
  const candles = await request(
    "/api/candles?symbol=CSV%3APRIVATE_BARS&tf=1m",
    firstCookie,
  );
  assert.equal(candles.status, 403, "hosted charts remain locked to gold");
  const scan = await request("/api/scan", firstCookie, "POST", {
    symbols: ["CSV:PRIVATE_BARS"],
    tf: "1m",
    rules: [],
  });
  assert.equal(scan.status, 200);
  assert.equal((await scan.json())[0].symbol, "CSV:PRIVATE_BARS");
});

test("hosted writes reject a different Origin and custom code is not executed server-side", async () => {
  const registered = await request("/api/auth/register", null, "POST", {
    fullName: "Lin Example",
    password,
  });
  const cookie = registered.headers.get("set-cookie").split(";")[0];
  const wrongOrigin = await fetch(`${base}/api/state`, {
    method: "PUT",
    headers: {
      ...headers(cookie),
      Origin: "https://attacker.example",
    },
    body: "{}",
  });
  assert.equal(wrongOrigin.status, 403);

  const malicious =
    "globalThis.__qtAccountTest = true; export default { name: 'Syntax', calc: (bars) => ({ value: bars.map((b) => b.close) }) };";
  assert.equal(
    (
      await request("/api/custom", cookie, "POST", {
        name: "Syntax only",
        code: malicious,
      })
    ).status,
    200,
  );
  assert.equal(globalThis.__qtAccountTest, undefined);
});
