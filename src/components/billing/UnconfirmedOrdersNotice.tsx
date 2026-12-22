'use client';
import React, {useEffect, useState} from 'react';
import {createClient} from '@/lib/supabase/client';
import {getRazorpayKeyMode} from '@/lib/billing/mode';

/**
 * Row 9: a reader whose earlier checkout was never confirmed landed on the ordinary sales page, because the
 * pricing page only ever knew about a pending payment held in this browser's sessionStorage. An unconfirmed order
 * lives on the account, not in the tab, so this reads the account's own `created` orders in the current Razorpay
 * mode and says so above the plans.
 *
 * Read-only: it never creates an order, never retries a charge and never blocks buying (main's call, 20 Dec: an
 * old unconfirmed order is often dead, and stopping a reader who wants to pay is worse than a rare duplicate,
 * which is refundable). A failed read renders nothing: the sales page must not depend on this.
 */
interface UnconfirmedOrder {
  id: string;
  provider_order_id: string | null;
  plan_code: string | null;
  addon_code: string | null;
  amount_paise: number;
  currency: string;
  created_at: string;
}

// The sweep's expiry window: `--window-hours 24` in the workflow, the docs and every example (the script has no
// default). Both sides must stay 24 hours - the banner's only use of it is whether a re-read could change the answer.
const SWEEP_WINDOW_MS = 24 * 60 * 60 * 1000;
const money = (paise: number, currency: string) =>
  new Intl.NumberFormat('en-IN', {style: 'currency', currency}).format(paise / 100);
const formatStamp = (value: string) =>
  new Date(value).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  });

