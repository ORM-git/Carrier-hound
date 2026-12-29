/* The earliest error catcher: runs from the document head, before the app bundle, with no dependencies.
   Buffers into window.__cmEarlyErrors and hands later entries to window.__cmEarlyErrorSink once the app installs one
   (see src/lib/analytics/earlyErrorSink.ts). If the page never gets far enough to flush, the buffer dies with the page -
   which is fine, because a missing app_ready is what says that visit happened. */
(function () {
  try {
    var MAX = 20;
    var CONSENT_KEY = "cm_cookie_notice";
    var buffer = (window.__cmEarlyErrors = window.__cmEarlyErrors || []);
    /* Consent is stamped at CAPTURE, not decided at drain (owner, 18 Dec 2026). phCapture reads consent at the moment
       it is called, so without this stamp a visitor who agreed at 900ms would have the errors captured at 200ms sent
       by a drain that ran at 1200ms - buffer-then-flush-after-consent, which is the thing the gate exists to prevent.
       This mirrors readCookieConsent()/readVersioned() exactly, because a stamp that disagreed with the gate would
       either lose real errors or send unconsented ones: the record is a versioned localStorage envelope {v, data}, a
       version-0 value migrates as raw true/"true", and a record written by a newer build reads as no consent. */
    function consentStamp() {
      try {
        var raw = window.localStorage.getItem(CONSENT_KEY);
        if (raw === null) return { consent: false, owner: null };
        var v = 0, data = raw, owner = null;
        try {
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && typeof parsed.v === "number" && "data" in parsed) {
            v = parsed.v; data = parsed.data;
            owner = typeof parsed.owner === "string" && parsed.owner ? parsed.owner : null;
          } else {
            data = parsed;
          }
        } catch (e) { data = raw; }
        if (v > 1) return { consent: false, owner: owner };
        if (v === 0) data = data === true || data === "true";
        return { consent: data === true, owner: owner };
      } catch (e) { return { consent: false, owner: null }; }
    }

    /* Both stamps come from one read, so a tab changing consent between them cannot misattribute it. */
    function consented() {
      return consentStamp().consent;
    }
    function send(entry) {
      // Once the app's own capture has taken over, the early path is done: it owns errors only until the buffer is
      // drained, so a post-load error is not recorded twice (once here, once by installErrorCapture).
      if (window.__cmEarlyErrorStop) return;
      var stamp = consentStamp();
      entry.consent = stamp.consent;
      entry.consentOwner = stamp.owner;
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
