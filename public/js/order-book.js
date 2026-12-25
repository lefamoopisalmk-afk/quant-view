import { parseDepthSnapshot, spotDepthStream } from "../lib/order-book.js";
import { esc, fmtPrice, fmtNum, displayTicker } from "./api.js";

// Mount only while the panel is open. Each message replaces the previous snapshot.
export function mountOrderBook(container, symbol) {
  const stream = spotDepthStream(symbol);
  const sourceLabel = symbol === "BINANCE:PAXGUSDT" ? " · Binance PAXG spot" : "";
  container.innerHTML = `<div class="book-panel"><div class="book-head"><strong>${esc(displayTicker(symbol))} · Order book${sourceLabel}</strong><span id="bookStatus" class="hint-text">${stream ? "Connecting…" : "Binance spot data required"}</span></div>
    <div class="book-spread" id="bookSpread">Spread —</div><div class="book-columns"><div><h4 class="up">Bids</h4><div id="bookBids"></div></div><div><h4 class="down">Asks</h4><div id="bookAsks"></div></div></div></div>`;
  if (!stream) return () => {};
  const status = container.querySelector("#bookStatus"), spread = container.querySelector("#bookSpread");
  const bids = container.querySelector("#bookBids"), asks = container.querySelector("#bookAsks");
  let ws, timer, stopped = false, attempts = 0;
  function rows(levels, max, side) {
    return `<div class="book-labels"><span>Price</span><span>Size</span><span>Total</span></div>` + levels.map((r) =>
      `<div class="book-row ${side}" style="--depth:${Math.min(100, r.total / max * 100)}%"><span>${fmtPrice(r.price)}</span><span>${fmtNum(r.quantity, 5)}</span><span>${fmtNum(r.total, 5)}</span></div>`).join("");
  }
  function connect() {
    if (stopped) return;
    const hosts = ["wss://data-stream.binance.vision/ws/", "wss://stream.binance.com:9443/ws/"];
    try { ws = new WebSocket(hosts[attempts % hosts.length] + stream); }
    catch { status.textContent = "Connection unavailable"; return; }
    ws.onopen = () => { if (!stopped) status.textContent = "Waiting for depth…"; };
    ws.onmessage = ({ data }) => {
      if (stopped) return;
      try {
        const snapshot = parseDepthSnapshot(JSON.parse(data));
        if (!snapshot) return;
        attempts = 0;
        const max = Math.max(snapshot.bids.at(-1).total, snapshot.asks.at(-1).total);
        bids.innerHTML = rows(snapshot.bids, max, "bid");
        asks.innerHTML = rows(snapshot.asks, max, "ask");
        spread.textContent = `Spread ${fmtPrice(snapshot.spread)}`;
        status.textContent = `Live · Binance spot · ${new Date().toLocaleTimeString()}`;
      } catch { /* Ignore malformed messages. */ }
    };
    ws.onerror = () => ws.close();
    ws.onclose = () => {
      if (stopped) return;
      status.textContent = "Disconnected · reconnecting…";
      attempts++;
      timer = setTimeout(connect, Math.min(30000, 2000 * attempts));
    };
  }
  connect();
  return () => { stopped = true; clearTimeout(timer); ws?.close(); };
}
