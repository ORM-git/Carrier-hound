/**
 * Offline fake of the few Supabase calls the Razorpay webhook route and getServerEntitlement make.
 * No network. The two RPC models below mirror the SQL as written in the repo (cited per line); they are a
 * MODEL of that SQL for wiring tests, not the SQL itself. Real RPC behaviour needs a database test (owner).
 */
type Row = Record<string, any>;

export interface RpcCall {
  name: string;
  args: Record<string, any>;
}

export class FakeDb {
  tables: Record<string, Row[]> = { webhook_events: [], subscriptions: [], payment_orders: [] };
  rpcCalls: RpcCall[] = [];
  processedPayments = new Set<string>();
  /** Clock used by the RPC models (the SQL uses now()). */
  now: () => Date = () => new Date();

  from(table: string) {
    const db = this;
    const filters: Array<[string, any]> = [];
    let orderBy: { col: string; asc: boolean } | null = null;
    const rows = () => {
      let r = (db.tables[table] ||= []).filter((row) => filters.every(([c, v]) => row[c] === v));
      if (orderBy) {
        const { col, asc } = orderBy;
        r = [...r].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1));
      }
      return r;
    };
    const q: any = {
      select: () => q,
      eq: (c: string, v: any) => (filters.push([c, v]), q),
      order: (col: string, o?: { ascending?: boolean }) => ((orderBy = { col, asc: o?.ascending !== false }), q),
      limit: () => q,
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      upsert: async (row: Row, opts?: { onConflict?: string }) => {
        const key = opts?.onConflict;
        const list = (db.tables[table] ||= []);
        const i = key ? list.findIndex((r) => r[key] === row[key]) : -1;
        if (i >= 0) list[i] = { ...list[i], ...row };
        else list.push({ ...row });
        return { data: null, error: null };
      },
      update: (patch: Row) => ({
        eq: async (c: string, v: any) => {
          for (const r of db.tables[table] || []) if (r[c] === v) Object.assign(r, patch);
          return { data: null, error: null };
        },
      }),
    };
    return q;
  }

  async rpc(name: string, args: Record<string, any>) {
    this.rpcCalls.push({ name, args });
    if (name === "fulfil_subscription_renewal") return { data: this.renewal(args), error: null };
    if (name === "handle_subscription_lifecycle_event") return { data: this.lifecycle(args), error: null };
    return { data: null, error: { message: `unmodelled rpc ${name}` } };
  }

  sub(subscriptionId: string): Row | undefined {
    return this.tables.subscriptions.find((r) => r.subscription_id === subscriptionId);
  }

  /**
   * Model of fulfil_subscription_renewal (supabase/migrations/20261115a_autorenew.sql):
   * a payment_id already applied -> already_processed (~line 360-370); otherwise status 'active' (~514)
   * and current_period_end extended by the plan duration (~527). Weekly = 7 days here. Older-payment
   * ordering (v_is_older_payment) is not modelled.
   */
  private renewal(a: Record<string, any>) {
    const sub = this.sub(a.p_razorpay_subscription_id);
    if (!sub) return { success: false, code: "SUBSCRIPTION_NOT_FOUND", error: "not found" };
    if (this.processedPayments.has(a.p_payment_id)) {
      return { success: true, already_processed: true, is_pro: true };
    }
    this.processedPayments.add(a.p_payment_id);
    const base = sub.current_period_end && new Date(sub.current_period_end) > this.now()
      ? new Date(sub.current_period_end) : this.now();
    sub.status = "active"; // newer payment also clears cancel/grace (~510-516)
    sub.cancel_at_period_end = false;
    sub.grace_period_end = null;
    sub.current_period_end = new Date(base.getTime() + 7 * 86_400_000).toISOString();
    return { success: true, already_processed: false, is_pro: true, test_mode: a.p_expected_mode === "test" };
  }

  /**
   * Model of handle_subscription_lifecycle_event (supabase/migrations/20261120b_autorenew_paused_resumed.sql
   * lines 230-247): pending -> in_grace_period + 7 days; halted/past_due -> past_due, grace cleared;
   * cancelled/canceled/completed/paused -> cancel_at_period_end = true (status unchanged); resumed -> false.
   */
  private lifecycle(a: Record<string, any>) {
    const sub = this.sub(a.p_razorpay_subscription_id);
    if (!sub) return { success: true, ignored: true, reason: "UNBOUND_MANDATE" };
    const t = a.p_event_type;
    if (t === "subscription.pending") {
      sub.status = "in_grace_period";
      sub.grace_period_end = new Date(this.now().getTime() + 7 * 86_400_000).toISOString();
    } else if (t === "subscription.halted" || t === "subscription.past_due") {
      sub.status = "past_due";
      sub.grace_period_end = null;
    }
    if (["subscription.cancelled", "subscription.canceled", "subscription.completed", "subscription.paused"].includes(t)) {
      sub.cancel_at_period_end = true;
    } else if (t === "subscription.resumed") {
      sub.cancel_at_period_end = false;
    }
    return {
      success: true, applied: true, event_type: t, subscription_id: sub.subscription_id, status: sub.status,
      cancel_at_period_end: sub.cancel_at_period_end, grace_period_end: sub.grace_period_end ?? null,
    };
  }
}
