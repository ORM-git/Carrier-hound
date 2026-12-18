/* The earliest error catcher: runs from the document head, before the app bundle, with no dependencies.
   Buffers into window.__cmEarlyErrors and hands later entries to window.__cmEarlyErrorSink once the app installs one
   (see src/lib/analytics/earlyErrorSink.ts). If the page never gets far enough to flush, the buffer dies with the page -
   which is fine, because a missing app_ready is what says that visit happened. */
(function () {
  try {
    var MAX = 20;
    var buffer = (window.__cmEarlyErrors = window.__cmEarlyErrors || []);
    function send(entry) {
      // Once the app's own capture has taken over, the early path is done: it owns errors only until the buffer is
      // drained, so a post-load error is not recorded twice (once here, once by installErrorCapture).
      if (window.__cmEarlyErrorStop) return;
      if (typeof window.__cmEarlyErrorSink === "function") {
        try { window.__cmEarlyErrorSink(entry); return; } catch (e) {}
      }
      if (buffer.length < MAX) buffer.push(entry);
    }
    window.addEventListener("error", function (event) {
      var target = event && event.target;
      if (target && target.tagName === "SCRIPT") {
        send({ error_name: "ScriptLoadError", error_message: String(target.src || "inline").slice(0, 200), route: location.pathname });
        return;
      }
      var err = (event && event.error) || {};
      send({ error_name: String(err.name || "Error").slice(0, 80), error_message: String(err.message || (event && event.message) || "").slice(0, 200), route: location.pathname });
    }, true);
    window.addEventListener("unhandledrejection", function (event) {
      var reason = (event && event.reason) || {};
      send({ error_name: String(reason.name || "UnhandledRejection").slice(0, 80), error_message: String(reason.message || reason || "").slice(0, 200), route: location.pathname });
    });
  } catch (e) {}
})();
