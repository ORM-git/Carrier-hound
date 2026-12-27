/**
 * The scrubber's guarantee, tested by value rather than by field name.
 *
 * The bug this file exists for: the old hook deleted `event.user.ip_address`
 * and left the same address sitting in a tag next to it. A test that only
 * asserted "the ip field is gone" would have passed the whole time. So these
 * assertions plant the four values the hook means to remove in every container
 * an event has, under the names the code knows and under names it has never
 * heard of, and then require that no leaf of the scrubbed payload still
 * contains any of them.
 *
 * That is why a tag named `ip` appearing tomorrow fails the suite: the value is
 * checked wherever it lands, not just in the field the hook was written for.
 *
 * Every address and address-shaped value here is documentation-only (RFC 5737
 * 203.0.113.0/24, RFC 3849 2001:db8::/32, RFC 2606 .test).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  REDACTED,
  isSensitiveKey,
  redactString,
  scrubSentryEvent,
  scrubSentrySpan,
} from "@/lib/monitoring/sentryScrub";

const ADDRESS_V4 = "203.0.113.77";
const ADDRESS_V6 = "2001:db8::42";
const EMAIL = "candidate@example.test";
const USERNAME = "surya-test-user";
const USER_ID = "3f1c9e42-7a1b-4c8d-9e2f-0a1b2c3d4e5f";

/** Every string anywhere in the payload, keys excluded. */
function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return out;
  }
  if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value as Record<string, unknown>)) collectStrings(item, out);
  }
  return out;
}

function expectNoSurvivor(payload: unknown, secrets: string[]): void {
  const leaves = collectStrings(payload);
  for (const secret of secrets) {
    const survivor = leaves.find((leaf) => leaf.includes(secret));
    expect(survivor, `"${secret}" survived in: ${survivor ?? ""}`).toBeUndefined();
  }
}

/**
 * One event with `key`/`value` in every container an event can carry, plus a
 * container the scrubber has no knowledge of at all.
 */
function plantEverywhere(
  key: string,
  value: string,
  embedInText: boolean
): Record<string, unknown> {
  const reported = embedInText ? `reported ${value}` : "reported a failure";
  const failure = embedInText ? `failed for ${value}` : "failed for one request";
  return {
    event_id: "0f9a2b7c8d1e4f3a9b6c5d4e3f2a1b0c",
    timestamp: 1_765_000_000,
    platform: "javascript",
    level: "error",
    transaction: "/jobs",
    sdk: { name: "sentry.javascript.nextjs", version: "11.10.0" },
    user: { [key]: value },
    tags: { request_id: "req-abc12345", [key]: value },
    extra: { [key]: value },
    contexts: { [key]: value, geo: { [key]: value } },
    breadcrumbs: [{ category: "console", message: reported, data: { [key]: value } }],
    request: {
      url: `https://cm.test/api/jobs?${key}=${value}`,
      query_string: `${key}=${value}`,
      headers: { "content-type": "application/json", [key]: value },
      env: { [key]: value },
      data: { [key]: value },
    },
    spans: [{ span_id: "b".repeat(16), attributes: { [key]: { value, type: "string" } } }],
    exception: {
      values: [
        {
          type: "Error",
          value: failure,
          stacktrace: { frames: [{ filename: "src/app/api/jobs/route.ts", lineno: 41 }] },
        },
      ],
    },
    // The next field to leak, standing in for itself: nothing about this name
    // says "address", "email" or "user", so only the value can catch it. The
    // bare list entry is a value with no key at all to match on.
    zzz_unknown_container: {
      nested: { [key]: value },
      ...(embedInText ? { list: [value] } : {}),
    },
  };
}

const CASES: Array<{ kind: string; value: string; keys: string[]; embedInText?: boolean }> = [
  {
    kind: "client address",
    value: ADDRESS_V4,
    keys: [
      "ip",
      "ip_address",
      "client_ip",
      "remote_addr",
      "addr",
      "x-real-ip",
      "CF-Connecting-IP",
      "Forwarded",
      "X-Vercel-Forwarded-For",
      "True-Client-Ip",
      "x_client_ip",
      "sourceIp",
    ],
  },
  {
    kind: "client address (v6)",
    value: ADDRESS_V6,
    keys: ["ip", "ipv6", "x-forwarded-for", "zzz_field"],
  },
  {
    kind: "email address",
    value: EMAIL,
    keys: ["email", "user_email", "contact_mail", "emailAddress", "actorEmail", "zzz_field"],
  },
  {
    kind: "username",
    value: USERNAME,
    keys: ["username", "user_name", "login", "handle", "nickname", "screen_name"],
    // A username is just a word: it has no shape, so free text is left alone.
    embedInText: false,
  },
  {
    kind: "user id",
    value: USER_ID,
    keys: ["user_id", "userId", "uid", "supabase_user_id", "zzz_field"],
  },
];

