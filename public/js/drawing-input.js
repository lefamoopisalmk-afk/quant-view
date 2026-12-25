// Place drawing anchors on the first primary pointer press, before chart panning.
export function bindDrawingPlacement(element, {
  getTool, getPoint, place, preview, isPathActive = () => false, finishPath = () => {},
}) {
  let touchPointerId = null;
  let touchGesture = null;
  let lastTouchTap = null;
  const down = (event) => {
    const tool = getTool();
    if (tool === "cursor" || event.button !== 0 || event.isPrimary === false) return;
    const point = getPoint(event);
    if (!point) return;
    event.preventDefault();
    event.stopImmediatePropagation?.();
    event.stopPropagation();
    element.setPointerCapture?.(event.pointerId);
    if (event.pointerType === "touch" && tool === "path") {
      const now = performance.now();
      const activePath = isPathActive();
      const last = lastTouchTap;
      touchPointerId = event.pointerId;
      touchGesture = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startPoint: point,
        activePath,
        maybeFinish: activePath && last && now - last.time < 450 &&
          Math.hypot(event.clientX - last.x, event.clientY - last.y) < 24,
        moved: false,
      };
      return;
    }
    if (event.pointerType === "touch") touchPointerId = event.pointerId;
    if (tool !== "path" || event.pointerType !== "touch") lastTouchTap = null;
    place(point);
  };
  const move = (event) => {
    if (event.isPrimary === false) return;
    const gesture = touchGesture;
    if (gesture && gesture.pointerId === event.pointerId) {
      const point = getPoint(event);
      if (!gesture.moved &&
          Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) >= 6) {
        gesture.moved = true;
        lastTouchTap = null;
        if (!gesture.activePath) place(gesture.startPoint);
      }
      if (gesture.moved && point) preview(point);
      return;
    }
    if (getTool() === "cursor") return;
    const point = getPoint(event);
    if (point) preview(point);
  };
  const blockChartTouch = (event) => {
    if (touchPointerId == null) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const up = (event) => {
    const gesture = touchGesture;
    if (gesture && gesture.pointerId === event.pointerId) {
      touchGesture = null;
      touchPointerId = null;
      if (gesture.moved) {
        lastTouchTap = null;
      } else if (gesture.maybeFinish) {
        finishPath();
        lastTouchTap = null;
      } else {
        place(gesture.startPoint);
        lastTouchTap = { time: performance.now(), x: gesture.startX, y: gesture.startY };
      }
      return;
    }
    if (event.pointerId === touchPointerId) touchPointerId = null;
  };
  const cancel = (event) => {
    if (event.pointerId !== touchPointerId) return;
    touchGesture = null;
    touchPointerId = null;
    lastTouchTap = null;
  };
  element.addEventListener("pointerdown", down, true);
  element.addEventListener("pointermove", move, true);
  element.addEventListener("touchstart", blockChartTouch, { capture: true, passive: false });
  element.addEventListener("touchmove", blockChartTouch, { capture: true, passive: false });
  element.addEventListener("pointerup", up, true);
  element.addEventListener("pointercancel", cancel, true);
  element.addEventListener("lostpointercapture", cancel, true);
  return () => {
    element.removeEventListener("pointerdown", down, true);
    element.removeEventListener("pointermove", move, true);
    element.removeEventListener("touchstart", blockChartTouch, true);
    element.removeEventListener("touchmove", blockChartTouch, true);
    element.removeEventListener("pointerup", up, true);
    element.removeEventListener("pointercancel", cancel, true);
    element.removeEventListener("lostpointercapture", cancel, true);
  };
}

export function distinctDrawingPoint(anchor, point, timeToX, priceToY) {
  if (!anchor || !point) return true;
  const x1 = timeToX(anchor.time), y1 = priceToY(anchor.price);
  const x2 = timeToX(point.time), y2 = priceToY(point.price);
  return x1 == null || y1 == null || x2 == null || y2 == null ||
    Math.hypot(x2 - x1, y2 - y1) >= 3;
}