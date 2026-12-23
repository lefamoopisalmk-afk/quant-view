// Adapted from "No gaps candles" by echepata, licensed under MPL 2.0.
// https://mozilla.org/MPL/2.0/
export default {
  name: "No gaps candles",
  overlay: true,
  inputs: [
    { key: "applyToDayOpenOnly", label: "Apply to day open only", type: "select", options: ["No", "Yes"], default: "No" },
    { key: "dayChangeHourThreshold", label: "Hour threshold to detect the day open", type: "int", default: 6, min: 0 },
    { key: "showPriceLine", label: "Show price line", type: "select", options: ["Yes", "No"], default: "Yes" },
    { key: "candleStyle", label: "Candle colors", type: "select", options: ["Chart defaults", "Teal/red with white edges"], default: "Chart defaults" },
  ],
  outputs: [
    { key: "priceLineUp", label: "Current price (up)", kind: "line", color: "#00897B", lineWidth: 1 },
    { key: "priceLineDown", label: "Current price (down)", kind: "line", color: "#FF5252", lineWidth: 1 },
  ],
  calc(bars, p) {
    const applyToDayOpenOnly = p.applyToDayOpenOnly === "Yes";
    const threshold = Number(p.dayChangeHourThreshold ?? 6);
    const barOpens = bars.map((bar, i) => {
      if (i === 0) return null;
      const previous = bars[i - 1];
      const hoursSincePrevious = (bar.time - previous.time) / 3600;
      return !applyToDayOpenOnly || hoursSincePrevious > threshold
        ? previous.close
        : bar.open;
    });
    const personalColors = p.candleStyle === "Teal/red with white edges";
    const barColors = personalColors ? bars.map((bar, i) => {
      const open = barOpens[i] ?? bar.open;
      return open <= bar.close ? "#00897B" : "#FF5252";
    }) : undefined;
    const barBorderColors = personalColors ? bars.map(() => "#FFFFFF") : undefined;
    const barWickColors = personalColors ? bars.map(() => "#FFFFFF") : undefined;
    const priceLineUp = new Array(bars.length).fill(NaN);
    const priceLineDown = new Array(bars.length).fill(NaN);
    if (bars.length && p.showPriceLine === "Yes") {
      const i = bars.length - 1;
      const open = barOpens[i] ?? bars[i].open;
      (open <= bars[i].close ? priceLineUp : priceLineDown).fill(bars[i].close);
    }
    return {
      barOpens,
      ...(barColors ? { barColors, barBorderColors, barWickColors } : {}),
      priceLineUp,
      priceLineDown,
    };
  },
};