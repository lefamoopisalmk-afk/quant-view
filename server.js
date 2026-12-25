#!/usr/bin/env node
// Quant View server. Local mode needs only Node 18+; hosted accounts need the pg package.
//   node server.js            start on http://localhost:3777 (or the next free port)
//   node server.js --open     start and open your browser
//   PORT=4000 node server.js  pick a port

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as data from "./lib/providers.js";
import * as feeds from "./lib/feeds.js";
import * as imports from "./lib/imports.js";
import * as alerts from "./lib/alerts.js";
import * as store from "./lib/store.js";
import * as ptq from "./lib/ptq.js";
import * as info from "./lib/market-info.js";
import { registerIndicator, INDICATORS } from "./public/lib/indicators.js";
import { conditionFn, backtest, magnifierTf } from "./public/lib/backtest.js";
import { quantChecks } from "./public/lib/robustness.js";
import { parseTf } from "./public/lib/series.js";
import { relaunchForProxy, proxyNote } from "./lib/proxy.js";
import { createAccountService } from "./lib/accounts.js";
import { connectPostgres } from "./lib/postgres.js";
import { createUserAlertService } from "./lib/user-alerts.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, "public");
const CUSTOM = path.join(ROOT, "custom");
const VERSION = JSON.parse(
  fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
).version;
let HOST = process.env.HOST || (process.env.QT_AUTH === "1" || process.env.QT_PUBLIC_GUEST === "1" ? "0.0.0.0" : "127.0.0.1");
const START_PORT = Number(process.env.PORT) || 3777;
const GOLD_SYMBOL = "BINANCE:PAXGUSDT";
let accountsEnabled = process.env.QT_AUTH === "1";
let publicGuestEnabled = process.env.QT_PUBLIC_GUEST === "1";
let accountStore = null;
let accountService = null;
let publicOrigin = process.env.QT_PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL || "";
const userAlertServices = new Map();
const PUBLIC_CUSTOM_FILES = new Set([
  "no-gaps-candles-colors.js",
  "714-method-timezones.js",
]);

function isHostedProfile() {
  return accountsEnabled || publicGuestEnabled;
}

function isGoldSymbol(symbol) {
  return String(symbol || "")
    .trim()
    .toUpperCase()
    .replace(/^BINANCE:/, "") === "PAXGUSDT";
}

function validateHostedWebhook(value) {
  if (!value) return;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw httpError(400, "Webhook URL is invalid.");
  }
  const allowedHosts = new Set([
    "discord.com",
    "discordapp.com",
    "hooks.slack.com",
    "api.telegram.org",
  ]);
  if (
    url.protocol !== "https:" ||
    !allowedHosts.has(url.hostname) ||
    url.username ||
    url.password
  )
    throw httpError(
      400,
      "Hosted alerts only support secure Discord, Slack, or Telegram webhooks.",
    );
}

