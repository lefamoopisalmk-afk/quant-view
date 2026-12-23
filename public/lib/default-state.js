export function createDefaultPane(makeUid = (name) => `i-default-${name}`) {
  return {
    symbol: "BINANCE:BTCUSDT",
    tf: "1D",
    type: "candles",
    indicators: [
      { uid: makeUid("ema"), id: "ema", params: { length: 21 } },
      { uid: makeUid("rsi"), id: "rsi", params: {} },
      {
        uid: makeUid("no-gaps-candles"),
        id: "custom:no-gaps-candles-colors",
        params: {
          applyToDayOpenOnly: "No",
          dayChangeHourThreshold: 6,
          showPriceLine: "Yes",
          candleStyle: "Chart defaults",
        },
      },
    ],
    compare: [],
  };
}
