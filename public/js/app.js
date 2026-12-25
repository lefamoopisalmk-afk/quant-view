import { api, download, esc, displayTicker, exchange } from "./api.js";
import { ChartPane, CHART_TYPES, newUid } from "./chart.js";
import { ChartGridResizer } from "./chart-grid.js";
import { TOOLS, drawingStyle, positionLevels } from "./drawings.js";
import { alertLevelsFor } from "./alert-levels.js";
import {
  INDICATORS,
  BY_ID,
  registerIndicator,
  compute,
} from "../lib/indicators.js";
import { parseTf, normTf, keepTf, toCsv, MAX_BARS } from "../lib/series.js";
import {
  LOOK_DEFAULTS,
  PUBLIC_GUEST_LOOK_DEFAULTS,
} from "../lib/look.js";
import { initPanels } from "./panels.js";
import { createDefaultPane, migrateVolumeIndicator, GOLD_SYMBOL } from "../lib/default-state.js";
import { defaultBarCount } from "../lib/device-profile.js";

const $ = (s, el = document) => el.querySelector(s);
const TF_QUICK = ["1m", "5m", "15m", "1h", "4h", "1D", "1W"];
const FEATURED_INDICATORS = [
  "custom:714-method-timezones", "custom:no-gaps-candles-colors", "volume", "ema", "rsi",
];
const LAYOUTS = { 1: 1, "2v": 2, "2h": 2, 3: 3, 4: 4, 6: 6, 8: 8, 16: 16 };
const GUEST_STATE_KEY = "quant-view:public-guest-state:v1";
const DEFAULT_WATCHLISTS = {
  Main: [GOLD_SYMBOL],
};

class App {
  constructor() {
    this.panes = [];
    this.active = null;
    this.tool = "cursor";
    this.prices = {};
    this.chartAlerts = [];
    this.priceListeners = new Set();
    this.saveTimer = null;
    this.guestSaveWarningShown = false;
  }

  async init() {
    const session = await api.get("/api/auth/session");
    this.accountMode = session.enabled;
    this.guestMode = session.guest === true;
    if (session.enabled && !session.authenticated) {
      showAccountGate();
      return;
    }
    if (session.enabled) {
      $("#accountArea").classList.remove("hidden");
      $("#accountName").textContent = session.user.fullName;
      $("#signOutBtn").onclick = async () => {
        await api.post("/api/auth/logout");
        location.reload();
      };
    }
    if (this.guestMode) {
      $("#alertBtn").classList.add("hidden");
      $("#sideTabs [data-tab='alerts']")?.remove();
    }
    let state = {};
    if (this.guestMode) {
      try {
        const saved = localStorage.getItem(GUEST_STATE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
            throw new Error("Saved chart settings are not a valid object.");
          state = parsed;
        }
      } catch (e) {
        this.toast(`Couldn't read this browser's saved chart settings: ${e.message}`, "err");
      }
    } else {
      try {
        state = await api.get("/api/state");
      } catch {
        /* first run */
      }
    }
    this.state = {
      layout: "1",
      panes: [createDefaultPane(newUid, { sharedStrategy: this.guestMode })],
      watchlists: DEFAULT_WATCHLISTS,
      activeWatchlist: "Main",
      drawings: {},
      settings: {},
      paper: null,
      strategies: {},
      ...state,
    };
    // Keep existing gold drawings after moving the chart from PAXG to XAUUSD.
    if (!this.state.drawings[GOLD_SYMBOL] && Array.isArray(this.state.drawings["BINANCE:PAXGUSDT"]))
      this.state.drawings[GOLD_SYMBOL] = this.state.drawings["BINANCE:PAXGUSDT"];
    this.barLimit = defaultBarCount();
    const savedSettings = this.state.settings || {};
    this.settings = {
      theme: "dark",
      volume: true,
      bars: this.barLimit,
      utc: false,
      stayInDrawMode: false,
      syncCrosshair: false,
      centreLast: 0,
      ...savedSettings,
      ...(this.guestMode
        ? {
            look: {
              ...PUBLIC_GUEST_LOOK_DEFAULTS,
              ...(savedSettings.look || {}),
            },
          }
        : {}),
      lockedSymbol: GOLD_SYMBOL,
    };
    if (!savedSettings.gridDefaultMigrated) {
      this.settings.look = { ...this.settings.look, grid: "none" };
      this.settings.gridDefaultMigrated = true;
    }
    this.state.settings = this.settings;
    this.state.panes = this.state.panes.map((pane) => {
      const migrated = migrateVolumeIndicator(pane, this.settings.volume, newUid);
      return { ...migrated, indicators: (migrated.indicators || []).filter((i) => i.id !== "order-book-heatmap") };
    });
    this.state.watchlists = { Main: [GOLD_SYMBOL] };
    this.state.activeWatchlist = "Main";
    if (this.settings.lockedSymbol) {
      this.state.panes = this.state.panes.map((pane) => ({
        ...pane,
        symbol: this.settings.lockedSymbol,
        compare: [],
      }));
    }
    document.documentElement.dataset.theme = this.settings.theme;
    await this.loadCustomIndicators();
    this.buildToolbar();
    this.buildDrawbar();
    this.setLayout(this.state.layout, false);
    this.panels = initPanels(this);
    this.refreshChartAlerts();
    this.bindKeys();
    if (!this.guestMode) this.listenAlerts();
    this.checkHealth();
    setInterval(() => this.checkHealth(), 60000);
  }

  // ---------- persistence ----------
  persist() {
    this.state.panes = this.panes.map((p) => p.cfg);
    this.state.active = this.panes.indexOf(this.active);
    clearTimeout(this.saveTimer);
    if (this.guestMode) {
      try {
        localStorage.setItem(GUEST_STATE_KEY, JSON.stringify(this.state));
      } catch (e) {
        if (!this.guestSaveWarningShown) {
          this.toast(`Couldn't save in this browser: ${e.message}`, "err");
          this.guestSaveWarningShown = true;
        }
      }
      return;
    }
    this.saveTimer = setTimeout(
      () =>
        api
          .put("/api/state", this.state)
          .catch((e) => this.toast(`Couldn't save: ${e.message}`, "err")),
      400,
    );
  }
  getDrawings(symbol) {
    return structuredClone(this.state.drawings[symbol] || []);
  }
  saveDrawings(symbol, items) {
    this.state.drawings[symbol] = structuredClone(items);
    for (const p of this.panes)
      if (p.cfg.symbol === symbol && p.drawings.items !== items)
        p.drawings.setItems(this.getDrawings(symbol));
    this.persist();
  }

  // ---------- custom indicators ----------
  async loadCustomIndicators() {
    try {
      const list = await api.get("/api/custom");
      for (const c of list) await this.importCustom(c.file, c.mtime);
    } catch {
      /* none */
    }
  }
  async importCustom(file, v = Date.now()) {
    try {
      const mod = await import(`/custom/${encodeURIComponent(file)}?v=${v}`);
      return registerIndicator({
        ...mod.default,
        id: `custom:${file.replace(/\.js$/, "")}`,
      });
    } catch (e) {
      this.toast(
        `Custom indicator ${file} failed to load: ${e.message}`,
        "err",
      );
      return null;
    }
  }

  // ---------- layout ----------
  setLayout(layout, save = true) {
    const count = LAYOUTS[layout] || 1;
    this.state.layout = String(layout);
    const grid = $("#grid");
    grid.dataset.count = count;
    const cols = {
      1: "1fr",
      2: layout === "2h" ? "1fr" : "1fr 1fr",
      3: "2fr 1fr",
      4: "1fr 1fr",
      6: "1fr 1fr 1fr",
      8: "1fr 1fr 1fr 1fr",
      16: "repeat(4, 1fr)",
    }[count];
    const rows = {
      1: "1fr",
      2: layout === "2h" ? "1fr 1fr" : "1fr",
      3: "1fr 1fr",
      4: "1fr 1fr",
      6: "1fr 1fr",
      8: "1fr 1fr",
      16: "repeat(4, 1fr)",
    }[count];
    const [columnCount, rowCount] = layout === "2h" ? [1, 2] : count === 1 ? [1, 1] :
      count === 2 ? [2, 1] : count === 3 || count === 4 ? [2, 2] :
        count === 6 ? [3, 2] : count === 8 ? [4, 2] : [4, 4];
    const savedSplits = this.state.gridSplits?.[String(layout)];
    grid.style.gridTemplateColumns = savedSplits?.columns?.length === columnCount
      ? savedSplits.columns.map((value) => `minmax(0, ${value}fr)`).join(" ") : cols;
    grid.style.gridTemplateRows = savedSplits?.rows?.length === rowCount
      ? savedSplits.rows.map((value) => `minmax(0, ${value}fr)`).join(" ") : rows;
    const cfgs = this.panes.length
      ? this.panes.map((p) => p.cfg)
      : this.state.panes;
    while (this.panes.length > count) this.panes.pop().destroy();
    const tfs = ["1D", "4h", "1h", "15m", "1W", "5m", "30m", "2h"];
    for (let i = 0; i < count; i++) {
      if (this.panes[i]) continue;
      const el = document.createElement("div");
      el.className = "pane";
      grid.appendChild(el);
      const base = cfgs[i] || {
        ...structuredClone(cfgs[0] || {}),
        tf: tfs[i % tfs.length],
        indicators: [{ uid: newUid(), id: "volume", params: { maLength: 0 } }],
        volumeIndicatorMigrated: true,
      };
      const pane = new ChartPane(this, el, base);
      this.panes.push(pane);
      pane.drawings.setAlerts(this.chartAlertLevels(pane.cfg.symbol));
      pane.load();
    }
    [...grid.children].filter((el) => el.classList.contains("pane")).forEach((el) => {
      if (!this.panes.some((p) => p.el === el)) el.remove();
    });
    if (count === 3) this.panes[0].el.style.gridRow = "span 2";
    else if (this.panes[0]) this.panes[0].el.style.gridRow = "";
    this.setActive(
      this.panes[Math.min(this.state.active ?? 0, count - 1)] || this.panes[0],
    );
    this.gridResizer ||= new ChartGridResizer(grid, (split) => {
      this.state.gridSplits ||= {};
      this.state.gridSplits[split.layout] = { columns: split.columns, rows: split.rows };
      this.persist();
    });
    this.gridResizer.setLayout(String(layout), savedSplits);
    this.syncToolbar();
    $("#layoutSel").value = this.state.layout;
    if (save) this.persist();
  }

