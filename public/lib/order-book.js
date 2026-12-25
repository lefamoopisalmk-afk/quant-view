// Binance partial-depth messages contain a complete snapshot of the top levels.
export function parseDepthSnapshot(raw) {
  if (!Array.isArray(raw?.bids) || !Array.isArray(raw?.asks)) return null;
  const side = (rows, descending) => {
    const levels = rows.map((r) => ({ price: Number(r?.[0]), quantity: Number(r?.[1]) }))
      .filter((r) => Number.isFinite(r.price) && r.price > 0 && Number.isFinite(r.quantity) && r.quantity > 0)
      .sort((a, b) => descending ? b.price - a.price : a.price - b.price);
    let total = 0;
    return levels.map((r) => ({ ...r, total: total += r.quantity }));
  };
  const bids = side(raw.bids, true), asks = side(raw.asks, false);
  if (!bids.length || !asks.length) return null;
  return { bids, asks, spread: asks[0].price - bids[0].price };
}

export function spotDepthStream(symbol) {
  const match = /^BINANCE:([A-Z0-9]{4,24})$/i.exec(symbol || "");
  return match ? `${match[1].toLowerCase()}@depth20@1000ms` : null;
}
