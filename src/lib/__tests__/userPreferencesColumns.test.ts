// DB sheet rank 72: the preferences read names its columns instead of selecting *, so a wide row never rides
// into the page. Since 11 Dec the whole row comes back in ONE read - five sequential reads of the same table
// per load put the feed behind four extra round trips - so this pin moved from "the one select literal" to
// "the union constant is exactly the columns the mappers read, and nothing selects *". The per-slice readers
// still exist as the fallback for an unmigrated schema, and they keep using the same constants.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const src = fs.readFileSync(path.resolve(__dirname, "../auth/session.ts"), "utf8");

function resolve(literal: string): string {
  return literal.slice(1, -1).replace(/\$\{([A-Z_]+)\}/g, (_m, name: string) => constValue(name));
}

function constValue(name: string): string {
  const m = new RegExp(`const ${name} =\\s*(\`[^\`]+\`|"[^"]+")`).exec(src);
  if (!m) throw new Error(`column constant ${name} not found in session.ts`);
  return resolve(m[1]);
}

function columns(list: string): string[] {
  return list.split(",").map((c) => c.trim()).filter(Boolean).sort();
}

function body(fn: string): string {
  const start = src.indexOf(`function ${fn}(`);
  if (start === -1) throw new Error(`function ${fn} not found in session.ts`);
  return src.slice(start, src.indexOf("\n}\n", start));
}

function fieldsRead(fn: string, prefix: string): string[] {
  const re = new RegExp(`${prefix}([a-z_]+)`, "g");
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(body(fn))) !== null) if (!out.includes(m[1])) out.push(m[1]);
  return out.sort();
}

describe("getUserPreferences column list (DB sheet rank 72)", () => {
  it("never selects *", () => {
    expect(/\.select\("\*"\)/.test(src)).toBe(false);
    expect(/\.select\(`\*`\)/.test(src)).toBe(false);
  });

  it("the one read is the union of the base row and every slice", () => {
    const one = columns(constValue("PREFERENCE_ONE_READ_COLUMNS"));
    const expected = columns(
      [
        constValue("PREFERENCE_BASE_COLUMNS"),
        constValue("FEED_CONSTRAINT_COLUMNS"),
        constValue("ADVANCED_COLUMNS"),
        constValue("INDUSTRY_COLUMNS"),
        constValue("PREFERENCE_EXCLUSION_COLUMNS"),
        // Included skills is its own slice on purpose: its own reader, its own writer, and a schema without the
        // column degrades only this list instead of reporting the whole advanced slice as missing.
        constValue("INCLUDED_SKILLS_COLUMNS"),
      ].join(",")
    );
    expect(one).toEqual(expected);
  });

  it("every field the mappers read is in the one read", () => {
    const one = new Set(columns(constValue("PREFERENCE_ONE_READ_COLUMNS")));
    const base = new Set(columns(constValue("PREFERENCE_BASE_COLUMNS")));
    for (const f of fieldsRead("mapBasePreferenceRow", "data\\.")) expect(base.has(f), `base column ${f}`).toBe(true);
    for (const fn of ["mapFeedConstraintColumns", "mapAdvancedColumns", "mapIndustryColumns", "mapPreferenceExclusionColumns"]) {
      for (const f of fieldsRead(fn, "row\\?\\.")) expect(one.has(f), `${fn} reads ${f}`).toBe(true);
    }
  });
});
