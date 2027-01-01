/**
 * Characterization tests for the 7 owner questions raised in PR #1081 (docs/payments-flow-map.md, section 5).
 * Row 5. They pin what the code does TODAY so a future change shows up as a red test. They answer nothing and
 * fix nothing. Fully mocked: no network (fetchFn throws), no real keys, no live payment, SQL is never executed.
 * Run: npx vitest run --config tests/payments/vitest.config.ts
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const h = vi.hoisted(() => ({
  entitlementRow: null as any,
  dunningSpy: null as any,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({ data: h.entitlementRow, error: null }),
    };
    return { from: () => chain };
  },
}));

vi.mock("@/lib/events/failedEvents", () => ({ recordFailedEvent: async () => ({ ok: true }) }));
// Spy on the dunning entry point; if any webhook path ever calls it, q1 goes red.
vi.mock("../../src/lib/billing/dunning", () => ({
  processFailedRenewalDunning: (...args: any[]) => h.dunningSpy(...args),
}));
vi.mock("@/lib/billing/dunning", () => ({
  processFailedRenewalDunning: (...args: any[]) => h.dunningSpy(...args),
}));
// The one notice path a declined renewal is allowed to take (card #4444). Mocked here so q1 can assert that the
// webhook ASKS for the notice without letting it reach a database.
vi.mock("@/lib/billing/failedRenewalNotice", () => ({
  queueFailedRenewalNotice: (...args: any[]) => h.dunningSpy(...args),
}));

import { POST as handleNextWebhook } from "../../src/app/api/billing/razorpay/webhook/route";
import { getServerEntitlement } from "../../src/lib/billing/serverEntitlement";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
const TS = /\.(ts|tsx)$/;
/** Repo-relative files under `dirs` (skipping __tests__ and node_modules) whose name matches `ext` and text matches `re`. */
function scan(dirs: string[], ext: RegExp, re: RegExp): string[] {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name !== "__tests__" && ent.name !== "node_modules") walk(rel);
      } else if (ext.test(ent.name) && re.test(read(rel))) hits.push(rel);
    }
  };
  dirs.forEach(walk);
  return hits.sort();
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The Netlify handler is deleted; this path is kept only so the q6 case can assert it no longer exists.
const NETLIFY_WEBHOOK = "netlify/functions/billing-razorpay-webhook.ts";
const EDGE_WEBHOOK = "src/app/api/billing/razorpay/webhook/route.ts";

const SECRET = "whsec_characterization_not_a_real_secret";
const NOW = new Date("2026-12-03T06:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

function fakeAdmin(rpcImpl: (name: string, args: any) => any) {
  const webhookEvents = new Map<string, any>();
  const webhookEventReads: string[] = [];
  const writes: { table: string; op: string; row: any; data?: any[] | null }[] = [];
  const rpc = vi.fn(async (name: string, args: any) => ({ data: rpcImpl(name, args), error: null }));
  const from = (table: string) => {
    const filters: Record<string, any> = {};
    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => ((filters[col] = val), chain),
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => {
        if (table === "webhook_events") webhookEventReads.push(filters.event_id);
        return { data: table === "webhook_events" ? webhookEvents.get(filters.event_id) ?? null : null, error: null };
      },
      upsert: async (row: any) => {
        if (table === "webhook_events") webhookEvents.set(row.event_id, row);
        writes.push({ table, op: "upsert", row });
        return { error: null };
      },
      insert: (row: any, options?: { ignoreDuplicates?: boolean }) => {
        // Same two behaviours as the real table: a plain insert of a taken id errors, and the route's atomic
        // claim - `insert(..., { ignoreDuplicates: true }).select("event_id")` - answers one row when it won
        // and [] when the id was already claimed. The [] is what marks a duplicate, so a double that cannot
        // produce it cannot exercise the branch (#3545).
        const dup = table === "webhook_events" && webhookEvents.has(row.event_id);
        const error = dup && !options?.ignoreDuplicates ? { code: "23505", message: "duplicate key" } : null;
        if (!dup && table === "webhook_events") webhookEvents.set(row.event_id, row);
        const result: { data: any[] | null; error: any } = {
          data: error ? null : dup ? [] : [{ event_id: row.event_id }],
          error,
        };
        // `data` rides with the attempt: one row means this delivery took the claim, [] means it lost it.
        writes.push({ table, op: "insert", row, data: result.data });
        const inserted: any = {
          select: () => inserted,
          maybeSingle: async () => ({ data: (result.data ?? [])[0] ?? null, error: result.error }),
          then: (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject),
        };
        return inserted;
      },
      update: (row: any) => (writes.push({ table, op: "update", row }), chain),
      // The claim is released with delete().eq() when a delivery fails; without it the release throws and the
      // claim is never given back.
      delete: () => ({
        eq: async (col: string, val: any) => {
          if (table === "webhook_events" && col === "event_id") webhookEvents.delete(val);
          return { data: null, error: null };
        },
      }),
    };
    return chain;
  };
  return { client: { from, rpc }, rpc, writes, webhookEvents, webhookEventReads };
}

