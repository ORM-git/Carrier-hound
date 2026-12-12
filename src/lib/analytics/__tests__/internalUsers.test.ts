// The server-side internal-address list: the rule, the shape of the list, and the promise that no address in it is
// written down in plaintext (this repository is public).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  INTERNAL_EMAIL_DOMAINS,
  INTERNAL_EMAIL_SHA256,
  isInternalEmail,
  matchInternalEmail,
} from "../internalUsers.server";

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

describe("internal address list", () => {
  it("judges an address by our domain, however it is typed", async () => {
    for (const email of [
      "suryakant@careermonke.com",
      "SURYAKANT@CAREERMONKE.COM",
      "  someone@careermonke.com  ",
      "someone@mail.careermonke.com",
    ]) {
      expect(await isInternalEmail(email), email).toBe(true);
    }
  });

  it("keeps out addresses that only look like ours, and things that are not addresses", async () => {
    for (const email of [
      "customer@gmail.com",
      "notcareermonke.com@example.com",
      "someone@careermonke.com.evil.test",
      "someone@sub.gmail.com",
      "",
      null,
      undefined,
      "@careermonke.com",
      "careermonke.com",
    ]) {
      expect(await isInternalEmail(email as any), String(email)).toBe(false);
    }
  });

  it("matches a listed address by digest, and only a listed one", async () => {
    const listed = "someone@example.org";
    const digests = [await sha256Hex(listed)];
    expect(await matchInternalEmail(listed, [], digests)).toBe(true);
    expect(await matchInternalEmail("  SOMEONE@EXAMPLE.ORG  ", [], digests)).toBe(true);
    expect(await matchInternalEmail("someone.else@example.org", [], digests)).toBe(false);
  });

  it("carries no digest at all when the runtime cannot hash, rather than guessing", async () => {
    const original = globalThis.crypto;
    // @ts-expect-error - simulating a runtime without WebCrypto
    delete globalThis.crypto;
    try {
      expect(await matchInternalEmail("someone@example.org", [], ["whatever"])).toBe(false);
      // The domain rule needs no digest and still answers.
      expect(await matchInternalEmail("someone@careermonke.com", INTERNAL_EMAIL_DOMAINS, [])).toBe(true);
    } finally {
      Object.defineProperty(globalThis, "crypto", { value: original, configurable: true });
    }
  });

  it("holds the 23 addresses the PostHog internal/test email filter lists, as digests", () => {
    expect(INTERNAL_EMAIL_DOMAINS).toEqual(["careermonke.com"]);
    expect(INTERNAL_EMAIL_SHA256).toHaveLength(23);
    for (const d of INTERNAL_EMAIL_SHA256) expect(d).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(INTERNAL_EMAIL_SHA256).size).toBe(23);
  });

  it("the source carries no address in plaintext", () => {
    const source = readFileSync(join(process.cwd(), "src/lib/analytics/internalUsers.server.ts"), "utf8");
    expect(source).not.toMatch(/[a-z0-9._%+-]+@(gmail\.com|oliveridleymedia\.in)/i);
  });
});
