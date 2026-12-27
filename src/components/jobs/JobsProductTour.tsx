"use client";

import React, { useState, useEffect, useRef, useCallback, type ReactNode } from "react";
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

/**
 * Live, 20 Dec 2026: a guest's demo feed carries three open cards and thirty masked ones, and every masked card reads
 * "Verified Employer" with dots where location, salary and level would be. Steps 3 and 4 were still promising that
 * every card names the company and carries those facts, so the tour taught the reader not to believe the screen under
 * it. A masked reader now gets the same steps told truthfully: the open cards carry the facts, the masked ones do not.
 *
 * Corrected again, 22 Dec 2026, from the masked card itself rather than from the intent: that rewrite overstates what
 * Pro hides. A masked card on the live demo reads "Product Lifecycle Coordinator / Company hidden / Engineering /
 * [dots] / 0+ years / On-site / Mid-Senior / [dots]" - it SHOWS the role, the category, the experience, the work model
 * and the level, and hides only the company, the location and the salary. So step 3's "keep both hidden" was false
 * about the role, and step 4's "keep those blank" was false about the work model, the level and the experience. Both
 * lines now say what the masking does, checked against a masked card on screen.
 */
export const COMPANY_STEP_MASKED_DESCRIPTION =
  "The cards you can open name the company and the role up front. A masked card still shows the role; the company stays hidden until Pro.";
export const FACTS_STEP_MASKED_DESCRIPTION =
  "The open cards carry location, work model, level, experience and salary. A masked card hides the location and the salary, and still shows the work model, level and experience.";
/**
 * Live, 21 Dec 2026: step 1 promised a score "against your profile" to a reader who has no profile yet. A demo's open
 * cards all read "PREVIEW SCORE", and a reader with no scorable resume has no score at all, so the step taught the
 * reader to distrust the number it was pointing at. This is the truthful version for those readers.
 */
export const SCORE_STEP_PREVIEW_DESCRIPTION =
  "The score on these cards is an example. Once your resume is in, every listing we can rate is scored against your own profile before you open it.";
/**
 * The copy a step shows this reader. Three steps describe facts this reader's own screen does not carry - a masked
 * card's company and facts, and a score that is an example or absent - so each reads a version that is true of it
 * instead of a promise the screen breaks two lines below it.
 */
