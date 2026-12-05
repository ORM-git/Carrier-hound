/** Fixture tests for scripts/analysis/employer-fact-provenance.ts (row 30). Repo fixtures + synthetic corpus; no network. */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluate, extractorCorpus, resolveSnapshotField, SOURCE_FIELDS, type Employer } from "../../../scripts/analysis/employer-fact-provenance";

const ROOT = path.join(__dirname, "../../..");
const synthetic: Employer[] = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/analysis/fixtures/employer-fact-provenance-corpus.json"), "utf8")).employers;
const flagsOf = (r: ReturnType<typeof evaluate>, id: string) => r.findings.filter((f) => f.employerId === id).map((f) => `${f.factKey}:${f.flag}`).sort();
const only = (id: string) => evaluate(synthetic.filter((e) => e.employerId === id));

describe("row 30 employer fact provenance", () => {
  it("complete provenance (official page and wikidata) verifies every fact", () => {
    expect(only("complete")).toMatchObject({ facts: 6, verified: 6, findings: [] });
    expect(only("complete-wikidata")).toMatchObject({ facts: 2, verified: 2, snapshotChecked: 0, findings: [] });
  });

  it("missing provenance is flagged", () => {
    expect(flagsOf(only("missing"), "missing")).toEqual(["headquarters:missing_provenance"]);
    expect(flagsOf(only("incomplete"), "incomplete")).toEqual(["website:incomplete_provenance"]);
  });

  it("dangling source fields are flagged, including industry, which no extractor reads", () => {
    expect(flagsOf(only("dangling"), "dangling")).toEqual(["headquarters:dangling_source_field", "industry:dangling_source_field"]);
    expect(SOURCE_FIELDS.industry).toEqual([]);
  });

  it("a registered field must exist in the snapshot and state the value", () => {
    expect(flagsOf(only("snapshot-absent"), "snapshot-absent")).toEqual(["employee_count_range:source_field_not_in_snapshot"]);
    expect(flagsOf(only("value-mismatch"), "value-mismatch")).toEqual(["headquarters:value_not_stated_by_source"]);
    expect(flagsOf(only("orphan"), "orphan")).toEqual(["founded_year:orphan_provenance"]);
  });

  it("synthetic corpus totals are stable", () => {
    const r = evaluate(synthetic);
    expect({ facts: r.facts, verified: r.verified }).toEqual({ facts: 15, verified: 9 });
    expect(r.counts).toEqual({ missing_provenance: 1, incomplete_provenance: 1, no_source_field: 0, unregistered_fact_key: 0, dangling_source_field: 2,
      source_field_not_in_snapshot: 1, value_not_stated_by_source: 1, orphan_provenance: 1 });
  });
});

describe("today's extractor over scripts/fixtures/company-profile/official-pages.json", () => {
  const corpus = extractorCorpus(ROOT);
  it("stores page-level provenance only: every fact lacks a source field", () => {
    const r = evaluate(corpus);
    expect(r.facts).toBe(6);
    expect(r.counts.no_source_field).toBe(6);
    expect(r.verified).toBe(0);
  });

  it("with the fields the extractor actually read attached, every fixture fact verifies against the page's own JSON-LD", () => {
    const pages = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/fixtures/company-profile/official-pages.json"), "utf8"));
    const html: string = pages.affirm.html;
    const jsonld = JSON.parse(html.match(/<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/)![1])["@graph"];
    const meta = html.match(/name="description" content="([^"]*)"/)![1];
    const field: Record<string, string> = { website: "jsonld:Organization.url", overview: "jsonld:Organization.description", headquarters: "jsonld:Organization.headquarters",
      founded_year: "jsonld:Organization.foundingDate", linkedin_url: "jsonld:Organization.sameAs", twitter_url: "jsonld:Organization.sameAs" };
    const affirm = corpus.find((e) => e.employerId === "official-pages:affirm")!;
    const withFields: Employer = { ...affirm, provenance: affirm.provenance.map((p) => ({ ...p, sourceField: field[p.factKey] })), snapshot: { url: pages.affirm.pageUrl, jsonld, metaDescription: meta } };
    expect(evaluate([withFields])).toMatchObject({ facts: 6, verified: 6, snapshotChecked: 6, findings: [] });
  });
});

describe("honesty rule: no guessed values", () => {
  it("an absent snapshot field resolves to undefined, never a default", () => {
    const snap = { url: "u", jsonld: [{ "@type": "Organization", name: "A", headquarters: {} }], metaDescription: null };
    expect(resolveSnapshotField(snap, "jsonld:Organization.numberOfEmployees")).toBeUndefined();
    expect(resolveSnapshotField(snap, "html:meta[name=description]")).toBeUndefined();
    expect(resolveSnapshotField(snap, "jsonld:Organization.headquarters")).toEqual([""]);
    expect(resolveSnapshotField({ ...snap, jsonld: [] }, "jsonld:Organization.url")).toBeUndefined();
  });

  it("a fact with an empty source statement is flagged, not accepted", () => {
    const e: Employer = { employerId: "x", facts: { headquarters: { value: "Somewhere" } }, provenance: [{ factKey: "headquarters", sourceField: "jsonld:Organization.headquarters", sourceUrl: "u", sourceKind: "official_site", retrievedAt: "2026-01-01T00:00:00Z" }],
      snapshot: { url: "u", jsonld: [{ "@type": "Organization", headquarters: {} }] } };
    expect(evaluate([e]).counts.value_not_stated_by_source).toBe(1);
  });

  it("a fact key no extractor defines is flagged", () => {
    expect(evaluate([{ employerId: "x", facts: { ceo_mood: { value: "good" } }, provenance: [] }]).findings.map((f) => f.flag).sort()).toEqual(["missing_provenance", "unregistered_fact_key"]);
  });
});