export default function UnconfirmedOrdersNotice({userId}: {userId: string}) {
  const [orders, setOrders] = useState<UnconfirmedOrder[]>([]);
  const [checking, setChecking] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const mode = getRazorpayKeyMode(process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID);
        if (mode === 'unknown') {
          if (active) setOrders([]);
          return;
        }
        const {data, error} = await createClient()
          .from('payment_orders')
          .select('id,provider_order_id,plan_code,addon_code,amount_paise,currency,created_at')
          .eq('user_id', userId)
          .eq('mode', mode)
          .eq('status', 'created')
          .order('created_at', {ascending: false})
          .limit(5);
        if (!active) return;
        // A row a failed full-grant redeem left at `created` has amount 0: that is a code grant, not a payment, and
        // its own screen already told the reader the grant failed. It is not a payment this notice can speak for.
        setOrders(error ? [] : ((data as UnconfirmedOrder[] | null) || []).filter((o) => o.amount_paise > 0));
      } catch {
        if (active) setOrders([]);
      } finally {
        if (active) setChecking(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [userId, revision]);

  /**
   * Retire an order the reader started and walked away from (live, 20 Dec 2026: the notice told them not to pay again
   * and gave them nothing to do about it). `expired` is what the route writes - the order was never charged, so it is
   * retired, not failed. The list is re-read afterwards rather than spliced, so the notice always shows what the
   * database holds.
   */
  async function cancelOrder(id: string) {
    if (cancelling) return;
    setCancelling(true);
    setCancelError(null);
    try {
      const supabase = createClient();
      const {data: {session}} = await supabase.auth.getSession();
      if (!session?.access_token) {
        setCancelError('Sign in again to cancel this order.');
        return;
      }
      const res = await fetch('/api/billing/orders/cancel', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}`},
        body: JSON.stringify({orderId: id}),
      });
      if (!res.ok) {
        const out = await res.json().catch(() => ({}));
        setCancelError(
          res.status === 404
            ? 'That order is already closed.'
            : out?.error || 'Could not cancel that order. Try again in a moment.'
        );
        return;
      }
      setRevision((x) => x + 1);
    } catch {
      setCancelError('Could not cancel that order. Try again in a moment.');
    } finally {
      setCancelling(false);
    }
  }

  if (orders.length === 0) return null;
  const newest = orders[0];
  const item = newest.plan_code
    ? `${newest.plan_code} plan`
    : newest.addon_code
      ? `${newest.addon_code} add-on`
      : 'payment order';
  const pastSweepWindow = Date.now() - new Date(newest.created_at).getTime() > SWEEP_WINDOW_MS;

  return (
    <section
      role="status"
      aria-label="Unconfirmed payment"
      data-testid="pricing-unconfirmed-order"
      className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-slate-800 space-y-3 break-words"
    >
      <h2 className="font-bold">A checkout from an earlier visit was not confirmed</h2>
      {/* 21 Dec 2026: the heading here was "A payment from an earlier checkout is still being checked", and under a
          day old the line said "We check the same payment again without making another charge". Nothing checked
          anything: no cron, function or worker touched payment_orders, and the only check that existed was the reader
          pressing a button. The abandoned-order sweep now retires the rows the provider proves were never attempted,
          so after it runs there is usually nothing here at all.

          22 Dec 2026: this used to branch on age, telling a reader whose order was more than a day old that it "was
          never completed" with "nothing added to your account". Age cannot support that sentence. decideSweep skips
          any order whose provider facts show attempts !== 0 or a non-empty payments list and leaves it at `created` on
          purpose, so the oldest row in this notice is exactly the row most likely to have had an attempt - and
          attempts and paymentsCount are not columns here, they come from the provider, with a failed read meaning
          PROVIDER_ERROR rather than zero. The banner cannot evaluate that guard without a provider call per render,
          so it does not claim non-completion at all: every row is stated in the uncertain register, which is true
          whatever the provider would say. `pastSweepWindow` survives only to decide whether "Check again" could change the
          answer, because nothing writes to a row past the sweep window.

          22 Dec 2026, later the same day: this sentence used to end "if the first one also went through, a duplicate is
          refundable, so the choice is yours". The published policy (src/app/refund-policy/page.tsx) promises a refund
          only for "a duplicate or failed-but-debited payment", defines a duplicate as "multiple debits for the same
          order", and says it is "reviewed and refunded ... within 5-7 business days" - so a second checkout paid twice
          is not the case it names, and even the case it names is a review, not an entitlement. A payment screen must
          not promise money the policy does not promise, and a hedge ("may be refundable") reads worse than silence, so
          the promise is gone from the source and the support route carries it. */}
      <p>
        {`A checkout you started ${formatStamp(newest.created_at)} has not been confirmed yet. Access is added only once a payment is confirmed. Paying again would start a second checkout - if both went through, contact support and we will sort it out.`}
      </p>
      <p className="text-xs break-all">
        Order: {newest.provider_order_id || newest.id} · {item} · {money(newest.amount_paise, newest.currency)}
      </p>
      <p>
        If you were debited, contact{' '}
        <a className="underline" href="mailto:support@careermonke.com">support@careermonke.com</a> with the reference
        before you pay again.
      </p>
      {orders.length > 1 && (
        <p className="text-xs">{orders.length} earlier orders are unconfirmed; the newest is shown here.</p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {/* "Check again" re-reads the row, and nothing writes to a row past the sweep window, so outside the window
            the button cannot change the answer. A control that cannot change anything is the same lie the heading
            used to be, so it is only offered while a payment could still be settling. */}
        {!pastSweepWindow && (
          <button
            type="button"
            disabled={checking}
            onClick={() => {
              setChecking(true);
              setRevision((x) => x + 1);
            }}
            className="rounded-lg bg-blue-600 px-4 py-3 text-white font-semibold disabled:opacity-50"
          >
            {checking ? 'Checking...' : 'Check again'}
          </button>
        )}
        <a className="underline" href="/settings?tab=billing">Payment history</a>
        <button
          type="button"
          disabled={cancelling || checking}
          onClick={() => cancelOrder(newest.id)}
          className="underline disabled:opacity-50"
        >
          {cancelling ? 'Cancelling...' : 'Cancel this order'}
        </button>
      </div>
      {cancelError ? (
        <p role="alert" className="text-xs font-semibold text-amber-800">
          {cancelError}
        </p>
      ) : null}
    </section>
  );
}
