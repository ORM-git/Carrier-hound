"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * The one exit every Pro-gated resume route takes (owner, 29 Dec 2026: "resume section ko lock kardo").
 *
 * A reader who asks for a resume route without a plan is sent to the one screen where a plan is actually bought,
 * carrying the page they asked for as the way back once payment is confirmed. Same exit as the tracker's paywall
 * (owner, 17 Dec 2026: "wherever a paywall appears, take them to the pricing page"), which is the pattern this copies
 * rather than a second lock style.
 *
 * It lives in one file because two routes now use it - `/resume` and `/resume/manual` - and a gate on the resume page
 * that left its sibling open would be a false lock: a typed URL does not need an entry point. The tracker keeps its own
 * copy of this shape; that one is untouched here.
 *
 * The divergence from the tracker is deliberate (main, 29 Dec 2026): the tracker fails CLOSED on a plan read that has
 * not answered, and these routes fail OPEN. The two mistakes are not the same size. Failing closed would tell a paying
 * Pro reader to buy what they already own, which reads as alarm or a support message; failing open briefly shows a
 * Free reader a page they should not have. One costs a customer's confidence, the other costs a page view.
 *
 * So callers must redirect only on a read that came back and said Free - never on a read that never came back. That
 * invariant depends on the caller passing a resolved user id to `getProAccessStatus`: its one unread path
 * (`unauthenticatedDefault`) answers a definitive Free when no id resolves, and a caller that omits the id would turn
 * this fail-open gate into a closed one for a paying reader.
 */
export default function RedirectToPricing({ next, from }: { next: string; from?: "resume" }) {
  const router = useRouter();
  useEffect(() => {
    // `from` is the gate's own name, so /pricing can say why the reader is there instead of printing the generic
    // return line. It is a closed value, never a free-form path: the page only ever prints copy for a reason it knows
    // (1 Jan 2027: a Free reader bounced /resume -> /pricing -> /resume, four cycles in one session, because neither
    // page said what the gate was for).
    router.replace(`/pricing?next=${encodeURIComponent(next)}${from ? `&from=${from}` : ""}`);
  }, [router, next, from]);
  return null;
}