describe("the four things the hook means to remove never survive anywhere", () => {
  for (const testCase of CASES) {
    for (const key of testCase.keys) {
      it(`${testCase.kind} under "${key}"`, () => {
        const event = plantEverywhere(key, testCase.value, testCase.embedInText !== false);
        scrubSentryEvent(event);
        expectNoSurvivor(event, [testCase.value]);
      });
    }
  }
});

describe("a copy under a name nobody anticipated", () => {
  it("is removed because the value is an address, not because the name is known", () => {
    const event = {
      tags: { zzz_42: ADDRESS_V4 },
      extra: { nothing_like_it: EMAIL },
      zzz_container: { deeper: [{ no_hint_here: USER_ID }, ADDRESS_V6] },
      message: `retry from ${ADDRESS_V4} for ${EMAIL}`,
    };
    scrubSentryEvent(event);
    expectNoSurvivor(event, [ADDRESS_V4, ADDRESS_V6, EMAIL, USER_ID]);
  });

  it("is removed from a value that travelled inside a longer string", () => {
    // The shared rate limiter puts its key in the alert text: ai:ip:<address>.
    expect(redactString(`[RATE-LIMIT] key 'ai:ip:${ADDRESS_V4}' failed`)).toBe(
      "[RATE-LIMIT] key 'ai:ip:[REDACTED]' failed"
    );
  });
});

describe("request headers", () => {
  // Every name @sentry/core's ipHeaderNames recognises, plus the auth carriers.
  const NAMES = [
    "X-Client-IP",
    "X-Forwarded-For",
    "Fly-Client-IP",
    "CF-Connecting-IP",
    "Fastly-Client-Ip",
    "True-Client-Ip",
    "X-Real-IP",
    "X-Cluster-Client-IP",
    "X-Forwarded",
    "Forwarded-For",
    "Forwarded",
    "X-Vercel-Forwarded-For",
    "authorization",
    "cookie",
  ];

  for (const name of NAMES) {
    it(`deletes ${name} in the spelling the SDK uses and in lower case`, () => {
      const event: Record<string, unknown> = {
        request: {
          headers: {
            "content-type": "application/json",
            [name]: `for=${ADDRESS_V4}`,
            [name.toLowerCase()]: `for=${ADDRESS_V4}`,
            [name.toUpperCase()]: `for=${ADDRESS_V4}`,
          },
        },
      };
      scrubSentryEvent(event);
      const headers = (event.request as { headers: Record<string, string> }).headers;
      expect(Object.keys(headers).map((key) => key.toLowerCase())).not.toContain(
        name.toLowerCase()
      );
      expect(headers["content-type"]).toBe("application/json");
      expectNoSurvivor(event, [ADDRESS_V4]);
    });
  }

  it("keeps an innocent header but scrubs an address inside its value", () => {
    const event: Record<string, unknown> = {
      request: { headers: { "x-debug-source": `edge ${ADDRESS_V4}` } },
    };
    scrubSentryEvent(event);
    const headers = (event.request as { headers: Record<string, string> }).headers;
    expect(headers["x-debug-source"]).toBe(`edge ${REDACTED}`);
  });
});

