"use client";

// One paywall design for the whole product (owner, 15 Dec: "replace this one with the second one").
//
// The reference is the tracker's lock screen (ProLockScreen, owner's HTML of 6 Dec). This is that markup with the
// per-feature copy lifted into props, so every surface a Free reader meets draws the same screen: solid icon tile,
// large title, the three plan cards, plain feature rows with a tick, the lime CTA.
//
// Prices and durations come from PLAN_PRICING, never from the caller.
import React, { useEffect, useState } from "react";
import Link from "next/link";
import { PLAN_PRICING } from "@/config/plans";
import "@/styles/sora-local.css";
import "@/styles/pro-lock-screen.css";

type PlanId = "weekly" | "monthly" | "quarterly";

const PLAN_IDS: PlanId[] = ["weekly", "monthly", "quarterly"];
const KB_COLUMNS = ["Saved", "Applied", "Interview", "Offer"];

export type PaywallFeature = [label: string, detail: string];

/** The three every paywall has shown so far. A surface with its own list passes one. */
export const PAYWALL_FEATURES: PaywallFeature[] = [
  ["Full job details", "Verified employer names, salaries, remote scope and direct apply links."],
  ["Compatibility scores", "Instant fit percentages from your verified skills and experience."],
  ["Your top 10 jobs", "The 10 highest-matching roles across the full live dataset."],
];

function Icon({ d, size, sw = 2 }: { d: React.ReactNode; size?: number; sw?: number }) {
  return (
    <svg
      className="ic"
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={sw}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={size ? { width: size, height: size, rotate: "90deg" } : undefined}
    >
      {d}
    </svg>
  );
}

export default function PaywallScreen({
  title,
  subtitle,
  features = PAYWALL_FEATURES,
  /** "radar" draws the 3D globe behind the copy; every other surface gets the tracker's board. */
  backdrop = "board",
  /** Where the CTA goes today. It navigates, it does not buy - the checkout path is unchanged (main, 15 Dec). */
  nextPath = "/pricing",
  backHref = "/jobs",
  backLabel = "Back to jobs",
  onBack,
  testId = "paywall-screen",
  idPrefix = "cmPaywall",
  extra,
}: {
  title: string;
  subtitle: string;
  features?: PaywallFeature[];
  backdrop?: "board" | "radar";
  nextPath?: string;
  backHref?: string;
  backLabel?: string;
  /**
   * The surface's own way out, for a surface that draws this screen in place on a route it is already on (main,
   * 15 Dec). The jobs feed draws it over /jobs itself, so a link to /jobs there is a navigation to the current URL
   * and closes nothing; that surface passes the handler that puts the feed back instead. Absent - radar, tracker -
   * keeps the link.
   */
  onBack?: () => void;
  testId?: string;
  idPrefix?: string;
  /** A control a surface already had and must keep (the jobs screen's Sign Out). Presentation stays B's. */
  extra?: React.ReactNode;
}) {
  const radar = backdrop === "radar";
  const [plan, setPlan] = useState<PlanId>("monthly");
  const titleId = `${idPrefix}Title`;

  useEffect(() => {
    if (!radar) return;
    // Owner globe module (bundles cobe, no npm dependency or CDN); same one the landing page uses.
    let stop: (() => void) | undefined;
    let cancelled = false;
    const globeSrc: string = "/landing/cm-globe.js";
    import(/* webpackIgnore: true */ globeSrc)
      .then((m: unknown) => {
        if (cancelled) return;
        stop = (m as { initCmGlobe: () => () => void }).initCmGlobe();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (stop) stop();
    };
  }, [radar]);

  return (
    <section
      className={`cmlock lock${radar ? " is-radar" : ""}`}
      aria-labelledby={titleId}
      data-testid={testId}
      data-kind={backdrop}
    >
      {radar ? (
        <>
          <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
            <defs>
              <filter id="cmSticker" x="-30%" y="-30%" width="160%" height="160%">
                <feMorphology in="SourceAlpha" operator="dilate" radius="2.4" result="d" />
                <feFlood floodColor="#fff" />
                <feComposite in2="d" operator="in" result="o" />
                <feMerge>
                  <feMergeNode in="o" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>
          </svg>
          <div className="r-globe">
            <div className="cm-globe">
              <canvas
                id="cmCv"
                tabIndex={0}
                role="img"
                aria-label="Preview of the 3D job radar: a globe with job hubs. Drag or use the arrow keys to spin."
              />
              <div className="cm-pins" id="cmPins" aria-hidden="true" />
            </div>
          </div>
        </>
      ) : (
        <div className="lock-bg" aria-hidden="true">
          <div className="kb">
            {KB_COLUMNS.map((c, i) => (
              <div className="kb-c" key={c}>
                <b>{c}</b>
                {Array.from({ length: 4 - i }).map((_, k) => (
                  <i className="kb-k" key={k} />
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="lock-c">
        <span className="lock-ic">
          <Icon
            d={
              <>
                <rect x="4" y="10.5" width="16" height="10.5" rx="2.5" />
                <path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" />
              </>
            }
          />
        </span>
        <h2 id={titleId}>{title}</h2>
        <p>{subtitle}</p>
        <div className="pp">
          {PLAN_IDS.map((id) => (
            <button type="button" key={id} aria-pressed={plan === id} onClick={() => setPlan(id)}>
              <span>{PLAN_PRICING[id].name}</span>
              <b className="tnum">₹{PLAN_PRICING[id].price_inr.toLocaleString("en-IN")}</b>
              <small>{PLAN_PRICING[id].duration_days} days</small>
            </button>
          ))}
        </div>
        <ul>
          {features.map(([t, d]) => (
            <li key={t}>
              <span className="ok">
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              </span>
              <span>
                <b>{t}</b>
                {d}
              </span>
            </li>
          ))}
        </ul>
        <Link className="btn btn-cta" href={nextPath}>
          View Pro plans
        </Link>
        <p className="pay">UPI, RuPay, NetBanking and cards · no auto-renewal</p>
        {onBack ? (
          <button type="button" className="back" onClick={onBack} data-testid={`${testId}-back`}>
            <Icon size={16} sw={2.2} d={<path d="m6 9 6 6 6-6" />} />
            {backLabel}
          </button>
        ) : (
          <Link className="back" href={backHref}>
            <Icon size={16} sw={2.2} d={<path d="m6 9 6 6 6-6" />} />
            {backLabel}
          </Link>
        )}
        {extra}
      </div>
    </section>
  );
}
