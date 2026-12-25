# Quant View

**Live app:** [quant-view.onrender.com](https://quant-view.onrender.com) | **Created by:** Lefa Moopisa

Quant View is a free charting terminal for **gold spot (XAU/USD)**. It includes chart types, indicators, drawing tools, alerts, strategy testing, and bar replay. Gold is the only chart instrument in this release; it does not provide charts for crypto, stocks, ETFs, other forex pairs, or other markets.

The chart displays **GOLD** (`FX:XAUUSD`). It uses OANDA spot gold when an OANDA feed is configured, otherwise the public BiQuote XAU/USD spot feed sourced from ScoreCM. It does not switch to gold futures or the Binance PAXG token when spot data is unavailable. Quote values can differ slightly between providers.

Local mode opens straight to the chart with no login or sign-up page. Watchlists, drawings, alerts, and settings are saved on that computer in `data/`. Optional hosted accounts are off by default; see [Hosted accounts](docs/accounts.md).

## Features

| Feature | Details |
|---|---|
| Gold chart | Spot XAU/USD, displayed as **GOLD** |
| 15 chart types | Candles, hollow candles, bars, Heikin Ashi, line, line with markers, step, area, baseline, columns, Renko, line break, range bars, Kagi, and point & figure |
| Timeframes | 1m to 1M, including custom intervals such as 7m, 2h, 3D, and 2W |
| Multi-chart layouts | Up to 16 gold charts at once, with independent timeframes and adjustable layout sizes |
| 89 built-in indicators | Moving averages, RSI, MACD, Bollinger Bands, Ichimoku, Supertrend, VWAP, volume profiles, ADX, pivots, and more |
| Indicator combinations | Apply an indicator to another indicator's output or display a higher timeframe without look-ahead |
| Volume profiles | Visible-range, session, and fixed-range profiles with point of control and value area |
| Drawing tools | 12 tools, including trend lines, horizontal levels, channels, Fibonacci retracements, measurements, positions, and text. Lock drawings to prevent accidental moves; move selected drawings with WASD or arrow keys on desktop |
| Chart navigation | Drag the chart background to pan in either direction. Double-click a candle to open its settings; double-clicking empty chart space does not open candle settings |
| Bar replay | Step or play through historical candles at 0.5x to 10x. Replay candles form through their open, high, low, and close values |
| Alerts | Up to five price or indicator conditions for gold, with desktop notifications, sound, and optional Discord, Slack, or Telegram webhooks |
| Strategy tester | Test indicator rules on historical gold prices with fees, slippage, stops, and take-profit settings |
| Seasonals | Compare yearly gold price paths, average yearly movement, and monthly returns |
| USD economic calendar | Weekly USD events with Low, Medium, and High impact filters |
| Custom indicators | Add JavaScript indicators in `custom/`; see [Custom indicators](docs/custom-indicators.md) |
| Export and display | Download chart images or CSV data; use log scale and light or dark themes |
| Mobile | Touch-sized controls and an installable home-screen app |

## Install locally

1. Install Node.js 18 or newer from [nodejs.org](https://nodejs.org).
2. Download the [Quant View source ZIP](https://github.com/lefamoopisalmk-afk/quant-view/archive/refs/heads/main.zip) and unzip it, or clone the repository:

   ```bash
   git clone https://github.com/lefamoopisalmk-afk/quant-view.git
   cd quant-view
   ```

3. Run the connection check and start the app:

   ```bash
   npm run doctor
   npm start
   ```

On Windows, you can also double-click `start.bat`; on macOS, use `start.command`; on Linux, run `./start.sh`. Open the localhost address printed by the app. Opening `public/index.html` directly does not start the chart server.

To use the app from a phone on the same Wi-Fi, start the server with `HOST=0.0.0.0` and open the network address printed on your computer. Keep the computer running while you use it. This is local-network access, not public hosting.

## Live on Render

Open [Quant View](https://quant-view.onrender.com) in a browser. The Render configuration in this repository tracks `main` and deploys pushed commits automatically. The public preview runs without an account; each visitor's drawings and settings stay in that browser on that device. The public preview disables alerts, CSV imports, and private indicator editing.

Render's free web services go idle after 15 minutes without incoming traffic and can take about a minute to start again. Their local files are temporary, so the live preview saves each visitor's chart state in the browser. See [Render's free service details](https://render.com/docs/free).

To install the live app on a phone, open the public link in Chrome or Safari and choose **Install app** or **Add to Home Screen** from the browser menu.

## Gold data

The public Render app uses the BiQuote XAU/USD spot feed sourced from ScoreCM. A local installation can use an OANDA spot feed by creating `data/feeds.json`:

```json
{
  "oanda": { "token": "YOUR_TOKEN", "account": "practice" }
}
```

Use `"account": "practice"` for a demo token or `"live"` for a real account. OANDA tokens only work with their matching account environment. The file stays on your computer and is not committed to Git. Run `npm run doctor` to check the configured feed.

## Custom indicators

Each custom indicator is a JavaScript file in `custom/`. See the [indicator guide](docs/custom-indicators.md) for the input, output, plotting, and validation rules. This is a minimal example:

```js
export default {
  name: 'EMA ribbon squeeze',
  overlay: true,
  inputs: [
    { key: 'fast', label: 'Fast EMA', type: 'int', default: 8 },
    { key: 'slow', label: 'Slow EMA', type: 'int', default: 34 },
  ],
  outputs: [
    { key: 'fast', label: 'Fast', kind: 'line', color: '#26a69a' },
    { key: 'slow', label: 'Slow', kind: 'line', color: '#ef5350' },
  ],
  calc(bars, p, ta) {
    const close = ta.source(bars, 'close');
    return { fast: ta.ema(close, p.fast), slow: ta.ema(close, p.slow) };
  },
};
```

## Strategy format

The tester uses JSON rules built from indicators and price fields. For example:

```json
{
  "indicators": {
    "fast": { "id": "ema", "params": { "length": 9 } },
    "slow": { "id": "ema", "params": { "length": 21 } }
  },
  "entryLong": [{ "left": "fast", "op": "crossesAbove", "right": "slow" }],
  "exitLong": [{ "left": "fast", "op": "crossesBelow", "right": "slow" }],
  "stopLossPct": 5,
  "feePct": 0.1,
  "slippagePct": 0.05
}
```

Entry conditions must all be true. Exits need all their conditions unless `"exitMatch": "any"` is set. A backtest describes how a rule performed on past prices; it does not predict future results.

For local scripts that read chart data, run backtests, or manage alerts, see the [Local API guide](docs/api.md).

## Commands

| Command | What it does |
|---|---|
| `npm start` | Start the app and open a browser |
| `npm run serve` | Start without opening a browser |
| `npm run doctor` | Check Node.js and the gold data feed |
| `npm test` | Run the offline test suite |
| `npm run smoke` | Start the server and check live data responses |
| `node scripts/stop.js` | Stop the background server |
| `npm run compare -- GOLD 1D YYYY-MM-DD` | Print indicator values for a gold candle |

Set `PORT=4000` to choose a port. Set `HOST=0.0.0.0` to allow access from another device on your local network.

## Limits

- Quant View charts gold spot only. It does not connect to a broker or place live orders.
- Local alerts stop when the computer or app is off.
- The public Render preview has no persistent server disk; visitor settings are stored in each visitor's browser.
- This project is not financial advice.

## Licence and credits

The app code is MIT licensed. The no-gap candle indicator is adapted from echepata's Pine Script and is under the Mozilla Public License 2.0 (see its source notice). The chart engine is TradingView's open-source [Lightweight Charts](https://github.com/tradingview/lightweight-charts) (Apache 2.0). Quant View is not affiliated with or endorsed by TradingView, Inc. See `NOTICE`.
