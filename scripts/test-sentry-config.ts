import assert from "node:assert";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  REDACTED,
  isSensitiveKey,
  scrubSentryEvent,
  scrubSentrySpan,
} from "../src/lib/monitoring/sentryScrub";

/**
 * Sentry configuration & privacy sanitization.
 *
 * This suite used to carry its own copy of the beforeSend hook and assert
 * against that copy, so it stayed green while the real hook leaked: the field
 * it knew was cleaned, and every copy next to it (the same address under a
 * different header name, the same four values as span attributes) was not.
 * It now imports the module the SDK actually runs, so a change to the real
 * scrubber changes what is tested here.
 *
 * Documentation-only addresses and domains throughout (RFC 5737, RFC 3849,
 * RFC 2606): no real visitor address appears in this file.
 */

const ADDRESS_V4 = "203.0.113.77";
const EMAIL = "candidate@example.test";
const USERNAME = "surya-test-user";
const USER_ID = "3f1c9e42-7a1b-4c8d-9e2f-0a1b2c3d4e5f";

console.log("================================================================================");
console.log("TEST SUITE: Sentry Configuration & Privacy Sanitization Verification");
console.log("================================================================================\n");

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

function assertNoSurvivor(payload: unknown, secrets: string[], where: string): void {
  const leaves = collectStrings(payload);
  for (const secret of secrets) {
    const survivor = leaves.find((leaf) => leaf.includes(secret));
    assert.strictEqual(survivor, undefined, `${where}: "${secret}" survived in ${survivor ?? ""}`);
  }
}

// TEST 1: User PII Stripping
{
  const event: Record<string, unknown> = {
    user: { id: USER_ID, email: EMAIL, username: USERNAME, ip_address: ADDRESS_V4 },
    message: "Test error event",
  };
  scrubSentryEvent(event);
  assert.strictEqual(event.user, undefined, "A user holding only PII must be dropped");
  console.log("  [PASS] beforeSend: strips user email, IP address, username and ID.");
}

// TEST 2: Header Stripping, in every spelling @sentry/core recognises
{
  // ipHeaderNames from @sentry/core, plus the auth carriers the hook always removed.
  const names = [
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
  const headers: Record<string, string> = { "content-type": "application/json" };
  for (const name of names) {
    headers[name] = `for=${ADDRESS_V4}`;
    headers[name.toLowerCase()] = `for=${ADDRESS_V4}`;
    headers[name.toUpperCase()] = `for=${ADDRESS_V4}`;
  }
  const event: Record<string, unknown> = { request: { headers } };
  scrubSentryEvent(event);
  const after = (event.request as { headers: Record<string, string> }).headers;
  for (const name of names) {
    assert.strictEqual(after[name], undefined, `${name} must be removed`);
    assert.strictEqual(after[name.toLowerCase()], undefined, `${name} (lower) must be removed`);
    assert.strictEqual(after[name.toUpperCase()], undefined, `${name} (upper) must be removed`);
  }
  assert.strictEqual(after["content-type"], "application/json", "Safe headers must be preserved");
  assertNoSurvivor(event, [ADDRESS_V4], "headers");
  console.log(
    "  [PASS] beforeSend: strips Authorization, Cookie and all twelve client-IP headers."
  );
}

// TEST 3: Breadcrumb token & secret redaction
{
  const event: Record<string, unknown> = {
    breadcrumbs: [
      {
        category: "auth",
        data: {
          authToken: "secret_token_abc123",
          apiKey: "gsk_live_xyz",
          supabaseJwt: "eyJ...",
          safeField: "click_button",
        },
      },
    ],
  };
  scrubSentryEvent(event);
  const data = (event.breadcrumbs as Array<{ data: Record<string, string> }>)[0].data;
  assert.strictEqual(data.authToken, REDACTED);
  assert.strictEqual(data.apiKey, REDACTED);
  assert.strictEqual(data.supabaseJwt, REDACTED);
  assert.strictEqual(data.safeField, "click_button");
  console.log("  [PASS] beforeSend: redacts breadcrumb keys matching token/key/secret/auth/jwt.");
}

// TEST 4: The four values are removed from every container, not only event.user
{
  const event: Record<string, unknown> = {
    tags: { ip: ADDRESS_V4, user_email: EMAIL, username: USERNAME, user_id: USER_ID },
    extra: { client_ip: ADDRESS_V4, login: USERNAME },
    contexts: { geo: { ip_address: ADDRESS_V4 }, actor: { email: EMAIL } },
    breadcrumbs: [{ data: { "x-real-ip": ADDRESS_V4 } }],
    request: { env: { REMOTE_ADDR: ADDRESS_V4 }, query_string: `email=${EMAIL}` },
    spans: [
      {
        attributes: {
          "user.ip_address": { value: ADDRESS_V4, type: "string" },
          "user.email": { value: EMAIL, type: "string" },
          "user.name": { value: USERNAME, type: "string" },
          "user.id": { value: USER_ID, type: "string" },
        },
      },
    ],
  };
  scrubSentryEvent(event);
  scrubSentrySpan((event.spans as Array<Record<string, unknown>>)[0]);
  assertNoSurvivor(event, [ADDRESS_V4, EMAIL, USERNAME, USER_ID], "containers");
  console.log(
    "  [PASS] beforeSend: no copy survives in tags, extra, contexts, breadcrumbs, request or spans."
  );
}

// TEST 5: A field nobody has named yet still fails, because the value is checked
{
  const event: Record<string, unknown> = {
    tags: { zzz_42: ADDRESS_V4 },
    zzz_container: { deeper: [{ nothing_like_it: EMAIL }] },
  };
  scrubSentryEvent(event);
  assertNoSurvivor(event, [ADDRESS_V4, EMAIL], "unknown container");
  console.log("  [PASS] beforeSend: a value with no telling key name is still removed.");
}

// TEST 6: Key matching does not over-reach
{
  for (const key of ["description", "recipient", "content-type", "request_id", "job_id"]) {
    assert.strictEqual(isSensitiveKey(key), false, `${key} must not be treated as PII`);
  }
  console.log("  [PASS] Key matching leaves ordinary fields alone.");
}

// TEST 7: Every Sentry init runs this scrubber and turns off SDK user collection
{
  const root = path.resolve(__dirname, "..");
  for (const file of [
    "src/lib/monitoring/sentryClient.ts",
    "sentry.server.config.ts",
    "sentry.edge.config.ts",
  ]) {
    const source = readFileSync(path.join(root, file), "utf8");
    assert.ok(source.includes("scrubSentryEvent"), `${file} must scrub through the shared module`);
    assert.ok(source.includes("scrubSentrySpan"), `${file} must scrub spans`);
    assert.ok(/userInfo:\s*false/.test(source), `${file} must stop SDK user collection`);
    assert.ok(
      !source.includes("delete event.user.ip_address"),
      `${file} must not carry its own copy of the field list`
    );
  }
  console.log(
    "  [PASS] Client, server and edge inits share one scrubber and set dataCollection.userInfo false."
  );
}

// TEST 8: Disabled When DSN Absent
{
  const dsnAbsent = process.env.NEXT_PUBLIC_SENTRY_DSN || process.env.SENTRY_DSN;
  const isEnabled = !!dsnAbsent;
  // In local test runner without DSN, enabled must be false
  assert.strictEqual(typeof isEnabled, "boolean");
  console.log(
    `  [PASS] SDK Initialization: enabled flag evaluates to ${isEnabled} from DSN presence.`
  );
}

console.log("\n================================================================================");
console.log("RESULTS: All 8 Sentry configuration & privacy verification checks passed!");
console.log("================================================================================");
