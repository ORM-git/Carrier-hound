"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import BrandIcon from "@/components/BrandIcon";
import { X, ChevronRight, ChevronLeft, Check } from "lucide-react";

/** How long the tour waits for its first anchor before showing a step with nothing to point at. */
const TOUR_ANCHOR_WAIT_MS = 2500;
/** How often it looks again while waiting: short enough to start as soon as the feed paints. */
const TOUR_ANCHOR_POLL_MS = 150;

export interface TourStepDefinition {
  id: string;
  anchorSelector: string;
  title: string;
  description: string;
}

export const TOUR_STEPS: TourStepDefinition[] = [
  {
    id: "score",
    anchorSelector: '[data-tour="tour-score"]',
    title: "Your compatibility score",
    description: "Every listing we can rate carries a compatibility score, so you can see how close a role is to your profile before you open it.",
  },
  {
    id: "filters",
    anchorSelector: '[data-tour="tour-filters"]',
    title: "Adjust Your Job Preferences",
    description: "Narrow the list anytime by location, job type, work model and experience level.",
  },
  {
    id: "company",
    anchorSelector: '[data-tour="tour-company"]',
    title: "Company and role",
    description: "Each card names the company and the role up front, so you can scan the feed without opening anything.",
  },
  {
    id: "facts",
    anchorSelector: '[data-tour="tour-card-facts"]',
    title: "Job details on the card",
    description: "Location, work model, level, experience and salary sit on the card itself, so the first pass needs no click.",
  },
  {
    id: "card",
    // Owner, 15 Dec: "koi b job me tap kare to paywall aana chahiye". The step still points at the card, but what a
    // tap opens is now the paywall, so the copy says that instead of promising a listing the reader cannot open.
    anchorSelector: '[data-tour="tour-job-details"]',
    title: "Pro opens the full listing",
    description: "Tap any card to see what Pro unlocks - the complete listing, its requirements and the official apply link.",
  },
];

/**
 * Owner, 14 Dec: every filter except category is locked for a free reader, and any tap opens the tracker paywall.
 * The filters step therefore invites the tap instead of promising filters the reader cannot use - the paywall is
 * what explains Pro. Pro readers keep the original line, which is true for them.
 */
export const FILTERS_STEP_LOCKED_DESCRIPTION =
  "Tap a filter to see what Pro unlocks - the category you picked stays free.";

export interface JobsProductTourProps {
  isActive: boolean;
  onComplete: () => void;
  onExit: () => void;
  /**
   * Reports which step is active, and how many steps are showing, as each one becomes active and once on mount.
   * The funnel needs it because step 5 is a card click and steps 1-4 are not, so a card click cannot be told
   * apart from a step change without the index (owner's funnel lane, 14 Dec). Completion stays the fallback.
   */
  onStepChange?: (index: number, total: number) => void;
  /** True when filters other than category open the paywall for this reader (see FILTERS_STEP_LOCKED_DESCRIPTION). */
  filtersLocked?: boolean;
}

