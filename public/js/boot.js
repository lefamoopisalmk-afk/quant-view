// Opened as a file, the browser blocks the chart library and the app's scripts, so nothing works.
// The chart library is served with the app.
if (location.protocol === "file:" || !window.LightweightCharts) {
  var chartBlocked = document.createElement("div");
  chartBlocked.id = "chartBlocked";
  chartBlocked.style.cssText = "position:fixed;left:50%;top:80px;transform:translateX(-50%);z-index:9999;max-width:480px;padding:14px 18px;border-radius:8px;background:#7a1f1f;color:#fff;font:14px/1.4 sans-serif";
  chartBlocked.textContent = location.protocol === "file:"
    ? "You opened this file directly, so the browser blocks the chart and the buttons. Close this tab. In the Quant View folder, double-click start.command (Mac) or start.bat (Windows), or run ./start.sh (Linux). It opens the app in your browser at a localhost address, usually http://localhost:3777."
    : "The chart library didn't load. Reload the page and check that the local app is running.";
  document.body.appendChild(chartBlocked);
}