function makeHandler(rpcImpl: (name: string, args: any) => any) {
  const db = fakeAdmin(rpcImpl);
  // The live route, not the retired Netlify function: production is Cloudflare Pages and the Netlify host serves the
  // static export only, so every function path 404s there. Same event-in / { statusCode, body }-out shape the pack
  // already uses, so the cases below did not move.
  const handler = async (event: any) => {
    const req = new Request("http://localhost:3000/api/billing/razorpay/webhook", {
      method: event.httpMethod || "POST",
      headers: event.headers,
      body: event.body,
    });
    (req as any).__testDeps = {
      getSupabaseAdmin: () => db.client,
      verifyUserNotBanned: async () => ({ isBlocked: false }),
      fetchFn: async () => {
        throw new Error("network is not allowed in this pack");
      },
    };
    const res = await handleNextWebhook(req);
    return { statusCode: res.status, body: await res.text(), headers: Object.fromEntries(res.headers) };
  };
  return { handler, db };
}

function post(body: object) {
  const raw = JSON.stringify(body);
  const sig = crypto.createHmac("sha256", SECRET).update(raw).digest("hex");
  return { httpMethod: "POST", headers: { "x-razorpay-signature": sig }, body: raw };
}

const subEvent = (event: string, id: string, extra: any = {}) => ({
  id,
  event,
  created_at: Math.floor(NOW.getTime() / 1000),
  payload: { subscription: { entity: { id: "sub_CHAR1", status: "active" } }, ...extra },
});

const activated = (id: string) =>
  subEvent("subscription.activated", id, {
    payment: { entity: { id: "pay_CHAR1", amount: 39900, currency: "INR", subscription_id: "sub_CHAR1" } },
  });

const lifecycleRpc = (fields: any) => (name: string, args: any) =>
  name === "handle_subscription_lifecycle_event"
    ? { success: true, applied: true, event_type: args.p_event_type, subscription_id: args.p_razorpay_subscription_id, ...fields }
    : { success: false, code: "UNEXPECTED_RPC" };

async function entitlementFor(row: any, at: Date = NOW) {
  h.entitlementRow = row;
  vi.setSystemTime(at);
  return getServerEntitlement("user_char_1");
}

