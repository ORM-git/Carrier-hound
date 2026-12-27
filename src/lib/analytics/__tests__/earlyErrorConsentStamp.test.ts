// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import { resolve } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readCookieConsent } from "@/lib/analytics/cookieConsent";

// The head script is a plain IIFE with no imports, so running the file that ships is the only way to test the thing
// that actually runs in the browser. It stamps each entry with consent-at-capture, and that stamp has to agree with
// readCookieConsent() exactly: if it reads more permissive the drain sends errors from before consent, and if it reads
// stricter it silently loses real ones. The real gate is the oracle here, not a copy of it.
const SCRIPT = readFileSync(resolve(process.cwd(), "public/early-errors.js"), "utf8");

beforeAll(() => {
  // The script keeps its own reference to the buffer it finds at load, so the array is created here and only ever
  // emptied afterwards - replacing it would leave the script writing into an array nobody reads.
  (window as any).__cmEarlyErrors = [];
  // Registered once: each run adds listeners, and a second set would put two entries in the buffer per dispatch.
  // `runInThisContext` rather than `new Function`: the shipped file is a plain IIFE and this runs exactly what the
  // browser runs, but the repo's static guard bans `new Function` and `eval` anywhere in src/, tests included.
  runInThisContext(SCRIPT);
});

beforeEach(() => {
  window.localStorage.clear();
  (window as any).__cmEarlyErrors.length = 0;
  (window as any).__cmEarlyErrorSink = undefined;
  (window as any).__cmEarlyErrorStop = undefined;
});

/** Fire one error at the head script and return the entry it buffered, stamp included. */
function captured(): any {
  (window as any).__cmEarlyErrors.length = 0;
  window.dispatchEvent(new ErrorEvent("error", { message: "boom" }));
  const buffered = (window as any).__cmEarlyErrors;
  expect(buffered, "the head script buffered the error").toHaveLength(1);
  return buffered[0];
}

const STORED: Array<[string, string | null]> = [
  ["nothing stored", null],
  ["the legacy raw true", "true"],
  ["the legacy raw false", "false"],
  ["the legacy JSON string", '"true"'],
  ["the versioned envelope", JSON.stringify({ v: 1, data: true })],
  ["the versioned refusal", JSON.stringify({ v: 1, data: false })],
  ["a non-boolean payload", JSON.stringify({ v: 1, data: "true" })],
  ["an envelope with no data field", JSON.stringify({ v: 1 })],
  ["a record from a newer build", JSON.stringify({ v: 2, data: true })],
  ["unparseable junk", "not json at all"],
];

describe("the head script's consent stamp agrees with the real gate", () => {
  it.each(STORED)("%s", (_label, stored) => {
    if (stored !== null) window.localStorage.setItem("cm_cookie_notice", stored);
    const gate = readCookieConsent();
    expect(captured().consent, `stamp for ${_label}`).toBe(gate);
  });

  it("stamps true once the visitor has agreed, so a later drain can send it", () => {
    window.localStorage.setItem("cm_cookie_notice", JSON.stringify({ v: 1, data: true }));
    expect(captured().consent).toBe(true);
  });
});
