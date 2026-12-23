import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SINGLE_RESPONSE_SOURCES, isSingleResponseSource } from "../../../../scripts/adapters/singleResponseSources";

/**
 * The declaration that decides whether a board's one response counts as the whole board (23 Dec 2026).
 *
 * Completeness is the only verdict that authorizes the unseen expiry, so a source added here wrongly is a licence to
 * expire live jobs the response never mentioned - the Rippling shape, where a partial read expired 124 rows that were
 * still listed. The exclusions are therefore pinned as hard as the inclusions.
 */
describe("single-response declarations", () => {
  it("declares the adapters whose one request returns the whole board", () => {
    for (const type of ["ashby", "workable", "lever"]) expect(isSingleResponseSource(type), type).toBe(true);
    expect([...SINGLE_RESPONSE_SOURCES].sort()).toEqual(["ashby", "lever", "workable"]);
  });

  it("refuses the capped, truncated and paginated ones", () => {
    // remotive asks for ?limit=100; the three feeds are recent-item views; arbeitnow and icims paginate.
    for (const type of ["remotive", "remoteok", "weworkremotely", "teamtailor", "arbeitnow", "icims"]) {
      expect(isSingleResponseSource(type), type).toBe(false);
    }
  });

  it("refuses the unverified ones and anything unknown", () => {
    for (const type of ["personio", "breezy", "recruitee", "keka", "greenhouse", "", null, undefined]) {
      expect(isSingleResponseSource(type as any), String(type)).toBe(false);
    }
  });

  it("agrees with the Python lane on every provider it declares single-response", () => {
    // The bug this file was written for: the Python lane declared ashby and lever and the TS lane declared nothing, so
    // the same board was complete under one pipeline and no_pages under the other. Read the Python declaration rather
    // than trusting a copy of it here.
    const py = fs.readFileSync(path.join(process.cwd(), "scripts", "scraper", "offline_fetch_evidence.py"), "utf8");
    const block = py.slice(py.indexOf("PROVIDERS: dict"), py.indexOf("PROVIDERS: dict") + 4000);
    const declared = [...block.matchAll(/"([a-z0-9_]+)":\s*\{[^}]*"single_response":\s*True/g)].map((m) => m[1]);
    expect(declared.sort()).toEqual(["ashby", "lever"]);
    for (const provider of declared) expect(isSingleResponseSource(provider), provider).toBe(true);
  });

  it("is case and whitespace tolerant, because a config value is not a constant", () => {
    expect(isSingleResponseSource(" Ashby ")).toBe(true);
    expect(isSingleResponseSource("WORKABLE")).toBe(true);
  });
});
