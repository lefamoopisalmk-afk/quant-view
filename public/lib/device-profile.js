export function defaultBarCount({
  width = globalThis.innerWidth,
  deviceMemory = globalThis.navigator?.deviceMemory,
  hardwareConcurrency = globalThis.navigator?.hardwareConcurrency,
} = {}) {
  const lowMemory = Number.isFinite(deviceMemory) && deviceMemory <= 4;
  const lowCoreCount =
    Number.isFinite(hardwareConcurrency) && hardwareConcurrency <= 4;
  return width <= 700 || lowMemory || lowCoreCount ? 1200 : 3000;
}
