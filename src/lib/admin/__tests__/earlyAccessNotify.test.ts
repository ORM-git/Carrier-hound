// The approval notification used to be fire-and-forget: dispatchAppsScriptMail never throws, its result was dropped,
// and the catch around it was empty, so a refused secret and a working one both produced { ok: true, notify_skipped:
// false }. The first real approval after the Apps Script values were written to production is the only end-to-end
// proof we get, and it was invisible. These cells pin what the response now says, and that the approval itself still
// succeeds when the mail does not.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reported: unknown[] = [];
vi.mock("@/lib/monitoring/sentryErrorReporter", () => ({
  reportErrorToSentry: (err: unknown) => { reported.push(err); },
}));

import { approveEarlyAccessRequest } from "@/lib/admin/earlyAccess";

/** The three chains the approve path walks: approved precheck, approved upsert, emails update. */
const client = () => ({
  from: (_table: string) => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({ data: null, error: null }),
      upsert: async () => ({ error: null }),
      update: () => ({ eq: async () => ({ error: null }) }),
    };
    return chain;
  },
});

const ENV = ["EARLY_ACCESS_NOTIFY_EMAIL", "APPS_SCRIPT_MAIL_URL", "APPS_SCRIPT_MAIL_SECRET"] as const;
const saved: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;

beforeEach(() => {
  reported.length = 0;
  for (const k of ENV) saved[k] = process.env[k];
  process.env.EARLY_ACCESS_NOTIFY_EMAIL = "admin@example.com";
  process.env.APPS_SCRIPT_MAIL_URL = "https://script.example.invalid/mail";
  process.env.APPS_SCRIPT_MAIL_SECRET = "s3cret";
});
afterEach(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  globalThis.fetch = realFetch;
});

const approve = () =>
  approveEarlyAccessRequest({ adminEmail: "admin@example.com", targetEmail: "reader@example.com", customClient: client() });

describe("an approval whose notification was refused says so", () => {
  it("reports notify failed and sends it to Sentry, while the approval still succeeds", async () => {
    globalThis.fetch = (async () => new Response("forbidden", { status: 200 })) as any;
    const result = await approve();
    expect(result.ok, "the mail failing must not undo the approval").toBe(true);
    expect(result.status).toBe("approved");
    expect(result.notify_skipped, "the send was attempted, so it is not skipped").toBe(false);
    expect(result.notify, "a refused dispatch is not a clean approval").toBe("failed");
    expect(reported.length, "a failed dispatch reaches Sentry rather than a log line").toBe(1);
  });

  it("reports notify sent when the script answers ok", async () => {
    globalThis.fetch = (async () => new Response("ok", { status: 200 })) as any;
    const result = await approve();
    expect(result.notify).toBe("sent");
    expect(reported.length).toBe(0);
  });

  it("reports notify skipped, and nothing to Sentry, when the send was never attempted", async () => {
    delete process.env.APPS_SCRIPT_MAIL_URL;
    const result = await approve();
    expect(result.notify_skipped).toBe(true);
    expect(result.notify, "never attempted is its own answer, not a failure").toBe("skipped");
    expect(reported.length).toBe(0);
  });

  it("never puts the reply body in what it reports, even when the body quotes the recipient", async () => {
    // An Apps Script failure page is the likeliest thing to come back on the first real approval, and a Google error
    // document can quote the request it refused. The dispatcher's own rule is status words only; this cell pins it.
    const body = "Forbidden: the request for reader@example.com was refused by the script owner";
    globalThis.fetch = (async () => new Response(body, { status: 200 })) as any;
    const result = await approve();
    expect(result.notify).toBe("failed");
    const text = reported.map((e) => (e instanceof Error ? `${e.message} ${e.stack ?? ""}` : String(e))).join(" ");
    expect(text, "the recipient must not reach Sentry through the reply body").not.toContain("reader@example.com");
    expect(text).not.toContain("refused by the script owner");
    expect(text, "an unrecognised reply is reported as its own word").toContain("not delivered: error");
  });

  it("keeps a reply that is already one of the dispatcher's words", async () => {
    globalThis.fetch = (async () => new Response("invalid", { status: 200 })) as any;
    const result = await approve();
    expect(result.notify).toBe("failed");
    const text = reported.map((e) => (e instanceof Error ? e.message : String(e))).join(" ");
    expect(text).toContain("not delivered: invalid");
  });
});