/** Every distinct "subscription.* / payment.* / order.* / refund.*" string literal in a source file. */
const eventLiterals = (src: string) =>
  Array.from(new Set(Array.from(src.matchAll(/["'`]((?:subscription|payment|order|refund)\.[a-z_]+)["'`]/g), (m) => m[1]))).sort();

describe("payments characterization: owner questions from PR #1081 (current behaviour, unanswered)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    Object.assign(process.env, {
      NEXT_PUBLIC_BILLING_ENABLED: "true",
      NEXT_PUBLIC_AUTORENEW_ENABLED: "true",
      RAZORPAY_WEBHOOK_SECRET: SECRET,
      NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_characterization_fake",
      RAZORPAY_KEY_SECRET: "characterization_fake_secret",
      SUPABASE_SERVICE_ROLE_KEY: "characterization_fake_service_role",
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:1",
    });
    h.entitlementRow = null;
    h.dunningSpy = vi.fn(async () => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...originalEnv };
  });

  // ANSWERED (card #4444): the owner question was "payment.failed does nothing. No grace or dunning starts from it.
  // Grace starts only on subscription.pending. processFailedRenewalDunning() would set a 7-day grace period, but
  // nothing calls it. Is that intended, or should something call it?" The answer is that the notice was the missing
  // half, not the grace: subscription.pending already grants the seven days, and what nobody did was tell the reader
  // their card was declined. So payment.failed now asks failedRenewalNotice.ts for the notice - and only for the
  // notice. The money property this file protects is unchanged and still pinned below: the webhook itself runs no
  // RPC and writes no subscription state.
  describe("q1: payment.failed moves no subscription state, and now asks for the notice the reader was never sent", () => {
    // Rule since #908 (4 Dec, f0d0b029): payment.failed is a record-only provider incident, not a silent ignore.
    // It is written for owner review with a webhook_events receipt. This test used to pin the old rule (200 ignored)
    // and then the record-only rule with no notice; the notice ask is the change card #4444 makes.
    it("payment.failed is recorded, asks for the renewal notice, and moves no subscription state: no RPC, no subscriptions write", async () => {
      const { handler, db } = makeHandler(() => ({ success: true }));
      const res = await handler(
        post({
          id: "evt_q1_fail",
          event: "payment.failed",
          payload: { payment: { entity: { id: "pay_Q1", subscription_id: "sub_CHAR1", error_reason: "card_declined" } } },
        })
      );
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({
        received: true,
        recorded: true,
        recordOnly: true,
        event: "payment.failed",
        eventId: "evt_q1_fail",
      });
      expect(db.rpc).not.toHaveBeenCalled();
      expect(db.writes.filter((w) => w.table !== "webhook_events" && w.table !== "failed_events")).toEqual([]);
      // The notice is ASKED FOR with the mandate the failed attempt names. The ask is the whole change: the notice
      // itself (and any grace write it can cause) lives behind failedRenewalNotice.ts, which the next test covers.
      expect(h.dunningSpy).toHaveBeenCalledTimes(1);
      expect(h.dunningSpy.mock.calls[0][0]).toMatchObject({ subscriptionId: "sub_CHAR1" });
    });

    it("a declined one-off checkout has no mandate behind it, so it asks for no notice", async () => {
      const { handler, db } = makeHandler(() => ({ success: true }));
      const res = await handler(
        post({
          id: "evt_q1_order_fail",
          event: "payment.failed",
          payload: { payment: { entity: { id: "pay_Q1_ORDER", error_reason: "card_declined" } } },
        })
      );
      expect(res.statusCode).toBe(200);
      expect(db.rpc).not.toHaveBeenCalled();
      expect(db.writes.filter((w) => w.table !== "webhook_events" && w.table !== "failed_events")).toEqual([]);
      expect(h.dunningSpy).not.toHaveBeenCalled();
    });

    it("the notice has exactly one runtime caller, and the dunning writer exactly one", () => {
      // A second caller would mean a second path into grace; a missing one is the bug this card fixes.
      expect(scan(["src", "netlify"], TS, /import[^;]*\bqueueFailedRenewalNotice\b/)).toEqual([EDGE_WEBHOOK]);
      expect(scan(["src", "netlify"], TS, /import[^;]*\bprocessFailedRenewalDunning\b/)).toEqual([
        "src/lib/billing/failedRenewalNotice.ts",
      ]);
    });
  });

  // TODO(owner-q2): "Migrations marked NOT APPLIED. Both 20261115a_autorenew.sql and
  // 20261120b_autorenew_paused_resumed.sql say Status: NOT APPLIED. Are fulfil_subscription_renewal and
  // handle_subscription_lifecycle_event live in production?"
  describe("q2: auto-renew migrations' Status headers (doc assertion; goes red when the header changes)", () => {
    for (const file of ["20261115a_autorenew.sql", "20261120b_autorenew_paused_resumed.sql"]) {
      it(`${file} still says "Status: NOT APPLIED"`, () => {
        const status = read(`supabase/migrations/${file}`).match(/^--\s*Status:\s*(.+)$/m)?.[1].trim();
        // If this fails, someone recorded the migration as applied: update docs/payments-flow-map.md Q2 and this pin.
        expect(status).toBe("NOT APPLIED");
      });
    }
  });

  // TODO(owner-q3): "past_due cuts paid time. subscription.halted / past_due makes the user Free at once, even
  // with current_period_end in the future. Is that the intended policy?"
  describe("q3: halted / past_due -> Free immediately, even with paid time left", () => {
    for (const ev of ["subscription.halted", "subscription.past_due"]) {
      it(`${ev} is forwarded to the lifecycle RPC; the past_due row it leaves is Free with 10 paid days left`, async () => {
        const { handler, db } = makeHandler(lifecycleRpc({ status: "past_due", cancel_at_period_end: false, grace_period_end: null }));
        const res = await handler(post(subEvent(ev, `evt_q3_${ev}`)));
        expect(res.statusCode).toBe(200);
        expect(db.rpc).toHaveBeenCalledWith("handle_subscription_lifecycle_event", expect.objectContaining({ p_event_type: ev }));

        const row = { status: "past_due", plan_id: "quarterly", current_period_end: iso(NOW.getTime() + 10 * DAY), grace_period_end: null };
        expect(await entitlementFor(row)).toMatchObject({ isPro: false, status: "none", planName: "Free Tier" });
      });
    }

    it("the live-candidate lifecycle RPC (20261120b, replaces 20261115a's) sets past_due and clears grace (SQL text, not executed)", () => {
      const sql = read("supabase/migrations/20261120b_autorenew_paused_resumed.sql");
      const both = "WHEN p_event_type IN ('subscription.halted', 'subscription.past_due') THEN";
      expect(sql).toMatch(new RegExp(`status = CASE\\s+WHEN p_event_type = 'subscription\\.pending' THEN 'in_grace_period'\\s+${esc(both)} 'past_due'`));
      expect(sql).toMatch(new RegExp(`grace_period_end = CASE\\s+WHEN p_event_type = 'subscription\\.pending' THEN now\\(\\) \\+ interval '7 days'\\s+${esc(both)} NULL`));
    });
  });

  // TODO(owner-q4): "Browser cancelSubscription(). It writes status: 'canceled' straight from the browser client,
  // which would end access immediately rather than at period end. Is it dead code, and does RLS block the write?"
  describe("q4: browser cancelSubscription() writes status 'canceled' directly (source inspection only, never called)", () => {
    const src = read("src/lib/billing/subscription.ts");
    const body = src.slice(src.indexOf("export async function cancelSubscription"));
    const fnBody = body.slice(0, body.indexOf("\n}\n") + 2);

    it("uses the browser client and updates subscriptions with status canceled + cancel_at_period_end", () => {
      expect(fnBody).toContain("const supabase = createClient();");
      expect(fnBody).toMatch(/\.from\("subscriptions"\)\s*\.update\(\{\s*status:\s*"canceled",\s*cancel_at_period_end:\s*true\s*\}\)/);
      expect(fnBody).toMatch(/\.eq\("user_id",\s*user\.id\)/);
    });

    it("DISCREPANCY vs #1081 map: account deletion also writes 'canceled' (server side), not only the browser helper", () => {
      expect(scan(["src", "netlify"], TS, /status:\s*"canceled",\s*cancel_at_period_end:\s*true/)).toEqual(["netlify/functions/account-delete.ts", "src/lib/account/deleteHandler.ts", "src/lib/billing/subscription.ts"]);
    });

    it("a 'canceled' row is Free at once even with paid time left (gate behaviour the write would trigger)", async () => {
      const row = { status: "canceled", plan_id: "weekly", current_period_end: iso(NOW.getTime() + 5 * DAY), grace_period_end: null };
      expect((await entitlementFor(row)).isPro).toBe(false);
    });
  });

  // TODO(owner-q5) (from flow map section 4): "Paid subscription events have no handler pre-check and rely on
  // the RPC's payment-id match."
  describe("q5: paid-event replay relies on RPC payment-id dedupe, no webhook_events pre-check", () => {
    // The defect, kept visible: before #1863 a paid event had NO pre-check, so an event id already recorded was
    // still handed to the renewal RPC and only the RPC's payment-id match stopped a second grant. The claim now
    // absorbs it before the RPC, and it does so with an insert (ON CONFLICT DO NOTHING returning []), not a read -
    // which is why webhookEventReads stays empty and the RPC is never reached.
    it("subscription.activated is absorbed by the atomic claim when the event id is already recorded (there was no pre-check before #1863)", async () => {
      const { handler, db } = makeHandler(() => ({ success: true, already_processed: true, is_pro: true }));
      db.webhookEvents.set("evt_q5_seen", { event_id: "evt_q5_seen", provider: "razorpay" });
      const res = await handler(post(activated("evt_q5_seen")));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toMatchObject({ alreadyProcessed: true, eventId: "evt_q5_seen" });
      expect(db.rpc).not.toHaveBeenCalled();
      const claims = db.writes.filter((w) => w.table === "webhook_events" && w.op === "insert");
      expect(claims).toHaveLength(1);
      // [] is the duplicate: this delivery asked and lost, which is what the pre-patch code never did.
      expect(claims[0].data ?? []).toEqual([]);
    });

    // The short-circuit itself is unchanged and still correct: a lifecycle event whose id is already recorded is
    // answered without touching the lifecycle RPC. What moved is the mechanism - the claim (insert, returning [])
    // replaces the pre-check read - so the cell pins the short-circuit rather than the read that used to make it.
    it("by contrast a lifecycle event short-circuits on the recorded id and never reaches the RPC", async () => {
      const { handler, db } = makeHandler(lifecycleRpc({ status: "active", cancel_at_period_end: true, grace_period_end: null }));
      db.webhookEvents.set("evt_q5_life", { event_id: "evt_q5_life", provider: "razorpay" });
      const res = await handler(post(subEvent("subscription.cancelled", "evt_q5_life")));
      expect(JSON.parse(res.body)).toMatchObject({ alreadyProcessed: true, eventId: "evt_q5_life" });
      expect(db.rpc).not.toHaveBeenCalled();
      const claims = db.writes.filter((w) => w.table === "webhook_events" && w.op === "insert");
      expect(claims).toHaveLength(1);
      expect(claims[0].data ?? []).toEqual([]);
    });
  });

  // TODO(owner-q6): "Two webhook implementations. src/app/api/billing/razorpay/webhook/route.ts (edge) duplicates
  // the Netlify function. The redirect force = true means the Netlify one serves production. Should the Next
  // route be kept in sync, or retired?"
  describe("q6: edge route duplicates the Netlify function", () => {
    it("the edge route is now the only implementation, and names the Razorpay events", () => {
      // This question was open when it was written: two handlers for one webhook, drifting apart for eleven days.
      // It is answered by deletion - the Netlify host serves the static export only and 404s on every function path,
      // so the function it pointed at was unreachable. What is left to pin is the set of events the surviving handler
      // knows, so a future edit that drops one is visible here.
      const edge = eventLiterals(read(EDGE_WEBHOOK));
      expect(edge).toEqual([
        "order.paid",
        "payment.captured",
        "subscription.activated",
        "subscription.canceled",
        "subscription.cancelled",
        "subscription.charged",
        "subscription.completed",
        "subscription.halted",
        "subscription.past_due",
        "subscription.paused",
        "subscription.pending",
        "subscription.resumed",
      ]);
    });

    it("netlify.toml no longer redirects the public path to a function that does not exist", () => {
      expect(read("netlify.toml")).not.toMatch(
        /from\s*=\s*"\/api\/billing\/razorpay\/webhook"\s*\n\s*to\s*=\s*"\/\.netlify\/functions\/billing-razorpay-webhook"/
      );
    });
  });

  // TODO(owner-q7): "trialing / unpaid. The gate and types accept them, but no writer was found. Are they still
  // needed?" and "Gate ignores cancel_at_period_end and the plan. Entitlement is status + dates only. Confirm
  // that is the intended single source of truth."
  describe("q7: trialing / unpaid have no writer; the gate ignores cancel_at_period_end and plan", () => {
    it("no runtime source or migration writes status trialing or unpaid", () => {
      const writer = /status\s*(?::|=)\s*['"](trialing|unpaid)['"]/;
      expect([...scan(["src", "netlify"], TS, writer), ...scan(["supabase/migrations"], /\.sql$/, writer)]).toEqual([]);
    });

    it("the gate selects only status, plan_id, current_period_end, grace_period_end", () => {
      expect(read("src/lib/billing/serverEntitlement.ts")).toContain(
        '.select("status, plan_id, current_period_end, grace_period_end")'
      );
    });

    it("trialing is Pro like active; unpaid is Free", async () => {
      const future = iso(NOW.getTime() + 3 * DAY);
      expect(await entitlementFor({ status: "trialing", plan_id: null, current_period_end: future })).toMatchObject({ isPro: true, status: "trialing" });
      expect((await entitlementFor({ status: "unpaid", plan_id: "weekly", current_period_end: future })).isPro).toBe(false);
    });

    it("cancel_at_period_end and plan do not change the result (status + dates only)", async () => {
      const future = iso(NOW.getTime() + 3 * DAY);
      const base = { status: "active", current_period_end: future, grace_period_end: null };
      const a = await entitlementFor({ ...base, plan_id: "weekly", cancel_at_period_end: false });
      const b = await entitlementFor({ ...base, plan_id: "weekly", cancel_at_period_end: true });
      const c = await entitlementFor({ ...base, plan_id: "no_such_plan_xyz", cancel_at_period_end: true });
      expect(a.isPro && b.isPro && c.isPro).toBe(true);
      expect(b).toEqual(a);
      expect(c.planName).toBe("Pro Member"); // unknown plan only changes the display name
    });
  });
});

describe("the webhook_events double behaves like the atomic claim", () => {
  // #3545: these pin the double, not the route. A double that returns the same thing for a claim and a
  // duplicate lets every claimed-versus-duplicate cell pass without testing the branch.
  it("answers one row for a claim and [] for a duplicate", async () => {
    const db = fakeAdmin(() => ({ success: true }));
    const claim = (id: string) =>
      db.client
        .from("webhook_events")
        .insert({ event_id: id, provider: "razorpay" }, { ignoreDuplicates: true })
        .select("event_id");

    const first = await claim("evt_char_double_claim");
    expect(first.error).toBeNull();
    expect(first.data).toHaveLength(1);

    const second = await claim("evt_char_double_claim");
    expect(second.error).toBeNull();
    expect(second.data).toHaveLength(0);
  });

  it("fails if insert() ever stops carrying .select(), which the claim depends on", () => {
    const db = fakeAdmin(() => ({ success: true }));
    const inserted: any = db.client.from("webhook_events").insert({ event_id: "evt_char_double_shape" });
    expect(typeof inserted.select).toBe("function");
    expect(typeof inserted.then).toBe("function");
    expect(typeof inserted.select().then).toBe("function");
  });
});
