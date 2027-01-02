/**
 * One pending recurring checkout (Razorpay "created" sub_ mandate) per user, across all auto-renew plans.
 *
 * - Every new mandate is created with expire_by = now + MANDATE_AUTH_WINDOW_SECONDS. While inside that window it is
 *   the user's one pending checkout: the same plan, mode and terms reuse it, and another plan or other terms retires
 *   it (by the rule below) and starts a new one. A buyer who switches plan is never made to wait out the window: an
 *   un-authorised mandate cannot charge, so it is cancelled and the new plan starts.
 *   Terms are what the customer is agreeing to beyond the plan code: the Razorpay plan the mandate was created
 *   against, and the payment method. A discounted plan and its full-price sibling share a plan code, so the plan
 *   id is what tells them apart - reusing one for the other would authorise a checkout that charges an amount the
 *   page did not show.
 * - After the window (or after 15 minutes for #670 rows without expire_by), or on other terms, the slot is only freed
 *   once Razorpay confirms the mandate cannot charge (cancelled / expired / completed, or our cancel is confirmed). A
 *   mandate that was paid is reconciled through fulfil_subscription_renewal (access granted), never refunded. Any
 *   provider or database uncertainty keeps the slot and refuses the new checkout.
 * - The database serializes this across server instances: migration 20261120c adds a partial unique index
 *   (one status='created' sub_ order per user). A request that loses that race gets 23505, cancels the
 *   subscription it just created at Razorpay and only returns the existing mandate when plan, mode and
 *   provider all match.
 */

export type KeyMode = "test" | "live";

export interface PendingMandateOrder {
  id: string;
  provider?: string | null;
  provider_order_id: string;
  plan_code: string | null;
  mode: string | null;
  /** What the mandate was created to charge. The only price evidence a row written before plan ids has. */
  amount_paise?: number | null;
  created_at?: string | null;
  metadata?: Record<string, any> | null;
}

export type MandateDecision =
  | { kind: "create" }
  | { kind: "reuse"; order: PendingMandateOrder }
  | { kind: "conflict"; status: number; code: string; error: string };

export interface GatewayOptions {
  keyId: string;
  keySecret: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export const MANDATE_AUTH_WINDOW_SECONDS = 30 * 60;
// Mandates created before expire_by was set (#670) keep the original 15-minute reuse rule
const LEGACY_PENDING_MS = 15 * 60 * 1000;
const CLOCK_SKEW_MS = 60 * 1000;
const PENDING_COLUMNS = "id, provider, provider_order_id, plan_code, mode, amount_paise, created_at, metadata";
// Razorpay subscription states in which the mandate can never charge again
const NON_CHARGEABLE_STATES = new Set(["cancelled", "expired", "completed"]);
// Authorised states: the mandate can charge, so it keeps the user's slot
const AUTHORISED_STATES = new Set(["authenticated", "active", "pending", "halted", "paused"]);

export const mandateExpireBy = (nowMs = Date.now()) => Math.floor(nowMs / 1000) + MANDATE_AUTH_WINDOW_SECONDS;

const isSubOrder = (o: any): o is PendingMandateOrder =>
  typeof o?.provider_order_id === "string" && o.provider_order_id.startsWith("sub_");
// Rows written before the mode column existed count as test, matching the original reuse rule
const sameMode = (rowMode: string | null | undefined, mode: KeyMode) => (mode === "live" ? rowMode === "live" : rowMode !== "live");
/**
 * What a checkout is asking for. planCode and mode always; razorpayPlanId, paymentMethod and amountPaise only when
 * the request names them. A caller that names none of the three is compared against a pending row the way it was
 * before these fields existed; once a row carries a plan id or an amount, a request that names neither is refused
 * rather than assumed to match, so "omits the fields" is not the same as "behaves as before".
 */
export interface MandateRequest {
  planCode: string;
  mode: KeyMode;
  razorpayPlanId?: string | null;
  paymentMethod?: string | null;
  /** The amount this request would charge. Used only to judge a row that predates plan ids. */
  amountPaise?: number | null;
}

const normMethod = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return s || null;
};
const normId = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s || null;
};

// The terms as they were written onto the pending order when it was created.
const storedMethod = (o: PendingMandateOrder) => normMethod(o.metadata?.payment_method);
const storedPlanId = (o: PendingMandateOrder) => normId(o.metadata?.razorpay_plan_id);
const normPaise = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};

/** The plan, mode and provider match: the same checkout, whatever the terms. */
const matchesPlan = (o: PendingMandateOrder, req: MandateRequest) =>
  o.plan_code === req.planCode && sameMode(o.mode, req.mode) && (o.provider ?? "razorpay") === "razorpay";

