const SHAPES = {
  "1": [1, 1],
  "2v": [2, 1],
  "2h": [1, 2],
  "3": [2, 2],
  "4": [2, 2],
  "6": [3, 2],
  "8": [4, 2],
  "16": [4, 4],
};

export class ChartGridResizer {
  constructor(grid, onChange) {
    this.grid = grid;
    this.onChange = onChange;
    this.layer = document.createElement("div");
    this.layer.className = "grid-resize-layer";
    this.grid.append(this.layer);
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.drag) this.render();
    });
    this.resizeObserver.observe(this.grid);
  }

  setLayout(layout, saved = null) {
    this.layout = String(layout);
    const [columns, rows] = SHAPES[this.layout] || SHAPES["1"];
    const valid = (values, count) => Array.isArray(values) && values.length === count &&
      values.every((value) => Number.isFinite(value) && value > 0);
    const defaultColumns = this.layout === "3" ? [2, 1] : Array(columns).fill(1);
    const columnWeights = valid(saved?.columns, columns) ? saved.columns : defaultColumns;
    const rowWeights = valid(saved?.rows, rows) ? saved.rows : Array(rows).fill(1);
    this.setTracks("x", columnWeights);
    this.setTracks("y", rowWeights);
    this.render();
  }

  readTracks(axis) {
    const value = axis === "x"
      ? getComputedStyle(this.grid).gridTemplateColumns
      : getComputedStyle(this.grid).gridTemplateRows;
    return value.trim().split(/\s+/).map((track) => Number.parseFloat(track)).filter(Number.isFinite);
  }

  setTracks(axis, sizes) {
    const value = sizes.map((size) => `minmax(0, ${Math.max(1, size)}fr)`).join(" ");
    if (axis === "x") this.grid.style.gridTemplateColumns = value;
    else this.grid.style.gridTemplateRows = value;
  }

  minimumTrackSize(sizes, index) {
    const pair = sizes[index] + sizes[index + 1];
    const averageHalf = sizes.reduce((sum, size) => sum + size, 0) / (sizes.length * 2);
    return Math.min(pair / 2, 240, Math.max(64, averageHalf));
  }

  render() {
    const [columns, rows] = SHAPES[this.layout] || SHAPES["1"];
    const colSizes = this.readTracks("x");
    const rowSizes = this.readTracks("y");
    const style = getComputedStyle(this.grid);
    const colGap = Number.parseFloat(style.columnGap) || 0;
    const rowGap = Number.parseFloat(style.rowGap) || 0;
    this.layer.replaceChildren();

    const addHandle = (axis, index, position, start, length) => {
      const handle = document.createElement("div");
      handle.className = `grid-resize-handle grid-resize-${axis}`;
      handle.setAttribute("role", "separator");
      handle.setAttribute("aria-orientation", axis === "x" ? "vertical" : "horizontal");
      handle.setAttribute("aria-label", `Resize chart ${axis === "x" ? "columns" : "rows"}; double-click to reset`);
      handle.title = "Drag to resize; double-click to restore the default split";
      handle.tabIndex = 0;
      handle.dataset.axis = axis;
      handle.dataset.index = String(index);
      if (axis === "x") {
        handle.style.left = `${position}px`;
        handle.style.top = `${start}px`;
        handle.style.height = `${length}px`;
      } else {
        handle.style.top = `${position}px`;
        handle.style.left = `${start}px`;
        handle.style.width = `${length}px`;
      }
      handle.addEventListener("pointerdown", (event) => this.startDrag(event, handle));
      handle.addEventListener("pointermove", (event) => this.moveDrag(event));
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
        handle.addEventListener(type, (event) => this.finishDrag(event, handle));
      handle.addEventListener("dblclick", (event) => {
        event.preventDefault();
        this.setLayout(this.layout);
        this.commit();
      });
      handle.addEventListener("keydown", (event) => this.resizeWithKeyboard(event, handle));
      this.layer.append(handle);
    };

    let x = 0;
    for (let i = 0; i < columns - 1; i++) {
      x += colSizes[i] || 0;
      addHandle("x", i, x, 0, this.grid.clientHeight);
      x += colGap;
    }

    let y = 0;
    for (let i = 0; i < rows - 1; i++) {
      y += rowSizes[i] || 0;
      const left = this.layout === "3" ? (colSizes[0] || 0) + colGap : 0;
      const width = this.layout === "3" ? Math.max(0, this.grid.clientWidth - left) : this.grid.clientWidth;
      addHandle("y", i, y, left, width);
      y += rowGap;
    }
  }

  startDrag(event, handle) {
    if (event.button !== 0 || !event.isPrimary) return;
    const axis = handle.dataset.axis;
    const sizes = this.readTracks(axis);
    const index = Number(handle.dataset.index);
    if (!sizes[index + 1]) return;
    if (event.pointerType === "touch") event.preventDefault();
    this.drag = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      axis,
      index,
      start: axis === "x" ? event.clientX : event.clientY,
      sizes,
      handle,
    };
    handle.classList.add("dragging");
    handle.setPointerCapture(event.pointerId);
  }

  moveDrag(event) {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const current = drag.axis === "x" ? event.clientX : event.clientY;
    if (Math.abs(current - drag.start) > 3) drag.moved = true;
    const pair = drag.sizes[drag.index] + drag.sizes[drag.index + 1];
    const minimum = this.minimumTrackSize(drag.sizes, drag.index);
    const first = Math.max(minimum, Math.min(pair - minimum, drag.sizes[drag.index] + current - drag.start));
    const sizes = [...drag.sizes];
    sizes[drag.index] = first;
    sizes[drag.index + 1] = pair - first;
    this.setTracks(drag.axis, sizes);
    const gap = Number.parseFloat(drag.axis === "x" ? getComputedStyle(this.grid).columnGap : getComputedStyle(this.grid).rowGap) || 0;
    const position = sizes.slice(0, drag.index + 1).reduce((sum, size) => sum + size, 0) + gap * drag.index;
    if (drag.axis === "x") drag.handle.style.left = `${position}px`;
    else drag.handle.style.top = `${position}px`;
  }

  finishDrag(event, handle) {
    if (!this.drag || this.drag.pointerId !== event.pointerId) return;
    const drag = this.drag;
    this.drag = null;
    handle.classList.remove("dragging");
    if (event.type === "pointerup" && drag.pointerType === "touch" && !drag.moved) {
      const now = performance.now();
      const previous = this.lastTap;
      if (previous && previous.axis === drag.axis && previous.index === drag.index &&
          now - previous.time < 450 && Math.hypot(event.clientX - previous.x, event.clientY - previous.y) < 24) {
        this.lastTap = null;
        this.setLayout(this.layout);
      } else this.lastTap = { axis: drag.axis, index: drag.index, time: now, x: event.clientX, y: event.clientY };
    } else this.lastTap = null;
    this.commit();
  }

  resizeWithKeyboard(event, handle) {
    const axis = handle.dataset.axis;
    const negative = axis === "x" ? "ArrowLeft" : "ArrowUp";
    const positive = axis === "x" ? "ArrowRight" : "ArrowDown";
    if (event.key !== negative && event.key !== positive) return;
    event.preventDefault();
    const index = Number(handle.dataset.index);
    const sizes = this.readTracks(axis);
    const delta = event.key === positive ? 24 : -24;
    const pair = sizes[index] + sizes[index + 1];
    const minimum = this.minimumTrackSize(sizes, index);
    sizes[index] = Math.max(minimum, Math.min(pair - minimum, sizes[index] + delta));
    sizes[index + 1] = pair - sizes[index];
    this.setTracks(axis, sizes);
    this.render();
    this.commit();
    this.layer.querySelector(`[data-axis="${axis}"][data-index="${index}"]`)?.focus();
  }

  commit() {
    this.onChange?.({
      layout: this.layout,
      columns: this.readTracks("x"),
      rows: this.readTracks("y"),
    });
  }
}
