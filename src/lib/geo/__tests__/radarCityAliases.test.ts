/**
 * The radar's per-city lookup answers both spellings of a city, without folding the one alias pair two cities claim.
 *
 * Live, 23 Dec 2026, build `dbc877e3f4f3`: `/api/radar/jobs?city=bangalore` answered 400 UNKNOWN_CITY while
 * `?city=bengaluru` and `?city=blr` answered 200 with 25 rows. The registry already resolves all three - 'bangalore'
 * is an alias of the `blr` entry, whose canonical name is Bengaluru by the owner's 20 Dec call - but
 * `radarCityBucket` matched `id` or `name` only and never looked at aliases, even though the SQL predicate it
 * returns is built from them.
 *
 * The ambiguity rule matters as much as the alias rule: `gurgaon` and `gurugram` are listed as aliases by BOTH the
 * `gurugram` city and `delhi-ncr`. An alias-aware lookup that answered by array order would make the answer depend on
 * the registry's line order. It refuses instead, and says which cities claim the token.
 */
import { describe, expect, it } from "vitest";
import { radarCityBucket, resolveRadarCity } from "@/lib/geo/radarCityBucket";

describe("a city's other spelling reaches the same bucket", () => {
  it("answers 'bangalore' as the Bengaluru pin", () => {
    const resolved = resolveRadarCity("bangalore");
    expect(resolved.kind).toBe("city");
    if (resolved.kind !== "city") return;
    expect(resolved.bucket.id).toBe("blr");
    expect(resolved.bucket.name).toBe("Bengaluru");
    // The same predicate the canonical spelling produces, so the drawer lists the same rows either way.
    expect(resolved.bucket.orFilter).toBe(radarCityBucket("bengaluru")!.orFilter);
  });

  it("answers another alias too, so the fix is not written for one city", () => {
    const resolved = resolveRadarCity("sf");
    expect(resolved.kind).toBe("city");
    if (resolved.kind !== "city") return;
    expect(resolved.bucket.id).toBe("sf-bay");
  });
});

describe("a token two cities claim is refused, not guessed", () => {
  it("refuses 'gurgaon' and names both cities", () => {
    const resolved = resolveRadarCity("gurgaon");
    expect(resolved.kind).toBe("ambiguous");
    if (resolved.kind !== "ambiguous") return;
    expect(resolved.cities.map((c) => c.id).sort()).toEqual(["delhi-ncr", "gurugram"]);
    // And the bucket helper answers nothing for it: no caller can quietly get one of the two.
    expect(radarCityBucket("gurgaon")).toBeNull();
  });

  it("still answers the city's own id and name, which is what the pins send", () => {
    // Both clients send the registry id (JobRadarGlobe.tsx:578, cmGlobe/runtime.ts:296). A rule that refused an id
    // because another city also lists it as an alias would empty that pin's drawer.
    for (const token of ["gurugram", "Gurugram", "blr", "Bengaluru"]) {
      const resolved = resolveRadarCity(token);
      expect(resolved.kind, token).toBe("city");
    }
    const gurugram = resolveRadarCity("gurugram");
    if (gurugram.kind === "city") expect(gurugram.bucket.id).toBe("gurugram");
  });

  it("answers nothing for a token no city knows", () => {
    expect(resolveRadarCity("atlantis").kind).toBe("unknown");
    expect(radarCityBucket("atlantis")).toBeNull();
  });
});