/**
 * The same terms, compared against what was stored: a mandate created against the discounted plan is not reused
 * for a full-price request, nor one created for UPI for a card request. Absent on both sides is a match, which is
 * what every row written before these fields existed looks like.
 */
/**
 * The plan a mandate was created against. A row that states no plan id was written before the field existed, so the
 * plan id proves nothing about it; the amount it was created to charge does. A full-price row is reused by a
 * full-price request and refused by a discounted one, which is what keeps a pre-deploy row from being reused at a
 * price the page did not show.
 */
const matchesPlanId = (o: PendingMandateOrder, req: MandateRequest) => {
  const stored = storedPlanId(o);
  const wanted = normId(req.razorpayPlanId);
  if (stored === null) {
    const storedAmount = normPaise(o.amount_paise);
    const wantedAmount = normPaise(req.amountPaise);
    return storedAmount === null ? wanted === null : storedAmount === wantedAmount;
  }
  return stored === wanted;
};

const matchesTerms = (o: PendingMandateOrder, req: MandateRequest) =>
  matchesPlanId(o, req) && storedMethod(o) === normMethod(req.paymentMethod);

const matchesRequest = (o: PendingMandateOrder, req: MandateRequest) => matchesPlan(o, req) && matchesTerms(o, req);
const conflict = (status: number, code: string, error: string): MandateDecision => ({ kind: "conflict", status, code, error });

/** True while the customer could still authorise this mandate by our own clock. Unknown age counts as authorisable. */
export function isStillAuthorisable(order: PendingMandateOrder, nowMs = Date.now()): boolean {
  const expireBy = Number(order.metadata?.expire_by);
  if (Number.isFinite(expireBy) && expireBy > 0) return nowMs < expireBy * 1000 + CLOCK_SKEW_MS;
  const createdMs = Date.parse(order.created_at ?? "");
  return !Number.isFinite(createdMs) || nowMs - createdMs < LEGACY_PENDING_MS;
}