  setActive(pane) {
    if (!pane || this.active === pane) return;
    this.active?.el.classList.remove("active");
    this.active = pane;
    pane.el.classList.add("active");
    this.syncToolbar();
    this.panels?.onActiveChange?.();
  }

  onPaneLoaded(pane) {
    pane.drawings.setAlerts(this.chartAlertLevels(pane.cfg.symbol));
    if (pane === this.active) {
      this.syncToolbar();
      this.panels?.onActiveChange?.();
    }
  }

  chartAlertLevels(symbol) {
    return alertLevelsFor(this.chartAlerts, symbol, this.state?.watchlists || {});
  }

  async refreshChartAlerts() {
    try {
      const alerts = await api.get("/api/alerts");
      this.chartAlerts = Array.isArray(alerts) ? alerts : [];
    } catch {
      this.chartAlerts = [];
    }
    for (const pane of this.panes)
      pane.drawings.setAlerts(this.chartAlertLevels(pane.cfg.symbol));
  }

  // ---------- toolbar ----------
  buildToolbar() {
    const mobileTf = $("#mobileTf");
    mobileTf.onchange = (e) => this.setTf(e.target.value);
    $("#mobileMenuBtn").onclick = () => this.openMobileMenu();
    const fullscreenBtn = $("#fullscreenBtn");
    const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement;
    const manifestFullscreen = matchMedia("(display-mode: fullscreen)").matches;
    fullscreenBtn.classList.toggle("hidden", manifestFullscreen);
    const syncFullscreenButton = () => {
      const active = !!fullscreenElement() || manifestFullscreen;
      fullscreenBtn.setAttribute("aria-pressed", String(active));
      fullscreenBtn.setAttribute("aria-label", active ? "Exit full screen" : "Enter full screen");
      fullscreenBtn.title = active ? "Exit full screen" : "Enter full screen";
      fullscreenBtn.innerHTML = active
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>';
    };
    fullscreenBtn.onclick = async () => {
      try {
        if (fullscreenElement()) {
          const exit = document.exitFullscreen || document.webkitExitFullscreen;
          if (exit) await exit.call(document);
          return;
        }
        const root = document.documentElement;
        const enter = root.requestFullscreen || root.webkitRequestFullscreen;
        if (!enter) return this.toast("Full screen mode isn't available in this browser.", "err");
        await enter.call(root, { navigationUI: "hide" });
      } catch {
        this.toast("The browser couldn't enter full screen mode.", "err");
      }
    };
    document.addEventListener("fullscreenchange", syncFullscreenButton);
    document.addEventListener("webkitfullscreenchange", syncFullscreenButton);
    syncFullscreenButton();
    const positionReplay = () => this.positionReplayControls();
    window.addEventListener("resize", positionReplay);
    $(".topbar").addEventListener("scroll", positionReplay, { passive: true });
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(positionReplay).observe($(".topbar"));
    const tfBox = $("#tfButtons");
    this.drawTfButtons();
    tfBox.onclick = (e) => {
      const tf = e.target.dataset.tf;
      if (tf) this.setTf(tf);
    };
    tfBox.oncontextmenu = (e) => {
      const tf = e.target.dataset.custom && e.target.dataset.tf;
      if (!tf) return;
      e.preventDefault();
      this.state.customTfs = (this.state.customTfs || []).filter((t) => t !== tf);
      this.drawTfButtons();
      this.persist();
    };
    $("#tfCustom").onkeydown = (e) => {
      if (e.key !== "Enter") return;
      try {
        const tf = normTf(e.target.value);
        this.state.customTfs = keepTf(this.state.customTfs || [], tf, TF_QUICK);
        this.drawTfButtons();
        this.setTf(tf);
        e.target.value = "";
        e.target.blur();
      } catch (err) {
        this.toast(err.message, "err");
      }
    };
    $("#chartType").innerHTML = CHART_TYPES.map(
      ([v, l]) => `<option value="${v}">${l}</option>`,
    ).join("");
    $("#chartType").onchange = (e) => {
      this.active.cfg.type = e.target.value;
      this.active.render(true);
      this.persist();
    };
    $("#symbolBtn").onclick = () => this.openSymbolSearch();
    $("#indicatorsBtn").onclick = () => this.openIndicatorPicker();
    $("#compareBtn").onclick = () => {
      if (this.settings.lockedSymbol) return;
      this.openSymbolSearch(
        "",
        (sym) => {
          this.active.cfg.compare.push(sym);
          this.persist();
          this.active.load({ keepView: true });
        },
        "Compare with…",
      );
    };
    $("#layoutSel").onchange = (e) => this.setLayout(e.target.value);
    $("#syncSymbol").checked = !!this.settings.syncSymbol;
    $("#syncSymbol").onchange = (e) => {
      this.settings.syncSymbol = e.target.checked;
      this.persist();
    };
    $("#replayBtn").onclick = () => {
      if (this.replayPickPane) return this.setTool("cursor");
      if (this.active.replay) return this.active.stopReplay();
      this.active.beginReplayPick();
    };
    $("#alertBtn").onclick = () => this.panels.openAlertDialog();
    $("#helpBtn").onclick = () => this.modal("Chart help", `<div class="drawing-settings">
      <section><h3>Market tools</h3><p>Use Market heatmap for market changes and Order book for live bids and asks.</p><p>Book data requires a Binance spot symbol and a working connection.</p></section>
      <section><h3>Replay</h3><p>Click Replay, then select a candle to start. The controls below the toolbar let you play, step or exit.</p></section>
      <section><h3>Drawings</h3><p>Select Path and click to add points. Double-click or press Enter to finish. Click and drag a drawing to move it, or use WASD and the arrow keys to nudge it. Hold Shift for larger nudges. Lock a drawing to keep it from moving.</p><p>Double-click a drawing to open its settings.</p></section>
      <section><h3>Chart credits</h3><p>Charts use <a class="link" href="https://www.tradingview.com/" target="_blank" rel="noopener">TradingView Lightweight Charts</a>.</p></section></div>`);
    $("#logBtn").onclick = () => {
      this.active.cfg.log = !this.active.cfg.log;
      this.active.render(false);
      this.syncToolbar();
      this.persist();
    };
    $("#snapBtn").onclick = () =>
      this.active
        .screenshot()
        .toBlob((b) =>
          download(
            `${displayTicker(this.active.cfg.symbol)}-${this.active.cfg.tf}.png`,
            b,
          ),
        );
    $("#csvBtn").onclick = () => this.exportCsv();
    $("#themeBtn").onclick = () => {
      this.settings.theme = this.settings.theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = this.settings.theme;
      this.panes.forEach((p) => p.applyTheme());
      this.panels.onTheme?.();
      this.persist();
    };
    $("#settingsBtn").onclick = () => this.openSettings();
  }

  syncToolbar() {
    const p = this.active;
    if (!p) return;
    $("#symbolLabel").textContent = displayTicker(p.cfg.symbol);
    $("#symbolBtn").title =
      this.settings.lockedSymbol
        ? `${p.cfg.symbol} — symbol locked in this local profile`
        : `${p.cfg.symbol} — change symbol (or just start typing)`;
    $("#symbolBtn").disabled = !!this.settings.lockedSymbol;
    $("#compareBtn").disabled = !!this.settings.lockedSymbol;
    $("#compareBtn").title = this.settings.lockedSymbol
      ? "Symbol comparison is disabled in this local profile"
      : "Compare symbols";
    document
      .querySelectorAll("#tfButtons button")
      .forEach((b) => b.classList.toggle("active", b.dataset.tf === p.cfg.tf));
    $("#tfCustom").placeholder = TF_QUICK.includes(p.cfg.tf) ? "7m" : p.cfg.tf;
    $("#tfCustom").classList.toggle("on", !TF_QUICK.includes(p.cfg.tf));
    $("#chartType").value = p.cfg.type;
    const mobileTf = $("#mobileTf");
    const mobileFrames = [...new Set([...TF_QUICK, ...(this.state.customTfs || []), p.cfg.tf])];
    const frameKey = mobileFrames.join(",");
    if (mobileTf.dataset.frames !== frameKey) {
      mobileTf.replaceChildren(...mobileFrames.map((tf) => {
        const option = document.createElement("option");
        option.value = tf; option.textContent = tf;
        return option;
      }));
      mobileTf.dataset.frames = frameKey;
    }
    mobileTf.value = p.cfg.tf;
    for (const pane of this.panes) {
      const select = pane.timeframeSelect;
      if (!select) continue;
      const frames = [...new Set([...TF_QUICK, ...(this.state.customTfs || []), pane.cfg.tf])];
      const key = frames.join(",");
      if (select.dataset.frames !== key) {
        select.replaceChildren(...frames.map((tf) => {
          const option = document.createElement("option");
          option.value = tf;
          option.textContent = tf;
          return option;
        }));
        select.dataset.frames = key;
      }
      select.value = pane.cfg.tf;
      select.setAttribute("aria-label", `Timeframe for ${displayTicker(pane.cfg.symbol)} chart`);
      select.title = `Timeframe for ${displayTicker(pane.cfg.symbol)} chart`;
    }
    $("#logBtn").classList.toggle("on", !!p.cfg.log);
    $("#replayBtn").classList.toggle("on", !!(p.replay || p.replayPicking));
    const controls = $("#replayControls"), bar = p.replay || p.replayPicking ? p.replayBar : null;
    if (controls.firstElementChild !== (bar || null)) controls.replaceChildren(...(bar ? [bar] : []));
    controls.classList.toggle("hidden", !bar);
    this.positionReplayControls();
    this.panels?.syncMarketTools?.();
  }

