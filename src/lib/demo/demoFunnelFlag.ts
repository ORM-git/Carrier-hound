/**
 * The demo funnel's flag, resolved in exactly one place.
 *
 * Owner, 14 Dec: the demo goes live by deploying code, not by editing the Pages environment map. A PATCH on that map
 * round-trips sixteen secret_text entries that come back with empty values, so writing one flag back risks wiping the
 * service-role key, the Razorpay secrets and the Upstash tokens. The registry entry therefore ships ON, and the
 * variable is only an override: set it to 0 (or false/off/no) for a kill switch that needs no code change.
 *
 * Both readers of the flag go through `demoFunnelEnabledFrom`:
 *  - the landing page, at build time, through DEMO_FUNNEL_ENABLED_AT_BUILD - its CTA is decided when the HTML is
 *    written, so it must stay static and cannot become a client fetch;
 *  - the demo API routes, per request, through demoFunnelEnabled() in demoFlag.ts, which reads the host environment.
 *
 * Two readers of one name is how tonight's "variable set, build never read it" failure happened. One resolution means
 * the CTA can never point at a demo the API refuses, in either direction.
 */

import { isFlagEnabled } from "@/lib/flags/flags";

export const DEMO_FUNNEL_FLAG = "NEXT_PUBLIC_GUEST_DEMO_ENABLED";

/**
 * The one resolution. Takes the raw value so both sides can hand it their own source: the build hands it the inlined
 * literal, the routes hand it the host environment (Cloudflare binding first, then process.env).
 *
 * Unset is ON, because the registry entry is named in SHIP_ON_FLAGS. An explicit 0/false/off/no is OFF.
 */
export function demoFunnelEnabledFrom(raw: string | null | undefined): boolean {
  return isFlagEnabled(DEMO_FUNNEL_FLAG, { [DEMO_FUNNEL_FLAG]: raw ?? undefined });
}

/**
 * The landing's resolution, fixed when the bundle is written.
 *
 * The literal `process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED` access is load-bearing: Next inlines only a static name,
 * so a computed key would ship a webpack process shim and read as undefined in the browser.
 */
export const DEMO_FUNNEL_ENABLED_AT_BUILD = demoFunnelEnabledFrom(process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED);
