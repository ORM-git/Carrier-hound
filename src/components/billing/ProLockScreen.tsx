"use client";

// Non-Pro upsell for Radar, Tracker and the job tap on Jobs. Exact port of the owner's HTML (6 Dec 2026, v-lock view).
// Prices come from PLAN_PRICING (live source of truth), not hardcoded.
import { useEffect, useState } from "react";
import Link from "next/link";
import { PLAN_PRICING } from "@/config/plans";
import "@/styles/sora-local.css";
import "@/styles/pro-lock-screen.css";

type Kind = "radar" | "tracker" | "jobs";
type PlanId = "weekly" | "monthly" | "quarterly";

// Per-surface copy. The layout, plan chips, perks and CTA are shared; only the words differ, so a
// new surface adds a row here instead of a second component (owner, 10 Dec: one paywall, not two).
const COPY: Record<Kind, { title: string; subtitle: string; back: string }> = {
  radar: {
    title: "Unlock the 3D job radar",
    subtitle: "The interactive 3D globe radar is for Career Monke Pro members.",
    back: "Back to jobs",
  },
  tracker: {
    title: "Unlock application tracker",
    subtitle: "Upgrade to Career Monke Pro to save jobs, track interview stages and manage your pipeline.",
    back: "Back to jobs",
  },
  jobs: {
    title: "Unlock full job details",
    subtitle: "Upgrade to Career Monke Pro to see verified employer names, salaries, remote scope and direct apply links.",
    back: "Back to all jobs",
  },
};

const PLAN_IDS: PlanId[] = ["weekly", "monthly", "quarterly"];
const KB_COLUMNS = ["Saved", "Applied", "Interview", "Offer"];

const PERKS: [string, string][] = [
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

export default function ProLockScreen({ kind, onBack }: { kind: Kind; onBack?: () => void }) {
  const radar = kind === "radar";
  const copy = COPY[kind];
  const [plan, setPlan] = useState<PlanId>("monthly");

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
      aria-labelledby="cmLockTitle"
      data-testid="pro-lock-screen"
      data-kind={kind}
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
              <linearGradient id="cmg-tech" gradientUnits="userSpaceOnUse" x1="2" y1="4" x2="22" y2="20">
                <stop offset="0" stopColor="#38BDF8" />
                <stop offset=".5" stopColor="#4F6BFF" />
                <stop offset="1" stopColor="#8B5CF6" />
              </linearGradient>
              <linearGradient id="cmg-marketing" gradientUnits="userSpaceOnUse" x1="3" y1="6" x2="21" y2="18">
                <stop offset="0" stopColor="#FFB020" />
                <stop offset=".5" stopColor="#FF6A3D" />
                <stop offset="1" stopColor="#F43F8E" />
              </linearGradient>
              <linearGradient id="cmg-hr" gradientUnits="userSpaceOnUse" x1="2" y1="3" x2="22" y2="21">
                <stop offset="0" stopColor="#34D399" />
                <stop offset=".55" stopColor="#10B981" />
                <stop offset="1" stopColor="#06B6D4" />
              </linearGradient>
              <linearGradient id="cmg-analysis" gradientUnits="userSpaceOnUse" x1="3" y1="21" x2="21" y2="3">
                <stop offset="0" stopColor="#F97316" />
                <stop offset=".5" stopColor="#F59E0B" />
                <stop offset="1" stopColor="#FACC15" />
              </linearGradient>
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
        <h2 id="cmLockTitle">{copy.title}</h2>
        <p>{copy.subtitle}</p>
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
          {PERKS.map(([t, d]) => (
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
        <Link className="btn btn-cta" href="/pricing">
          View Pro plans
        </Link>
        <p className="pay">UPI, RuPay, NetBanking and cards · no auto-renewal</p>
        {onBack ? (
          <button type="button" className="back" onClick={onBack}>
            <Icon size={16} sw={2.2} d={<path d="m6 9 6 6 6-6" />} />
            {copy.back}
          </button>
        ) : (
          <Link className="back" href="/jobs">
            <Icon size={16} sw={2.2} d={<path d="m6 9 6 6 6-6" />} />
            {copy.back}
          </Link>
        )}
      </div>
    </section>
  );
}
