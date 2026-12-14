"use client";

import React from "react";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Lock,
  Sparkles,
  Building2,
  TrendingUp,
  CheckCircle2,
  LogOut,
  ArrowRight,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { PLAN_PRICING, formatPriceINR } from "@/config/plans";

interface ProUpgradeScreenProps {
  title?: string;
  subtitle?: string;
  /**
   * Same-site path to send the reader back to once a payment is confirmed (owner, 14 Dec: a reader who tapped a
   * job lands back on that job). Absent everywhere else, and the CTA is the plain /pricing link it has always been.
   */
  nextPath?: string;
}

export default function ProUpgradeScreen({
  title = "Unlock Career Monke Pro",
  subtitle = "Complete your membership to access full job details, and match scores.",
  nextPath,
}: ProUpgradeScreenProps) {
  const [selectedPlanId, setSelectedPlanId] = useState<"weekly" | "monthly" | "quarterly">("monthly");
  // Sign Out only belongs on a screen a signed-in reader is looking at: a guest who taps a locked card
  // gets this same screen, and the button used to sit there with nothing to sign out of.
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let live = true;
    createClient()
      .auth.getSession()
      .then(({ data }: { data: { session: unknown } }) => {
        if (live) setSignedIn(Boolean(data.session));
      })
      .catch(() => {
        if (live) setSignedIn(false);
      });
    return () => {
      live = false;
    };
  }, []);

  const handleSignOut = async () => {
    try {
      const supabase = createClient();
      await supabase.auth.signOut();
      window.location.href = "/";
    } catch {}
  };

  const proFeatures = [
    {
      icon: Building2,
      title: "Full Job Details",
      desc: "Verified employer names, salaries, remote scope, and direct apply links.",
    },
    {
      icon: TrendingUp,
      title: "Compatibility Scores",
      desc: "Instant fit percentages computed from your verified skills and experience.",
    },
    {
      icon: Sparkles,
      title: "Your Top 10 Jobs",
      desc: "The 10 highest-matching roles ranked across our full live dataset.",
    },
  ];

  return (
    <div className="min-h-[80vh] flex items-center justify-center p-4 sm:p-6 animate-fadeIn">
      <div className="w-full max-w-xl bg-surface rounded-tk-2xl border border-line p-6 sm:p-8 shadow-tk-xl space-y-6 text-center text-ink">
        {/* Lock Badge */}
        <div className="w-14 h-14 rounded-tk-2xl bg-brand-50 border border-brand-200 text-brand-600 flex items-center justify-center mx-auto shadow-tk-xs">
          <Lock className="w-7 h-7" />
        </div>

        {/* Heading */}
        <div className="space-y-2">
          <h1 className="text-2xl sm:text-3xl font-black text-ink tracking-tight">
            {title}
          </h1>
          <p className="text-xs sm:text-sm text-ink-muted max-w-md mx-auto leading-relaxed">
            {subtitle}
          </p>
        </div>

        {/* Plan Switcher */}
        <div className="grid grid-cols-3 gap-2 p-1 bg-surface-muted rounded-tk-xl border border-line">
          <button
            type="button"
            onClick={() => setSelectedPlanId("weekly")}
            className={`py-2 px-2 rounded-tk-lg text-xs font-bold transition cursor-pointer flex flex-col items-center justify-center gap-0.5 ${
              selectedPlanId === "weekly"
                ? "bg-surface text-brand-600 shadow-tk-xs border border-line"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            <span>{PLAN_PRICING.weekly.name}</span>
            <span className="text-[11px] font-semibold text-ink-muted">
              {formatPriceINR(PLAN_PRICING.weekly.price_inr)} / {PLAN_PRICING.weekly.duration_days}d
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSelectedPlanId("monthly")}
            className={`py-2 px-2 rounded-tk-lg text-xs font-bold transition cursor-pointer flex flex-col items-center justify-center gap-0.5 ${
              selectedPlanId === "monthly"
                ? "bg-surface text-brand-600 shadow-tk-xs border border-line"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            <span>{PLAN_PRICING.monthly.name}</span>
            <span className="text-[11px] font-semibold text-ink-muted">
              {formatPriceINR(PLAN_PRICING.monthly.price_inr)} / {PLAN_PRICING.monthly.duration_days}d
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSelectedPlanId("quarterly")}
            className={`py-2 px-2 rounded-tk-lg text-xs font-bold transition cursor-pointer flex flex-col items-center justify-center gap-0.5 ${
              selectedPlanId === "quarterly"
                ? "bg-surface text-brand-600 shadow-tk-xs border border-line"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            <span>{PLAN_PRICING.quarterly.name}</span>
            <span className="text-[11px] font-semibold text-ink-muted">
              {formatPriceINR(PLAN_PRICING.quarterly.price_inr)} / {PLAN_PRICING.quarterly.duration_days}d
            </span>
          </button>
        </div>

        {/* Feature Cards Grid */}
        <div className="grid grid-cols-1 gap-2.5 text-left">
          {proFeatures.map((feat) => {
            const Icon = feat.icon;
            return (
              <div
                key={feat.title}
                className="flex items-start gap-3 p-3.5 rounded-tk-xl bg-surface-subtle border border-line hover:border-line-strong transition"
              >
                <div className="p-2 rounded-tk-lg bg-surface text-brand-600 border border-line shrink-0">
                  <Icon className="w-4 h-4" />
                </div>
                <div className="space-y-0.5 min-w-0">
                  <h3 className="text-xs sm:text-sm font-bold text-ink flex items-center gap-1.5">
                    <span>{feat.title}</span>
                    <CheckCircle2 className="w-3.5 h-3.5 text-success-600" />
                  </h3>
                  <p className="text-xs text-ink-muted leading-normal">
                    {feat.desc}
                  </p>
                </div>
              </div>
            );
          })}
        </div>

        {/* Primary Action Button: Links to /pricing */}
        {/* Mobile: pinned to the bottom of the viewport so the CTA is visible without scrolling (owner, 7 Dec). Desktop: unchanged. */}
        <div
          data-testid="pro-upgrade-cta"
          className="sticky bottom-0 z-10 -mx-6 space-y-2 border-t border-line bg-surface px-6 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:static sm:z-auto sm:mx-0 sm:mb-0 sm:border-0 sm:bg-transparent sm:px-0 sm:pb-0 sm:pt-2"
        >
          <Link
            href={nextPath ? `/pricing?next=${encodeURIComponent(nextPath)}` : "/pricing"}
            className="w-full h-12 rounded-tk-lg bg-brand-600 hover:bg-brand-700 text-ink-inverse font-semibold flex items-center justify-center gap-2 shadow-tk-sm transition-colors cursor-pointer text-sm sm:text-base min-h-[48px]"
          >
            <span>View Pro Plans</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
          <p className="text-xs text-ink-muted font-medium">
            UPI, RuPay, NetBanking & Cards
          </p>
        </div>

        {/* Secondary Navigation */}
        <div className="pt-4 border-t border-line flex items-center justify-between text-xs text-ink-muted">
          <Link href="/" className="hover:text-brand-600 font-medium">
            ← Back to Home
          </Link>
          {signedIn && (
            <button
              type="button"
              onClick={handleSignOut}
              className="hover:text-danger-600 font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
