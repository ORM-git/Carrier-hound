"use client";

import React from "react";
import { PLANS, PAID_PLANS_DISPLAY_ORDER, formatPriceINR } from "@/config/plans";

/**
 * A payment page must never be blank.
 *
 * Live, 22 Dec: the owner's screen recording shows /pricing with the sidebar and the PRICING heading and an empty
 * content pane, reached from /jobs. There is no boundary under this segment, so any throw inside the page replaces
 * the whole segment with nothing - a lost sale that also looks like a dead site. This boundary renders the real
 * prices from the same config the page uses, says plainly that the plan state could not be read, and offers the one
 * action that costs nothing: load it again.
 *
 * It does not sell anything. The page cannot know which plan the reader already owns when it could not read that, and
 * offering to sell someone the plan they already paid for is worse than showing no button at all - the same rule the
 * page itself follows at page.tsx:675.
 */
export default function PricingError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const plans = PAID_PLANS_DISPLAY_ORDER.map((id) => PLANS.find((p) => p.id === id)).filter(Boolean) as Array<{
    id: string;
    name: string;
    price: number;
    billingText: string;
  }>;

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10" data-testid="pricing-fallback">
      <h1 className="text-[22px] font-bold text-[#0B1437]">Plans and pricing</h1>
      <p className="mt-2 text-[14px] leading-relaxed text-[#64748B]" data-testid="pricing-fallback-note">
        This page couldn&apos;t load your plan details, so it isn&apos;t selling anything right now. The prices are
        below. Reload before you buy, so you don&apos;t pay twice for a plan you already own.
      </p>

      <div className="mt-6 grid gap-3 sm:grid-cols-3">
        {plans.map((plan) => (
          <div key={plan.id} className="rounded-xl border border-[#E2E8F0] bg-white p-4" data-testid={`pricing-fallback-plan-${plan.id}`}>
            <p className="text-[15px] font-semibold text-[#0B1437]">{plan.name}</p>
            <p className="mt-1 text-[20px] font-bold text-[#0B1437]" data-testid={`pricing-fallback-price-${plan.id}`}>
              {formatPriceINR(plan.price)}
            </p>
            <p className="mt-1 text-[12px] text-[#64748B]">{plan.billingText}</p>
          </div>
        ))}
      </div>

      <p className="mt-4 text-[12px] text-[#64748B]">
        Every plan unlocks the same thing: full access to the job listings.
      </p>

      <button
        type="button"
        onClick={() => reset()}
        className="mt-6 rounded-lg bg-[#2563EB] px-4 py-2 text-[13px] font-semibold text-white"
        data-testid="pricing-fallback-reload"
      >
        Reload this page
      </button>
    </main>
  );
}
