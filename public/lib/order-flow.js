// Binance's buyer-is-maker flag identifies seller-initiated aggregate trades.
export function normalizeTrade(raw) {
  const id = Number(raw?.a), time = Number(raw?.T) / 1000;
  const price = Number(raw?.p), quantity = Number(raw?.q);
  if (!Number.isSafeInteger(id) || !Number.isFinite(time) || time <= 0 ||
      !Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0 ||
      typeof raw?.m !== "boolean") return null;
  return { id, time, price, quantity, side: raw.m ? "sell" : "buy" };
}

export function mergeTrades(existing, incoming, limit = 12000) {
  const byId = new Map(existing.map((t) => [t.id, t]));
  for (const t of incoming) if (t) byId.set(t.id, t);
  return [...byId.values()].sort((a, b) => a.time - b.time || a.id - b.id).slice(-limit);
}

export function takerDelta(bars, cumulative = false) {
  let total = 0;
  return bars.map((b) => {
    if (!Number.isFinite(b.volume) || !Number.isFinite(b.takerBuyVolume) ||
        b.takerBuyVolume < 0 || b.takerBuyVolume > b.volume) {
      total = 0;
      return NaN;
    }
    const delta = 2 * b.takerBuyVolume - b.volume;
    total += delta;
    return cumulative ? total : delta;
  });
}

export function automaticRowSize(bars) {
  const recent = bars.slice(-50).filter((b) => Number.isFinite(b.high - b.low));
  if (!recent.length) return 1;
  const average = recent.reduce((s, b) => s + b.high - b.low, 0) / recent.length;
  const raw = Math.max(average / 8, Math.abs(recent.at(-1).close || 0) * 0.000001, 1e-12);
  const power = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 5, 10].find((n) => n * power >= raw) || 10) * power;
}

// Each row contains actual executed volume seen in the supplied trades.
export function buildFootprint(trades, bars, rowSize, duration) {
  const result = new Map();
  if (!(rowSize > 0) || !(duration > 0)) return result;
  for (const t of trades) {
    let lo = 0, hi = bars.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time <= t.time) lo = mid + 1;
      else hi = mid;
    }
    const bar = bars[lo - 1];
    if (!bar || t.time >= bar.time + duration) continue;
    const index = Math.floor(t.price / rowSize + 1e-9);
    let rows = result.get(bar.time);
    if (!rows) result.set(bar.time, rows = new Map());
    let row = rows.get(index);
    if (!row) rows.set(index, row = { price: index * rowSize, buy: 0, sell: 0 });
    row[t.side] += t.quantity;
  }
  return result;
}
