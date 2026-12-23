import crypto from "node:crypto";
import { getCandles as getMarketCandles } from "./providers.js";
import { conditionFn } from "../public/lib/backtest.js";
import {
  buildAlert,
  conditionsOf,
  describe,
  sendAlertWebhook,
  validateAlert,
} from "./alerts.js";

export function createUserAlertService({
  userId,
  read,
  write,
  getWatchlists,
  getCandles = getMarketCandles,
  onFire = () => {},
}) {
  let queue = Promise.resolve();
  let running = null;

  function serial(fn) {
    const result = queue.then(fn, fn);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function fire(alert, bar, price, symbol = alert.symbol) {
    const text = `Alert: ${describe(alert, symbol)} (price ${price})`;
    const event = {
      id: crypto.randomUUID(),
      alertId: alert.id,
      symbol,
      tf: alert.tf,
      text,
      price,
      barTime: bar.time,
      at: new Date().toISOString(),
    };
    alert.fired += 1;
    alert.lastFiredAt = event.at;
    if (alert.trigger === "once" && !alert.watchlist) alert.active = false;
    if (alert.webhook) {
      try {
        await sendAlertWebhook(alert.webhook, text, { alert, event }, {
          rejectRedirects: true,
        });
        event.webhook = "sent";
      } catch (error) {
        event.webhook = `failed: ${error.message}`;
      }
    }
    const log = await read("alert-log", []);
    log.unshift(event);
    await write("alert-log", log.slice(0, 500));
    onFire(userId, event);
  }

  async function evaluateOnce() {
    return serial(async () => {
      const current = await read("alerts", []);
      const active = current.filter((alert) => alert.active);
      const watchlists = await getWatchlists();
      const groups = new Map();
      for (const alert of active) {
        const symbols = alert.watchlist
          ? [...new Set(watchlists[alert.watchlist] || [])]
          : [alert.symbol];
        for (const symbol of symbols) {
          const key = `${symbol}|${alert.tf}`;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(alert);
        }
      }
      for (const [key, group] of groups) {
        const [symbol, tf] = key.split("|");
        let bars;
        try {
          ({ candles: bars } = await getCandles(symbol, tf, 400));
        } catch {
          continue;
        }
        if (bars.length < 3) continue;
        for (const alert of group) {
          try {
            const make = conditionFn(bars, alert.indicators);
            const tests = conditionsOf(alert).map((condition) => make(condition));
            const test = (index) =>
              alert.match === "any"
                ? tests.some((check) => check(index))
                : tests.every((check) => check(index));
            const index =
              alert.trigger === "oncePerBarClose"
                ? bars.length - 2
                : bars.length - 1;
            const bar = bars[index];
            if (alert.watchlist) {
              alert.lastBars ||= {};
              if (
                alert.trigger === "once"
                  ? symbol in alert.lastBars
                  : alert.lastBars[symbol] === bar.time
              )
                continue;
              if (!test(index)) continue;
              alert.lastBars[symbol] = bar.time;
              await fire(alert, bar, bar.close, symbol);
              continue;
            }
            if (!alert.active) continue;
            if (alert.trigger !== "once" && alert.lastBar === bar.time)
              continue;
            if (test(index)) {
              alert.lastBar = bar.time;
              await fire(alert, bar, bar.close);
            }
          } catch (error) {
            alert.error = error.message;
          }
        }
      }
      await write("alerts", current);
    });
  }

  return {
    list: () => read("alerts", []),
    history: () => read("alert-log", []),
    add: (input) =>
      serial(async () => {
        const current = await read("alerts", []);
        const alert = buildAlert(input);
        current.push(alert);
        await write("alerts", current);
        return alert;
      }),
    update: (id, patch) =>
      serial(async () => {
        const current = await read("alerts", []);
        const alert = current.find((item) => item.id === id);
        if (!alert)
          throw Object.assign(new Error("No such alert"), { status: 404 });
        validateAlert({ ...alert, ...patch });
        Object.assign(alert, patch, { id });
        await write("alerts", current);
        return alert;
      }),
    remove: (id) =>
      serial(async () => {
        const current = await read("alerts", []);
        await write(
          "alerts",
          current.filter((alert) => alert.id !== id),
        );
      }),
    evaluate: () => {
      running ||= evaluateOnce().finally(() => {
        running = null;
      });
      return running;
    },
  };
}
