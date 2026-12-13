// Unit tests for the analytics taxonomy: the registry is the allowlist, the sanitizer is the gate, and
// the property builders never carry a person's own words. phCapture is mocked so nothing leaves the test.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ph = vi.hoisted(() => ({ phCapture: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

import {
  ANALYTICS_EVENTS,
  destinationHost,
  filterSignature,
  referrerDomain,
  sanitizeEventProps,
  searchQueryShape,
  track,
  type AnalyticsEventName,
} from "@/lib/analytics/taxonomy";

beforeEach(() => ph.phCapture.mockReset());

describe("track()", () => {
  it("sends a declared event with only its declared properties", () => {
    track("job_viewed", {
      job_id: "j-1",
      job_city: "Pune",
      // not declared for this event: must not reach PostHog
      resume_text: "my whole CV",
      email: "someone@example.com",
    });
    expect(ph.phCapture).toHaveBeenCalledTimes(1);
    const [name, props] = ph.phCapture.mock.calls[0];
    expect(name).toBe("job_viewed");
    expect(props).toEqual({ job_id: "j-1", job_city: "Pune" });
  });

  it("drops an undeclared event name instead of inventing a metric", () => {
    track("made_up_event" as AnalyticsEventName, { a: 1 });
    expect(ph.phCapture).not.toHaveBeenCalled();
  });

  it("calls through with no properties when every property was dropped", () => {
    track("logout", { anything: "ignored" });
    expect(ph.phCapture).toHaveBeenCalledWith("logout");
  });

  it("never throws, even when the capture path does", () => {
    ph.phCapture.mockImplementationOnce(() => {
      throw new Error("posthog exploded");
    });
    expect(() => track("login", {})).not.toThrow();
  });

  it("coerces nothing silently: a wrong type is dropped, not stringified", () => {
    track("job_viewed", { job_id: 42 as unknown as string, job_city: "Pune" });
    expect(ph.phCapture).toHaveBeenCalledWith("job_viewed", { job_city: "Pune" });
  });

  it("caps long strings and keeps only real entries of a string array", () => {
    const long = "x".repeat(500);
    const clean = sanitizeEventProps("search_submitted", {
      active_filter_keys: ["location", "", 5 as unknown as string, "level"],
      tab: long,
    });
    expect(clean.active_filter_keys).toEqual(["location", "level"]);
    expect((clean.tab as string).length).toBeLessThanOrEqual(200);
  });
});

describe("searchQueryShape()", () => {
  it("reports the shape of a query and never its words", () => {
    const shape = searchQueryShape('  "data engineer" AND remote -intern ');
    expect(shape.query_length).toBe(34);
    expect(shape.query_words).toBe(5);
    expect(shape.query_has_quotes).toBe(true);
    expect(shape.query_has_boolean_operators).toBe(true);
    expect(JSON.stringify(shape)).not.toContain("engineer");
    expect(Object.keys(shape).sort()).toEqual([
      "query_has_boolean_operators",
      "query_has_quotes",
      "query_length",
      "query_words",
    ]);
  });

  it("handles empty and missing queries without throwing", () => {
    expect(searchQueryShape("")).toEqual({
      query_length: 0,
      query_words: 0,
      query_has_quotes: false,
      query_has_boolean_operators: false,
    });
    expect(searchQueryShape(null).query_words).toBe(0);
    expect(searchQueryShape(undefined).query_length).toBe(0);
  });
});

describe("filterSignature()", () => {
  it("lists filter names only, never their values", () => {
    const signature = filterSignature({
      countryCode: "IN",
      location: "My private neighbourhood",
      level: "",
      excludedTitles: [],
      hidden: false,
      requiredYears: { mode: "inherit" },
    });
    // requiredYears is { mode: "inherit" } here: the control's way of saying "no explicit choice".
    expect(signature.active_filter_keys).toEqual(["countryCode", "location"]);
    expect(signature.active_filter_count).toBe(2);
    expect(JSON.stringify(signature)).not.toContain("private neighbourhood");
  });

  it("treats a missing or empty set as no filters", () => {
    expect(filterSignature(null)).toEqual({ active_filter_keys: [], active_filter_count: 0 });
    expect(filterSignature({})).toEqual({ active_filter_keys: [], active_filter_count: 0 });
  });
});

describe("destinationHost() and referrerDomain()", () => {
  it("returns a hostname for http(s) URLs only", () => {
    expect(destinationHost("https://Boards.Example.com/apply/9?x=1")).toBe("boards.example.com");
    expect(destinationHost("http://example.com")).toBe("example.com");
    expect(destinationHost("mailto:jobs@example.com")).toBeUndefined();
    expect(destinationHost("javascript:alert(1)")).toBeUndefined();
    expect(destinationHost("not a url")).toBeUndefined();
    expect(destinationHost(null)).toBeUndefined();
  });

  it("names a missing referrer as $direct", () => {
    expect(referrerDomain("https://www.bing.com/search?q=x")).toBe("www.bing.com");
    expect(referrerDomain("")).toBe("$direct");
    expect(referrerDomain(undefined)).toBe("$direct");
  });
});

// ---------------------------------------------------------------------------------------------------
// Coverage: the registry must describe events the code actually sends. This is the test that goes red
// when someone deletes a call site - the failure mode that produced three green-but-broken assertions.
// ---------------------------------------------------------------------------------------------------

const SRC = join(process.cwd(), "src");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "__tests__" || entry === "node_modules") continue;
      sourceFiles(full, out);
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

const sources = sourceFiles(SRC).map((path) => ({ path, text: readFileSync(path, "utf8") }));

/** Server-captured events (the billing facts) are sent by posthogServer, not by track(). */
const SERVER_CAPTURED: AnalyticsEventName[] = ["payment_completed", "payment_failed"];

describe("registry coverage", () => {
  const clientEvents = (Object.keys(ANALYTICS_EVENTS) as AnalyticsEventName[]).filter(
    (name) => !SERVER_CAPTURED.includes(name)
  );

  it.each(clientEvents)("%s has a call site in src", (name) => {
    const needle = `track("${name}"`;
    const hit = sources.find((file) => file.text.includes(needle));
    expect(
      hit,
      `no track("${name}") call site in src - the event would never be sent`
    ).toBeTruthy();
  });

  it.each(SERVER_CAPTURED)("%s is captured by the server module", (name) => {
    const server = sources.find((file) => file.path.endsWith("lib/analytics/posthogServer.ts"));
    expect(server?.text).toContain(`"${name}"`);
    // and a caller passes it, so the capture path is not dead code
    const caller = sources.find(
      (file) => file.path.includes("/api/billing/") && file.text.includes(`event: "${name}"`)
    );
    expect(caller, `nothing calls posthogServer with ${name}`).toBeTruthy();
  });

  it("every event declares at least a description, a moment and a property note", () => {
    for (const [name, spec] of Object.entries(ANALYTICS_EVENTS)) {
      expect(spec.description, name).toBeTruthy();
      expect(spec.fires, name).toBeTruthy();
      for (const [prop, propSpec] of Object.entries(spec.props)) {
        expect(propSpec.note, `${name}.${prop}`).toBeTruthy();
        expect(["string", "number", "boolean", "string_array"]).toContain(propSpec.type);
      }
    }
  });
});
