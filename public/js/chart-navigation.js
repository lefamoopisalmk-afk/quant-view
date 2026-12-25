import { navigationRange, nearTimeAxis } from "../lib/chart-navigation.js";

const icons = {
  out: '<path d="M5 12h14"/>', in: '<path d="M5 12h14M12 5v14"/>',
  left: '<path d="m15 6-6 6 6 6"/>', right: '<path d="m9 6 6 6-6 6"/>',
  reset: '<path d="M4 11a8 8 0 1 1 2.3 6M4 5v6h6"/>',
};
const labels = { out: "Zoom out", in: "Zoom in", left: "Scroll left", right: "Scroll right", reset: "Reset chart view" };

export class ChartNavigation {
  constructor(pane, chartEl, { getScale, getPriceScale, getPaneHeight, isLogarithmic, reset, canNavigate, manual, adjustFollow }) {
    this.pane = pane;
    this.chartEl = chartEl;
    this.getScale = getScale;
    this.getPriceScale = getPriceScale;
    this.getPaneHeight = getPaneHeight;
    this.isLogarithmic = isLogarithmic;
    this.reset = reset;
    this.canNavigate = canNavigate;
    this.manual = manual;
    this.adjustFollow = adjustFollow;
    this.events = new AbortController();
    this.pointers = new Map();
    this.activeTouchPointers = new Set();
    this.tempTimer = null;
    this.changed = false;
    const nav = this.el = document.createElement("div");
    nav.className = "chart-navigation";
    nav.setAttribute("role", "group");
    nav.setAttribute("aria-label", "Chart navigation");
    for (const action of Object.keys(icons)) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.action = action;
      button.title = labels[action];
      button.setAttribute("aria-label", labels[action]);
      button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[action]}</svg>`;
      if (action === "reset") button.hidden = true;
      nav.append(button);
      button.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.preventDefault();
        this.stopHold();
        this.act(action);
        if (action === "reset") return;
        button.setPointerCapture(e.pointerId);
        this.held = button;
        this.holdTimer = setTimeout(() => {
          this.act(action);
          this.repeatTimer = setInterval(() => this.act(action), 100);
        }, 350);
      }, { signal: this.events.signal });
      for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
        button.addEventListener(event, () => this.stopHold(), { signal: this.events.signal });
      button.addEventListener("pointermove", (e) => {
        if (this.held !== button) return;
        const r = button.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) this.stopHold();
      }, { signal: this.events.signal });
      button.addEventListener("click", (e) => {
        this.showTemporarily();
        // Keyboard and assistive technology clicks have no pointer click count.
        if (e.detail === 0) this.act(action);
      }, { signal: this.events.signal });
    }
    pane.append(nav);
    const opts = { signal: this.events.signal, passive: true };
    pane.addEventListener("pointermove", (e) => this.proximity(e), opts);
    pane.addEventListener("pointerdown", (e) => {
      this.proximity(e);
      if (e.pointerType === "touch") {
        this.activeTouchPointers.add(e.pointerId);
        this.showTemporarily();
      }
    }, opts);
    pane.addEventListener("pointerleave", () => nav.classList.remove("is-near"), opts);
    chartEl.addEventListener("pointerdown", (e) => {
      if (!this.canNavigate() || e.button !== 0) return;
      const r = chartEl.getBoundingClientRect();
      const priceScale = this.getPriceScale?.();
      this.pointers.set(e.pointerId, {
        x: e.clientX, y: e.clientY, pointerType: e.pointerType,
        range: getScale().getVisibleLogicalRange(),
        priceRange: priceScale?.getVisibleRange?.(),
        mainPane: e.clientY - r.top <= (this.getPaneHeight?.() || chartEl.clientHeight),
        priceAxis: e.clientX - r.left > getScale().width(),
      });
      this.syncPanCursor();
    }, opts);
    window.addEventListener("pointermove", (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p || Math.hypot(e.clientX - p.x, e.clientY - p.y) < 3) return;
      if (!p.notified) { p.notified = true; this.syncPanCursor(); this.manual?.(); }
      if (p.priceAxis) this.markChanged();
      else {
        const dx = e.clientX - p.x, dy = e.clientY - p.y;
        if (p.mainPane && p.pointerType !== "touch" &&
            (p.pricePanning || (Math.abs(dy) >= 5 && Math.abs(dy) > Math.abs(dx) * 1.2)))
          this.panPrice(p, dy);
        this.checkAfter(p.range, p.priceRange);
      }
    }, opts);
    for (const event of ["pointerup", "pointercancel"])
      window.addEventListener(event, (e) => {
        this.pointers.delete(e.pointerId);
        this.syncPanCursor();
        this.stopHold();
        if (this.activeTouchPointers.delete(e.pointerId)) this.endTemporary();
      }, opts);
    window.addEventListener("blur", () => { this.pointers.clear(); this.syncPanCursor(); this.stopHold(); }, opts);
    chartEl.addEventListener("wheel", () => {
      if (canNavigate()) { this.manual?.(); this.checkAfter(getScale().getVisibleLogicalRange()); }
    }, opts);
    chartEl.addEventListener("dblclick", (e) => {
      const r = chartEl.getBoundingClientRect();
      if (canNavigate() && (e.clientX - r.left > getScale().width() || e.clientY >= r.bottom - getScale().height())) {
        this.manual?.(); this.markChanged();
      }
    }, opts);
    this.resize = new ResizeObserver(() => this.position());
    this.resize.observe(chartEl);
    this.position();
  }

  position() {
    const scale = this.getScale();
    this.el.style.bottom = `${(scale.height() || 28) + 32}px`;
    if (scale.width()) this.el.style.left = `${scale.width() / 2}px`;
  }
  showTemporarily() {
    if (!matchMedia("(hover: none), (pointer: coarse)").matches) return;
    clearTimeout(this.tempTimer);
    this.el.classList.add("is-temporary");
    if (this.activeTouchPointers.size) return;
    this.tempTimer = setTimeout(() => {
      if (!this.activeTouchPointers.size) this.el.classList.remove("is-temporary");
    }, 3000);
  }
  endTemporary() {
    if (!matchMedia("(hover: none), (pointer: coarse)").matches || this.activeTouchPointers.size) return;
    clearTimeout(this.tempTimer);
    this.tempTimer = setTimeout(() => {
      if (!this.activeTouchPointers.size) this.el.classList.remove("is-temporary");
    }, 3000);
  }
  proximity(e) {
    const r = this.chartEl.getBoundingClientRect(), scale = this.getScale();
    this.el.classList.toggle("is-near", nearTimeAxis(r, e.clientX, e.clientY, scale.width(), scale.height() || 28));
  }
  syncPanCursor() {
    this.chartEl.classList.toggle("is-panning", this.pointers.size > 0);
  }
  panPrice(pointer, deltaY) {
    const priceScale = this.getPriceScale?.();
    const height = this.getPaneHeight?.() || this.chartEl.clientHeight;
    if (!priceScale?.setVisibleRange || height <= 0) return;
    let range = pointer.priceRange;
    if (!pointer.pricePanning) {
      if (typeof priceScale.setAutoScale === "function") priceScale.setAutoScale(false);
      const current = priceScale.getVisibleRange?.();
      if (current && Number.isFinite(current.from) && Number.isFinite(current.to)) range = current;
      if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return;
      pointer.priceRange = range;
      pointer.pricePanning = true;
      this.markChanged();
    }
    if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return;
    let next;
    if (this.isLogarithmic?.() && range.from > 0 && range.to > 0) {
      const factor = Math.exp(Math.log(range.to / range.from) * deltaY / height);
      next = { from: range.from * factor, to: range.to * factor };
    } else {
      const shift = (range.to - range.from) * deltaY / height;
      next = { from: range.from + shift, to: range.to + shift };
    }
    if (Number.isFinite(next.from) && Number.isFinite(next.to) && next.from < next.to)
      priceScale.setVisibleRange(next);
  }
  checkAfter(before, priceBefore = null) {
    if (!before) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (this.events.signal.aborted) return;
      const after = this.getScale().getVisibleLogicalRange();
      const priceAfter = this.getPriceScale?.()?.getVisibleRange?.();
      const timeChanged = after && (Math.abs(after.from - before.from) > 0.01 || Math.abs(after.to - before.to) > 0.01);
      const priceChanged = priceBefore && priceAfter &&
        (Math.abs(priceAfter.from - priceBefore.from) > 1e-9 || Math.abs(priceAfter.to - priceBefore.to) > 1e-9);
      if (timeChanged || priceChanged) this.markChanged();
    }));
  }
  markChanged() { this.changed = true; this.el.querySelector('[data-action="reset"]').hidden = false; }
  markReset() { this.changed = false; this.el.querySelector('[data-action="reset"]').hidden = true; }
  act(action) {
    if (!this.canNavigate()) return;
    if (action === "reset") { this.adjustFollow?.(this.reset()); this.markReset(); return; }
    const scale = this.getScale(), range = navigationRange(scale.getVisibleLogicalRange(), action);
    if (!range) return;
    this.adjustFollow?.(range);
    scale.setVisibleLogicalRange(range);
    this.markChanged();
  }
  stopHold() { clearTimeout(this.holdTimer); clearInterval(this.repeatTimer); this.held = null; }
  destroy() { this.stopHold(); clearTimeout(this.tempTimer); this.events.abort(); this.resize.disconnect(); this.el.remove(); }
}
