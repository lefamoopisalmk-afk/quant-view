import { fmtPrice, ticker } from "./api.js";

const PRICE_FIELDS = new Set(["close", "open", "high", "low"]);
const CROSSING = {
  crosses: "Crossing",
  crossesAbove: "Crossing above",
  crossesBelow: "Crossing below",
  ">": "Above",
  "<": "Below",
  ">=": "At or above",
  "<=": "At or below",
};

function priceField(left) {
  if (typeof left === "string") return PRICE_FIELDS.has(left) ? left : null;
  if (left?.kind === "price" && PRICE_FIELDS.has(left.field || "close")) return left.field || "close";
  return null;
}

function constantPrice(right) {
  if (typeof right === "number" && Number.isFinite(right)) return right;
  if (right?.kind === "value" && Number.isFinite(Number(right.v))) return Number(right.v);
  return null;
}

export function alertLevelsFor(alerts, symbol, watchlists = {}) {
  const visible = [];
  for (const alert of alerts || []) {
    const applies = alert.watchlist
      ? (watchlists[alert.watchlist] || []).includes(symbol)
      : alert.symbol === symbol;
    if (!applies) continue;
    const conditions = Array.isArray(alert.conditions) && alert.conditions.length
      ? alert.conditions
      : [{ left: alert.left, op: alert.op, right: alert.right }];
    conditions.forEach((condition, index) => {
      if (!priceField(condition.left)) return;
      const price = constantPrice(condition.right);
      if (price == null) return;
      const direction = CROSSING[condition.op] || "Crossing";
      visible.push({
        id: `${alert.id}:${index}`,
        alertId: alert.id,
        symbol,
        price,
        active: alert.active !== false,
        label: `${ticker(symbol)} ${direction} ${fmtPrice(price)}`,
      });
    });
  }
  return visible;
}