function validateHostedAlert(input) {
  if (input.symbol && !isGoldSymbol(input.symbol))
    throw httpError(403, "Hosted alerts are limited to BINANCE:PAXGUSDT.");
  if (input.watchlist && input.watchlist !== "Main")
    throw httpError(403, "Hosted alerts are limited to your gold watchlist.");
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

// ---------- helpers ----------
const httpError = (status, message) => Object.assign(new Error(message), { status });

function send(res, status, body, headers = {}) {
  const isStr = typeof body === "string" || Buffer.isBuffer(body);
  res.writeHead(status, {
    "Content-Type": isStr ? "text/plain; charset=utf-8" : "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  res.end(isStr ? body : JSON.stringify(body));
}

async function readBody(req, limit = 2e6) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit)
      throw Object.assign(new Error("Request too large"), { status: 413 });
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw httpError(400, "The request body isn't valid JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw httpError(400, "The request body must be a JSON object");
  return body;
}

// A raw text body (CSV imports), up to `limit` bytes.
async function readText(req, limit = 300e6) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw httpError(413, `The file is over ${Math.round(limit / 1e6)} MB`);
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Hosted requests are restricted to the configured site origin. Local writes need the app header.
function allowed(req) {
  if (isHostedProfile()) {
    if ((accountsEnabled && !accountService) || !publicOrigin) return false;
    let expected;
    try {
      expected = new URL(publicOrigin);
    } catch {
      return false;
    }
    if ((req.headers.host || "").toLowerCase() !== expected.host.toLowerCase())
      return false;
    if (
      req.method !== "GET" &&
      req.method !== "HEAD" &&
      req.headers["x-qt"] !== "1"
    )
      return false;
    if (req.headers.origin) {
      try {
        if (new URL(req.headers.origin).origin !== expected.origin) return false;
      } catch {
        return false;
      }
    } else if (req.method !== "GET" && req.method !== "HEAD") {
      return false;
    }
    return true;
  }
  const host = (req.headers.host || "")
    .replace(/:\d+$/, "")
    .replace(/^\[|\]$/g, "");
  const okHosts = new Set(["localhost", "127.0.0.1", "::1", ...lanAddresses()]);
  if (!okHosts.has(host)) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    if (req.headers["x-qt"] !== "1") return false;
    const origin = req.headers.origin;
    if (origin) {
      try {
        if (new URL(origin).host !== req.headers.host) return false;
      } catch {
        return false; // "null" and other opaque origins
      }
    }
  }
  return true;
}

export function configureAccountStore(store, options = {}) {
  const origin = options.publicOrigin || publicOrigin;
  if (!origin) throw new Error("QT_PUBLIC_ORIGIN is required when accounts are enabled.");
  const parsedOrigin = new URL(origin);
  if (
    parsedOrigin.pathname !== "/" ||
    parsedOrigin.search ||
    parsedOrigin.hash ||
    parsedOrigin.username ||
    parsedOrigin.password
  )
    throw new Error("QT_PUBLIC_ORIGIN must be an origin without a path or credentials.");
  accountStore = store;
  accountService = createAccountService(store, {
    secureCookies: options.secureCookies !== false,
  });
  accountsEnabled = true;
  publicOrigin = origin;
  if (options.host) HOST = options.host;
}

export function configurePublicGuest(options = {}) {
  if (accountsEnabled)
    throw new Error("Public guest mode cannot be combined with accounts.");
  const origin = options.publicOrigin || publicOrigin;
  if (!origin) throw new Error("QT_PUBLIC_ORIGIN is required for public guest mode.");
  const parsedOrigin = new URL(origin);
  if (
    parsedOrigin.pathname !== "/" ||
    parsedOrigin.search ||
    parsedOrigin.hash ||
    parsedOrigin.username ||
    parsedOrigin.password
  )
    throw new Error("QT_PUBLIC_ORIGIN must be an origin without a path or credentials.");
  if (
    process.env.NODE_ENV === "production" &&
    parsedOrigin.protocol !== "https:"
  )
    throw new Error("Public guest mode requires an HTTPS QT_PUBLIC_ORIGIN in production.");
  publicGuestEnabled = true;
  publicOrigin = parsedOrigin.origin;
  if (options.host) HOST = options.host;
}

function startAccountAlerts(intervalMs = 15000) {
  const tick = async () => {
    try {
      const users = await accountStore.listData("alerts");
      await mapLimit(users, 4, async (row) => {
        if (Array.isArray(row.value) && row.value.some((alert) => alert.active))
          await alertsFor(row.userId).evaluate();
      });
    } catch (error) {
      console.error(`Account alert check failed: ${error.message}`);
    } finally {
      setTimeout(tick, intervalMs).unref();
    }
  };
  setTimeout(tick, 2000).unref();
}

function lanAddresses() {
  if (HOST === "127.0.0.1" || HOST === "localhost") return [];
  return Object.values(os.networkInterfaces())
    .flat()
    .filter(Boolean)
    .map((i) => i.address);
}

const CSP = "script-src 'self' blob:; object-src 'none'; base-uri 'self'";

function serveStatic(res, baseDir, rel) {
  const file = path.normalize(path.join(baseDir, rel));
  if (!file.startsWith(baseDir + path.sep)) return send(res, 403, "Forbidden");
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, "Not found");
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      // Only the app's own script files run: text that slips into the page as HTML can't execute.
      ...(path.extname(file) === ".html" ? { "Content-Security-Policy": CSP } : {}),
      "Cache-Control":
        publicGuestEnabled ||
        (accountsEnabled && path.extname(file) === ".html")
          ? "no-store"
          : rel.startsWith("vendor/")
            ? "public, max-age=86400"
            : "no-cache",
    });
    fs.createReadStream(file).pipe(res);
  });
}

// ---------- custom indicators (your own "Pine scripts", as plain JS files in /custom) ----------
const slug = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "indicator";
const customErrors = {};

function listCustom() {
  fs.mkdirSync(CUSTOM, { recursive: true });
  return fs
    .readdirSync(CUSTOM)
    .filter((f) => f.endsWith(".js"))
    .map((f) => ({
      file: f,
      id: `custom:${f.replace(/\.js$/, "")}`,
      mtime: fs.statSync(path.join(CUSTOM, f)).mtimeMs,
      error: customErrors[f] || null,
    }));
}

async function loadCustom(file) {
  try {
    const full = path.join(CUSTOM, file);
    const mod = await import(
      `${pathToFileURL(full).href}?v=${fs.statSync(full).mtimeMs}`
    );
    registerIndicator({
      ...mod.default,
      id: `custom:${file.replace(/\.js$/, "")}`,
    });
    delete customErrors[file];
  } catch (e) {
    customErrors[file] = e.message;
  }
}

