const TZ = "Africa/Maseru";
const clock = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const windows = [
  { id: "0102", input: "show0102", hour: 1, label: "1-2 AM", color: "#00BCD4" },
  { id: "0203", input: "show0203", hour: 2, label: "2-3 AM", color: "#FF9800" },
  { id: "0708", input: "show0708", hour: 7, label: "7-8 AM", color: "#00E676" },
  { id: "0809", input: "show0809", hour: 8, label: "8-9 AM", color: "#E040FB" },
  { id: "1314", input: "show1314", hour: 13, label: "1-2 PM", color: "#FFEB3B" },
  { id: "1415", input: "show1415", hour: 14, label: "2-3 PM", color: "#2196F3" },
];
const days = {
  Sunday: "showSunday",
  Monday: "showMonday",
  Tuesday: "showTuesday",
  Wednesday: "showWednesday",
  Thursday: "showThursday",
  Friday: "showFriday",
  Saturday: "showSaturday",
};
function localTime(seconds) {
  const parts = Object.fromEntries(clock.formatToParts(new Date(seconds * 1000)).map((part) => [part.type, part.value]));
  return { weekday: parts.weekday, hour: Number(parts.hour), minute: Number(parts.minute) };
}
export default {
  name: "714 Method timezones",
  overlay: true,
  inputs: [
    { key: "show0102", label: "1-2 AM", type: "select", options: ["On", "Off"], default: "On" },
    { key: "show0203", label: "2-3 AM", type: "select", options: ["On", "Off"], default: "On" },
    { key: "show0708", label: "7-8 AM", type: "select", options: ["On", "Off"], default: "On" },
    { key: "show0809", label: "8-9 AM", type: "select", options: ["On", "Off"], default: "On" },
    { key: "show1314", label: "1-2 PM", type: "select", options: ["On", "Off"], default: "On" },
    { key: "show1415", label: "2-3 PM", type: "select", options: ["On", "Off"], default: "On" },
    { key: "showSunday", label: "Sunday", type: "select", options: ["On", "Off"], default: "Off" },
    { key: "showMonday", label: "Monday", type: "select", options: ["On", "Off"], default: "On" },
    { key: "showTuesday", label: "Tuesday", type: "select", options: ["On", "Off"], default: "On" },
    { key: "showWednesday", label: "Wednesday", type: "select", options: ["On", "Off"], default: "On" },
    { key: "showThursday", label: "Thursday", type: "select", options: ["On", "Off"], default: "On" },
    { key: "showFriday", label: "Friday", type: "select", options: ["On", "Off"], default: "On" },
    { key: "showSaturday", label: "Saturday", type: "select", options: ["On", "Off"], default: "Off" },
  ],
  outputs: windows.map((window) => ({ key: `open${window.id}`, label: `${window.label} Open`, kind: "line", color: window.color, lineWidth: 1, lastValueVisible: true })),
  calc(bars, p) {
    const levels = Object.fromEntries(windows.map((window) => [`open${window.id}`, new Array(bars.length).fill(NaN)]));
    const latest = Object.fromEntries(windows.map((window) => [window.id, null]));
    const wasInside = Object.fromEntries(windows.map((window) => [window.id, false]));
    const breaks = new Array(bars.length).fill(false);
    const rays = [];
    const verticalLines = [];
    for (let i = 0; i < bars.length; i++) {
      const local = localTime(bars[i].time);
      const allowedDay = p[days[local.weekday]] === "On";
      for (const window of windows) {
        const inside = p[window.input] === "On" && allowedDay && local.hour === window.hour && local.minute >= 0 && local.minute < 60;
        if (inside && !wasInside[window.id]) {
          latest[window.id] = bars[i].open;
          breaks[i] = true;
          rays.push({ time: bars[i].time, price: bars[i].open, color: window.color, width: 1 });
          verticalLines.push(
            { time: bars[i].time, color: window.color, width: 1 },
            { time: bars[i].time + 3600, color: window.color, style: "dashed", width: 1 },
          );
        }
        if (latest[window.id] !== null) levels[`open${window.id}`][i] = latest[window.id];
        wasInside[window.id] = inside;
      }
    }
    return { ...levels, breaks, rays, verticalLines };
  },
};