  openMobileMenu() {
    const actions = [
      ["replay", "Bar replay"], ["heatmap", "Market heatmap"], ["orderbook", "Order book"],
      ["seasonals", "Seasonals"],
      ["editor", "Indicator editor"], ["side", "Watchlist and alerts"],
      ["timeframe", "Custom timeframe"], ["settings", "Chart settings"],
      ["theme", "Switch theme"], ["snapshot", "Download chart image"], ["csv", "Export chart data"],
      ["log", "Toggle logarithmic scale"], ["help", "Help"],
      ...(!this.guestMode ? [["alert", "Create alert"]] : []),
      ...(!this.settings.lockedSymbol ? [["compare", "Compare symbols"]] : []),
      ...(this.accountMode ? [["signout", "Sign out"]] : []),
    ];
    const card = this.modal("Chart menu", `<div class="mobile-menu-actions">${actions.map(([id, label]) =>
      `<button class="btn" data-mobile-action="${id}">${label}</button>`).join("")}</div>
      <div class="row-flex"><label class="field">Chart type<select class="in" id="mobileChartType">${CHART_TYPES.map(([v, label]) =>
        `<option value="${v}"${v === this.active.cfg.type ? " selected" : ""}>${label}</option>`).join("")}</select></label>
      <label class="field">Chart layout<select class="in" id="mobileLayout">${[...$("#layoutSel").options].map((o) =>
        `<option value="${o.value}"${o.value === this.state.layout ? " selected" : ""}>${esc(o.textContent)}</option>`).join("")}</select></label></div>`);
    card.querySelector("#mobileChartType").onchange = (e) => {
      const select = $("#chartType");
      select.value = e.target.value; select.dispatchEvent(new Event("change"));
      this.closeModal();
    };
    card.querySelector("#mobileLayout").onchange = (e) => {
      const select = $("#layoutSel");
      select.value = e.target.value; select.dispatchEvent(new Event("change"));
      this.closeModal();
    };
    card.querySelectorAll("[data-mobile-action]").forEach((button) => button.onclick = () => {
      const action = button.dataset.mobileAction;
      this.closeModal();
      if (["heatmap", "orderbook", "seasonals", "editor"].includes(action))
        return this.panels?.showBottom(action, true);
      if (action === "timeframe") {
        const dialog = this.modal("Custom timeframe", '<label class="field">Timeframe<input class="in" id="mobileCustomTf" placeholder="e.g. 2h"></label><button class="btn primary" id="mobileApplyTf">Apply</button>');
        const apply = () => {
          try {
            const tf = normTf(dialog.querySelector("#mobileCustomTf").value);
            this.state.customTfs = keepTf(this.state.customTfs || [], tf, TF_QUICK);
            this.drawTfButtons(); this.setTf(tf); this.closeModal();
          } catch (err) { this.toast(err.message, "err"); }
        };
        dialog.querySelector("#mobileApplyTf").onclick = apply;
        dialog.querySelector("#mobileCustomTf").onkeydown = (e) => { if (e.key === "Enter") apply(); };
        return;
      }
      const id = { replay: "replayBtn", side: "sideBtn", settings: "settingsBtn", theme: "themeBtn", snapshot: "snapBtn", csv: "csvBtn", log: "logBtn", help: "helpBtn", alert: "alertBtn", compare: "compareBtn", signout: "signOutBtn" }[action];
      if (id) $("#" + id).click();
    });
  }

  positionReplayControls() {
    const controls = $("#replayControls"), bar = controls.firstElementChild;
    if (!bar || controls.classList.contains("hidden")) return;
    const top = $(".topbar").getBoundingClientRect().bottom;
    const frame = $("#mobileTf").offsetWidth ? $("#mobileTf") : $("#tfButtons");
    const target = frame.getBoundingClientRect().left;
    const maxLeft = Math.max(8, controls.clientWidth - bar.getBoundingClientRect().width - 8);
    controls.style.setProperty("--replay-top", `${top + 4}px`);
    controls.style.setProperty("--replay-left", `${Math.max(8, Math.min(target, maxLeft))}px`);
  }

  drawTfButtons() {
    const valid = (t) => { try { return parseTf(t) && true; } catch { return false; } };
    const custom = (this.state.customTfs || []).filter(valid).map(
      (t) => `<button data-tf="${t}" data-custom="1" title="Right-click to remove">${t}</button>`,
    );
    $("#tfButtons").innerHTML = [...TF_QUICK.map((t) => `<button data-tf="${t}">${t}</button>`), ...custom].join("");
    this.syncToolbar();
  }

  setTf(tf, pane = this.active) {
    if (!pane) return;
    this.setActive(pane);
    pane.cfg.tf = tf;
    pane.load();
    this.syncToolbar();
    this.persist();
  }

  setSymbol(sym, pane = this.active) {
    if (this.settings.lockedSymbol && sym !== this.settings.lockedSymbol) {
      this.toast(
        `Only the symbol is locked to ${displayTicker(this.settings.lockedSymbol)}. You can still change this chart's timeframe.`,
        "err",
      );
      return;
    }
    const targets = this.settings.syncSymbol ? this.panes : [pane];
    for (const p of targets) {
      p.cfg.symbol = sym;
      p.cfg.compare = p.cfg.compare.filter((s) => s !== sym);
      p.load();
    }
    this.syncToolbar();
    this.persist();
  }