interface TargetRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export default function JobsProductTour({
  isActive,
  onComplete,
  onExit,
  onStepChange,
  filtersLocked = false,
}: JobsProductTourProps) {
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  // Held in a ref so a caller passing a fresh lambda each render does not re-fire the report on every render.
  const onStepChangeRef = useRef<JobsProductTourProps["onStepChange"]>(onStepChange);
  onStepChangeRef.current = onStepChange;
  const [targetRect, setTargetRect] = useState<TargetRect | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  /**
   * Whether any step has actually been shown yet.
   *
   * A tour that completes before it has shown one step is not a finished tour, and in the demo completion is the
   * sign-up hand-off: a feed that had not painted its cards yet made the tour skip every step and take the guest
   * straight from "pick a category" to /signup without showing them anything. Reproduced live twice on 14 Dec.
   */
  const hasShownStepRef = useRef(false);

  // Helper to determine if element is visible and connected
  const isElementVisible = useCallback((el: Element | null): boolean => {
    if (!el || !el.isConnected) return false;
    if (typeof window !== "undefined" && window.getComputedStyle) {
      try {
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") return false;
      } catch {}
    }
    if ("offsetParent" in el && (el as HTMLElement).offsetParent === null) {
      const isFixed =
        typeof window !== "undefined" &&
        window.getComputedStyle &&
        window.getComputedStyle(el).position === "fixed";
      const isJsdom =
        typeof navigator !== "undefined" && navigator.userAgent.includes("jsdom");
      if (!isFixed && !isJsdom) {
        return false;
      }
    }
    return true;
  }, []);

  // The same anchor can exist on a hidden mobile control and a visible desktop one: use the first visible.
  const findVisibleTarget = useCallback(
    (selector: string): HTMLElement | null => {
      if (typeof document === "undefined") return null;
      return (Array.from(document.querySelectorAll(selector)) as HTMLElement[]).find((el) => isElementVisible(el)) ?? null;
    },
    [isElementVisible]
  );

  // Find valid visible targets
  const getVisibleSteps = useCallback(() => {
    if (typeof document === "undefined") return [];
    return TOUR_STEPS.filter((step) => findVisibleTarget(step.anchorSelector) !== null);
  }, [findVisibleTarget]);

  const [availableSteps, setAvailableSteps] = useState<TourStepDefinition[]>([]);
  /**
   * The step shown when there is nothing to anchor on.
   *
   * Owner's call, 14 Dec: if the anchors never arrive, show the tour anyway instead of completing into the sign-up
   * hand-off. The first step's existing copy, centred, no spotlight - Done moves the funnel on with the reader's
   * consent rather than behind their back.
   */
  const [unanchoredStep, setUnanchoredStep] = useState<TourStepDefinition | null>(null);

  /**
   * Anchors that have not arrived yet are not a finished tour.
   *
   * This effect used to call onComplete() the moment it found nothing to anchor on. When the tour activates before the
   * demo feed has painted, no anchor exists yet, so it completed instantly - and completion in the demo is the
   * sign-up hand-off. Live on 14 Dec that put a guest who clicked a category on /signup with no tour, about half the
   * time (reproduced twice in four cold attempts on buildId fe0b28ea3374). The guard in updateTargetPosition could not
   * help: this effect ran first.
   *
   * So it waits: poll for a short window, start as soon as an anchor appears, and if none ever does, show the first
   * step unanchored rather than completing. The wait is bounded because a tour that never starts is its own dead end.
   */
  useEffect(() => {
    if (!isActive) return;
    // The filter bar paints before the cards do. Taking the steps that exist at activation froze the tour at the
    // filters step alone ("1 OF 1" at phone width, measured live on 14 Dec: only tour-filters existed for the first
    // ~1s, the card anchors arrived afterwards and were never counted). So hold until the card anchors are in, then
    // take the full set; after the wait, take whatever is there.
    const settled = () => {
      const steps = getVisibleSteps();
      return { steps, complete: steps.length === TOUR_STEPS.length || steps.some((s) => s.id === "score") };
    };
    const first = settled();
    if (first.complete) {
      setAvailableSteps(first.steps);
      setUnanchoredStep(null);
      return;
    }

    let cancelled = false;
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (cancelled) return;
      const now = settled();
      const expired = Date.now() - startedAt >= TOUR_ANCHOR_WAIT_MS;
      if (!now.complete && !expired) return;
      clearInterval(timer);
      if (now.steps.length > 0) {
        setUnanchoredStep(null);
        setAvailableSteps(now.steps);
      } else {
        setAvailableSteps([TOUR_STEPS[0]]);
        setUnanchoredStep(TOUR_STEPS[0]);
      }
    }, TOUR_ANCHOR_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isActive, getVisibleSteps, onComplete]);

  // One report per active step, including the first one on mount, so the caller's index always matches what the
  // reader is looking at.
  useEffect(() => {
    if (!isActive || availableSteps.length === 0) return;
    onStepChangeRef.current?.(currentStepIndex, availableSteps.length);
  }, [isActive, currentStepIndex, availableSteps.length]);

  // Capture previous focus on activate
  useEffect(() => {
    if (isActive) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
    } else {
      hasShownStepRef.current = false;
      if (previousFocusRef.current?.focus) {
        previousFocusRef.current.focus();
      }
    }
  }, [isActive]);

  const activeStep = unanchoredStep ?? availableSteps[currentStepIndex];

  // Update target rect with viewport awareness
  const updateTargetPosition = useCallback(() => {
    if (!isActive || !activeStep) {
      setTargetRect(null);
      return;
    }

    const el = findVisibleTarget(activeStep.anchorSelector);
    if (!el || !isElementVisible(el)) {
      // Nothing has been shown yet, so the page is still painting: wait for the next tick rather than skipping to the
      // end. Only a tour that has shown at least one step may advance past a missing target or complete.
      if (!hasShownStepRef.current) {
        setTargetRect(null);
        return;
      }
      // Step disappeared: move to next or complete
      if (currentStepIndex < availableSteps.length - 1) {
        setCurrentStepIndex((prev) => prev + 1);
      } else {
        onComplete();
      }
      return;
    }

    // Scroll into view if needed
    const rect = el.getBoundingClientRect();
    const inViewport =
      rect.top >= 0 &&
      rect.left >= 0 &&
      rect.bottom <= (window.innerHeight || document.documentElement.clientHeight) &&
      rect.right <= (window.innerWidth || document.documentElement.clientWidth);

    if (!inViewport && el.scrollIntoView) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    const updated = el.getBoundingClientRect();
    hasShownStepRef.current = true;
    setTargetRect({
      top: updated.top || 100,
      left: updated.left || 40,
      width: Math.max(updated.width || 0, 120),
      height: Math.max(updated.height || 0, 40),
    });
  }, [isActive, activeStep, currentStepIndex, availableSteps.length, onComplete, isElementVisible, findVisibleTarget]);

  // Listen to resize, scroll, zoom
  useEffect(() => {
    if (!isActive) return;
    updateTargetPosition();

    let animationFrameId: number;
    const handleScrollOrResize = () => {
      cancelAnimationFrame(animationFrameId);
      animationFrameId = requestAnimationFrame(() => {
        updateTargetPosition();
      });
    };

    window.addEventListener("scroll", handleScrollOrResize, { passive: true });
    window.addEventListener("resize", handleScrollOrResize, { passive: true });

    return () => {
      cancelAnimationFrame(animationFrameId);
      window.removeEventListener("scroll", handleScrollOrResize);
      window.removeEventListener("resize", handleScrollOrResize);
    };
  }, [isActive, updateTargetPosition]);

  // Keyboard navigation
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (!isActive) return;

      if (e.key === "Escape") {
        e.preventDefault();
        onExit();
        return;
      }

      if (e.key === "ArrowRight") {
        e.preventDefault();
        if (currentStepIndex < availableSteps.length - 1) {
          setCurrentStepIndex((p) => p + 1);
        } else {
          onComplete();
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (currentStepIndex > 0) {
          setCurrentStepIndex((p) => p - 1);
        }
      }
    },
    [isActive, currentStepIndex, availableSteps.length, onExit, onComplete]
  );

  useEffect(() => {
    if (!isActive) return;
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isActive, handleKeyDown]);

  if (!isActive || !activeStep || (!targetRect && !unanchoredStep)) return null;

  const isLastStep = currentStepIndex >= availableSteps.length - 1;
  const padding = 6;
  const centred = Boolean(unanchoredStep);

  // Viewport-aware card position calculation
  const cardWidth = Math.min(360, window.innerWidth - 32);
  const cardHeight = 220; // approximate estimate

  let cardTop: number;
  let cardLeft: number;
  if (centred || !targetRect) {
    // Nothing to sit beside: centre the card and drop the spotlight so the step reads on its own.
    cardTop = Math.max(16, Math.round((window.innerHeight - cardHeight) / 2));
    cardLeft = Math.max(16, Math.round((window.innerWidth - cardWidth) / 2));
  } else {
    const spaceBelow = window.innerHeight - (targetRect.top + targetRect.height + padding);
    const spaceAbove = targetRect.top - 12;
    const placeAbove = spaceBelow < cardHeight && spaceAbove >= cardHeight;
    if (placeAbove) {
      cardTop = Math.max(16, targetRect.top - cardHeight - 12);
    } else if (spaceBelow >= cardHeight) {
      cardTop = targetRect.top + targetRect.height + padding + 12;
    } else {
      // Owner, 16 Dec 2026 (his photo, at 390): the first card is taller than the room left under it, and the tour card
      // used to land on top of that card - straight over the score badge the step is talking about. When neither side
      // has room, dock the card to the bottom of the viewport, clear of the anchor, so the badge stays readable.
      cardTop = Math.max(16, window.innerHeight - cardHeight - 16);
    }
    cardLeft = targetRect.left;
    if (cardLeft + cardWidth > window.innerWidth - 16) {
      cardLeft = window.innerWidth - cardWidth - 16;
    }
    if (cardLeft < 16) cardLeft = 16;
  }

  return (
    <div
      role="dialog"
      aria-label="Guided Product Tour"
      // Owner, 15 Dec (found live at 390 by the verifier): the overlay covered the whole viewport, so a first-time
      // visitor who tapped "Get started" or "Log in" while the tour was open got nothing - the backdrop took the
      // pointer and the page read as an empty, dimmed feed. The header is 56px (top-14): the overlay now starts below
      // it, so the nav stays tappable throughout the tour. aria-modal follows that - it is no longer a trap.
      aria-modal="false"
      className="fixed inset-x-0 bottom-0 top-14 z-50 pointer-events-auto"
    >
      {/* Target spotlight cutout - none when the tour had nothing to anchor on. */}
      {targetRect && !centred && (
        <div
          className="fixed rounded-xl transition-all duration-300 ease-out pointer-events-none"
          style={{
            top: `${Math.max(0, targetRect.top - padding)}px`,
            left: `${Math.max(0, targetRect.left - padding)}px`,
            width: `${targetRect.width + padding * 2}px`,
            height: `${targetRect.height + padding * 2}px`,
            boxShadow: "0 0 0 9999px rgba(15, 23, 42, 0.7)",
            border: "2px solid #3B82F6",
          }}
        />
      )}

      {/* Tour Card */}
      <div
        ref={cardRef}
        role="region"
        aria-live="polite"
        className="fixed z-50 bg-white rounded-2xl shadow-2xl border border-slate-200/90 p-5 w-full transition-all duration-300 ease-out"
        style={{
          width: `${cardWidth}px`,
          top: `${cardTop}px`,
          left: `${cardLeft}px`,
        }}
      >
        {/* Card Header */}
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-md bg-blue-50 border border-blue-100 flex items-center justify-center p-0.5">
              <BrandIcon className="w-4 h-4" />
            </div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-blue-600">
              Quick Tour • {currentStepIndex + 1} of {availableSteps.length}
            </span>
          </div>

          <button
            type="button"
            onClick={onExit}
            aria-label="Exit tour"
            className="p-1 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Step Title & Copy */}
        <h3 className="text-sm font-bold text-slate-900 mb-1.5 leading-snug">
          {activeStep.title}
        </h3>
        <p className="text-xs text-slate-600 leading-relaxed mb-4">
          {filtersLocked && activeStep.id === "filters" ? FILTERS_STEP_LOCKED_DESCRIPTION : activeStep.description}
        </p>

        {/* Navigation Actions */}
        <div className="flex items-center justify-between pt-3 border-t border-slate-100">
          <button
            type="button"
            onClick={onExit}
            className="text-xs font-semibold text-slate-500 hover:text-slate-800 transition-colors cursor-pointer"
          >
            Exit
          </button>

          <div className="flex items-center gap-2">
            {currentStepIndex > 0 && (
              <button
                type="button"
                onClick={() => setCurrentStepIndex((p) => p - 1)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (isLastStep) {
                  onComplete();
                } else {
                  setCurrentStepIndex((p) => p + 1);
                }
              }}
              className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-xs hover:shadow transition-colors flex items-center gap-1 cursor-pointer"
            >
              <span>{isLastStep ? "Done" : "Next"}</span>
              {isLastStep ? <Check className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
