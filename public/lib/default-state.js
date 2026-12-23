export function createDefaultPane(
  makeUid = (name) => `i-default-${name}`,
  { sharedStrategy = false } = {},
) {
  const indicators = [
    { uid: makeUid("ema"), id: "ema", params: { length: 21 } },
    { uid: makeUid("rsi"), id: "rsi", params: {} },
    {
      uid: makeUid("no-gaps-candles"),
      id: "custom:no-gaps-candles-colors",
      params: {
        applyToDayOpenOnly: "No",
        dayChangeHourThreshold: 6,
        showPriceLine: "Yes",
        candleStyle: sharedStrategy
          ? "Teal/red with white edges"
          : "Chart defaults",
      },
    },
  ];
  if (sharedStrategy)
    indicators.push({
      uid: makeUid("714-method-timezones"),
      id: "custom:714-method-timezones",
      params: {
        show0102: "Off",
        show0203: "On",
        show0708: "Off",
        show0809: "On",
        show1314: "Off",
        show1415: "Off",
        showSunday: "Off",
        showMonday: "On",
        showTuesday: "On",
        showWednesday: "On",
        showThursday: "Off",
        showFriday: "Off",
        showSaturday: "Off",
      },
    });
  return {
    symbol: "BINANCE:BTCUSDT",
    tf: "1D",
    type: "candles",
    indicators,
    compare: [],
  };
}