  buildDrawbar() {
    const bar = $("#drawbar");
    bar.innerHTML =
      TOOLS.map(
        (t, i) =>
          `${i === 1 ? "<hr>" : ""}<button data-tool="${t.id}" title="${t.label}"><svg viewBox="0 0 24 24">${t.icon}</svg></button>`,
      ).join("") +
      `${this.guestMode ? "" : '<hr><button data-act="alert" title="Alert when price crosses the selected line"><svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20h4"/></svg></button>'}` +
      '<button data-act="delete" title="Manage drawings"><svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>';

    bar.onclick = (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.tool)
        this.setTool(this.tool === b.dataset.tool ? "cursor" : b.dataset.tool);
      if (b.dataset.act === "alert") this.alertOnSelectedDrawing();
      if (b.dataset.act === "delete") this.openDrawingManager(this.active);
    };
    this.setTool("cursor");
  }

  setTool(tool) {
    if (this.replayPickPane && tool !== "replay-pick") {
      const pane = this.replayPickPane;
      this.replayPickPane = null;
      pane.cancelReplayPick();
    }
    this.tool = tool;
    document
      .querySelectorAll("#drawbar [data-tool]")
      .forEach((b) => b.classList.toggle("active", b.dataset.tool === tool));
    for (const p of this.panes) {
      p.setInteractive(tool === "cursor");
      if (tool !== "cursor") {
        p.hidePriceScaleAction?.();
        if (p.alarmTagEl) p.alarmTagEl.hidden = true;
      }
    }
    document.body.style.cursor = tool === "cursor" ? "" : "crosshair";
  }

  // ---------- modals ----------
  modal(title, bodyHtml, { foot = "", wide = false } = {}) {
    const card = $("#modalCard");
    card.style.width = wide ? "min(780px, 96vw)" : "";
    card.innerHTML = `<div class="modal-head"><span>${esc(title)}</span><button data-close title="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div><div class="modal-body">${bodyHtml}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ""}`;
    $("#modal").classList.remove("hidden");
    card.querySelector("[data-close]").onclick = () => this.closeModal();
    $("#modal").onmousedown = (e) => {
      if (e.target.id === "modal") this.closeModal();
    };
    return card;
  }
  closeModal() {
    $("#modal").classList.add("hidden");
    $("#modalCard").innerHTML = "";
  }

  openDrawingSettings(pane, drawing) {
    const style = drawingStyle(drawing);
    const rect = drawing.type === "rect";
    const note = drawing.type === "text";
    const position = ["long", "short"].includes(drawing.type);
    const fib = drawing.type === "fib";
    const pointList = Array.isArray(drawing.points) ? drawing.points : [];
    const color = (v, fallback = "#2962ff") => /^#[0-9a-f]{6}$/i.test(v || "") ? v : fallback;
    const number = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
    const priceValue = (value) => Number.isFinite(Number(value)) ? Number(value).toFixed(2) : "0.00";
    const roundedPrice = (value) => Math.round(Number(value) * 100) / 100;
    const check = (key, title) => `<label class="field check-field"><input type="checkbox" data-style="${key}" ${style[key] ? "checked" : ""}>${title}</label>`;
    const precision = pane.shown?.at(-1)?.close >= 100 ? 2 : pane.shown?.at(-1)?.close >= 1 ? 4 : 6;
    const tickSize = 10 ** -precision;
    const logicalAt = (point) => {
      const logical = pane.logicalOf(point.time);
      return Number.isFinite(logical) ? Number(logical.toFixed(2)) : 0;
    };
    const coordinateFields = !position && pointList.length
      ? `<section><h3>Coordinates</h3><div class="drawing-coordinate-list">${pointList.map((point, index) =>
        `<div class="drawing-coordinate-row"><span class="drawing-coordinate-name">#${index + 1}</span>
          <label class="field">Price<input type="number" step="0.01" required data-coordinate-price="${index}" value="${priceValue(point.price)}"></label>
          <label class="field">Bar<input type="number" step="0.01" required data-coordinate-bar="${index}" value="${logicalAt(point).toFixed(2)}"></label></div>`
      ).join("")}</div></section>`
      : "";
    let positionFields = "";
    if (position && pointList.length >= 3) {
      const entry = pointList[0];
      const { stop, target } = positionLevels(drawing);
      const direction = drawing.type === "long" ? 1 : -1;
      const profitTicks = Math.abs(Math.round((target - entry.price) * direction / tickSize));
      const stopTicks = Math.abs(Math.round((entry.price - stop) * direction / tickSize));
      const endLogical = logicalAt(pointList[1]);
      positionFields = `<section><h3>Inputs</h3><div class="position-input-grid">
        <label class="field">Account size<input type="number" min="0" step="any" required data-position="accountSize" value="${number(style.accountSize, 1000)}"></label>
        <label class="field">Currency<select data-position="accountCurrency">${["USD", "EUR", "GBP"].map((v) => `<option value="${v}" ${(style.accountCurrency || "USD") === v ? "selected" : ""}>${v}</option>`).join("")}</select></label>
        <label class="field">Lot size<input type="number" min="0" step="any" required data-position="lotSize" value="${number(style.lotSize, 1)}"></label>
        <label class="field">Risk<input type="number" min="0" step="any" required data-position="risk" value="${number(style.risk, 25)}"></label>
        <label class="field">Risk unit<select data-position="riskUnit"><option value="%" ${(style.riskUnit || "%") === "%" ? "selected" : ""}>%</option><option value="account" ${style.riskUnit === "account" ? "selected" : ""}>Account currency</option></select></label>
        <label class="field">Entry price<input type="number" step="0.01" required data-position="entryPrice" value="${priceValue(entry.price)}"></label>
        <label class="field">Entry bar<input type="number" step="0.01" required data-position="entryBar" value="${logicalAt(entry).toFixed(2)}"></label>
        <label class="field">Leverage<input type="number" min="0" step="any" required data-position="leverage" value="${number(style.leverage, 10000)}"></label>
        <div class="position-level-fields"><h4>Profit level</h4><label class="field">Ticks<input type="number" min="0" step="any" required data-position="profitTicks" value="${profitTicks}"></label><label class="field">Price<input type="number" step="0.01" required data-position="targetPrice" value="${priceValue(target)}"></label></div>
        <div class="position-level-fields"><h4>Stop level</h4><label class="field">Ticks<input type="number" min="0" step="any" required data-position="stopTicks" value="${stopTicks}"></label><label class="field">Price<input type="number" step="0.01" required data-position="stopPrice" value="${priceValue(stop)}"></label></div>
        <label class="field">End bar<input type="number" step="0.01" required data-position="endBar" value="${endLogical.toFixed(2)}"></label>
        <label class="field">Qty precision<select data-position="qtyPrecision">${[["default", "Default"], ...Array.from({ length: 9 }, (_, i) => [String(i), String(i)])].map(([v, label]) => `<option value="${v}" ${(String(style.qtyPrecision ?? "default") === v) ? "selected" : ""}>${label}</option>`).join("")}</select></label>
      </div></section>`;
    }
    const card = this.modal(`${TOOLS.find((t) => t.id === drawing.type)?.label || "Drawing"} settings`, `<div class="drawing-settings">
      ${!note && !position ? `<section><h3>Line appearance</h3><div class="form-grid"><label class="field">Line / edge color<input type="color" data-color value="${color(drawing.color)}"></label>
      <label class="field">Line width<select data-style="lineWidth">${[1, 2, 3, 4, 5].map((v) => `<option value="${v}" ${v === style.lineWidth ? "selected" : ""}>${v}px</option>`).join("")}</select></label>
      <label class="field">Line style<select data-style="lineStyle">${["solid", "dashed", "dotted"].map((v) => `<option value="${v}" ${v === style.lineStyle ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      ${drawing.type === "path" ? `<label class="field">Arrowheads<select data-style="arrowheads">${[["none", "None"], ["end", "End"]].map(([v, label]) => `<option value="${v}" ${v === style.arrowheads ? "selected" : ""}>${label}</option>`).join("")}</select></label>` : ""}</div></section>` : ""}
      ${rect ? `<section><h3>Rectangle</h3><div class="form-grid">${check("borderVisible", "Show edges")}${check("fillVisible", "Show fill")}
      <label class="field">Fill color<input type="color" data-style="fillColor" value="${color(style.fillColor)}"></label>
      <label class="field">Fill opacity (%)<input type="number" min="0" max="100" data-style="fillOpacity" value="${Number(style.fillOpacity)}"></label>
      ${check("extendLeft", "Extend left")}${check("extendRight", "Extend right")}</div></section>` : ""}
      ${rect || note ? `<section><h3>Text</h3><div class="form-grid"><label class="field">Text color<input type="color" data-style="textColor" value="${color(style.textColor)}"></label>
      <label class="field">Text size<input type="number" min="8" max="48" data-style="textSize" value="${Number(style.textSize)}"></label>
      <label class="field">Text<textarea data-text rows="3" placeholder="${rect ? "Optional text inside the rectangle" : "Enter your note"}">${esc(drawing.text || "")}</textarea></label></div></section>` : ""}
      ${positionFields}
      ${coordinateFields}
      ${position ? `<span class="hint-text">Edit the entry, target, stop and bar range here, or drag the chart handles. These settings describe the drawing and do not place a trade.</span>` : ""}
    </div>`, { foot: '<button class="btn" data-cancel>Cancel</button><button class="btn primary" data-apply>Apply</button>' });
    if (fib) {
      const section = document.createElement("section");
      section.innerHTML = '<h3>Fibonacci levels</h3>' +
        '<div class="fib-level-settings">' +
        style.fibLevels.map((level) => {
          const value = String(level.level);
          return '<div class="fib-level-row">' +
            '<label class="fib-level-toggle"><input type="checkbox" data-fib-visible="' + value + '"' +
              (level.visible ? ' checked' : '') + '><span>' + value + '</span></label>' +
            '<input type="color" data-fib-color="' + value + '" value="' + color(level.color) +
              '" aria-label="' + value + ' level color">' +
            '</div>';
        }).join("") +
        '</div><div class="form-grid fib-options">' +
        '<label class="field">Label position<select data-fib-side>' +
          '<option value="left"' + (style.fibLabelSide === "left" ? ' selected' : '') + '>Left</option>' +
          '<option value="right"' + (style.fibLabelSide === "right" ? ' selected' : '') + '>Right</option>' +
        '</select></label>' +
        '<label class="field check-field"><input type="checkbox" data-fib-show-price' +
          (style.fibShowPrice ? ' checked' : '') + '>Show price coordinates</label>' +
        '</div>';
      card.querySelector(".drawing-settings").append(section);
    }
    if (position) {
      const fields = Object.fromEntries([...card.querySelectorAll("[data-position]")].map((el) => [el.dataset.position, el]));
      const syncTicks = (source) => {
        const entry = Number(fields.entryPrice.value);
        if (!Number.isFinite(entry)) return;
        const direction = drawing.type === "long" ? 1 : -1;
        if (source === "profitTicks") fields.targetPrice.value = priceValue(entry + direction * Number(fields.profitTicks.value || 0) * tickSize);
        else if (source === "targetPrice") fields.profitTicks.value = String(Math.abs(Math.round((Number(fields.targetPrice.value) - entry) * direction / tickSize)));
        else if (source === "stopTicks") fields.stopPrice.value = priceValue(entry - direction * Number(fields.stopTicks.value || 0) * tickSize);
        else if (source === "stopPrice") fields.stopTicks.value = String(Math.abs(Math.round((entry - Number(fields.stopPrice.value)) * direction / tickSize)));
        else {
          fields.profitTicks.value = String(Math.abs(Math.round((Number(fields.targetPrice.value) - entry) * direction / tickSize)));
          fields.stopTicks.value = String(Math.abs(Math.round((entry - Number(fields.stopPrice.value)) * direction / tickSize)));
        }
      };
      ["profitTicks", "targetPrice", "stopTicks", "stopPrice", "entryPrice"].forEach((key) => {
        fields[key].addEventListener("input", () => syncTicks(key));
      });
      fields.entryPrice.addEventListener("input", () => fields.entryPrice.setCustomValidity(""));
    }
    card.querySelector("[data-cancel]").onclick = () => this.closeModal();
    card.querySelector("[data-apply]").onclick = () => {
      if (!card.querySelector(".modal-body").querySelectorAll("input:invalid").length) {
        const lineColor = card.querySelector("[data-color]");
        if (lineColor) drawing.color = lineColor.value;
        drawing.style = { ...style };
        card.querySelectorAll("[data-style]").forEach((el) => {
          drawing.style[el.dataset.style] = el.type === "checkbox" ? el.checked :
            ["lineWidth", "fillOpacity", "textSize"].includes(el.dataset.style) ? Number(el.value) : el.value;
        });
        if (fib) {
          drawing.style.fibLevels = style.fibLevels.map((level) => ({
            level: level.level,
            visible: card.querySelector('[data-fib-visible="' + level.level + '"]').checked,
            color: card.querySelector('[data-fib-color="' + level.level + '"]').value,
          }));
          drawing.style.fibLabelSide = card.querySelector("[data-fib-side]").value;
          drawing.style.fibShowPrice = card.querySelector("[data-fib-show-price]").checked;
        }
        const text = card.querySelector("[data-text]");
        if (text) drawing.text = text.value;
        if (position && pointList.length >= 3) {
          const fields = Object.fromEntries([...card.querySelectorAll("[data-position]")].map((el) => [el.dataset.position, el]));
          const value = (key) => Number(fields[key].value);
          const entryPrice = roundedPrice(value("entryPrice"));
          const targetPrice = roundedPrice(value("targetPrice"));
          const stopPrice = roundedPrice(value("stopPrice"));
          const direction = drawing.type === "long" ? 1 : -1;
          if (![entryPrice, targetPrice, stopPrice, value("entryBar"), value("endBar")].every(Number.isFinite) ||
              (targetPrice - entryPrice) * direction <= 0 || (entryPrice - stopPrice) * direction <= 0) {
            fields.entryPrice.focus();
            fields.entryPrice.setCustomValidity("Enter a valid entry, target and stop on the correct sides of the entry.");
            fields.entryPrice.reportValidity();
            return;
          }
          fields.entryPrice.setCustomValidity("");
          const entryTime = pane.timeOfLogical(value("entryBar"));
          const endTime = pane.timeOfLogical(value("endBar"));
          if (!Number.isFinite(entryTime) || !Number.isFinite(endTime)) return;
          drawing.points[0] = { time: entryTime, price: entryPrice };
          drawing.points[1] = { time: endTime, price: stopPrice };
          drawing.points[2] = { time: endTime, price: targetPrice };
          drawing.positionVersion = 1;
          drawing.style = { ...drawing.style };
          ["accountSize", "lotSize", "risk", "leverage"].forEach((key) => { drawing.style[key] = value(key); });
          drawing.style.accountCurrency = fields.accountCurrency.value;
          drawing.style.riskUnit = fields.riskUnit.value;
          drawing.style.qtyPrecision = fields.qtyPrecision.value;
        } else {
          card.querySelectorAll("[data-coordinate-price]").forEach((el) => {
            const index = Number(el.dataset.coordinatePrice);
            const price = roundedPrice(el.value);
            const bar = Number(card.querySelector(`[data-coordinate-bar="${index}"]`)?.value);
            const time = pane.timeOfLogical(bar);
            if (drawing.points[index] && Number.isFinite(price) && Number.isFinite(bar) && Number.isFinite(time))
              drawing.points[index] = { ...drawing.points[index], price, time };
          });
        }
        pane.drawings.update();
        this.saveDrawings(pane.cfg.symbol, pane.drawings.items);
        this.closeModal();
      } else card.querySelector(".modal-body").querySelector("input:invalid")?.reportValidity();
    };
    card.querySelector("[data-text]")?.focus();
  }

  async openDrawingManager(pane = this.active) {
    if (!pane) return;
    await this.refreshChartAlerts();
    const card = this.modal(
      "Manage drawings",
      '<p class="hint-text">Drawings and alarms on ' + esc(displayTicker(pane.cfg.symbol)) + '</p><div class="drawing-manager-list" data-drawing-list></div>',
      { foot: '<button class="btn danger" data-delete-all>Delete all drawings</button><button class="btn" data-done>Done</button>' },
    );
    const list = card.querySelector("[data-drawing-list]");
    const deleteAll = card.querySelector("[data-delete-all]");
    const drawList = () => {
      const counts = new Map();
      const items = pane.drawings.items;
      const alerts = this.chartAlerts.filter((alert) => alert.watchlist
        ? (this.state.watchlists?.[alert.watchlist] || []).includes(pane.cfg.symbol)
        : alert.symbol === pane.cfg.symbol);
      deleteAll.disabled = items.length === 0;
      const drawingRows = items.map((item, index) => {
        const base = item.orderLine || TOOLS.find((tool) => tool.id === item.type)?.label || "Drawing";
        const number = (counts.get(base) || 0) + 1;
        counts.set(base, number);
        return '<div class="drawing-manager-row">' +
          '<button type="button" class="drawing-manager-name" data-select-drawing="' + index + '">' +
            esc(base + ' ' + number) + '</button>' +
          '<button type="button" class="drawing-manager-remove" data-remove-drawing="' + index +
            '" title="Delete ' + esc(base + ' ' + number) + '" aria-label="Delete ' + esc(base + ' ' + number) + '">' +
            '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>' +
          '</button></div>';
      }).join("");
      const alarmRows = alerts.map((alert) => {
        const level = alertLevelsFor([alert], pane.cfg.symbol, this.state.watchlists || {})[0];
        const label = level?.label || alert.message || `${displayTicker(pane.cfg.symbol)} alert · ${alert.tf || ""}`;
        return '<div class="drawing-manager-row alarm-manager-row">' +
          '<span class="drawing-manager-name" title="' + esc(label) + '">' + esc(label) +
            `<span class="drawing-manager-status">${alert.active === false ? "Stopped" : "Active"}</span></span>` +
          '<button type="button" class="drawing-manager-remove" data-remove-alarm="' + esc(alert.id) +
            '" title="Delete alarm" aria-label="Delete alarm">' +
            '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>' +
          '</button></div>';
      }).join("");
      list.innerHTML = '<h4 class="drawing-manager-heading">Drawings</h4>' +
        (drawingRows || '<p class="drawing-manager-empty">No drawings on this chart.</p>') +
        '<h4 class="drawing-manager-heading">Alarms</h4>' +
        (alarmRows || '<p class="drawing-manager-empty">No alarms on this chart.</p>');
    };
    drawList();
    card.querySelector("[data-done]").onclick = () => this.closeModal();
    list.addEventListener("click", (event) => {
      const removeAlarm = event.target.closest("[data-remove-alarm]");
      if (removeAlarm) {
        removeAlarm.disabled = true;
        api.del(`/api/alerts/${encodeURIComponent(removeAlarm.dataset.removeAlarm)}`)
          .then(() => this.refreshChartAlerts())
          .then(drawList)
          .catch(() => { removeAlarm.disabled = false; });
        return;
      }
      const remove = event.target.closest("[data-remove-drawing]");
      if (remove) {
        const item = pane.drawings.items[Number(remove.dataset.removeDrawing)];
        if (!item) return;
        pane.drawings.selected = item;
        pane.deleteSelectedDrawing();
        drawList();
        return;
      }
      const select = event.target.closest("[data-select-drawing]");
      if (!select) return;
      const item = pane.drawings.items[Number(select.dataset.selectDrawing)];
      if (!item) return;
      this.setActive(pane);
      pane.drawings.selected = item;
      pane.drawings.update();
      this.closeModal();
    });
    deleteAll.onclick = () => {
      if (!pane.drawings.items.length) return;
      if (!confirm('Remove every drawing on ' + displayTicker(pane.cfg.symbol) + '?')) return;
      pane.clearDrawings();
      drawList();
    };
  }

  openCandlestickSettings(pane) {
    const style = pane.candleStyleOptions();
    const color = (value) => /^#[0-9a-f]{6}$/i.test(value || "") ? value : "#000000";
    const field = (key, label) =>
      '<label class="field">' + label + '<input type="color" data-candle="' + key + '" value="' +
      color(style[key]) + '"></label>';
    const body = '<div class="drawing-settings"><section><h3>Candle colors</h3><div class="form-grid">' +
      field("upColor", "Up candle") + field("downColor", "Down candle") +
      field("wickUpColor", "Up wick") + field("wickDownColor", "Down wick") +
      field("borderUpColor", "Up border") + field("borderDownColor", "Down border") +
      '</div><div class="candle-visibility">' +
      '<label class="field check-field"><input type="checkbox" data-candle="wickVisible"' +
        (style.wickVisible ? ' checked' : '') + '>Show wicks</label>' +
      '<label class="field check-field"><input type="checkbox" data-candle="borderVisible"' +
        (style.borderVisible ? ' checked' : '') + '>Show borders</label>' +
      '</div></section></div>';
    const card = this.modal("Candlestick settings", body, {
      foot: '<button class="btn" data-cancel>Cancel</button><button class="btn primary" data-apply>Apply</button>',
    });
    card.querySelector("[data-cancel]").onclick = () => this.closeModal();
    card.querySelector("[data-apply]").onclick = () => {
      pane.cfg.candleStyle = { ...style };
      card.querySelectorAll("[data-candle]").forEach((input) => {
        pane.cfg.candleStyle[input.dataset.candle] =
          input.type === "checkbox" ? input.checked : input.value;
      });
      pane.main.applyOptions(pane.candleStyleOptions());
      this.persist();
      this.closeModal();
    };
  }
  openSymbolSearch(initial = "", onPick = null, title = "Symbol search") {
    if (this.settings.lockedSymbol) {
      this.toast(
        `Only the symbol is locked to ${displayTicker(this.settings.lockedSymbol)}. You can still change this chart's timeframe.`,
        "err",
      );
      return;
    }
    const card = this.modal(
      title,
      `<input class="search-in" id="symQ" placeholder="BTC, AAPL, EURUSD, ^FTSE, VOD.L…" autocomplete="off" value="${esc(initial)}"><div class="list" id="symList"></div><div class="hint-text" style="margin-top:8px">Crypto: Binance (falls back to Coinbase and Kraken). US stocks and ETFs: Nasdaq. Forex: Kraken. Global indices, futures and non-US stocks use Yahoo symbols (YAHOO:^FTSE, YAHOO:GC=F) when Yahoo is reachable.</div>`,
    );
    const q = card.querySelector("#symQ"),
      list = card.querySelector("#symList");
    let sel = 0,
      results = [],
      timer;
    const pick = (sym) => {
      this.closeModal();
      if (onPick) onPick(sym);
      else this.setSymbol(sym);
    };
    const draw = () => {
      list.innerHTML =
        results
          .map(
            (r, i) =>
              `<div class="item ${i === sel ? "sel" : ""}" data-i="${i}"><span><b>${esc(displayTicker(r.symbol))}</b> <span class="muted">${esc(r.name || "")}</span></span><span class="meta">${esc(r.type || "")} · ${esc(r.exchange || "")}</span></div>`,
          )
          .join("") ||
        (q.value.trim()
          ? `<div class="item" data-raw="1"><span>Open <b>${esc(q.value.trim().toUpperCase())}</b></span><span class="meta">press Enter</span></div>`
          : "");
    };
    const run = async () => {
      const v = q.value.trim();
      if (!v) {
        results = [];
        draw();
        return;
      }
      try {
        results = await api.search(v);
      } catch {
        results = [];
      }
      if (q.value.trim() === v) {
        sel = 0;
        draw();
      }
    };
    q.oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(run, 180);
    };
    q.onkeydown = (e) => {
      if (e.key === "ArrowDown") {
        sel = Math.min(sel + 1, results.length - 1);
        draw();
        e.preventDefault();
      }
      if (e.key === "ArrowUp") {
        sel = Math.max(sel - 1, 0);
        draw();
        e.preventDefault();
      }
      if (e.key === "Enter") pick(results[sel]?.symbol || q.value.trim());
    };
    list.onclick = (e) => {
      const it = e.target.closest(".item");
      if (!it) return;
      pick(
        it.dataset.raw ? q.value.trim() : results[Number(it.dataset.i)].symbol,
      );
    };
    q.focus();
    q.setSelectionRange(q.value.length, q.value.length);
    if (initial) run();
  }

  openIndicatorPicker() {
    const footer = this.guestMode
      ? '<span class="hint-text" style="margin-right:auto">Your chart changes are saved in this browser. Shared indicator code is read-only.</span>'
      : '<span class="hint-text" style="margin-right:auto">No limit per chart. Write your own in the Indicator editor tab.</span><button class="btn" data-new>New custom indicator</button>';
    const card = this.modal(
      "Indicators",
      `<input class="search-in" id="indQ" placeholder="Search ${INDICATORS.length} indicators…" autocomplete="off"><div class="list" id="indList"></div>`,
      {
        foot: footer,
      },
    );
    const q = card.querySelector("#indQ"),
      list = card.querySelector("#indList");
    const draw = () => {
      const term = q.value.trim().toLowerCase();
      const groups = {};
      const matches = (d) => {
        const aliases = d.id === "custom:714-method-timezones" ? "7 14 7/14 7 man method time zones" : "";
        return !term || `${d.name} ${d.id} ${d.group} ${aliases}`.toLowerCase().includes(term);
      };
      const featured = FEATURED_INDICATORS.map((id) => BY_ID[id]).filter((d) => d && matches(d));
      for (const d of INDICATORS) {
        if (FEATURED_INDICATORS.includes(d.id) || !matches(d)) continue;
        (groups[d.group || "Other"] ||= []).push(d);
      }
      const row = (d) => `<div class="item" data-id="${esc(d.id)}"><span>${esc(d.name)}</span><span class="meta">${d.overlay ? "on price" : "own pane"}</span></div>`;
      list.innerHTML = (featured.length ? `<div class="group gold-text">Quant View defaults</div>${featured.map(row).join("")}` : "") + Object.entries(groups)
        .sort(([g1], [g2]) => (g2 === "Quant (bonus)") - (g1 === "Quant (bonus)"))
        .map(
          ([g, ds]) =>
            `<div class="group ${g === "Quant (bonus)" ? "gold-text" : ""}">${esc(g)}</div>${ds.map(row).join("")}`,
        )
        .join("");
    };
    q.oninput = draw;
    list.onclick = (e) => {
      const it = e.target.closest("[data-id]");
      if (!it) return;
      const uid = this.active.addIndicator(it.dataset.id);
      const anchor = (BY_ID[it.dataset.id].inputs || []).find((i) => i.type === "time");
      if (anchor) {
        this.closeModal();
        this.pickAnchor(this.active, uid, anchor.key);
      } else this.toast(`Added ${BY_ID[it.dataset.id].name}`);
    };
    const newButton = card.querySelector("[data-new]");
    if (newButton)
      newButton.onclick = () => {
        this.closeModal();
        this.panels.showBottom("editor");
      };
    draw();
    if (!matchMedia("(pointer: coarse)").matches) q.focus();
  }

  /** Wait for a click on the chart and anchor indicator `uid` there (Anchored VWAP). Escape keeps the current anchor. */
  pickAnchor(pane, uid, key) {
    this.pendingAnchor = { pane, uid, key };
    this.setTool("anchor-pick");
    this.toast("Click the bar to anchor it to.");
  }

  openIndicatorSettings(pane, ind) {
    const def = BY_ID[ind.id];
    const fields = (def.inputs || [])
      .map((i) => {
        const v = ind.params?.[i.key] ?? i.default;
        if (i.type === "source") {
          // Indicators on indicators: any output of another indicator on this chart can be the source.
          const others = pane.cfg.indicators
            .filter((x) => x.uid !== ind.uid && !String(x.params?.source || "").includes(ind.uid) && BY_ID[x.id]?.outputs.length)
            .flatMap((x) => BY_ID[x.id].outputs.map((o) => [`ind:${x.uid}:${o.key}`, `${(/\(([^)]+)\)$/.exec(BY_ID[x.id].name)?.[1].split(" / ")[0] || BY_ID[x.id].name)} ${pane.indicatorParamsLabel(x)}: ${o.label}`]));
          const price = ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4", "hlcc4"].map((s) => `<option ${s === v ? "selected" : ""}>${s}</option>`).join("");
          const inds = others.map(([val, label]) => `<option value="${esc(val)}" ${val === v ? "selected" : ""}>${esc(label)}</option>`).join("");
          return `<label class="field">${esc(i.label)}<select data-k="${i.key}"><optgroup label="Price">${price}</optgroup>${inds ? `<optgroup label="Another indicator">${inds}</optgroup>` : ""}</select></label>`;
        }
        if (i.type === "select")
          return `<label class="field">${esc(i.label)}<select data-k="${i.key}">${i.options.map((s) => `<option ${s === v ? "selected" : ""}>${s}</option>`).join("")}</select></label>`;
        if (i.type === "time") {
          const local = v ? new Date((v - new Date(v * 1000).getTimezoneOffset() * 60) * 1000).toISOString().slice(0, 16) : "";
          return `<label class="field">${esc(i.label)}<input data-k="${i.key}" data-type="time" type="datetime-local" value="${local}"><button class="btn small" type="button" data-pick="${i.key}">Pick on chart</button></label>`;
        }
        return `<label class="field">${esc(i.label)}<input data-k="${i.key}" data-type="${i.type}" type="number" step="${i.type === "int" ? 1 : "any"}" value="${v}"></label>`;
      })
      .join("");
    const colors = def.outputs
      .map(
        (o) =>
          `<label class="field">${esc(o.label)}<input data-c="${o.key}" type="color" value="${(ind.colors?.[o.key] || o.color).slice(0, 7)}"></label>`,
      )
      .join("");
    const card = this.modal(
      def.name,
      `<div class="form-grid">${fields || '<span class="hint-text">No inputs.</span>'}${def.orderFlowOverlay ? "" : `<label class="field">Timeframe<select data-tf>${["", "5m", "15m", "1h", "4h", "1D", "1W", "1M"].map((t) => `<option value="${t}" ${(ind.tf || "") === t ? "selected" : ""}>${t || `Same as chart (${pane.cfg.tf})`}</option>`).join("")}</select></label>`}</div>${def.orderFlowOverlay ? '<p class="hint-text">Uses the chart timeframe. Footprints contain recent and live trades.</p>' : '<p class="hint-text">A higher timeframe shows its value once each of its bars has closed.</p>'}${colors ? `<h4>Colours</h4><div class="form-grid">${colors}</div>` : ""}`,
      {
        foot: '<button class="btn" data-reset>Defaults</button><button class="btn primary" data-ok>Apply</button>',
      },
    );
    card.querySelector("[data-ok]").onclick = () => {
      ind.params = {};
      card.querySelectorAll("[data-k]").forEach((el) => {
        ind.params[el.dataset.k] =
          el.dataset.type === "time"
            ? el.value
              ? Math.floor(new Date(el.value).getTime() / 1000)
              : 0
            : el.dataset.type
              ? Number(el.value)
              : el.value;
      });
      ind.colors = {};
      card.querySelectorAll("[data-c]").forEach((el) => {
        ind.colors[el.dataset.c] = el.value;
      });
      ind.tf = card.querySelector("[data-tf]")?.value || undefined;
      this.closeModal();
      pane.render(false);
      this.persist();
    };
    card.querySelectorAll("[data-pick]").forEach((b) => {
      b.onclick = () => {
        this.closeModal();
        this.pickAnchor(pane, ind.uid, b.dataset.pick);
      };
    });
    card.querySelector("[data-reset]").onclick = () => {
      ind.params = {};
      ind.colors = {};
      this.closeModal();
      pane.render(false);
      this.persist();
    };
  }

  openSettings() {
    const s = this.settings;
    const look = { ...LOOK_DEFAULTS, ...s.look };
    const card = this.modal(
      "Settings",
      `<div class="form-grid">
      <label class="field">Bars to load per chart<input id="sBars" type="number" min="200" max="${MAX_BARS}" step="100" value="${s.bars}"></label>
      <label class="field">Time axis<select id="sUtc"><option value="0" ${!s.utc ? "selected" : ""}>My local time</option><option value="1" ${s.utc ? "selected" : ""}>UTC</option></select></label>
      <label class="field">After placing a drawing<select id="sStay"><option value="0" ${!s.stayInDrawMode ? "selected" : ""}>Back to cursor</option><option value="1" ${s.stayInDrawMode ? "selected" : ""}>Keep the tool</option></select></label>
      <label class="field">Latest candles<select id="sCentre"><option value="0" ${!s.centreLast ? "selected" : ""}>At the right edge</option><option value="35" ${s.centreLast ? "selected" : ""}>Last 35 in the centre</option></select></label>
      <label class="field">Crosshair across charts<select id="sSync"><option value="0" ${!s.syncCrosshair ? "selected" : ""}>Independent</option><option value="1" ${s.syncCrosshair ? "selected" : ""}>Synced</option></select></label>
    </div><h4>Chart look</h4><div class="form-grid">
      <label class="field">Up candles<input id="lUp" type="color" value="${look.up || "#089981"}"></label>
      <label class="field">Down candles<input id="lDown" type="color" value="${look.down || "#f23645"}"></label>
      <label class="field">Background<select id="lBgOn"><option value="0" ${!look.bg ? "selected" : ""}>Follow the theme</option><option value="1" ${look.bg ? "selected" : ""}>My colour</option></select></label>
      <label class="field">Background colour<input id="lBg" type="color" value="${look.bg || "#131722"}"></label>
      <label class="field">Grid lines<select id="lGrid">${[["both", "Both"], ["vert", "Vertical only"], ["horz", "Horizontal only"], ["none", "None"]].map(([v, t]) => `<option value="${v}" ${look.grid === v ? "selected" : ""}>${t}</option>`).join("")}</select></label>
      <label class="field">Candle borders<select id="lBorders"><option value="0" ${!look.borders ? "selected" : ""}>Hide</option><option value="1" ${look.borders ? "selected" : ""}>Show</option></select></label>
      <label class="field">Wicks<select id="lWicks"><option value="1" ${look.wicks ? "selected" : ""}>Show</option><option value="0" ${!look.wicks ? "selected" : ""}>Hide</option></select></label>
      <label class="field">Last price line<select id="lLine"><option value="1" ${look.priceLine ? "selected" : ""}>Show</option><option value="0" ${!look.priceLine ? "selected" : ""}>Hide</option></select></label>
      <label class="field">Countdown to bar close<select id="lCount"><option value="1" ${look.countdown ? "selected" : ""}>Show</option><option value="0" ${!look.countdown ? "selected" : ""}>Hide</option></select></label>
    </div><p class="hint-text">${this.guestMode ? "Your chart and drawings are saved only in this browser on this device. Clearing this browser's site data will remove them." : "Everything you save lives in the <code>data</code> folder next to the app, on your machine."}</p>`,
      { foot: '<button class="btn" data-reset>Default look</button><button class="btn primary" data-ok>Save</button>' },
    );
    card.querySelector("[data-reset]").onclick = () => {
      if (this.guestMode) s.look = { ...PUBLIC_GUEST_LOOK_DEFAULTS };
      else delete s.look;
      this.closeModal();
      this.persist();
      this.panes.forEach((p) => { p.applyTheme(); p.load({ keepView: true }); });
    };
    card.querySelector("[data-ok]").onclick = () => {
      const lookChanged = (v, def) => (v.toLowerCase() === def ? "" : v);
      s.look = {
        up: lookChanged($("#lUp").value, "#089981"),
        down: lookChanged($("#lDown").value, "#f23645"),
        bg: $("#lBgOn").value === "1" ? $("#lBg").value : "",
        grid: $("#lGrid").value,
        borders: $("#lBorders").value === "1",
        wicks: $("#lWicks").value === "1",
        priceLine: $("#lLine").value === "1",
        countdown: $("#lCount").value === "1",
      };
      const centreChanged = (Number($("#sCentre").value) || 0) !== (s.centreLast || 0);
      Object.assign(s, {
        bars: Math.max(200, Math.min(MAX_BARS, Number($("#sBars").value) || 3000)),
        utc: $("#sUtc").value === "1",
        stayInDrawMode: $("#sStay").value === "1",
        syncCrosshair: $("#sSync").value === "1",
        centreLast: Number($("#sCentre").value) || 0,
      });
      this.closeModal();
      this.persist();
      this.panes.forEach((p) => { p.applyTheme(); p.load({ keepView: !centreChanged }); });
    };
  }

  syncCrosshair(src, p) {
    const utc = src.timeOfLogical(p.logical);
    for (const pane of this.panes) {
      if (pane === src || !pane.shown.length) continue;
      const l = pane.logicalOf(utc);
      const i = Math.max(0, Math.min(pane.shown.length - 1, Math.round(l)));
      const b = pane.shown[i];
      if (b) pane.chart.setCrosshairPosition(b.close, pane.times[i], pane.main);
    }
  }

  exportCsv() {
    const p = this.active;
    const extra = {};
    for (const ind of p.cfg.indicators) {
      const def = BY_ID[ind.id];
      const res = p.indResults[ind.uid] || {};
      for (const o of def?.outputs || [])
        if (Array.isArray(res[o.key])) extra[`${ind.id}_${o.key}`] = res[o.key];
    }
    const f = {
      time: "unix+iso",
      pattern: "YYYY-MM-DD HH:mm:ss",
      utc: true,
      delimiter: ",",
      decimals: null,
      decimalComma: false,
      header: true,
      off: [],
      ...this.settings.csv,
    };
    const cols = ["open", "high", "low", "close", "volume", ...Object.keys(extra)];
    const opt = (v, label, cur) =>
      `<option value="${esc(v)}" ${String(cur) === v ? "selected" : ""}>${esc(label)}</option>`;
    const card = this.modal(
      "Export chart data (CSV)",
      `<div class="form-grid">
      <label class="field">Time<select id="cTime">${opt("unix+iso", "Unix seconds and ISO", f.time)}${opt("unix", "Unix seconds", f.time)}${opt("unixms", "Unix milliseconds", f.time)}${opt("iso", "ISO (2026-11-24T14:30:00Z)", f.time)}${opt("custom", "My own pattern", f.time)}</select></label>
      <label class="field">Pattern<input id="cPat" value="${esc(f.pattern)}" placeholder="DD/MM/YYYY HH:mm"></label>
      <label class="field">Pattern time zone<select id="cUtc">${opt("1", "UTC", f.utc ? "1" : "0")}${opt("0", "My local time", f.utc ? "1" : "0")}</select></label>
      <label class="field">Separator<select id="cDelim">${opt(",", "Comma ,", f.delimiter)}${opt(";", "Semicolon ;", f.delimiter)}${opt("\t", "Tab", f.delimiter)}${opt("|", "Pipe |", f.delimiter)}</select></label>
      <label class="field">Decimals<input id="cDec" type="number" min="0" max="12" value="${f.decimals ?? ""}" placeholder="As is"></label>
      <label class="field">Decimal mark<select id="cComma">${opt("0", "Point 1234.5", f.decimalComma ? "1" : "0")}${opt("1", "Comma 1234,5", f.decimalComma ? "1" : "0")}</select></label>
      <label class="field">Header row<select id="cHead">${opt("1", "Yes", f.header ? "1" : "0")}${opt("0", "No", f.header ? "1" : "0")}</select></label>
    </div><h4>Columns</h4><div class="row-flex" style="flex-wrap:wrap;gap:6px 16px">${cols.map((k) => `<label class="hint-text"><input type="checkbox" data-col="${esc(k)}" ${f.off.includes(k) ? "" : "checked"}> ${esc(k)}</label>`).join("")}</div>
    <p class="hint-text">Pattern tokens: YYYY YY MM DD HH mm ss. Put the separator inside the pattern (YYYY.MM.DD,HH:mm) to get separate date and time columns, the way MetaTrader writes them. Your choices are remembered.</p>`,
      { foot: '<button class="btn" data-reset>Defaults</button><button class="btn primary" data-ok>Download</button>' },
    );
    card.querySelector("[data-reset]").onclick = () => {
      delete this.settings.csv;
      this.persist();
      this.closeModal();
      this.exportCsv();
    };
    card.querySelector("[data-ok]").onclick = () => {
      const dec = $("#cDec").value;
      const off = [...card.querySelectorAll("[data-col]")].filter((el) => !el.checked).map((el) => el.dataset.col);
      this.settings.csv = {
        time: $("#cTime").value,
        pattern: $("#cPat").value || "YYYY-MM-DD HH:mm:ss",
        utc: $("#cUtc").value === "1",
        delimiter: $("#cDelim").value,
        decimals: dec === "" ? null : Math.max(0, Math.min(12, Number(dec))),
        decimalComma: $("#cComma").value === "1",
        header: $("#cHead").value === "1",
        off,
      };
      this.persist();
      const ext = this.settings.csv.delimiter === "\t" ? "tsv" : "csv";
      download(
        `${displayTicker(p.cfg.symbol)}-${p.cfg.tf}.${ext}`,
        toCsv(p.shown, extra, { ...this.settings.csv, columns: cols.filter((k) => !off.includes(k)) }),
      );
      this.closeModal();
    };
  }

  // ---------- keys ----------
  bindKeys() {
    document.addEventListener("keydown", (e) => {
      const typing = /INPUT|TEXTAREA|SELECT/.test(
        document.activeElement?.tagName,
      ) || document.activeElement?.isContentEditable;
      if (!typing && e.key === "Enter" && this.tool === "path" && this.active?.finishPath()) {
        e.preventDefault();
        return;
      }
      if (e.key === "Escape") {
        if (!$("#modal").classList.contains("hidden")) return this.closeModal();
        if (this.tool !== "cursor") return this.setTool("cursor");
        if (this.active?.drawings.selected) {
          this.active.drawings.selected = null;
          this.active.drawings.update();
        }
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        this.active?.deleteSelectedDrawing()
      ) {
        e.preventDefault();
        return;
      }
      if (!$("#modal").classList.contains("hidden")) return;
      if (this.active?.moveSelectedDrawingWithKey(e.key, e.shiftKey)) {
        e.preventDefault();
        return;
      }
      if (!this.settings.lockedSymbol && /^[a-z0-9^]$/i.test(e.key)) {
        e.preventDefault();
        this.openSymbolSearch(e.key.toUpperCase());
      }
    });
  }

  // A drawn line as an alert condition: trend lines and rays are checked at the line's price on
  // each bar, on the server, so they fire with this tab closed.
  lineOperandFor(d) {
    const [a, b] = d.points;
    const line = (extend, label) => ({ kind: "line", label, line: { t1: a.time, p1: a.price, t2: b.time, p2: b.price, extend } });
    switch (d.type) {
      case "hline": return { kind: "value", v: Number(a.price.toPrecision(8)) };
      case "hray": return { kind: "line", label: "Horizontal ray", line: { t1: a.time, p1: a.price, t2: a.time + 1, p2: a.price, extend: "right" } };
      case "trend": return line("none", "Trend line (between its two points)");
      case "ray": return line("right", "Ray");
      case "extended": return line("both", "Extended line");
      case "channel": return line("none", "Channel's first line");
      default: return null;
    }
  }

  alertOnSelectedDrawing() {
    const d = this.active?.drawings.selected;
    if (!d) return this.toast("Click a line on the chart first to select it.");
    const right = this.lineOperandFor(d);
    if (!right) return this.toast("Alerts work on trend lines, rays, extended and horizontal lines.");
    this.panels.openAlertDialog({ rules: [{ left: { kind: "price", field: "close" }, op: "crosses", right }] });
  }

  // ---------- replay across charts ----------
  syncReplayFrom(pane, bar) {
    if (!bar) return;
    const end = bar.time + parseTf(pane.cfg.tf).seconds;
    for (const p of this.panes) if (p !== pane && p.bars.length && !(p.replay && !p.replay.follower)) p.replayTo(end);
  }
  onReplayStart(pane) {
    if (this.settings.syncReplay && !pane.replay?.follower) this.syncReplayFrom(pane, pane.bars[pane.replay.index]);
    this.syncToolbar();
    this.panels?.onReplayChange?.();
  }
  onReplayBar(pane, bar) {
    if (this.settings.syncReplay && !pane.replay?.follower) this.syncReplayFrom(pane, bar);
    this.panels?.onReplayBar?.(pane, bar);
  }
  onReplayStop(pane) {
    for (const p of this.panes) if (p !== pane && p.replay?.follower) p.stopReplay();
    this.syncToolbar();
    this.panels?.onReplayChange?.();
  }

  // ---------- prices, alerts, status ----------
  onPrice(symbol, price) {
    this.prices[symbol] = price;
    for (const fn of this.priceListeners) fn(symbol, price);
  }

  listenAlerts() {
    const es = new EventSource("/api/events");
    es.addEventListener("alert", (m) => {
      const e = JSON.parse(m.data);
      this.toast(`Alert: ${e.text}`, "alert", 12000);
      this.beep();
      this.panels?.onAlertFired?.(e);
      this.refreshChartAlerts();
    });
  }

  beep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator(),
        g = ctx.createGain();
      o.connect(g);
      g.connect(ctx.destination);
      o.frequency.value = 880;
      g.gain.value = 0.08;
      o.start();
      o.stop(ctx.currentTime + 0.25);
    } catch {
      /* no audio */
    }
  }

  async checkHealth() {
    try {
      const h = await api.get("/api/health");
      const failing = Object.entries(h.providers || {})
        .filter(([, v]) => !v.ok)
        .map(([k]) => k);
      this.setStatus(
        failing.length ? "warn" : "ok",
        failing.length
          ? `Some sources are failing (${failing.join(", ")}); fallbacks are in use.`
          : this.guestMode
            ? "All data sources responding; chart changes are saved in this browser only."
            : "All data sources responding",
      );
    } catch {
      this.setStatus(
        "bad",
        this.guestMode
          ? "The public chart server is not responding."
          : "The local server is not responding. Is it still running?",
      );
    }
  }
  setStatus(level, title) {
    const el = $("#status");
    el.className = `status ${level}`;
    if (title) el.title = title;
  }

  toast(text, kind = "", ms = 3500) {
    if (kind !== "err" && kind !== "alert") return;
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = text;
    $("#toasts").appendChild(el);
    setTimeout(() => el.remove(), ms);
  }
}