// ---------- server-sent events (alerts pop up in the browser) ----------
const clients = new Set();
function broadcast(type, payload, userId = null) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of clients)
    if (!accountsEnabled || client.userId === userId) client.res.write(msg);
}
alerts.onFire((e) => broadcast("alert", e));
setInterval(() => {
  for (const client of clients) client.res.write(": keep-alive\n\n");
}, 25000).unref();

function alertsFor(userId) {
  if (!userAlertServices.has(userId)) {
    userAlertServices.set(
      userId,
      createUserAlertService({
        userId,
        read: (key, fallback) => accountStore.getData(userId, key, fallback),
        write: (key, value) => accountStore.setData(userId, key, value),
        getWatchlists: async () =>
          (await accountStore.getData(userId, "state", {})).watchlists || {},
        getCandles: (symbol, tf, limit) => getCandlesForUser(userId, symbol, tf, limit),
        onFire: (id, event) => broadcast("alert", event, id),
      }),
    );
  }
  return userAlertServices.get(userId);
}

async function getCandlesForUser(userId, symbol, tf, limit) {
  if (accountsEnabled && String(symbol).startsWith("CSV:")) {
    const name = imports.cleanName(String(symbol).slice(4));
    const files = await accountStore.getData(userId, "imports", {});
    const entry = files[name];
    if (!entry) throw httpError(404, `There's no imported file called ${name}.`);
    return imports.csvCandlesFromText(name, tf, limit, entry.content);
  }
  if (publicGuestEnabled && String(symbol).startsWith("CSV:"))
    throw httpError(403, "Imported files are not available in public guest mode.");
  if (isHostedProfile() && !isGoldSymbol(symbol))
    throw httpError(403, "Only BINANCE:PAXGUSDT is available.");
  return data.getCandles(symbol, tf, limit);
}

async function saveAccountCustom(userId, file, code) {
  const bytes = Buffer.byteLength(code, "utf8");
  if (bytes > 1e6)
    throw httpError(413, "Custom indicators are limited to 1 MB.");
  const custom = await accountStore.getData(userId, "custom", {});
  const previousBytes = Object.values(custom).reduce(
    (total, indicator) =>
      total + Buffer.byteLength(indicator.code || "", "utf8"),
    0,
  );
  const replacedBytes = Buffer.byteLength(custom[file]?.code || "", "utf8");
  if (previousBytes - replacedBytes + bytes > 10e6)
    throw httpError(413, "Custom indicators are limited to 10 MB per account.");
  custom[file] = { code, updatedAt: Date.now() };
  await accountStore.setData(userId, "custom", custom);
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k], k);
      }
    }),
  );
  return out;
}

