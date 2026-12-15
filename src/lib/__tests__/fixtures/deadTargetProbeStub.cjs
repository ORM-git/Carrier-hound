/**
 * Test-only fetch stub for scripts/check-source-health.ts.
 *
 * The dead-target gate probes the vendor's own API (boards-api.greenhouse.io and friends) through politeFetch. A test
 * must not let that reach the network: it would be slow, it would depend on a board token that exists today, and it
 * would be a unit suite reading production. This preload answers every vendor-host request - including the robots.txt
 * lookup politeFetch makes first - with DEAD_TARGET_PROBE_STUB_STATUS, and passes every other request (the local
 * PostgREST fake in checkSourceHealthExit.test.ts) straight through to the real fetch.
 *
 * Loaded with `node -r`, so it runs before the script under test. With the variable unset it does nothing at all.
 */
const status = Number(process.env.DEAD_TARGET_PROBE_STUB_STATUS || "0");

if (status > 0) {
  const realFetch = globalThis.fetch;
  const VENDOR_HOST =
    /(^|\.)(boards-api\.greenhouse\.io|api\.ashbyhq\.com|api\.lever\.co|api\.smartrecruiters\.com|apply\.workable\.com|api\.manatal\.com|www\.comeet\.com|recruitee\.com|breezy\.hr|teamtailor\.com|bamboohr\.com|jobs\.personio\.de)$/i;

  globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input && input.url ? input.url : String(input);
    let host = "";
    try {
      host = new URL(url).host;
    } catch {
      host = "";
    }
    if (host && VENDOR_HOST.test(host)) {
      return Promise.resolve(new Response("", { status, statusText: `stub ${status}` }));
    }
    return realFetch(input, init);
  };
}
