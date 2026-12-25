import { api } from "./api.js";
import { automaticRowSize, buildFootprint, mergeTrades, normalizeTrade } from "../lib/order-flow.js";
import { parseTf } from "../lib/series.js";

// Live spot trades. History is limited to the recent
// trades returned by Binance and the data received during this chart session.
export class OrderFlowLayer {
  constructor(pane, symbol) {
    this.pane = pane;
    this.symbol = symbol;
    this.trades = [];
    this.streams = new Map();
    this.status = {};
    this.revision = 0;
    this._view = { zOrder: () => "top", renderer: () => ({
      draw: (target) => target.useMediaCoordinateSpace(({ context, mediaSize }) => this.draw(context, mediaSize)),
    }) };
  }
  attached({ requestUpdate }) { this.requestUpdate = requestUpdate; }
  detached() { this.requestUpdate = null; }
  paneViews() { return [this._view]; }
  updateAllViews() {}

  configure({ footprint, rowSize }) {
    this.rowSize = rowSize;
    for (const [kind, enabled] of [["trades", footprint]]) {
      if (enabled && !this.streams.has(kind)) this.start(kind);
      if (!enabled && this.streams.has(kind)) this.stop(kind);
    }
    this.footprint = footprint;
    this.requestUpdate?.();
  }
  setStatus(kind, status) {
    if (this.status[kind] === status) return;
    this.status[kind] = status;
    this.pane.updateLegend();
  }
  addTrades(raw) {
    (this.pendingTrades ||= []).push(...raw.map(normalizeTrade).filter(Boolean));
    if (this.tradeTimer) return;
    this.tradeTimer = setTimeout(() => {
      this.tradeTimer = null;
      this.trades = mergeTrades(this.trades, this.pendingTrades || []);
      this.pendingTrades = [];
      this.revision++;
      this.requestUpdate?.();
    }, 250);
  }
  start(kind) {
    const stream = { stopped: false, attempt: 0 };
    this.streams.set(kind, stream);
    this.setStatus(kind, "Connecting");
    if (kind === "trades") {
      api.get(`/api/orderflow/trades?symbol=${encodeURIComponent(this.symbol)}`)
        .then((rows) => { if (!stream.stopped && Array.isArray(rows)) this.addTrades(rows); })
        .catch(() => {});
    }
    const connect = () => {
      if (stream.stopped) return;
      const ticker = this.symbol.split(":")[1].toLowerCase();
      const hosts = ["wss://data-stream.binance.vision/ws/", "wss://stream.binance.com:9443/ws/"];
      const suffix = "aggTrade";
      let ws;
      try { ws = new WebSocket(`${hosts[stream.attempt % hosts.length]}${ticker}@${suffix}`); }
      catch { this.setStatus(kind, "Unavailable"); return; }
      stream.ws = ws;
      ws.onopen = () => { stream.attempt = 0; this.setStatus(kind, "Live"); };
      ws.onmessage = ({ data }) => {
        if (stream.stopped) return;
        try {
          const msg = JSON.parse(data);
          if (kind === "trades") this.addTrades([msg]);
        } catch { /* ignore malformed messages */ }
      };
      ws.onclose = () => {
        if (stream.stopped) return;
        this.setStatus(kind, "Reconnecting");
        stream.attempt++;
        stream.timer = setTimeout(connect, Math.min(30000, 2000 * stream.attempt));
      };
      ws.onerror = () => ws.close();
    };
    connect();
  }
  stop(kind) {
    const stream = this.streams.get(kind);
    if (!stream) return;
    stream.stopped = true;
    clearTimeout(stream.timer);
    stream.ws?.close();
    this.streams.delete(kind);
    delete this.status[kind];
    if (kind === "trades") {
      clearTimeout(this.tradeTimer);
      this.tradeTimer = null;
      this.pendingTrades = [];
      this.trades = [];
    }
    this.revision++;
  }
  destroy() {
    for (const kind of [...this.streams.keys()]) this.stop(kind);
  }

  draw(ctx, size) {
    const p = this.pane, bars = p.bars;
    if (!bars.length) return;
    const rowSize = this.rowSize > 0 ? this.rowSize : automaticRowSize(bars);
    const ts = p.chart.timeScale(), step = parseTf(p.cfg.tf).seconds;
    const xOf = (time) => p.timeToX(time);
    const yOf = (price) => p.main.priceToCoordinate(price);
    ctx.save();
    if (this.footprint) {
      const key = `${this.revision}|${rowSize}|${step}|${bars.length}|${bars.at(-1).time}`;
      if (this.footprintKey !== key || this.footprintBars !== bars) {
        this.rows = buildFootprint(this.trades, bars, rowSize, step);
        this.footprintKey = key;
        this.footprintBars = bars;
      }
      const width = Math.min(120, Math.max(2, ts.options().barSpacing * 0.9));
      ctx.font = "10px monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const [time, rows] of this.rows || []) {
        const x = xOf(time);
        if (x == null || x < -width || x > size.width + width) continue;
        for (const row of rows.values()) {
          const y1 = yOf(row.price), y2 = yOf(row.price + rowSize);
          if (y1 == null || y2 == null) continue;
          const y = Math.min(y1, y2), h = Math.max(1, Math.abs(y2 - y1));
          if (y > size.height || y + h < 0) continue;
          const total = row.buy + row.sell;
          const buyWidth = width * row.buy / total;
          ctx.fillStyle = "rgba(239,83,80,.65)";
          ctx.fillRect(x - width / 2, y, width - buyWidth, h);
          ctx.fillStyle = "rgba(38,166,154,.75)";
          ctx.fillRect(x - width / 2 + width - buyWidth, y, buyWidth, h);
          if (width >= 76 && h >= 12) {
            ctx.fillStyle = "#fff";
            ctx.fillText(`${row.sell.toFixed(2)} × ${row.buy.toFixed(2)}`, x, y + h / 2);
          }
        }
      }
    }
    ctx.restore();
  }
}