// ---------- routes ----------
async function handle(req, res) {
  if (!allowed(req))
    return send(
      res,
      403,
      "Forbidden: Quant View only answers to this computer.",
    );
  const url = new URL(req.url, "http://localhost");
  let p;
  try {
    p = decodeURIComponent(url.pathname);
  } catch {
    return send(res, 400, "Bad URL");
  }
  const q = Object.fromEntries(url.searchParams);
  if (
    publicGuestEnabled &&
    !["GET", "HEAD"].includes(req.method) &&
    !(req.method === "POST" && ["/api/scan", "/api/backtest"].includes(p))
  )
    return send(res, 403, {
      error: "This public guest site allows analysis but does not save server-side changes.",
    });

  if (!p.startsWith("/api/")) {
    if (p === "/" || p === "/index.html")
      return serveStatic(res, PUBLIC, "index.html");
    if (p.startsWith("/custom/")) {
      if (accountsEnabled) {
        const user = await accountService.authenticate(req);
        if (!user) return send(res, 401, { error: "Please sign in." });
        const file = path.basename(p.slice(8));
        const custom = await accountStore.getData(user.id, "custom", {});
        if (custom[file])
          return send(res, 200, custom[file].code, {
            "Content-Type": "text/javascript; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'",
          });
        if (!PUBLIC_CUSTOM_FILES.has(file))
          return send(res, 404, "Not found");
      }
      if (
        publicGuestEnabled &&
        !PUBLIC_CUSTOM_FILES.has(path.basename(p.slice(8)))
      )
        return send(res, 404, "Not found");
      return serveStatic(res, CUSTOM, p.slice(8));
    }
    return serveStatic(res, PUBLIC, p.slice(1));
  }

  try {
    if (p.startsWith("/api/auth/")) {
      if (p === "/api/auth/session" && req.method === "GET" && !accountsEnabled)
        return send(res, 200, {
          enabled: false,
          authenticated: true,
          user: null,
          ...(publicGuestEnabled ? { guest: true } : {}),
        });
      if (!accountsEnabled)
        return send(res, 404, { error: "Accounts are not enabled." });
      if (p === "/api/auth/session" && req.method === "GET") {
        const user = await accountService.authenticate(req);
        return send(res, 200, {
          enabled: true,
          authenticated: Boolean(user),
          user: user ? { id: user.id, fullName: user.fullName } : null,
        });
      }
      if (p === "/api/auth/register" && req.method === "POST") {
        const result = await accountService.register(req, await readBody(req, 4096));
        return send(
          res,
          201,
          { user: result.user },
          { "Set-Cookie": result.cookie },
        );
      }
      if (p === "/api/auth/login" && req.method === "POST") {
        const result = await accountService.login(req, await readBody(req, 4096));
        return send(
          res,
          200,
          { user: result.user },
          { "Set-Cookie": result.cookie },
        );
      }
      if (p === "/api/auth/logout" && req.method === "POST") {
        const cookie = await accountService.logout(req);
        return send(res, 200, { ok: true }, { "Set-Cookie": cookie });
      }
      return send(res, 404, { error: "Unknown account endpoint." });
    }
    if (accountsEnabled) {
      req.user = await accountService.authenticate(req);
      if (!req.user) return send(res, 401, { error: "Please sign in." });
    }
    if (p === "/api/health") {
      return send(res, 200, {
        ok: true,
        app: "quant-view",
        ...(isHostedProfile() ? {} : { root: ROOT }),
        version: VERSION,
        node: process.version,
        platform: process.platform,
        providers: data.health,
        ...(publicGuestEnabled ? {} : { feeds: feeds.configured() }),
        yahoo: data.yahooAvailable() ? "available" : "rate limited",
        alerts: publicGuestEnabled
          ? 0
          : accountsEnabled
          ? (await accountStore.listData("alerts")).reduce(
              (total, row) =>
                total + (row.value || []).filter((alert) => alert.active).length,
              0,
            )
          : alerts.list().filter((a) => a.active).length,
      });
    }
    if (p === "/api/probe") return send(res, 200, await data.probeAll());
    if (p === "/api/resolve" && isHostedProfile()) {
      if (!isGoldSymbol(q.symbol))
        throw httpError(403, "Only BINANCE:PAXGUSDT is available.");
      return send(res, 200, await data.resolve(GOLD_SYMBOL));
    }
    if (p === "/api/resolve")
    return send(res, 200, await data.resolve(q.symbol));
    if (p === "/api/search")
      return send(
        res,
        200,
        await data.search(isHostedProfile() ? "PAXGUSDT" : q.q),
      );
    if (p === "/api/spread") {
      if (isHostedProfile())
        throw httpError(403, "Symbol comparisons are disabled.");
      return send(res, 200, await data.getSpread(q.symbol));
    }
    if (p === "/api/orderflow/trades") {
      if (isHostedProfile() && !isGoldSymbol(q.symbol))
        throw httpError(403, "Only BINANCE:PAXGUSDT is available.");
      if (!/^BINANCE:[A-Z0-9]{4,24}$/i.test(q.symbol || ""))
        throw httpError(400, "Order flow requires a Binance spot symbol.");
      return send(res, 200, await data.getBinanceAggregateTrades(q.symbol));
    }
    if (p === "/api/candles") {
      if (isHostedProfile() && !isGoldSymbol(q.symbol))
        throw httpError(403, "Only BINANCE:PAXGUSDT is available.");
    }
    if (p === "/api/candles")
      return send(
        res,
        200,
        await getCandlesForUser(
          req.user?.id,
          accountsEnabled ? GOLD_SYMBOL : q.symbol,
          q.tf || "1D",
          q.limit,
        ),
      );
    if (p === "/api/quotes") {
      if (isHostedProfile()) {
        const symbols = (q.symbols || "").split(",").filter(Boolean);
        if (symbols.some((symbol) => !isGoldSymbol(symbol)))
          throw httpError(403, "Only BINANCE:PAXGUSDT is available.");
      }
    }
    if (p === "/api/quotes")
      return send(
        res,
        200,
        await data.getQuotes(
          (q.symbols || "").split(",").filter(Boolean).slice(0, 200),
        ),
      );
    if (p === "/api/calendar")
      return send(res, 200, await data.economicCalendar());
    if (p === "/api/earnings") return send(res, 200, await info.earnings(Number(q.days) || 5));
    if (p === "/api/dividends") return send(res, 200, await info.dividends(Number(q.days) || 5));
    if (p === "/api/news") return send(res, 200, await info.news(q.symbol));
    if (p === "/api/financials") return send(res, 200, await info.financials(q.symbol, q.frequency));
    if (p === "/api/screener") {
      const u = q.universe || "crypto";
      const rows =
        u === "crypto"
          ? await data.cryptoScreener()
          : u === "india"
            ? await data.indiaScreener()
            : await data.nasdaqScreener(u === "etf" ? "etf" : "stocks");
      return send(res, 200, rows);
    }
    if (p === "/api/scan" && req.method === "POST") {
      const body = await readBody(req);
      if (!Array.isArray(body.symbols) || !Array.isArray(body.rules ?? []))
        throw httpError(400, "Send { symbols: [...], rules: [...] }");
      const symbols = body.symbols.slice(0, 150);
      const rules = body.rules || [];
      const results = await mapLimit(symbols, 4, async (symbol) => {
        try {
          const { candles } = await getCandlesForUser(
            req.user?.id,
            symbol,
            body.tf || "1D",
            400,
          );
          const make = conditionFn(candles, body.indicators || {});
          const i = candles.length - 1;
          const passes = rules.map((r) => make(r)(i));
          return {
            symbol,
            pass: passes.every(Boolean),
            passes,
            close: candles[i].close,
          };
        } catch (e) {
          return { symbol, error: e.message };
        }
      });
      return send(res, 200, results);
    }
    // The strategy tester on the server, for your own code (docs/api.md). Same rule format as the tester.
    if (p === "/api/backtest" && req.method === "POST") {
      const body = await readBody(req);
      const strategy = body.strategy;
      if (!body.symbol || !strategy || typeof strategy !== "object" || Array.isArray(strategy))
        throw httpError(400, "Send { symbol, tf, strategy: { indicators, entryLong, exitLong, ... } }");
      const tf = body.tf || "1D";
      const { symbol, provider, candles } = await getCandlesForUser(req.user?.id, body.symbol, tf, body.limit || 1500);
      if (candles.length < 2) throw httpError(422, "Not enough bars to test on");
      let subBars = null;
      if (strategy.intrabar === "magnifier") {
        const sec = parseTf(tf).seconds;
        const span = candles.at(-1).time - candles[0].time + sec;
        const m = magnifierTf(sec, span);
        if (m) {
          const r = await getCandlesForUser(req.user?.id, symbol, m.tf, Math.ceil(span / m.seconds) + 10);
          subBars = r.candles.filter((c) => c.time >= candles[0].time && c.time < candles.at(-1).time + sec);
        }
      }
      let r, q;
      try {
        r = backtest(candles, strategy, { subBars });
        if (body.quantChecks) q = quantChecks(candles, strategy, { subBars });
      } catch (e) {
        throw httpError(400, e.message);
      }
      return send(res, 200, {
        symbol,
        tf,
        provider,
        bars: candles.length,
        from: candles[0].time,
        to: candles.at(-1).time,
        stats: r.stats,
        trades: r.trades,
        ...(body.equity ? { equity: r.equity } : {}),
        ...(q
          ? {
              quantChecks: {
                passed: q.passed,
                total: q.gates.length,
                gates: q.gates.map(({ label, value, pass }) => ({ label, value, pass })),
                walkForward: q.walkForward,
                monteCarlo: q.monteCarlo,
              },
            }
          : {}),
      });
    }
    // Your own data files (lib/imports.js): bars chart as CSV:<NAME>; a signal becomes an indicator.
    if (p === "/api/imports") {
      if (publicGuestEnabled) return send(res, 200, []);
      if (!accountsEnabled) return send(res, 200, imports.listImports());
      const files = await accountStore.getData(req.user.id, "imports", {});
      return send(
        res,
        200,
        Object.values(files).map(({ summary }) => summary),
      );
    }
    if (p === "/api/import/bars" && req.method === "POST") {
      const text = await readText(req, accountsEnabled ? 20e6 : 300e6);
      if (!accountsEnabled)
        return send(res, 200, imports.importBars(q.name, text));
      const name = imports.cleanName(q.name);
      const parsed = imports.parseBars(text);
      const files = await accountStore.getData(req.user.id, "imports", {});
      const bytes = Buffer.byteLength(text, "utf8");
      const total = Object.values(files).reduce(
        (sum, item) => sum + Buffer.byteLength(item.content, "utf8"),
        0,
      );
      const previousBytes = files[name]
        ? Buffer.byteLength(files[name].content, "utf8")
        : 0;
      if (total - previousBytes + bytes > 100e6)
        throw httpError(413, "Imported files are limited to 100 MB per account.");
      const summary = {
        name,
        symbol: `CSV:${name}`,
        bars: parsed.bars.length,
        tf: imports.tfLabel(parsed.baseSeconds),
        from: parsed.bars[0].time,
        to: parsed.bars.at(-1).time,
        skipped: parsed.skipped,
      };
      files[name] = { content: text, summary, updatedAt: Date.now() };
      await accountStore.setData(req.user.id, "imports", files);
      return send(res, 200, summary);
    }
    if (p === "/api/import/signal" && req.method === "POST") {
      const name = imports.cleanName(q.name);
      const sig = imports.parseSignals(
        await readText(req, accountsEnabled ? 20e6 : 100e6),
      );
      const file = `signal-${name.toLowerCase()}.js`;
      if (accountsEnabled) {
        await saveAccountCustom(
          req.user.id,
          file,
          imports.signalIndicatorSource(name, sig, q.name),
        );
        const id = `custom:${file.replace(/\.js$/, "")}`;
        return send(res, 200, { ok: true, name, id, file, rows: sig.rows, changes: sig.changes.length, from: sig.from, to: sig.to, strategy: imports.signalStrategy(id) });
      }
      const full = path.join(CUSTOM, file);
      fs.mkdirSync(CUSTOM, { recursive: true });
      const before = fs.existsSync(full) ? fs.readFileSync(full, "utf8") : null;
      fs.writeFileSync(full, imports.signalIndicatorSource(name, sig, q.name));
      await loadCustom(file);
      const error = customErrors[file];
      if (error) {
        if (before == null) fs.rmSync(full, { force: true });
        else fs.writeFileSync(full, before);
        delete customErrors[file];
        throw httpError(400, error);
      }
      const id = `custom:${file.replace(/\.js$/, "")}`;
      return send(res, 200, { ok: true, name, id, file, rows: sig.rows, changes: sig.changes.length, from: sig.from, to: sig.to, strategy: imports.signalStrategy(id) });
    }
    if (p === "/api/indicators")
      return send(
        res,
        200,
        INDICATORS.map((d) => ({
          id: d.id,
          name: d.name,
          inputs: (d.inputs || []).map(({ key, type, default: def, options }) => ({ key, type, default: def, ...(options ? { options } : {}) })),
          outputs: (d.outputs || []).map((o) => o.key),
        })),
      );
    if (p === "/api/state") {
      if (req.method === "GET")
        return send(
          res,
          200,
          publicGuestEnabled
            ? {}
            : accountsEnabled
            ? await accountStore.getData(req.user.id, "state", {})
            : store.read("state", {}),
        );
      if (req.method === "PUT") {
        const patch = await readBody(req, 20e6);
        const previous = accountsEnabled
          ? await accountStore.getData(req.user.id, "state", {})
          : store.read("state", {});
        const next = { ...previous, ...patch };
        if (accountsEnabled) {
          next.panes = (Array.isArray(next.panes) ? next.panes : []).map((pane) => ({
            ...pane,
            symbol: GOLD_SYMBOL,
            compare: [],
          }));
          next.watchlists = { Main: [GOLD_SYMBOL] };
          next.activeWatchlist = "Main";
          await accountStore.setData(req.user.id, "state", next);
        } else {
          store.write("state", next);
        }
        return send(res, 200, { ok: true });
      }
    }
    if (p === "/api/events") {
      if (publicGuestEnabled) return send(res, 404, { error: "Alerts are not available in public guest mode." });
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
        Connection: "keep-alive",
      });
      res.write("retry: 3000\n\n");
      const client = { res, userId: req.user?.id || null };
      clients.add(client);
      req.on("close", () => clients.delete(client));
      return;
    }
    if (p === "/api/alerts") {
      if (publicGuestEnabled) return send(res, 200, []);
      const service = accountsEnabled ? alertsFor(req.user.id) : alerts;
      if (req.method === "GET") return send(res, 200, await service.list());
      if (req.method === "POST") {
        const body = await readBody(req);
        if (accountsEnabled) {
          validateHostedAlert(body);
          validateHostedWebhook(body.webhook);
        }
        return send(res, 200, await service.add(body));
      }
    }
    if (p === "/api/alerts/log") {
      if (publicGuestEnabled) return send(res, 200, []);
      const service = accountsEnabled ? alertsFor(req.user.id) : alerts;
      return send(res, 200, await service.history());
    }
    if (p === "/api/alerts/check" && req.method === "POST") {
      if (publicGuestEnabled) return send(res, 404, { error: "Alerts are not available in public guest mode." });
      const service = accountsEnabled ? alertsFor(req.user.id) : alerts;
      await service.evaluate();
      return send(res, 200, { ok: true });
    }
    if (p.startsWith("/api/alerts/")) {
      if (publicGuestEnabled) return send(res, 404, { error: "Alerts are not available in public guest mode." });
      const id = p.split("/")[3];
      const service = accountsEnabled ? alertsFor(req.user.id) : alerts;
      if (req.method === "DELETE") {
        await service.remove(id);
        return send(res, 200, { ok: true });
      }
      if (req.method === "PATCH") {
        const patch = await readBody(req);
        if (accountsEnabled) {
          validateHostedAlert(patch);
          validateHostedWebhook(patch.webhook);
        }
        return send(res, 200, await service.update(id, patch));
      }
    }
    if (p === "/api/webhook-test" && req.method === "POST") {
      const { url: hook } = await readBody(req);
      if (!/^https?:\/\/[^\s]+$/i.test(String(hook || "")))
        throw httpError(400, "Webhook must be an http(s) URL");
      if (accountsEnabled) validateHostedWebhook(hook);
      const r = await fetch(hook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "Quant View test alert",
          content: "Quant View test alert",
        }),
        signal: AbortSignal.timeout(10000),
        ...(accountsEnabled ? { redirect: "error" } : {}),
      });
      return send(res, 200, { ok: r.ok, status: r.status });
    }
    if (p === "/api/custom") {
      if (req.method === "GET") {
        if (publicGuestEnabled)
          return send(
            res,
            200,
            listCustom().filter((item) => PUBLIC_CUSTOM_FILES.has(item.file)),
          );
        if (!accountsEnabled) return send(res, 200, listCustom());
        const custom = await accountStore.getData(req.user.id, "custom", {});
        const privateIndicators = Object.entries(custom).map(([file, value]) => ({
          file,
          id: `custom:${file.replace(/\.js$/, "")}`,
          mtime: value.updatedAt,
          error: null,
        }));
        const sharedIndicators = listCustom().filter((item) =>
          PUBLIC_CUSTOM_FILES.has(item.file),
        );
        return send(res, 200, [...sharedIndicators, ...privateIndicators]);
      }
      if (req.method === "POST") {
        let { name, code } = await readBody(req);
        code = String(code || "");
        // Agents often write CommonJS; it means the same thing, so take it.
        if (!/export\s+default/.test(code) && /module\.exports\s*=/.test(code))
          code = code.replace(/module\.exports\s*=/, "export default");
        if (!/export\s+default/.test(code))
          throw httpError(
            400,
            /\/\/\s*@version|^\s*(indicator|study|strategy)\s*\(/m.test(code)
              ? "This is Pine Script. Quant View indicators are JavaScript, so it can't run as is. Ask your Claude or Codex: \"turn this Pine Script into a Quant View custom indicator\" and paste the code it writes here, or let it save the file for you."
              : "The file must `export default { name, calc(bars, params, ta) { ... } }`. Start from the template (New indicator), or ask your Claude or Codex to write it in the format in docs/custom-indicators.md.",
          );
        const file = `${slug(name)}.js`;
        if (accountsEnabled) {
          const compiled = code.replace(
            /export\s+default/,
            "globalThis.__qtIndicator =",
          );
          try {
            new vm.Script(compiled, { filename: file });
          } catch (error) {
            throw httpError(400, `The indicator has a syntax error: ${error.message}`);
          }
          await saveAccountCustom(req.user.id, file, code);
          return send(res, 200, { ok: true, file, id: `custom:${file.replace(/\.js$/, "")}` });
        }
        const full = path.join(CUSTOM, file);
        fs.mkdirSync(CUSTOM, { recursive: true });
        const before = fs.existsSync(full) ? fs.readFileSync(full, "utf8") : null;
        fs.writeFileSync(full, code);
        await loadCustom(file);
        const error = customErrors[file];
        if (error) {
          // Refused: put back what was there (or nothing), so a broken save never replaces a working file.
          // The refused code never registered, so the working version is still the one loaded.
          if (before == null) fs.rmSync(full, { force: true });
          else fs.writeFileSync(full, before);
          delete customErrors[file];
          return send(res, 400, { error, file });
        }
        return send(res, 200, { ok: true, file, id: `custom:${file.replace(/\.js$/, "")}` });
      }
    }
    if (p.startsWith("/api/custom/") && req.method === "DELETE") {
      const file = path.basename(p.slice(12));
      if (accountsEnabled) {
        const custom = await accountStore.getData(req.user.id, "custom", {});
        delete custom[file];
        await accountStore.setData(req.user.id, "custom", custom);
        return send(res, 200, { ok: true });
      }
      fs.rmSync(path.join(CUSTOM, file), { force: true });
      return send(res, 200, { ok: true });
    }
    if (p === "/api/shutdown" && req.method === "POST") {
      if (accountsEnabled) return send(res, 404, { error: "Unknown endpoint" });
      // Lets the installer stop a running copy before updating it, on any OS.
      send(res, 200, { ok: true });
      setTimeout(() => process.exit(0), 100);
      return;
    }
    // PTQ connector: reads and fail-safe controls only. There is no route here that arms a
    // strategy or places an order; that stays inside PTQ (`ptq arm-strategy`).
    if ((accountsEnabled || publicGuestEnabled) && p.startsWith("/api/ptq/"))
      return send(res, 404, { error: "Unknown endpoint" });
    if (p === "/api/ptq/status") return send(res, 200, await ptq.status());
    if (p === "/api/ptq/overview") return send(res, 200, await ptq.overview());
    if (p === "/api/ptq/check" && req.method === "POST") {
      try {
        return send(res, 200, await ptq.check(await readBody(req)));
      } catch (e) {
        return send(res, e.status || 502, { error: e.message, code: e.code, problems: e.problems || [], notes: e.notes || [] });
      }
    }
    if (p === "/api/ptq/kill-switch" && req.method === "POST") return send(res, 200, await ptq.engageKillSwitch());
    const disarmMatch = /^\/api\/ptq\/arms\/([^/]+)\/disarm$/.exec(p);
    if (disarmMatch && req.method === "POST") return send(res, 200, await ptq.disarm(decodeURIComponent(disarmMatch[1])));
    return send(res, 404, { error: "Unknown endpoint" });
  } catch (e) {
    // Upstream failures are a bad gateway, whatever status the provider used.
    const code = e.upstream ? 502 : e.status >= 400 && e.status < 600 ? e.status : 500;
    return send(res, code, { error: e.message });
  }
}