describe("spans", () => {
  it("scrubs the user.* semantic attributes beforeSend never sees", () => {
    const span = {
      trace_id: "a".repeat(32),
      span_id: "b".repeat(16),
      name: "GET /api/jobs",
      start_timestamp: 1_765_000_000,
      status: "ok",
      is_segment: true,
      attributes: {
        "user.ip_address": { value: ADDRESS_V4, type: "string" },
        "user.email": { value: EMAIL, type: "string" },
        "user.name": { value: USERNAME, type: "string" },
        "user.id": { value: USER_ID, type: "string" },
        "http.request.method": { value: "GET", type: "string" },
      },
    };
    scrubSentrySpan(span);
    expectNoSurvivor(span, [ADDRESS_V4, EMAIL, USERNAME, USER_ID]);
    // Shape is preserved so the span is still a span.
    expect(span.attributes["user.ip_address"]).toEqual({ value: REDACTED, type: "string" });
    expect(span.attributes["http.request.method"]).toEqual({ value: "GET", type: "string" });
    expect(span.trace_id).toBe("a".repeat(32));
    expect(span.span_id).toBe("b".repeat(16));
  });
});

describe("what must survive", () => {
  it("keeps the event's identity and the parts a reader needs", () => {
    const event: Record<string, unknown> = {
      event_id: "0f9a2b7c8d1e4f3a9b6c5d4e3f2a1b0c",
      timestamp: 1_765_000_000,
      platform: "javascript",
      level: "error",
      transaction: "/jobs",
      release: "8dbd189",
      sdk: { name: "sentry.javascript.nextjs", version: "11.10.0" },
      message: "Cannot read properties of undefined (reading 'map')",
      tags: { request_id: "req-abc12345", cron: "ingest" },
      breadcrumbs: [{ category: "navigation", data: { safeField: "click_button" } }],
      exception: {
        values: [
          {
            type: "TypeError",
            value: "Cannot read properties of undefined",
            stacktrace: { frames: [{ filename: "src/app/jobs/page.tsx", lineno: 41, colno: 7 }] },
          },
        ],
      },
    };
    const before = JSON.parse(JSON.stringify(event));
    scrubSentryEvent(event);
    expect(event).toEqual(before);
  });

  it("keeps a timestamp and a version that only look numeric", () => {
    expect(redactString("12:30:45")).toBe("12:30:45");
    expect(redactString("11.10.0")).toBe("11.10.0");
    expect(redactString("2026-12-17T13:57:28Z")).toBe("2026-12-17T13:57:28Z");
  });

  it("keeps a query parameter that is not one of the four", () => {
    const event: Record<string, unknown> = {
      request: { url: "https://cm.test/jobs?page=2&q=react" },
    };
    scrubSentryEvent(event);
    expect((event.request as { url: string }).url).toBe("https://cm.test/jobs?page=2&q=react");
  });
});

describe("user objects", () => {
  it("drops a user that held nothing but the four fields", () => {
    const event: Record<string, unknown> = {
      user: { id: USER_ID, email: EMAIL, username: USERNAME, ip_address: ADDRESS_V4 },
    };
    scrubSentryEvent(event);
    expect(event.user).toBeUndefined();
  });

  it("keeps a user that still holds something else", () => {
    const event: Record<string, unknown> = {
      user: { id: USER_ID, geo: { country_code: "IN" } },
    };
    scrubSentryEvent(event);
    expect(event.user).toEqual({ geo: { country_code: "IN" } });
  });
});

describe("key matching", () => {
  it("recognises the four fields under the spellings they travel under", () => {
    for (const key of ["ip", "ip_address", "X-Forwarded-For", "userEmail", "user_name", "uid"]) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
  });

  it("does not treat ordinary words containing 'ip' or 'id' as sensitive", () => {
    for (const key of [
      "description",
      "recipient",
      "script",
      "content-type",
      "request_id",
      "job_id",
    ]) {
      expect(isSensitiveKey(key), key).toBe(false);
    }
  });
});

describe("every Sentry init uses this scrubber", () => {
  const ROOT = path.resolve(__dirname, "../../../..");
  const INITS = [
    "src/lib/monitoring/sentryClient.ts",
    "sentry.server.config.ts",
    "sentry.edge.config.ts",
  ];

  for (const file of INITS) {
    it(`${file} scrubs through the shared module`, () => {
      const source = readFileSync(path.join(ROOT, file), "utf8");
      expect(source).toContain("scrubSentryEvent");
      expect(source).toContain("scrubSentrySpan");
      // The failure shape this patch removes: a local copy of the field list.
      expect(source).not.toContain("delete event.user.ip_address");
      expect(source).not.toContain('headers["x-forwarded-for"]');
      expect(source).toMatch(/userInfo:\s*false/);
    });
  }
});
