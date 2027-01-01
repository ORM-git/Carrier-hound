"use client";

import Link from "next/link";
import React, { useCallback, useEffect, useRef, type ComponentProps, type MouseEvent } from "react";
import { getProAccessStatus } from "@/lib/billing/subscription";
import { createClient } from "@/lib/supabase/client";

/**
 * One guard for every Resume entry point (main, 1 Jan 2027).
 *
 * The resume routes are Pro. A Free reader who clicks Resume used to be sent by the route itself - /resume answers a
 * definitive Free with a redirect to /pricing - and the app then offered Resume again from six other places, so the
 * reader clicked and bounced: session 01a2c9cb-f8b9-7ca3-bb44-7642540f1532 walked four cycles and 36 clicks before
 * leaving. Seven entry points that behave differently is how a reader gets a different answer depending on where they
 * clicked, so all seven go through this component: a Free reader lands on /pricing with the line that says why, and a
 * Pro reader goes where they asked.
 *
 * Two deliberate properties.
 *
 * It answers before the click, not during it. The read is started on mount and again on hover or focus, so a click
 * either knows the answer already or is left alone. A click is never held while a request runs.
 *
 * It only ever intervenes on a definitive Free. A read that never answered - no session, an error, a status that is
 * not definitive - leaves the link exactly as it was and the route decides, which is the fail-open rule the resume
 * routes already keep: telling a paying Pro reader to buy what they own costs more than a Free reader seeing a page
 * for a moment.
 *
 * The answer is not cached here: getProAccessStatus keeps its own short cache and drops it on careermonke_pro_updated
 * and the other session events, so a reader who upgrades and then clicks Resume is not sent back to the page they
 * just paid on.
 */
type Access = "unknown" | "pro" | "free";

export default function ResumeGateLink({
  href = "/resume",
  onClick,
  onPointerEnter,
  onFocus,
  // The rail hands every item its prefetch mode. This link keeps next/link's own behaviour, so the mode is accepted
  // and dropped rather than forwarded to the DOM, where React would warn about an unknown attribute.
  mode: _mode,
  ...rest
}: Omit<ComponentProps<typeof Link>, "href"> & { href?: string; mode?: unknown }) {
  const access = useRef<Access>("unknown");
  const asked = useRef(false);

  const resolve = useCallback(() => {
    if (asked.current) return;
    asked.current = true;
    void (async () => {
      try {
        const { data } = await createClient().auth.getSession();
        const id = data.session?.user?.id;
        // No resolved id: getProAccessStatus would answer a definitive Free for "nobody", which would turn this
        // fail-open guard into a closed one for a signed-in Pro reader. Ask only when there is someone to ask about.
        if (!id) return;
        const status = await getProAccessStatus(id);
        if (!status.isDefinitive) return;
        access.current = status.isPro ? "pro" : "free";
      } catch {
        // Unknown stays unknown: the link behaves as it did before this component existed.
      }
    })();
  }, []);

  useEffect(() => {
    resolve();
  }, [resolve]);

  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented) return;
    // Modified clicks and anything but the primary button belong to the browser: a new tab, a download, a context
    // menu. Guessing at those would take a control away from the reader.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    if (access.current !== "free") return;
    e.preventDefault();
    window.location.assign(`/pricing?next=${encodeURIComponent(href)}&from=resume`);
  };

  return (
    <Link
      {...rest}
      href={href}
      onClick={handleClick}
      onPointerEnter={(e) => {
        onPointerEnter?.(e);
        resolve();
      }}
      onFocus={(e) => {
        onFocus?.(e);
        resolve();
      }}
    />
  );
}