// ---------- start ----------
function openBrowser(url) {
  const cmd =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", '""', url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd[0], cmd[1], { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {
    /* no desktop: the URL is printed anyway */
  }
}

export function start(port = START_PORT, tries = 20) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      handle(req, res).catch((e) => {
        if (!res.headersSent)
          send(res, e.status >= 400 && e.status < 600 ? e.status : 500, {
            error: e.message,
          });
      });
    });
    server.once("error", (e) => {
      if (e.code === "EADDRINUSE" && tries > 0)
        resolve(start(port + 1, tries - 1));
      else reject(e);
    });
    server.listen(port, HOST, () => resolve({ server, port }));
  });
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const relaunched = isMain ? relaunchForProxy() : null;
if (relaunched) process.exit(await relaunched);
if (isMain) {
  if (accountsEnabled && publicGuestEnabled)
    throw new Error("QT_AUTH and QT_PUBLIC_GUEST cannot both be enabled.");
  if (accountsEnabled) {
    const origin = process.env.QT_PUBLIC_ORIGIN;
    if (!origin) throw new Error("QT_PUBLIC_ORIGIN is required when QT_AUTH=1.");
    if (
      process.env.NODE_ENV === "production" &&
      new URL(origin).protocol !== "https:"
    )
      throw new Error("Production accounts require an HTTPS QT_PUBLIC_ORIGIN.");
    accountStore = await connectPostgres(process.env.DATABASE_URL, {
      ssl: process.env.QT_DATABASE_SSL !== "0",
    });
    configureAccountStore(accountStore, {
      publicOrigin: origin,
      secureCookies: process.env.QT_COOKIE_SECURE !== "0",
    });
  } else if (publicGuestEnabled) {
    configurePublicGuest();
    for (const c of listCustom().filter((item) => PUBLIC_CUSTOM_FILES.has(item.file)))
      await loadCustom(c.file);
  } else {
    for (const c of listCustom()) await loadCustom(c.file);
  }
  const { server, port } = await start();
  const url = accountsEnabled
    ? publicOrigin
    : publicGuestEnabled
      ? publicOrigin
      : `http://localhost:${port}`;
  if (accountsEnabled) startAccountAlerts();
  else if (!publicGuestEnabled) alerts.start();
  console.log(
    `\n  Quant View ${VERSION} is running\n\n  Open:  ${url}\n  Stop:  Ctrl+C\n  ${accountsEnabled ? "Data:  PostgreSQL" : publicGuestEnabled ? "Data:  visitor browsers" : `Data:  ${store.DATA_DIR}`}\n`,
  );
  if (proxyNote()) console.log(`  ${proxyNote()}\n`);
  if (!isHostedProfile() && HOST !== "127.0.0.1" && HOST !== "localhost")
    console.log(
      `  Also on your network: ${lanAddresses()
        .filter((a) => a.includes(".") && a !== "127.0.0.1")
        .map((a) => `http://${a}:${port}`)
        .join("  ")}\n`,
    );
  if (process.argv.includes("--open") || process.env.QT_OPEN === "1")
    openBrowser(url);
  const bye = () => {
    console.log("\n  Stopped.");
    alerts.stop();
    for (const client of clients) client.res.end();
    server.close(async (error) => {
      if (error) {
        console.error(`Server shutdown failed: ${error.message}`);
        process.exitCode = 1;
      }
      if (accountStore) {
        try {
          await accountStore.close();
        } catch (closeError) {
          console.error(`Database shutdown failed: ${closeError.message}`);
          process.exitCode = 1;
        }
      }
    });
  };
  process.on("SIGINT", bye);
  process.on("SIGTERM", bye);
}
