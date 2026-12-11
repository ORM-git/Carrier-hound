"use client";

import { useEffect } from "react";

/**
 * Catches client errors that never reach a React error boundary - notably
 * hydration mismatches React recovers from or throws outside a boundary,
 * and unhandled promise rejections - and reports them through the same
 * consent-gated reporter the boundaries use. Errors caught by a boundary do
 * not propagate to window "error", so nothing is reported twice. A short
 * dedupe window prevents a broken page from flooding the reporter.
 * Renders nothing.
 */

import { reportClientError } from "@/lib/monitoring/clientErrorReporter";

export { reportClientError };

export default function GlobalErrorReporter() {
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      reportClientError(event.error ?? event.message);
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      reportClientError(event.reason ?? new Error("Unhandled promise rejection"));
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}
