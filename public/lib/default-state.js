export const GOLD_SYMBOL = "BINANCE:PAXGUSDT";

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
  indicators.push({ uid: makeUid("volume"), id: "volume", params: { maLength: 0 } });
  return {
    symbol: GOLD_SYMBOL,
    tf: "1D",
    type: "candles",
    indicators,
    volumeIndicatorMigrated: true,
    compare: [],
  };
}

// Preserve the old chart-volume preference once. Removing Volume later stays saved.
export function migrateVolumeIndicator(pane, enabled, makeUid) {
  if (pane.volumeIndicatorMigrated) return pane;
  const indicators = [...(pane.indicators || [])];
  if (enabled !== false && !indicators.some((ind) => ind.id === "volume"))
    indicators.push({ uid: makeUid("volume"), id: "volume", params: { maLength: 0 } });
  return { ...pane, indicators, volumeIndicatorMigrated: true };
}
