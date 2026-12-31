"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { createStaleBuildGuard, noteCheckout } from "@/lib/build/staleBuild";

/** How often an open /pricing page asks which build is live. One small uncached read, and only while it is in view. */
export const PRICE_CHECK_MS = 60_000;

/**
 * Keeps an open /pricing page on today's prices (31 Dec 2026).
 *
 * The prices are compiled into the page. The site-wide guard looks when a tab is looked at again, so two readers still
 * saw the old number after a deploy: one who stays on the page, and one who arrives on it from another page inside an
 * old tab. This looks on arrival and once a minute while the page is in view. The payment events are heard here too, so
 * no look reloads the page under an open payment.
 *
 * Mounted in the root layout next to the site-wide guard, and it does nothing on any other page. It renders nothing.
 */
export function PriceFreshnessWatcher() {
  const onPricing = usePathname() === "/pricing";

  useEffect(() => {
    if (!onPricing) return;
    const guard = createStaleBuildGuard();
    if (!guard) return;

    guard.checkNow();
    const timer = window.setInterval(guard.checkNow, PRICE_CHECK_MS);
    document.addEventListener("cm:checkout-open", noteCheckout);
    document.addEventListener("cm:checkout-closed", noteCheckout);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("cm:checkout-open", noteCheckout);
      document.removeEventListener("cm:checkout-closed", noteCheckout);
    };
  }, [onPricing]);

  return null;
}