export function stepDescription(
  step: TourStepDefinition,
  filtersLocked: boolean,
  cardsMasked: boolean,
  scoreIsPreview = false
): string {
  if (scoreIsPreview && step.id === "score") return SCORE_STEP_PREVIEW_DESCRIPTION;
  if (filtersLocked && step.id === "filters") return FILTERS_STEP_LOCKED_DESCRIPTION;
  if (cardsMasked && step.id === "company") return COMPANY_STEP_MASKED_DESCRIPTION;
  if (cardsMasked && step.id === "facts") return FACTS_STEP_MASKED_DESCRIPTION;
  return step.description;
}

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
  /** True when the feed masks cards for this reader (guest, or a signed-in reader without Pro). */
  cardsMasked?: boolean;
  /** True when this reader's scores are examples or absent - a demo, or no scorable resume - not a measured match. */
  scoreIsPreview?: boolean;
  /**
   * What the last step's button says. The demo funnel now ends at sign-up (owner, 18 Dec: "fir sign up khatam hoga to
   * jobs me redirect kardena"), so a guest's last button names the step it actually takes. Every other run keeps
   * "Done", which is what it has always said.
   */
  completeLabel?: string;
  /**
   * A guest-only line under the last step's copy, above the button row. The demo's last step now ends at "OK" for a
   * guest (owner, 19 Dec), so the way out to sign-up lives here as a plain sentence with a link on it, in the same
   * place the step's own copy sits.
   */
  completeNote?: ReactNode;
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
  cardsMasked = false,
  scoreIsPreview = false,
  completeLabel = "Done",
  completeNote,
}: JobsProductTourProps) {
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  // Held in a ref so a caller passing a fresh lambda each render does not re-fire the report on every render.
  const onStepChangeRef = useRef<JobsProductTourProps["onStepChange"]>(onStepChange);
  onStepChangeRef.current = onStepChange;
  const [targetRect, setTargetRect] = useState<TargetRect | null>(null);
  // The real height of the card, measured once it is on screen. Placement needs it: an estimate that is short by 40px
  // puts the card on top of the thing it points at.
  const [measuredCardHeight, setMeasuredCardHeight] = useState(0);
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
  /**
   * Which step has already moved the page to its anchor.
   *
   * updateTargetPosition runs on every scroll event, so an unguarded scrollIntoView here re-centres the anchor on each
   * tick and the reader can never scroll away: measured live on /jobs (build fbcf7fa86fbc, 22 Dec), step 2 called
   * scrollIntoView 33-38 times in about a second and the page decayed 3000 -> 1711 -> 352 -> 45 -> 0. The tour moves
   * the page once per step and then leaves the reader's scroll alone.
   */
  const scrolledStepRef = useRef<string | null>(null);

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
    // take the full set; after the wait, take whatever is there - and the effect below keeps looking, because the wait
    // is bounded and a slow page paints after it (live 21 Dec, buildId 7b2c499bc589: a guest on a degraded feed got
    // "1 OF 1" and lost four steps).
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

  /**
   * Steps whose anchors arrive after the tour has started join it (21 Dec 2026).
   *
   * The activation wait is a floor for starting, not a deadline for the page: on a slow feed the cards paint after it,
   * and the tour used to stay on whatever had arrived - "1 OF 1", the filters step alone, on a guest demo carrying the
   * degraded notice (buildId 7b2c499bc589, 21:11 IST). So the visible set is re-read while the tour is open and any
   * step that has appeared is added, in the tour's own order, with the reader kept on the step they are reading.
   *
   * It only ever grows. A step whose anchor disappears mid-tour is not renumbered away here; updateTargetPosition
   * already moves past a missing target, and dropping it from the list would change the count under the reader's feet.
   */
  const availableStepsRef = useRef<TourStepDefinition[]>([]);
  useEffect(() => {
    availableStepsRef.current = availableSteps;
  }, [availableSteps]);

  useEffect(() => {
    // Nothing to grow until the tour has started: before that the activation wait owns when the tour opens.
    if (!isActive || availableSteps.length === 0) return;
    const timer = setInterval(() => {
      const visible = getVisibleSteps();
      const current = availableStepsRef.current;
      if (visible.length === 0 || visible.length <= current.length) return;
      const next = TOUR_STEPS.filter((step) => visible.some((v) => v.id === step.id));
      if (next.length <= current.length) return;
      // Keep the reader on the step they are reading when the list grows underneath them.
      const reading = current[currentStepIndex];
      const movedTo = reading ? next.findIndex((step) => step.id === reading.id) : -1;
      setAvailableSteps(next);
      if (movedTo >= 0 && movedTo !== currentStepIndex) setCurrentStepIndex(movedTo);
    }, TOUR_ANCHOR_POLL_MS);
    return () => clearInterval(timer);
  }, [isActive, availableSteps.length, currentStepIndex, getVisibleSteps]);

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
      scrolledStepRef.current = null;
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

    // Move the page once per step, never on the scroll events this handler is listening to.
    const stepKey = `${currentStepIndex}:${activeStep.anchorSelector}`;
    if (!inViewport && el.scrollIntoView && scrolledStepRef.current !== stepKey) {
      scrolledStepRef.current = stepKey;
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

  // Measure the rendered card so the placement below uses its height rather than an estimate.
  useEffect(() => {
    if (!isActive) return;
    const el = cardRef.current;
    if (!el) return;
    const height = Math.round(el.getBoundingClientRect().height);
    if (height > 0 && height !== measuredCardHeight) setMeasuredCardHeight(height);
  }, [isActive, currentStepIndex, targetRect, measuredCardHeight, availableSteps.length]);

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

  const onScreen = isActive && Boolean(activeStep) && Boolean(targetRect || unanchoredStep);
  // The filter bar stays usable while the tour is up: it goes above the tour's click layer (45) and stays under the dim,
  // the ring and the card (50), so nothing looks different. The bar is the only reader of this token.
  useEffect(() => {
    if (!onScreen) return;
    const root = document.documentElement.style;
    root.setProperty("--cm-z-sticky", "46");
    return () => {
      root.removeProperty("--cm-z-sticky");
    };
  }, [onScreen]);

  if (!onScreen || !activeStep) return null;

  const isLastStep = currentStepIndex >= availableSteps.length - 1;
  const padding = 6;
  const centred = Boolean(unanchoredStep);
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const margin = 16;
  // The card may never end past the bottom of the visible viewport: that is the gap the phone frame showed, where the
  // Exit / Next row sat below the fold with no way to reach it without scrolling.
  // The cookie notice is fixed to the bottom of the viewport, cannot be dismissed from here (it is a consent control and
  // stays until the visitor answers it), and on a phone it covered this card's button row: measured at 390x844, Next sat
  // at y 793 and elementFromPoint returned the banner, so the first tap of the tour did nothing. The card clears it now -
  // the notice is measured rather than assumed, so a taller banner or a wrapped line moves the card with it.
  const consentNotice =
    typeof document !== "undefined" ? document.getElementById("cm-cookie-notice") : null;
  const bottomInset = 8 + (consentNotice ? Math.round(consentNotice.getBoundingClientRect().height) : 0);

  // The card's own Apply button: the first step must never cover it. Found by walking up from the anchor to the nearest
  // container that holds a visible "Apply", so the card needs no extra markup and a second Apply control anywhere else
  // on the page is never treated as a blocker.
  const avoidRects = (() => {
    const anchorEl = findVisibleTarget(activeStep.anchorSelector);
    if (!anchorEl) return [] as { top: number; left: number; right: number; bottom: number }[];
    let scope: HTMLElement | null = anchorEl;
    for (let depth = 0; depth < 6 && scope; depth += 1) {
      const action = Array.from(scope.querySelectorAll("button, a")).find(
        (el) => /^apply$/i.test((el.textContent || "").trim()) && isElementVisible(el)
      );
      if (action) {
        const box = action.getBoundingClientRect();
        return [{ top: box.top, left: box.left, right: box.right, bottom: box.bottom }];
      }
      scope = scope.parentElement;
    }
    return [];
  })();

  // Viewport-aware card position calculation
  const cardWidth = Math.min(360, window.innerWidth - 32);
  // The measured height when we have it: the estimate was 220 while the real card runs 219-260 depending on the
  // step's copy, and a card placed with an estimate that is too small lands on the thing it is pointing at.
  // The measured height when we have it, and never less than what the card is actually rendering right now: a card
  // placed with a height smaller than the one it ends up drawing is a card whose bottom lands off the screen.
  const renderedCardHeight = Math.round(cardRef.current?.getBoundingClientRect().height || 0);
  const cardHeight = Math.max(measuredCardHeight || 220, renderedCardHeight);

  let cardTop: number;
  let cardLeft: number;
  if (centred || !targetRect) {
    // Nothing to sit beside: centre the card and drop the spotlight so the step reads on its own.
    cardTop = Math.max(16, Math.round((window.innerHeight - cardHeight) / 2));
    cardLeft = Math.max(16, Math.round((window.innerWidth - cardWidth) / 2));
  } else {
    // Owner, 17 Dec 2026 (his laptop photo): the first step pointed at the score badge but the card sat on the Apply
    // button, and on the widths where the card stacks the spotlight covered the middle of the card too. Both come from
    // placing against one axis with a fixed offset. So the placement now walks a list of candidate spots around the
    // anchor and takes the first that is inside the viewport AND clear of both the anchor and the card's Apply button.
    // The anchor moves with the viewport, so a narrower or wider window moves the card rather than the target.
    const gap = 12;
    const anchorBox = {
      top: targetRect.top - padding,
      left: targetRect.left - padding,
      right: targetRect.left + targetRect.width + padding,
      bottom: targetRect.top + targetRect.height + padding,
    };
    const blockers = [anchorBox, ...avoidRects];
    const intersects = (a: typeof anchorBox, b: typeof anchorBox) =>
      !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
    const clampLeft = (left: number) => Math.max(margin, Math.min(left, viewportWidth - cardWidth - margin));
    const insideViewport = (top: number, left: number) =>
      top >= margin && left >= margin && top + cardHeight <= viewportHeight - margin && left + cardWidth <= viewportWidth - margin;
    const clearOf = (top: number, left: number) => {
      const box = { top, left, right: left + cardWidth, bottom: top + cardHeight };
      return !blockers.some((blocker) => intersects(box, blocker));
    };
    const candidates = [
      { top: anchorBox.bottom + gap, left: clampLeft(targetRect.left) }, // under the anchor, its left edge
      { top: anchorBox.top - cardHeight - gap, left: clampLeft(targetRect.left) }, // over it
      { top: anchorBox.top, left: clampLeft(anchorBox.right + gap) }, // beside it, right
      { top: anchorBox.top, left: clampLeft(anchorBox.left - cardWidth - gap) }, // beside it, left
      { top: viewportHeight - cardHeight - margin, left: clampLeft(targetRect.left) }, // docked to the bottom
      { top: margin, left: clampLeft(targetRect.left) }, // docked to the top
    ];
    const chosen =
      candidates.find((candidate) => insideViewport(candidate.top, candidate.left) && clearOf(candidate.top, candidate.left)) ??
      candidates.find((candidate) => insideViewport(candidate.top, candidate.left)) ??
      { top: margin, left: clampLeft(targetRect.left) };
    cardTop = Math.round(chosen.top);
    cardLeft = Math.round(chosen.left);
  }

  // Owner, 17 Dec 2026 (the 390 frame): the card's bottom landed 43px below the fold, so Exit and Next were only
  // reachable by scrolling. The top is now clamped so the whole card - at the height it actually renders - sits inside
  // the visible viewport, and the card below is additionally capped at the viewport bottom with its own body scrolling,
  // so even a card taller than the space keeps its button row on screen.
  cardTop = Math.max(margin, Math.min(cardTop, viewportHeight - bottomInset - cardHeight));
  cardLeft = Math.max(0, Math.min(cardLeft, Math.max(0, viewportWidth - cardWidth)));

  // Owner, 17 Dec 2026 (the 390 frame): the ring ran 58px past the right edge and read as a cut-open highlight rather
  // than a highlight. Each side is clamped into the viewport, so the outset shrinks on the side that would overflow
  // instead of leaving the screen, and it hugs the anchor's own box - targetRect carries a 120x40 floor for placement
  // that a narrow badge does not need.
  const spotlight = (() => {
    if (!targetRect || centred) return null;
    const anchorEl = findVisibleTarget(activeStep.anchorSelector);
    const live = anchorEl ? anchorEl.getBoundingClientRect() : null;
    const base =
      live && live.width > 0 && live.height > 0
        ? { top: live.top, left: live.left, width: live.width, height: live.height }
        : { top: targetRect.top, left: targetRect.left, width: targetRect.width, height: targetRect.height };
    const left = Math.max(0, Math.min(base.left - padding, viewportWidth));
    const right = Math.min(viewportWidth, Math.max(base.left + base.width + padding, left + 1));
    const top = Math.max(0, Math.min(base.top - padding, viewportHeight));
    const bottom = Math.min(viewportHeight, Math.max(base.top + base.height + padding, top + 1));
    return { top: Math.round(top), left: Math.round(left), width: Math.round(right - left), height: Math.round(bottom - top) };
  })();

  return (
    <>
    {/* Takes the clicks on the page behind the tour. A layer of its own, so the filter bar can sit between it and the card. */}
    <div data-tour-click-layer="true" aria-hidden="true" className="fixed inset-x-0 bottom-0 top-14 z-[45]" />
    <div
      role="dialog"
      aria-label="Guided Product Tour"
      // Owner, 15 Dec (found live at 390 by the verifier): the overlay covered the whole viewport, so a first-time
      // visitor who tapped "Get started" or "Log in" while the tour was open got nothing - the backdrop took the
      // pointer and the page read as an empty, dimmed feed. The header is 56px (top-14): the overlay now starts below
      // it, so the nav stays tappable throughout the tour. aria-modal follows that - it is no longer a trap.
      aria-modal="false"
      className="fixed inset-x-0 bottom-0 top-14 z-50 pointer-events-none"
    >
      {/* Target spotlight cutout - none when the tour had nothing to anchor on. */}
      {spotlight && (
        <div
          data-tour-spotlight="true"
          className="fixed rounded-xl transition-all duration-300 ease-out pointer-events-none"
          style={{
            top: `${spotlight.top}px`,
            left: `${spotlight.left}px`,
            width: `${spotlight.width}px`,
            height: `${spotlight.height}px`,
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
        className="pointer-events-auto fixed z-50 bg-white rounded-2xl shadow-2xl border border-slate-200/90 p-5 w-full flex flex-col transition-all duration-300 ease-out"
        style={{
          width: `${cardWidth}px`,
          top: `${cardTop}px`,
          left: `${cardLeft}px`,
          // Hard cap on the card's bottom edge, so no placement estimate can push the button row off the screen. dvh
          // tracks the browser chrome on a phone, and the safe-area inset keeps it off the home indicator.
          maxHeight: `calc(100dvh - ${cardTop}px - ${bottomInset}px - env(safe-area-inset-bottom, 0px))`,
        }}
      >
        {/* Card Header */}
        <div className="flex items-center justify-between mb-3 shrink-0">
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

        {/* Step Title & Copy - the only part that scrolls when the card is capped by the viewport */}
        <div className="min-h-0 overflow-y-auto">
          <h3 className="text-sm font-bold text-slate-900 mb-1.5 leading-snug">
            {activeStep.title}
          </h3>
          <p className="text-xs text-slate-600 leading-relaxed mb-4">
            {stepDescription(activeStep, filtersLocked, cardsMasked, scoreIsPreview)}
          </p>
          {isLastStep && completeNote ? <div className="mb-4 text-xs leading-relaxed">{completeNote}</div> : null}
        </div>

        {/* Navigation Actions */}
        <div className="flex items-center justify-between pt-3 border-t border-slate-100 shrink-0">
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
              <span>{isLastStep ? completeLabel : "Next"}</span>
              {isLastStep ? <Check className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>
    </div>
    </>
  );
}
