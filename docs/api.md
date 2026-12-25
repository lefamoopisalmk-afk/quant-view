# Local API: drive Quant View from your code

Quant View exposes an HTTP API on the computer running the app. The chart interface and the examples here use the gold instrument, `GOLD` (`FX:XAUUSD`).

- **Address:** `http://127.0.0.1:3777` (or the port printed by `npm start`). Set `PORT=4000` to choose a port.
- **Local access:** the default server listens on the local computer only.
- **Writes:** every `POST`, `PUT`, `PATCH`, and `DELETE` request needs the `x-qt: 1` header.
- **JSON:** request and response bodies use JSON. Errors return `{ "error": "..." }` with a 4xx or 5xx status.
- **Times:** candle timestamps are Unix seconds in UTC.
- **Timeframes:** `1m`, `5m`, `15m`, `1h`, `4h`, `1D`, `1W`, `1M`, and custom intervals such as `7m`, `2h`, and `3D`.

## Chart data

| Request | Returns |
|---|---|
| `GET /api/health` | App status, version, and available gold data feed details |
| `GET /api/resolve?symbol=GOLD` | Resolved gold symbol information |
| `GET /api/candles?symbol=GOLD&tf=1h&limit=500` | `{ symbol, tf, provider, candles, notes }`, oldest candle first. `limit` is 10 to 20,000 and defaults to 1,500 |
| `GET /api/quotes?symbols=GOLD` | Current gold quote details |
| `GET /api/indicators` | Built-in indicator IDs, inputs, and output keys |
| `GET /api/calendar` | This week's economic calendar events |

`provider` and `notes` identify the source of the gold candles and report any feed delay, matching the chart legend.

## Backtests

`POST /api/backtest` runs the strategy tester on the gold chart. Its `strategy` value uses the same rule format as **Edit as JSON** in the app:

```json
{
  "symbol": "GOLD",
  "tf": "1D",
  "limit": 1500,
  "strategy": {
    "indicators": {
      "fast": { "id": "ema", "params": { "length": 9 } },
      "slow": { "id": "ema", "params": { "length": 21 } }
    },
    "entryLong": [{ "left": "fast", "op": "crossesAbove", "right": "slow" }],
    "exitLong": [{ "left": "fast", "op": "crossesBelow", "right": "slow" }],
    "feePct": 0.1,
    "slippagePct": 0.05
  },
  "quantChecks": true,
  "equity": false
}
```

The response includes the feed, candle range, statistics, trades, and—when requested—an equity series and quant checks. Backtests describe past prices and do not predict future results.

## Alerts

Local alerts run while the app is open. The public Render preview disables alerts.

| Request | Does |
|---|---|
| `GET /api/alerts` | Lists alerts |
| `POST /api/alerts` | Adds an alert and returns its `id` |
| `PATCH /api/alerts/<id>` | Changes alert fields, such as `{ "active": false }` |
| `DELETE /api/alerts/<id>` | Deletes an alert |
| `GET /api/alerts/log` | Returns the latest 500 alert events |
| `POST /api/alerts/check` | Checks alerts immediately |
| `GET /api/events` | Opens a server-sent event stream with each alert event |

Example alert for gold:

```json
{
  "symbol": "GOLD",
  "tf": "1h",
  "conditions": [{ "left": "close", "op": "crossesAbove", "right": 2500 }],
  "match": "all",
  "indicators": {},
  "trigger": "oncePerBarClose",
  "webhook": "https://your-server.example/hook",
  "message": "Gold closed above the selected level"
}
```

Use up to five conditions with `>`, `<`, `>=`, `<=`, `crossesAbove`, `crossesBelow`, or `crosses`. Set `match` to `all` or `any`. `trigger` can be `once`, `oncePerBar`, or `oncePerBarClose`.

When an alert fires, the app sends a JSON message to the webhook. Discord, Slack, and Telegram URLs use their platform format; other URLs receive `{ text, alert, event }`. The event includes the alert ID, symbol, timeframe, text, price, candle time, and event time.
