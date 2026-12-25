// Work in logical bar coordinates so navigation also works in replay's blank space.
export function navigationRange(range, action) {
  if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to) || range.to <= range.from) return null;
  const width = range.to - range.from;
  if (action === "left" || action === "right") {
    const offset = width * 0.2 * (action === "left" ? -1 : 1);
    return { from: range.from + offset, to: range.to + offset };
  }
  if (action !== "in" && action !== "out") return null;
  const nextWidth = Math.max(5, Math.min(10000, width * (action === "in" ? 0.8 : 1.25)));
  const middle = (range.from + range.to) / 2;
  return { from: middle - nextWidth / 2, to: middle + nextWidth / 2 };
}

export function nearTimeAxis(rect, x, y, timeWidth, axisHeight) {
  return x >= rect.left && x <= rect.left + timeWidth && y <= rect.bottom &&
    y >= Math.max(rect.top, rect.bottom - axisHeight - 74);
}

export function replayFollowOffset(range, logical) {
  if (!range || !Number.isFinite(logical) || range.to <= range.from) return null;
  const width = range.to - range.from;
  return logical >= range.from && logical <= range.to
    ? Math.max(width * 0.1, range.to - logical) : width * 0.2;
}

export function replayFollowRange(range, logical, offset) {
  if (!range || !Number.isFinite(logical) || !Number.isFinite(offset) || range.to <= range.from) return null;
  const to = logical + offset;
  return { from: to - (range.to - range.from), to };
}
