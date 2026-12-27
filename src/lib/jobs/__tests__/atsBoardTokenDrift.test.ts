/**
 * The generated token string must equal what the registry says, always.
 *
 * data/ats-company-registry.json is the source of truth for which employer boards exist, and it is read by
 * ingest scripts. The client cannot carry the JSON (65 KB of objects for two fields), so applyDestination
 * reads src/lib/jobs/atsBoardTokens.ts instead. This cell is the only thing keeping the two in step: if a
 * board is added to the registry and the generated string is not refreshed, this fails rather than the app
 * quietly calling a real employer board "unverified".
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ATS_BOARD_TOKENS } from "../atsBoardTokens";

describe("ATS board tokens match the registry", () => {
  it("is exactly the registry's ats:token pairs, sorted and deduped", () => {
    const registryPath = path.join(process.cwd(), "data", "ats-company-registry.json");
    const registry = JSON.parse(readFileSync(registryPath, "utf8")) as Array<{ ats?: string; token?: string }>;
    const expected = Array.from(
      new Set(
        registry
          .filter((entry) => entry.ats && entry.token)
          .map((entry) => `${entry.ats}:${entry.token!.toLowerCase()}`),
      ),
    ).sort();

    expect(ATS_BOARD_TOKENS.split(",")).toEqual(expected);
  });
});