async function razorpay(path: string, gw: GatewayOptions, init?: { method: "POST"; body: unknown }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), gw.timeoutMs ?? 8000);
  try {
    const res = await (gw.fetchFn || fetch)(`https://api.razorpay.com/v1${path}`, {
      method: init?.method ?? "GET",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Basic ${Buffer.from(`${gw.keyId}:${gw.keySecret}`).toString("base64")}`,
      },
      body: init ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
    });
    return { ok: res.ok, data: (await res.json().catch(() => ({}))) as any };
  } catch {
    return { ok: false, data: {} as any };
  } finally {
    clearTimeout(timer);
  }
}

/** Cancels a Razorpay subscription immediately. Returns true only when Razorpay confirms. */
export async function cancelRazorpayMandate(subscriptionId: string, gw: GatewayOptions): Promise<boolean> {
  const res = await razorpay(`/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, gw, {
    method: "POST",
    body: { cancel_at_cycle_end: 0 },
  });
  return res.ok;
}

/** Whether the buyer has authorised or paid this mandate. Null when Razorpay does not answer for it. Reads only. */
export async function isMandateAuthorised(subscriptionId: string, gw: GatewayOptions): Promise<boolean | null> {
  const state = await razorpay(`/subscriptions/${encodeURIComponent(subscriptionId)}`, gw);
  if (!state.ok || typeof state.data?.status !== "string") return null;
  return Number(state.data.paid_count) > 0 || AUTHORISED_STATES.has(state.data.status);
}

/**
 * True only when Razorpay confirms the mandate can no longer charge: our cancel succeeded, or (e.g. on a retry
 * after an earlier cancel) Razorpay reports a terminal state.
 */
export async function ensureMandateNotChargeable(subscriptionId: string, gw: GatewayOptions): Promise<boolean> {
  if (await cancelRazorpayMandate(subscriptionId, gw)) return true;
  const state = await razorpay(`/subscriptions/${encodeURIComponent(subscriptionId)}`, gw);
  return state.ok && NON_CHARGEABLE_STATES.has(String(state.data?.status ?? ""));
}

/**
 * Ends a checkout its reader gave up on. "closed" only when Razorpay says that the mandate has ended and was never
 * charged. A mandate the reader has authorised is left alone: it is a live subscription, and closing a checkout is not
 * the way to end one. The state is read again after the cancel, because the reader can pay in between, and that payment
 * is granted from the row the caller would otherwise retire.
 */
export async function closeUnpaidMandate(subscriptionId: string, gw: GatewayOptions): Promise<"closed" | "authorised" | "unconfirmed"> {
  const read = () => razorpay(`/subscriptions/${encodeURIComponent(subscriptionId)}`, gw);
  let state = await read();
  if (state.ok && state.data?.status === "created" && !(Number(state.data?.paid_count) > 0)) {
    await cancelRazorpayMandate(subscriptionId, gw);
    state = await read();
  }
  if (!state.ok || state.data?.id !== subscriptionId || typeof state.data?.paid_count !== "number") return "unconfirmed";
  const status = String(state.data.status ?? "");
  if (state.data.paid_count > 0 || AUTHORISED_STATES.has(status)) return "authorised";
  return NON_CHARGEABLE_STATES.has(status) ? "closed" : "unconfirmed";
}

/**
 * A mandate Razorpay already charged gets its paid invoices fulfilled (idempotent on payment id), so the user is
 * granted access instead of being refunded. Returns false if anything could not be confirmed.
 */
async function reconcilePaidMandate(
  supabaseAdmin: any,
  order: PendingMandateOrder,
  userId: string,
  mode: KeyMode,
  gw: GatewayOptions,
  env?: Record<string, any>,
) {
  const subscriptionId = order.provider_order_id;
  const invoices = await razorpay(`/invoices?subscription_id=${encodeURIComponent(subscriptionId)}`, gw);
  const paid = (Array.isArray(invoices.data?.items) ? invoices.data.items : []).filter(
    (i: any) => i?.status === "paid" && typeof i?.payment_id === "string" && i.payment_id
  );
  const firstPaidAt = Math.min(...paid.map((i: any) => Number(i.paid_at) || Infinity));
  if (!invoices.ok || paid.length === 0) return { ok: false, granted: false };

  let granted = false;
  for (const invoice of paid) {
    const { data, error } = await supabaseAdmin.rpc("fulfil_subscription_renewal", {
      p_razorpay_subscription_id: subscriptionId,
      p_payment_id: invoice.payment_id,
      p_expected_mode: mode,
      p_amount_paise: invoice.amount_paid ?? invoice.amount ?? null,
      p_event_timestamp: invoice.paid_at ?? null,
    });
    if (error || !data?.success) return { ok: false, granted };
    if (data.ignored) continue;
    granted = true;
    // This grant is a payment like any other. The webhook that should have reported it did not land.
    if (!data.already_processed) {
      // Loaded here rather than at the top of the module (2 Jan 2027). This file is reached from middleware through
      // paidOnboardingGate, and the analytics module pulls the failed-events dead-letter path, which reaches the resume
      // parser and its Node-only dependency - an Edge Runtime build error from a chain that middleware never runs. The
      // grant itself needs nothing from analytics; only this one branch does.
      const { capturePaymentEvent, paymentPersonProperties } = await import("@/lib/analytics/posthogServer");
      await capturePaymentEvent({
        distinctId: userId,
        event: "payment_completed",
        plan: order.plan_code,
        kind: paid.length === 1 || Number(invoice.paid_at) === firstPaidAt ? "subscription" : "renewal",
        mode,
        amountPaise: invoice.amount_paid ?? invoice.amount ?? null,
        currency: invoice.currency ?? "INR",
        transactionKey: invoice.payment_id,
        orderId: subscriptionId,
        personProperties: paymentPersonProperties(order.plan_code, new Date()),
        env,
        supabaseClient: supabaseAdmin,
      });
    }
  }
  return { ok: true, granted };
}

export async function resolvePendingMandates(opts: {
  supabaseAdmin: any;
  userId: string;
  planCode: string;
  mode: KeyMode;
  /** Optional: the Razorpay plan and method this request is asking for. Omitted, the match is unchanged. */
  razorpayPlanId?: string | null;
  paymentMethod?: string | null;
  amountPaise?: number | null;
  gateway: GatewayOptions;
  /** Cloudflare request env bindings, for the payment event of a mandate that turns out to be paid. */
  env?: Record<string, any>;
}): Promise<MandateDecision> {
  const { supabaseAdmin, userId, planCode, mode, gateway } = opts;
  const request: MandateRequest = { planCode, mode, paymentMethod: opts.paymentMethod, razorpayPlanId: opts.razorpayPlanId, amountPaise: opts.amountPaise };
  const { data: newest, error } = await supabaseAdmin
    .from("payment_orders")
    .select(PENDING_COLUMNS)
    .eq("user_id", userId)
    .eq("status", "created")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return conflict(500, "DATABASE_ERROR", "Failed to check pending subscriptions. Please try again.");
  if (!isSubOrder(newest)) return { kind: "create" };

  if (isStillAuthorisable(newest)) {
    if (matchesRequest(newest, request)) return { kind: "reuse", order: newest };
    // A different plan, or the same plan on other terms (the buyer closed a full-price sheet, then won the wheel), is
    // not a wait: the old mandate is retired below by the same proof an old one needs. It used to answer 409
    // PENDING_SUBSCRIPTION_OTHER_PLAN with a countdown, which locked a buyer out of every other plan for the whole
    // 30-minute window even though nobody had authorised the abandoned mandate and it could never charge - measured
    // on 31 Dec: one reader opened the quarterly sheet three times, walked away, and was then refused monthly with
    // that 409 for half an hour. Switching plans cancels the old sheet, which is what the reader meant by switching.
  }

  // Past its window by our clock, or replaced by the buyer: the slot is only freed once Razorpay confirms the mandate
  // cannot charge
  const unverified = () =>
    conflict(503, "PENDING_MANDATE_UNVERIFIED", "We could not confirm the state of your previous checkout. Please try again shortly.");
  const state = await razorpay(`/subscriptions/${encodeURIComponent(newest.provider_order_id)}`, gateway);
  if (!state.ok) return unverified();
  const providerStatus = String(state.data?.status ?? "");

  const reconcilePaid = async () => {
    const reconciled = await reconcilePaidMandate(supabaseAdmin, newest, userId, mode, gateway, opts.env);
    if (!reconciled.ok) return unverified();
    return conflict(409, "PENDING_MANDATE_RECONCILED", "Your previous checkout was paid and is now active. Refresh to see your plan.");
  };
  if (Number(state.data?.paid_count) > 0) return reconcilePaid();
  if (AUTHORISED_STATES.has(providerStatus)) {
    return conflict(409, "SUBSCRIPTION_ALREADY_AUTHORIZED", "Your previous checkout was authorized. Refresh to see your plan before starting another.");
  }
  if (providerStatus === "created") {
    if (!(await ensureMandateNotChargeable(newest.provider_order_id, gateway))) return unverified();
    // The old sheet can still be open in another tab. Razorpay also cancels a mandate that was paid a moment ago, so
    // ask once more: that payment is granted, not replaced by a second one.
    const after = await razorpay(`/subscriptions/${encodeURIComponent(newest.provider_order_id)}`, gateway);
    if (!after.ok) return unverified();
    if (Number(after.data?.paid_count) > 0) return reconcilePaid();
  } else if (!NON_CHARGEABLE_STATES.has(providerStatus)) {
    return unverified();
  }

  // Free the slot only if the row is still pending; a concurrent paid transition must not be followed by a replacement
  const { data: expiredRows, error: expireErr } = await supabaseAdmin
    .from("payment_orders")
    .update({
      status: "expired",
      metadata: { ...(newest.metadata || {}), expired_at: new Date().toISOString(), razorpay_status_at_expiry: providerStatus },
    })
    .eq("id", newest.id)
    .eq("status", "created")
    .select("id");
  if (expireErr) return conflict(500, "DATABASE_ERROR", "Failed to update your previous checkout. Please try again.");
  if (!Array.isArray(expiredRows) || expiredRows.length !== 1) {
    return conflict(409, "PENDING_MANDATE_STATE_CHANGED", "Your previous checkout just changed state. Refresh and try again.");
  }
  return { kind: "create" };
}

/** After a 23505 on insert (another request reserved the user's pending slot first). */
export async function recoverFromPendingConflict(opts: {
  supabaseAdmin: any;
  userId: string;
  planCode: string;
  mode: KeyMode;
  orphanSubscriptionId: string;
  paymentMethod?: string | null;
  razorpayPlanId?: string | null;
  amountPaise?: number | null;
  gateway: GatewayOptions;
}): Promise<MandateDecision> {
  const { supabaseAdmin, userId, planCode, mode, orphanSubscriptionId, gateway } = opts;
  const request: MandateRequest = { planCode, mode, paymentMethod: opts.paymentMethod, razorpayPlanId: opts.razorpayPlanId, amountPaise: opts.amountPaise };
  // The subscription this request created is never shown to the user; cancel it so it cannot be authorised
  await cancelRazorpayMandate(orphanSubscriptionId, gateway);

  const { data: samePlan } = await supabaseAdmin
    .from("payment_orders")
    .select(PENDING_COLUMNS)
    .eq("user_id", userId)
    .eq("status", "created")
    .eq("plan_code", planCode)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (isSubOrder(samePlan) && samePlan.provider_order_id !== orphanSubscriptionId && matchesRequest(samePlan, request)) {
    return { kind: "reuse", order: samePlan };
  }

  return conflict(409, "PENDING_SUBSCRIPTION_EXISTS", "Another subscription checkout is already in progress. Please complete it or try again later.");
}
