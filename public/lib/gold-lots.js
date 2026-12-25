// Gold practice uses 100 troy ounces per standard lot. The chart quote is treated as USD.
export const GOLD_OUNCES_PER_LOT = 100;
export const ACCOUNT_CURRENCIES = ["USD", "ZAR", "LSL", "EUR", "JPY", "GBP", "AUD", "CAD", "CHF", "NZD", "INR", "BWP", "NAD", "SZL"];

export function goldAccountSettings(currency = "USD", rate = 1) {
  if (!ACCOUNT_CURRENCIES.includes(currency)) throw new Error("Choose a supported account currency.");
  const usdToAccount = currency === "USD" ? 1 : Number(rate);
  if (!Number.isFinite(usdToAccount) || usdToAccount <= 0)
    throw new Error(`Enter the value of 1 USD in ${currency}.`);
  return { currency, usdToAccount };
}

export function goldLotUnits(lots) {
  const n = Number(lots);
  if (!Number.isFinite(n) || n <= 0) throw new Error("Enter a positive lot size.");
  return n * GOLD_OUNCES_PER_LOT;
}