function showAccountGate() {
  const gate = document.createElement("main");
  gate.className = "account-gate";
  gate.innerHTML = `
    <form class="account-card">
      <img class="account-logo" src="/quant-view-logo.png" alt="Quant View logo" width="64" height="64">
      <h1>Quant View</h1>
      <p class="account-hint" data-auth-hint>Sign in to open your private charts and saved work.</p>
      <label>Full name<input name="fullName" autocomplete="name" required minlength="2" maxlength="80"></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required minlength="12"><small class="account-password-hint hidden">Use at least 12 characters.</small></label>
      <p class="account-recovery-hint hidden">There is no password reset, so save your password somewhere safe.</p>
      <p class="account-error" role="alert"></p>
      <button class="btn primary" type="submit">Sign in</button>
      <button class="btn account-toggle" type="button">Create an account</button>
    </form>`;
  document.body.append(gate);
  const form = gate.querySelector("form");
  const password = form.elements.password;
  const submit = form.querySelector('[type="submit"]');
  const toggle = form.querySelector(".account-toggle");
  const error = form.querySelector(".account-error");
  const hint = form.querySelector("[data-auth-hint]");
  const passwordHint = form.querySelector(".account-password-hint");
  const recoveryHint = form.querySelector(".account-recovery-hint");
  let registering = false;
  toggle.onclick = () => {
    registering = !registering;
    submit.textContent = registering ? "Create account" : "Sign in";
    toggle.textContent = registering ? "I already have an account" : "Create an account";
    hint.textContent = registering
      ? "Create an account to save your charts and settings privately."
      : "Sign in to open your private charts and saved work.";
    password.autocomplete = registering ? "new-password" : "current-password";
    password.minLength = registering ? 12 : 1;
    passwordHint.classList.toggle("hidden", !registering);
    recoveryHint.classList.toggle("hidden", !registering);
    error.textContent = "";
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    error.textContent = "";
    submit.disabled = true;
    try {
      await api.post(
        registering ? "/api/auth/register" : "/api/auth/login",
        {
          fullName: form.elements.fullName.value,
          password: password.value,
        },
      );
      location.reload();
    } catch (e) {
      error.textContent = e.message;
    } finally {
      submit.disabled = false;
    }
  };
}

const app = new App();
window.app = app;
app.init().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML(
    "beforeend",
    `<div class="toast err" style="position:fixed;left:20px;bottom:20px">Startup failed: ${esc(e.message)}</div>`,
  );
});
