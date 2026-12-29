"use client";

import { applyDestinationLabel, UNVERIFIED_APPLY_LABEL } from "@/lib/jobs/applyDestination";
import { phCapture } from "@/lib/analytics/posthog";
import React from "react";
import { ArrowRight, Briefcase, Clock, Coins, DollarSign, Euro, Heart, IndianRupee, Laptop, Lock, MapPin, PoundSterling, TrendingUp } from "lucide-react";
import CompanyLogo from "@/components/CompanyLogo";
import { JobCardMenu } from "@/components/jobs/JobCardMenu";
import type { LiveJob } from "@/lib/jobs/service";
import { jobFacts } from "@/lib/jobs/jobFacts";
import { salaryCellLabel } from "@/lib/jobs/salaryCell";
import { cityLabel, locationSummary } from "@/lib/jobs/locationParts";
import { applicantLabel } from "@/lib/jobs/applicantLabel";
import { MATCH_TIER_CARD_LABEL, matchTier } from "@/lib/jobs/matchLabel";
import { FLOOR_PART_LABEL, floorPartValue } from "@/lib/jobs/floorPart";
import { SHARE_KEYS, SHARE_LABELS } from "@/lib/jobs/shareKeys";
import { scoreIsComputed } from "@/lib/jobs/scoreBasis";
import { demoDummyScore } from "@/lib/demo/demoScore";
import { formatWholeNumber } from "@/lib/formatWholeNumber";
import { MASKED_COMPANY_PLACEHOLDER } from "@/lib/jobs/radarCompanies";


export interface JobCardContentProps {
  /** Optional landing preview slots. Default Jobs presentation/actions are unchanged. */
  scoreDescription?: string;
  /** Owner-selected landing-only phone artwork/title overrides. Jobs data stays unchanged. */
  mobilePreviewLogo?: React.ReactNode;
  mobilePreviewTitle?: string;
  mobilePreviewCompany?: string;
  footerText?: React.ReactNode;
  footerActions?: React.ReactNode;
  job: LiveJob;
  index: number;
  isPro: boolean;
  /**
   * Set when the feed grouped several open requisitions into this one card (owner, 13 Dec: several identical
   * cards for one role read as broken). The count prints in plain type beside the location and nothing prints
   * when it is 1; the requisitions themselves open from this card and stay applyable.
   */
  openings?: { count: number; locations: string[] };
  /** The requisitions behind this card, in feed order. Each keeps its own location and apply link. */
  openingsRows?: Array<{ id: string; title?: string | null; location?: string | null; applyUrl?: string | null }>;
  /**
   * Guest demo funnel (owner, 14 Dec): a card shown during the demo's five follow-up steps is fully open - real
   * company, real logo, real location, real salary - for a guest with no plan at all. The flow lane sets this per
   * card: true for every card while the demo steps run, and true only for the top card after the reader comes back
   * from pricing. It grants display only: the card menu and the apply path stay plan-gated.
   */
  demoUnlocked?: boolean;
  /**
   * The demo's own number may print on a card the mask still withholds identity on (owner, 19 Dec).
   *
   * A guest's demo cards are blurred like a free preview - no company, no logo, no place, no pay - and the dummy score
   * stays visible on them, because a score is not an identity field. Distinct from demoUnlocked, which also opens those
   * four: this one opens the score slot and nothing else, so a masked row stays masked.
   */
  demoScoreVisible?: boolean;
  /** Pro sees the real location; everyone else gets a blurred placeholder (owner, 5 Dec). Defaults to isPro. */
  locationVisible?: boolean;
  /** The plan answer is not known yet: render neither the value nor a locked placeholder for the plan-gated facts. */
  planUnknown?: boolean;
  /** Pro sees salary when present; everyone else gets a blurred placeholder. Defaults to isPro. (owner, 5 Dec) */
  salaryVisible?: boolean;
  /**
   * The signed-in reader has no resume yet (owner, 14 Dec, on a live card: "Isme likho ki upload your resume to get
   * the score"). A row the scorer never saw then carries one line telling them what to do about it, because the ring's
   * short state is something they cannot act on. Undefined or false means the reader has a resume, or we do not know
   * yet - the card keeps its plain state and prompts nobody.
   */
  resumeMissing?: boolean;
  isSaved: boolean;
  matchScore: number | null;
  /** Entitlement could not be resolved, so no score exists for this row. Says so instead of offering to earn one. */
  scoreUnavailable?: boolean;
  /**
   * Whether the reader is signed in. Owner, 14 Dec, verbatim: "every card carries a score, including Broader match and
   * other-category cards. No card may render without a number." A signed-in reader gets a number for every row that was
   * scored, a real 0% included; a guest has given no answers, so 0% there is not a computed score, it is the absence of
   * one wearing a number, and a page of 0%s tells a stranger the site has nothing for them. A guest gets no score slot
   * at all: it collapses. The one placeholder left is for a row nobody scored at all - see scoreIsComputed.
   * Defaults to true so every existing call site keeps its number.
   */
  signedIn?: boolean;
  isRecent: boolean;
  postedRelative: string | null;
  companyPills: string[];
  getTagColorClass: (text: string) => string;
  formatRelativeTime: (date?: string) => string;
  handleToggleApplied: (job: LiveJob) => void;
  /** The card's job already carries the applied mark (the menu then offers to clear it). */
  isApplied?: boolean;
  handleSaveJob: (job: LiveJob) => void;
  handleSelectJob: (job: LiveJob) => void;
  /** The card passes the job id so the sign-in return path lands back on this job, not the feed top. */
  handleLockedAction: (event: React.MouseEvent<HTMLElement>, jobId?: string, from?: "card_apply") => void;
  /** Pro list only: called when this card's company logo has nothing left to show (none or all failed). */
  onLogoUnresolved?: () => void;
}

/**
 * When CareerMonke first saw this job (its arrival), or null. Only firstSeenAt counts: never postedAt, date or
 * created_at, which mix employer posting time with fallbacks. Unparseable or future (beyond 5 min clock skew) is null.
 */
export function cmArrivalAt(job: { firstSeenAt?: unknown } | null | undefined, now: number = Date.now()): string | null {
  const raw = job?.firstSeenAt;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const t = Date.parse(raw);
  if (!Number.isFinite(t) || t > now + 5 * 60_000) return null;
  return new Date(t).toISOString();
}

/**
 * The salary chip's icon must not contradict the number. It always drew a dollar sign, so a rupee salary read
 * "$ Rs40L - Rs60L" (owner, 13 Dec: seen on the Razorpay card). The symbol follows the currency the text starts
 * with; a value with no recognised symbol gets a neutral coin icon rather than a guessed currency.
 */
function SalaryIcon({ salary, className }: { salary: string | null | undefined; className: string }) {
  const s = (salary || "").trim();
  // The value usually carries its own symbol ("\u20b940L - \u20b960L"); drawing one too read as "\u20b9 \u20b940L" (owner, 13 Dec).
  if (/^[\u20b9$\u20ac\u00a3\u00a5]/.test(s)) return null;
  if (/\b(?:inr|rs\.?)\b/i.test(s)) return <IndianRupee className={className} />;
  if (/\b(?:usd)\b/i.test(s)) return <DollarSign className={className} />;
  if (/\b(?:eur)\b/i.test(s)) return <Euro className={className} />;
  if (/\b(?:gbp)\b/i.test(s)) return <PoundSterling className={className} />;
  return <Coins className={className} />;
}

/** Unchanged Jobs desktop/mobile presentation. Caller owns data, entitlement, scores and actions. */
export default function JobCardContent({ job, index, isPro, openings, openingsRows, locationVisible, salaryVisible, resumeMissing = false, demoUnlocked = false, demoScoreVisible = false, planUnknown = false, isSaved, matchScore, scoreUnavailable = false, signedIn = true, isRecent, postedRelative, companyPills, getTagColorClass, formatRelativeTime, handleToggleApplied, isApplied = false, handleSaveJob, handleSelectJob, handleLockedAction, footerText, footerActions, scoreDescription, mobilePreviewLogo, mobilePreviewTitle, mobilePreviewCompany, onLogoUnresolved }: JobCardContentProps) {
  // The six facts come from src/lib/jobs/jobFacts.ts, the same call the detail makes (owner, 12 Dec: the card
  // must show the same six facts as the detail, same order, same labels, same values). Nothing here derives a
  // fact of its own.
  const facts = jobFacts(job);
  // The cell is ~79px of text at 390 and ~70px at 360; the full printed salary is ~171px, so the grid would draw
  // "\u20b92,40,000 - \u20b9\u2026" on every card. Compact spelling in the cell, full value in its title and on the
  // detail. See src/lib/jobs/salaryCell.ts.
  const salaryCell = salaryCellLabel(facts.salary);
  // The cell prints the compact spelling, which drops the yearly suffix. The full value - exact numbers and the
  // period - rides on the cell as its title and its aria-label, so hover and assistive tech still say what the number
  // means (Main, 14 Dec). The visible label is unchanged; this only stops the period existing nowhere on the card.
  const salaryFull = job.salary_original && job.salary_original !== job.salary
    ? `${facts.salary} (original: ${job.salary_original})`
    : facts.salary;
  // The resume prompt. Only a signed-in reader with no resume, on a row the scorer never saw: a row that was scored
  // (a real 0 included) is an answer, and an unknown plan is a different state that a resume cannot change. The ring
  // keeps its short state; this line is the sentence, at a width that holds it without an ellipsis.
  // Row 409: a row whose resume read failed says nothing about a resume, whatever the page knows about the reader.
  const resumeReadFailed = job.scoreBasis === "read-failed";
  const showResumePrompt = Boolean(signedIn && resumeMissing && !resumeReadFailed && !scoreUnavailable && !scoreIsComputed(matchScore, job.scoreBasis));
  /* Owner, 29 Dec 2026 (verbatim): "If nhi he to wahan likhdo ki upload your resume to see the score." That is
     unconditional, so the reader's resume state outranks the row's score: a Pro reader with no resume gets the
     sentence even on a row that carries a computed number, which a number computed without a resume must not hide.
     A failed read and an unconfirmed plan keep their own state, as before. Free keeps the preview ladder untouched. */
  const readerHasNoResume = Boolean(signedIn && resumeMissing && !resumeReadFailed && !scoreUnavailable);
  /* Owner report, 20 Dec: on a Free account one card showed 86% under a PREVIEW band while the two below it said
     "Not scored yet" and "Upload your resume to get the score", so the list read as a scorer that had failed on two
     rows. The 86 is the demo's example number, printed only on the rows the demo window has opened; the rows below it
     are unscored by construction. While that example framing is on screen, the empty slot says what is actually true -
     this card's own number comes with the resume - instead of reporting a failure. A reader past the demo, with no
     example on the page, keeps the original sentence, because for them it is accurate. */
  const exampleScoreFraming = Boolean(scoreDescription);
  const unscoredLabel = scoreUnavailable ? "Plan unconfirmed" : exampleScoreFraming && !resumeReadFailed ? "Score needs your resume" : "Not scored yet";
  /* Owner, 28 Dec 2026 (app chat, verbatim): "resume section ko bhi lock kardo jahan wo preview score b udhar dikhana
     okk and wo not scored yet wale part me likhna upload your resume to see the score". Two changes in one sentence:
     the slot that only named the empty state now carries the preview number, and the line under it is his wording.
     The number is the demo's own ladder (src/lib/demo/demoScore.ts) read by the card's position in the list, so this
     is the preview the demo already prints and not a number invented for the slot; it keeps the PREVIEW SCORE label
     for the same reason. Two states are deliberately outside it - an unconfirmed plan and a failed resume read - and
     so is a row that carries a computed score: a preview cannot answer any of those. */
  // Free readers only. A Pro reader has paid, so the slot keeps its real empty state and the body chip is the upload link.
  const showPreviewScore = showResumePrompt && !exampleScoreFraming && !isPro;
  const previewScore = demoDummyScore(index);
  const resumePromptText = exampleScoreFraming ? "Add your resume for your own score." : "Upload your resume to see the score.";
  /* 29 Dec 2026: on a row the scorer never saw - the deadline fallback's wider set - "Upload your resume to see the
     score" promises something uploading cannot produce. The row stays unscored until the feed is ranked again, so the
     reader is being told to do work that cannot help. That is the row's own fact and it belongs in the row's own slot,
     in words a person understands, not the internal rung: nothing here says the reader did anything wrong, and nothing
     says waiting will fix it, because neither is true. Owner's own wording for the resume case stays wherever a resume
     is actually the blocker; this only takes its place on a row where it is not. */
  const rowNeverRanked = job.scoreBasis === "not-computed";
  const panelResumePromptText = rowNeverRanked && readerHasNoResume && isPro
    ? "This job is outside the current ranking."
    : resumePromptText;
  // Owner, 29 Dec 2026 (verbatim): "Resume dena padega ... If nhi he to wahan likhdo ki upload your resume to see the
  // score." A reader with no resume gets that sentence WHERE THE SCORE IS, on both layouts: the desktop panel instead of
  // its bare label, and the phone's score slot instead of its pill. That slot grows to fit the sentence rather than
  // shortening it, and neither fact-chip row repeats it, so the card states it once.
  const panelCarriesResumePrompt = (showResumePrompt || (readerHasNoResume && isPro)) && !showPreviewScore && !exampleScoreFraming;
  const resumeChipClass = "inline-flex items-center gap-1 h-6 px-2 rounded-md bg-[#F1F5F9] text-[12px] font-semibold text-[#1E293B]";
  // Owner, 29 Dec 2026: "resume section ko lock kardo". The chip is the locked span on every plan; it never leads out
  // of the feed. A Pro reader can still upload from the menu, Profile and the job detail.
  const resumeChip = (
    <span className={resumeChipClass}>
      <Lock className="w-3 h-3" aria-hidden="true" />
      {resumePromptText}
    </span>
  );
  // The phone chip holds 115px of text at 360; "Ahmedabad, Gujarat, India" needs 183px and was cut to "Ahmedabad, G...".
  // The chip prints the city and the detail keeps the full place (Main, 14 Dec). Never blank: the city, then the
  // country the row carries, then the row's own first place, then facts.location's "Unlisted".
  const cityCell = cityLabel(job.location, job.country) || facts.location;
  // Owner, 13 Dec: a row that is only here because a filter gave way says so on the card, in the same pill row the
  // category uses. No new visual language - one more pill, same size, same colours - and the tooltip names the
  // filters that relaxed. Rows from the strict pool carry tier 0 and print nothing.
  // Owner, 15 Dec: the reason a row is here is data, not card copy. Nothing on the card says a filter gave way; the
  // provenance rides on the row (tierProvenance) and on the response (`relaxed`, x-cm-relaxed) for anything that needs
  // to audit or explain it later.
  const destinationLabel = applyDestinationLabel(isPro ? job.applyUrl : "");
  // Owner (3 Dec): the unverified label is never shown; verified kinds keep their honest label.
  const showDestinationLabel = destinationLabel !== UNVERIFIED_APPLY_LABEL;
  // Owner (5 Dec): blurred placeholder when the plan hides it OR the server masked the row
  // (comp_masked), never inferred from the location/salary value being present or empty.
  // Owner, 19 Dec 2026 (via Main): the blur rule is not a hide rule. A slot this reader may not read draws the
  // blurred placeholder in its normal place, the same treatment the company name already gets, and never an empty
  // cell. An empty cell says "this posting states no place / no pay", which is what made three different postings
  // for one role in three cities look like three identical cards; the blur says the value is withheld, which is the
  // truth. This also ends the old unknown-plan exception here (the slot used to vanish until billing answered): the
  // company name already blurs while the plan is unknown, so these two slots now blur with it instead of leaving
  // two holes in the fact grid. Nothing becomes readable earlier - the value never enters the DOM on this path.
  const hidePlanSlots = planUnknown === true;
  // A demo-unlocked card shows the company, its logo, the place and the pay whatever the plan is. A comp_masked row
  // stays masked: the server withheld those values, so there is nothing honest to print even in a demo.
  // The server's own answer for this row outranks the plan as this page last read it (owner, 15 Dec: his own Pro feed
  // showed a locked tile and a blurred employer). comp_masked === false is the server saying it treated this reader as
  // paid for this row, or opened the row for them; comp_masked === true is the server saying it withheld the values.
  // A client-side plan read that resolved Free must not hide a row the server already opened. The masked-row test on
  // each slot still runs after this one, so nothing here can unmask a row the server masked.
  const serverOpenedRow = job.comp_masked === false;
  // Owner, 19 Dec 2026: a masked row is blurred, never relabelled. The server withholds the values for rows past the
  // open window and sends no company at all; printing "Verified Employer" in their place is a text substitution he
  // objected to. The blurred placeholder is the treatment the demo's own masked rows already use, so the two surfaces
  // read the same, and the value still never reaches the DOM because it was never in the payload.
  const maskedRow = job.comp_masked === true;
  // The server's mask sentinel is not a company name: it is the value jobs_public substitutes when it withholds the
  // employer. Treating it as an identity is how a Free reader's card came to print "Verified Employer" as if it were a
  // check (row 191). Owner, 20 Dec 20:18, on the recommendation to drop the badge: remove it, reword the pricing line.
  const companyIsMaskSentinel = job.company === MASKED_COMPANY_PLACEHOLDER;
  const identityVisible = !maskedRow && !companyIsMaskSentinel && (isPro || demoUnlocked === true || serverOpenedRow);
  const canSeeSalary = !hidePlanSlots && (demoUnlocked === true || (salaryVisible ?? isPro) || serverOpenedRow) && job.comp_masked !== true;
  const canSeeLocation = !hidePlanSlots && (demoUnlocked === true || (locationVisible ?? isPro) || serverOpenedRow) && job.comp_masked !== true;
  // The place cell draws whenever the reader may read it, and always when they may not: a withheld place is a
  // blurred placeholder, never a blank. Only a place that would merely repeat the work model is left out.
  const showLocation = !canSeeLocation || !facts.locationRepeatsWorkModel;
  const arrivalAt = cmArrivalAt(job);
  // The panel's ticked lines. Each one is a fact the row carries; nothing is inferred.
  // A card that stands for several requisitions shows their deduped locations in the slot a single row uses
  // for its own packed places: the first place, then "+N more" naming the rest (owner, 13 Dec). One row keeps
  // exactly the string it always had.
  const location = (() => {
    const own = locationSummary(facts.location);
    if (!openings || openings.locations.length <= 1) return own;
    return { primary: openings.locations[0], extra: openings.locations.length - 1, all: openings.locations };
  })();
  const [openingsOpen, setOpeningsOpen] = React.useState(false);
  /**
   * A card-level Apply, measured (main, 28 Dec 2026). It used to leave no trace: the only apply event was the DETAIL's
   * own (`page.tsx:5027`), so a card apply was invisible even on the Pro path, and `handleLockedAction` captured
   * nothing at all - so the 3 readers who tried to apply and hit a paywall were counted as readers who did nothing.
   * The outcome is what makes it useful: "detail" opened a job, "plans" and "signup" did not, and "employer" left
   * for the employer's own ATS from a requisition inside the openings list - the one apply the other three cannot see.
   */
  const trackCardApply = (surface: "card" | "card-mobile", outcome: "detail" | "plans" | "signup" | "employer") =>
    phCapture("card_apply_clicked", { jobId: job.id, surface, outcome });

  // The requisitions behind this card, when it stands for more than one. Every one keeps its own location and
  // its own apply link, so a card that says "7 openings" can always produce the seven (owner, 13 Dec).
  const openingsList = (testId: string, surface: "card" | "card-mobile") => openingsOpen && (openings?.count ?? 1) > 1 && (openingsRows?.length ?? 0) > 0 ? (
    <ul data-testid={testId} className="mt-2 space-y-1 text-[13px] font-semibold text-[#1E293B]">
      {(openingsRows ?? []).map((req) => (
        <li key={req.id} data-requisition-id={req.id} className="flex items-center gap-2 min-w-0">
          <MapPin className="w-3.5 h-3.5 text-[#475569] shrink-0" />
          <span className="truncate" title={req.location || undefined}>{req.location || "Location unlisted"}</span>
          {/* Per-requisition apply links are Pro's: on an open row they were a second door to the employer's
              site for the reader the paywall covers (owner, 25 Dec 2026). A guest included - see the Apply button
              above for the reason. */}
          {req.applyUrl && isPro ? (
            // A Pro reader applying from the expander is a real apply - it leaves for the employer's own ATS - and it
            // fired nothing at all before this: `card_apply_clicked` only saw the card's own pill, and `job_viewed`
            // only sees a detail open, which this never sets. An apply that leaves no trace is the one event that
            // cannot be reconstructed later (main, 29 Dec 2026).
            <a
              href={req.applyUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.stopPropagation();
                trackCardApply(surface, "employer");
              }}
              className="shrink-0 text-blue-600 underline-offset-2 hover:underline"
            >
              Apply
            </a>
          ) : null}
        </li>
      ))}
    </ul>
  ) : null;
  // Applicant count: wired end to end but NOT rendered (owner, 14 Dec: no empty slot and no invented number until
  // real counts exist). jobs.applicant_count is 0 of 689,500 active rows today. The label and the payload field stay
  // so the day a source supplies a count the card only has to render applicantLabel(job.applicantCount).
  const applicants = applicantLabel(job.applicantCount);
  void applicants;
  const chips: string[] = [];
  // "Why this job is a match": collapsed by default so the card does not grow (owner, 14 Dec). The bars read the
  // row's own computed breakdown, never a re-derivation. Industry Experience has no column on our side, so it is
  // absent rather than invented.
  const [whyOpen, setWhyOpen] = React.useState(false);
  // Owner, 14 Dec (second shape): the same four parts the score is made of, in the same order as the detail panel.
  // A part the job does not state is left out of the sentence rather than read as 0%.
  // Owner, 21 Dec (option (a)): each bar is the part's SHARE of the number above it, so the bars add up to the number
  // and a reader can check the arithmetic. It used to be the part as a percentage of its own maximum, drawn beside a
  // number computed through two display curves, which is how a card could read 93% and expand to one bar at 100%.
  const whyBars: Array<{ label: string; value: number; credited?: boolean }> = [];
  if (job.matchBreakdown) {
    const shares = job.matchBreakdown.shares;
    if (shares) {
      const credited = job.matchBreakdown.credited || {};
      // The bars come from the same key list the shares do (26 Dec 2026). A surface with its own four-key list drew
      // fewer bars than the number had parts the moment the title's credit became a share.
      for (const key of SHARE_KEYS) {
        const value = shares[key];
        if (typeof value !== "number") continue;
        // A part the posting does not state is drawn too: its share is the credit the scorer gave it, in a lighter fill,
        // so the reader sees what the silence was worth instead of a part that quietly vanished.
        const stated = (job.matchBreakdown as unknown as Record<string, unknown>)[key];
        if (value === 0 && !(credited as Record<string, true | undefined>)[key] && stated === null) continue;
        whyBars.push({ label: SHARE_LABELS[key], value, credited: Boolean((credited as Record<string, true | undefined>)[key]) });
      }
    } else {
      // Rows served before the shares existed still draw their own parts, so an old cached response is not a blank panel.
      if (typeof job.matchBreakdown.skills === "number") whyBars.push({ label: "Skills", value: job.matchBreakdown.skills });
      if (typeof job.matchBreakdown.experience === "number") whyBars.push({ label: "Experience", value: job.matchBreakdown.experience });
      if (typeof job.matchBreakdown.seniority === "number") whyBars.push({ label: "Seniority", value: job.matchBreakdown.seniority });
      if (typeof job.matchBreakdown.industry === "number") whyBars.push({ label: "Industry", value: job.matchBreakdown.industry });
    }
  }
  const whySentence = whyBars.length
    ? `You match this job on ${whyBars.map((b) => `${b.label.toLowerCase()} ${formatWholeNumber(b.value)}%`).join(" and ")}.`
    : null;
  // Live walk, 23 Dec: a floored card showed 35% above a panel whose parts added up to 8, and the panel said so in a
  // sentence. Owner, 25 Dec 2026 ("floor as a part, decided"): a total whose parts do not sum is a number a reader
  // cannot check, so the sentence goes and the difference becomes a bar of its own.
  // Display only: nothing is rescored, and no bar is drawn when the floor added nothing.
  const whyFloorPart = whyBars.length ? floorPartValue(matchScore, job.matchBreakdown) : null;
  if (whyFloorPart !== null) whyBars.push({ label: FLOOR_PART_LABEL, value: whyFloorPart });
  // One block for both layouts: a summary line that costs the collapsed card nothing, and the bars behind it.
  const whyBlock = whyBars.length ? (
    <div data-testid="card-why-match" className="w-full">
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setWhyOpen((v) => !v); }}
        aria-expanded={whyOpen}
        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2563EB] hover:text-[#1D4ED8] rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
      >
        <span>Why this job is a match</span>
        <span aria-hidden="true" className={`transition-transform ${whyOpen ? "rotate-180" : ""}`}>▾</span>
      </button>
      {whyOpen && (
        <div className="mt-1.5 space-y-1.5">
          <p className="text-[11px] text-[#475569] leading-snug">{whySentence}</p>
          {whyBars.map((bar) => (
            <div key={bar.label} className="flex items-center gap-2">
              <span className="w-[112px] shrink-0 text-[11px] text-[#475569]">{bar.label}</span>
              <span className="h-1.5 flex-1 rounded-full bg-[#E2E8F0] overflow-hidden">
                {/* A credited share is drawn in the lighter fill: the length is what the posting's silence was worth,
                    and the shade is what says it was credit rather than a measurement (owner, 21 Dec). */}
                <span
                  className={`block h-full rounded-full ${bar.credited ? "bg-[#93C5FD]" : "bg-[#2563EB]"}`}
                  style={{ width: `${bar.value}%` }}
                  data-credited={bar.credited ? "true" : undefined}
                />
              </span>
              <span className="w-9 shrink-0 text-right text-[11px] font-semibold text-[#0F172A]">{formatWholeNumber(bar.value)}%</span>
            </div>
          ))}
        </div>
      )}
    </div>
  ) : null;
  if (job.sponsorLikely === true) chips.push("H1B Sponsor Likely");
  return <>
                            {/* DESKTOP VIEW (sm and up: 768px, 1024px, 1440px) */}
                            <div className="hidden sm:flex items-stretch justify-between gap-4 flex-1 min-h-[196px] w-full">
                              {/* Left & Middle: 72x72 Logo, Header, Dividers, Aligned 2x3 Grid, and Footer Actions */}
                              <div className="flex-1 min-w-0 flex flex-col justify-between gap-2.5">
                                {/* Top area: Logo left, Header with tags & options menu */}
                                <div className="flex items-start gap-4 min-w-0">
                                  {/* 72px company logo square, radius 8, minimal padding */}
                                  <CompanyLogo
                                    company={job.company}
                                    locked={!identityVisible}
                                    maskSeed={job.id}
                                    applyUrl={job.applyUrl}
                                    logoUrl={job.logoUrl}
                                    companyLogoUrl={job.companyLogoUrl}
                                    onUnresolved={isPro ? onLogoUnresolved : undefined}
                                    domain={job.companyDomain}
                                    className="w-[56px] h-[56px] sm:w-[72px] sm:h-[72px] rounded-lg shrink-0 object-contain p-1 border border-[#E2E8F0] bg-white"
                                  />

                                  <div
                                    data-tour={index === 0 ? "tour-company" : undefined}
                                    className="min-w-0 flex-1 space-y-1">
                                    {/* Top row: small colored pill tags (posted time & early applicant) left aligned, options menu at right */}
                                    <div className="flex items-center justify-between gap-2 min-h-[22px]">
                                      <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                                        {postedRelative ? (
                                          <span
                                            data-testid="job-card-posted-tag"
                                            className="h-[22px] px-2 py-0.5 rounded text-[11px] font-medium bg-[#EFF6FF] text-[#1E40AF] border border-[#BFDBFE] inline-flex items-center gap-1"
                                          >
                                            <Clock className="w-3 h-3 text-[#2563EB] shrink-0" />
                                            <span>{postedRelative}</span>
                                          </span>
                                        ) : null}
                                        {isRecent ? (
                                          <span
                                            data-testid="job-card-early-tag"
                                            className="h-[22px] px-2 py-0.5 rounded text-[11px] font-medium bg-[#EFF6FF] text-[#1E40AF] border border-[#93C5FD] shadow-[0_0_0_1px_rgba(37,99,235,0.18),0_1px_9px_rgba(37,99,235,0.42)] inline-flex items-center"
                                          >
                                            Early applicant
                                          </span>
                                        ) : null}
                                      </div>
                                    </div>

                                    {/* Title: 20px / 600 / 24px line-height with ellipsis */}
                                    {/* Two lines below the width where the sidebar is permanently present (xl): at 768 with the sidebar open the
                                        title box is 202px against a 304px title and the single-line ellipsis cut it. The two-line
                                        height is fixed so a long title does not shift the card; at xl and above the box is wide and the
                                        single-line ellipsis stays. */}
                                    <h2 className="text-[20px] font-semibold text-[#0F172A] leading-[24px] line-clamp-2 min-h-[48px] xl:line-clamp-1 xl:min-h-0 my-0" title={job.title}>
                                      {job.title}
                                    </h2>

                                    {/* Company and category/type pills */}
                                    {/* One line, always. With flex-wrap inside a fixed h-5 row, a long company name pushed
                                        the category pill onto a second line that painted over the location row below it
                                        (seen at 1024px with "International Business Machines Corporation"). The company name
                                        now truncates and the pills keep their width. */}
                                    <div className="flex items-center gap-1.5 text-[13px] text-[#475569] min-w-0 h-5">
                                      <span className={`inline-flex items-center h-5 leading-none min-w-0 ${!identityVisible ? "filter blur-[4px] select-none font-medium text-[#334155]" : "font-medium text-[#334155]"}`}>
                                        <span className="truncate">{identityVisible ? job.company : "Company hidden"}</span>
                                      </span>
                                      {companyPills.length > 0 && (
                                        <div className="inline-flex items-center gap-1.5 min-w-0 shrink-0" data-testid="job-card-category-pills">
                                          {companyPills.map((pill) => (
                                            <span
                                              key={pill}
                                              className={`inline-flex items-center h-5 px-1.5 py-0.5 rounded text-[11px] font-medium border leading-none ${getTagColorClass(pill)}`}
                                            >
                                              {pill}
                                            </span>
                                          ))}
                                        </div>
                                      )}
                                      {/* Owner, 15 Dec: nothing is written on a card to say a filter gave way - no pill, no
                                          label, no tooltip. He accepted that the chip keeps reading his chosen category while
                                          broader rows appear, so the card stays silent. The provenance is still in the data
                                          (tierProvenance per row, `relaxed` and x-cm-relaxed on the response), which is what
                                          makes this reversible and keeps the widening auditable. */}
                                    </div>
                                  </div>
                                </div>

                                {/* Role, tags and metadata remain one uninterrupted group. */}

                                {/* Fact grid: three columns by two rows (owner, 14 Dec): location, job type,
                                    experience across the first row; work model, level, salary across the second.
                                    Same six facts, same labels and values as the detail (owner, 12 Dec); only the
                                    shape changed. Every cell is placed explicitly, so a row that states no job type
                                    leaves its column empty instead of shifting the other five across the grid.
                                    A location string that itself lists several places shows the first and
                                    "+N more" (src/lib/jobs/locationParts.ts). */}
                                <div data-tour={index === 0 ? "tour-card-facts" : undefined} data-testid="card-facts-desktop" className="grid grid-cols-3 grid-rows-2 gap-x-4 xl:gap-x-6 gap-y-2 text-[13px] font-semibold text-[#1E293B]" style={{ gridTemplateColumns: "minmax(0,1.3fr) minmax(0,1fr) minmax(0,1.05fr)" }}>
                                  {/* Row 1, Col 1: Location (blurred placeholder for non-Pro; the real value never enters their DOM) */}
                                  {showLocation && (
                                    <div className="col-start-1 row-start-1 flex items-center gap-1.5 min-w-0 truncate h-5 [@media(pointer:coarse)]:h-11" title={canSeeLocation ? (location.extra > 0 ? location.all.join(" · ") : location.primary) : undefined}>
                                      <MapPin className="w-4 h-4 text-[#475569] shrink-0" />
                                      {canSeeLocation ? (
                                        <>
                                          <span className="truncate">{location.primary}</span>
                                          {location.extra > 0 && (
                                            <span data-testid="card-location-more" className="shrink-0 text-[#2563EB] font-semibold">+{location.extra} more</span>
                                          )}
                                          {openings && openings.count > 1 && (
                                            <button
                                              type="button"
                                              data-testid="openings-toggle"
                                              aria-expanded={openingsOpen}
                                              aria-label={`${openings.count} openings, show them`}
                                              onClick={(e) => { e.stopPropagation(); setOpeningsOpen((v) => !v); }}
                                              className="relative shrink-0 text-[11px] font-semibold text-[#475569] underline-offset-2 hover:underline before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[13px] [@media(pointer:coarse)]:before:-inset-x-2"
                                            >
                                              {openings.count} openings
                                            </button>
                                          )}
                                        </>
                                      ) : (
                                        <span className="truncate filter blur-[3px] select-none text-[#64748B]" aria-label="Location locked">••••••••••</span>
                                      )}
                                    </div>
                                  )}

                                  {/* Row 1, Col 2: Job type. Omitted when the row states none, and the cell stays empty
                                      rather than letting the other five slide out of their columns. */}
                                  {facts.jobType && (
                                    <div className="col-start-2 row-start-1 flex items-center gap-1.5 min-w-0 truncate h-5">
                                      <Briefcase className="w-4 h-4 text-[#475569] shrink-0" />
                                      <span className="truncate">{facts.jobType}</span>
                                    </div>
                                  )}

                                  {/* Row 1, Col 3: Experience. "0+ years" when the row states no requirement (owner, 13 Dec). */}
                                  <div className="col-start-3 row-start-1 flex items-center gap-1.5 min-w-0 truncate h-5" data-testid="card-experience">
                                    <Clock className="w-4 h-4 text-[#475569] shrink-0" />
                                    <span className="truncate">{facts.experience}</span>
                                  </div>

                                  {/* Row 2, Col 1: Work model */}
                                  <div className="col-start-1 row-start-2 flex items-center gap-1.5 min-w-0 truncate h-5">
                                    <Laptop className="w-4 h-4 text-[#475569] shrink-0" />
                                    <span className="truncate">{facts.workModel}</span>
                                  </div>

                                  {/* Row 2, Col 2: Seniority level */}
                                  <div className="col-start-2 row-start-2 flex items-center gap-1.5 min-w-0 truncate h-5">
                                    <TrendingUp className="w-4 h-4 text-[#475569] shrink-0" />
                                    <span className="truncate">{facts.level}</span>
                                  </div>

                                  {/* Row 2, Col 3: Salary (blurred placeholder for non-Pro; the real value never enters their DOM) */}
                                  <div className="col-start-3 row-start-2 flex items-center gap-1.5 min-w-0 truncate h-5">
                                    {(canSeeSalary ? Boolean(job.salary?.trim()) : true) && <SalaryIcon salary={job.salary} className="w-4 h-4 text-[#475569] shrink-0" />}
                                    {canSeeSalary ? (
                                      <>
                                        <span
                                          className={`truncate ${job.salary ? "font-semibold text-[#0F172A]" : ""}`}
                                          title={canSeeSalary ? salaryFull : undefined}
                                          aria-label={canSeeSalary ? salaryFull : undefined}
                                        >
                                          {salaryCell}
                                        </span>
                                        {job.salary_original && job.salary_original !== job.salary && (
                                          <span className="text-[11px] text-[#64748B] truncate hidden sm:inline">
                                            ({job.salary_original})
                                          </span>
                                        )}
                                      </>
                                    ) : (
                                      <span className="truncate filter blur-[3px] select-none text-[#64748B]" aria-label="Salary locked">••••••••</span>
                                    )}
                                  </div>
                                </div>

                                {openingsList("openings-list", "card")}

                                {whyBlock}

                                {/* Owner, 15 Dec: "Isko wo jo upload your resume wala line ko box me likho" - the line now
                                    sits in the card's own chip container instead of bare text: the phone fact chip's
                                    surface (#F1F5F9), radius (6px), height (24px) and type scale (12px semibold). The same
                                    box at both widths so the card keeps one container language; on the laptop the only
                                    other contained elements are the 11px blue tag pills, which read as metadata, not as a
                                    sentence. Only the side padding differs from a fact chip: its 4px exists because a 1fr
                                    grid column clipped a longer label, and this line has no column to fit. Copy, the link
                                    target and the score logic are untouched. */}
                                {/* The desktop score panel carries the prompt for a reader with no resume (owner, 29 Dec
                                    2026), so the chip does not repeat it; the example-score state still needs the chip. */}
                                {showResumePrompt && !showPreviewScore && !panelCarriesResumePrompt && (
                                  <p data-testid="card-resume-prompt" className="mt-2">
                                    {resumeChip}
                                  </p>
                                )}

                                {/* Horizontal divider 2: thin 1px light gray line */}
                                <div className="border-b border-[#E2E8F0]" />

                                {/* Footer with action buttons (Save/Apply) */}
                                {footerActions || <div className="flex items-center justify-end gap-2">
                                  <JobCardMenu
                                    job={job}
                                    locked={!isPro}
                                    onAlreadyApplied={() => handleToggleApplied(job)}
                                    isApplied={isApplied}
                                  />
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleSaveJob(job);
                                    }}
                                    aria-label={isSaved ? "Unlike job" : "Save job"}
                                    title={isSaved ? "Saved to Tracker (Liked)" : "Like & save to Tracker"}
                                    className={`w-8 h-8 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full border transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                                      isSaved
                                        ? "border-rose-200 bg-rose-50 text-rose-600"
                                        : "border-[#E2E8F0] bg-[#F1F5F9] text-[#475569] hover:bg-[#E2E8F0] hover:text-[#0F172A]"
                                    }`}
                                  >
                                    <Heart className={`w-4 h-4 ${isSaved ? "fill-rose-500 text-rose-500" : ""}`} />
                                  </button>

                                  {isPro || planUnknown ? (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        trackCardApply("card", "detail");
                                        handleSelectJob(job);
                                      }}
                                      className="w-[120px] h-8 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-full bg-[#d8ff49] hover:bg-[#c6f02e] active:bg-[#b3e019] text-[#1A2E05] text-xs font-bold transition shadow-none focus:outline-none focus:ring-2 focus:ring-[#93C5FD] focus:ring-offset-1 cursor-pointer"
                                    >
                                      <span>Apply</span>
                                      <ArrowRight className="w-3.5 h-3.5" />
                                    </button>
                                  ) : serverOpenedRow && job.applyUrl ? (
                                    // Owner, 25 Dec 2026, via main: nobody the paywall covers may reach the employer ATS
                                    // from the Apply control - the apply is what the plan sells. Live walk the same day:
                                    // on a Free session all five open cards' Apply was a plain link to the employer's own
                                    // site (medhavi.keka.com, comeet, lever, greenhouse), while the card body correctly
                                    // went to /pricing?next=/jobs?id=... and came back unlocked after payment. Same pill,
                                    // same label, same arrow as the link it replaces: only the destination changes, and it
                                    // is the destination the card body already uses. A guest is not exempt - logging out
                                    // would take the same five cards, so the link would still be a way to the job without
                                    // an account (owner, 25 Dec: "band kardo"). What that decision left: Pro never reaches
                                    // this branch (a Pro Apply opens the detail), so no reader's card-level Apply points
                                    // at the employer any more. The only employer link left on a card is a requisition's
                                    // own, inside the openings list, and that one is Pro's. A row the server did not open
                                    // keeps the locked control in the branch below.
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        trackCardApply("card", signedIn ? "plans" : "signup");
                                        handleLockedAction(e, job.id, "card_apply");
                                      }}
                                      data-testid="card-open-apply-paywall"
                                      className="w-[120px] h-8 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-full bg-[#d8ff49] hover:bg-[#c6f02e] active:bg-[#b3e019] text-[#1A2E05] text-xs font-bold transition shadow-none focus:outline-none focus:ring-2 focus:ring-[#93C5FD] focus:ring-offset-1 cursor-pointer"
                                    >
                                      <span>Apply</span>
                                      <ArrowRight className="w-3.5 h-3.5" />
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        trackCardApply("card", signedIn ? "plans" : "signup");
                                        handleLockedAction(e, job.id, "card_apply");
                                      }}
                                      className="w-[120px] h-8 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-full bg-[#d8ff49] hover:bg-[#c6f02e] active:bg-[#b3e019] text-[#1A2E05] text-xs font-bold transition shadow-none focus:outline-none focus:ring-2 focus:ring-[#93C5FD] focus:ring-offset-1 cursor-pointer"
                                    >
                                      <Lock className="w-3.5 h-3.5" />
                                      <span>Apply</span>
                                    </button>
                                  )}
                                </div>}
                              </div>

                              {/* Right: Desktop Match Panel (about 164px wide, inset 4px top/right/bottom, radius 12, full card height ~224px) */}
                              {/* Owner, 13 Dec, verbatim: "Score dikhaoo sabka dikhao ... only 3 dikhao overall". Owner, 14 Dec:
                                  "every card carries a score ... No card may render without a number." This panel draws a
                                  number for every row that was scored, a real 0 included, and the placeholder only for a
                                  row nobody scored - one rule, scoreIsComputed, so the card cannot report "we never rated
                                  this" about a row it rated 0. */}
                              {(() => {
                                const cardScore = matchScore;
                                // A guest has no score to print and no prompt to earn one: the slot collapses. The
                                // demo is the exception: a demo-unlocked card is a guest looking at a real score
                                // computed from the sample resume, and the tour's first step is that score (owner,
                                // 14 Dec). Without this the guest demo renders ten cards and no score at all.
                                // Owner, 19 Dec: the demo's number is not an identity field, so a demo card the mask
                                // still withholds identity on keeps its score slot - that is the guest's three
                                // blurred cards, whose only number is this one.
                                if (!signedIn && !demoUnlocked && !demoScoreVisible) return null;
                                // A computed 0 is an answer and prints 0%; only a row the scorer never saw keeps the
                                // placeholder, and the wire's scoreBasis is what says which one this is.
                                if (!scoreIsComputed(cardScore, job.scoreBasis) || panelCarriesResumePrompt) {
                                  // Owner, 28 Dec 2026: the slot a reader with no resume was shown read "NOT SCORED
                                  // YET" - a state, with no number. It now carries the preview number and his line, so
                                  // the card answers the question the feed exists for while still saying the number is
                                  // not theirs yet. Same panel, same shape and same dark treatment as the scored slot.
                                  if (showPreviewScore) {
                                    return (
                                      <div
                                        data-testid="card-score-preview"
                                        data-tour={index === 0 ? "tour-score" : undefined}
                                        className="w-[132px] xl:w-44 shrink-0 rounded-xl sm:rounded-[16px] bg-gradient-to-b from-[#09151E] via-[#0B1E28] to-[#06241D] border border-slate-800 text-center p-3 self-stretch my-0.5 mr-0.5 min-h-[196px] flex flex-col items-center justify-center text-white"
                                      >
                                        {/* Owner, 28 Dec 2026 (app chat, verbatim): "preview score ko bhi ese round me rakho and
                                            'upload your resume to see the score' uskoo hata doo uskoo niche dikhaoo jiska blurred
                                            he". So the preview number sits in the same round badge a real score uses - the same
                                            ring, the same size, the same lime arc - and the PREVIEW SCORE label keeps its place
                                            under it exactly as a real verdict does. Nothing new is drawn: the ring is the card's
                                            own component, and the phone list already put its preview in it.

                                            Owner, 29 Dec 2026 (verbatim): "Jidhar preview score he udhar upload your resume mat
                                            likho." The line that sat below this badge is gone from this panel. The badge, its
                                            size, its place and the score are untouched - only the sentence is removed. */}
                                        <span data-testid="card-score-preview-number" className="flex items-center justify-center">
                                          <CircularMatchRing score={previewScore} size={76} strokeWidth={4} shape="circle" />
                                        </span>
                                        <span data-testid="card-score-verdict" className="text-[11px] font-bold uppercase tracking-wider text-slate-200 mt-2">
                                          PREVIEW SCORE
                                        </span>
                                      </div>
                                    );
                                  }
                                  return (
                                    <div
                                      data-testid="card-score-unavailable"
                                      className="w-[132px] xl:w-44 shrink-0 rounded-xl sm:rounded-[16px] bg-gradient-to-b from-[#09151E] via-[#0B1E28] to-[#06241D] border border-slate-800 text-center p-3 self-stretch my-0.5 mr-0.5 min-h-[196px] flex flex-col items-center justify-center text-white"
                                    >
                                      {/* Owner, 13 Dec: the slot on a card is a pill, so it stays a few words. The
                                          longer explanation lives in the detail panel, which already says "Match details
                                          aren't available for this job yet" - no new copy is invented here. */}
                                      {panelCarriesResumePrompt ? (
                                        <p data-testid="card-score-prompt" className="text-[11px] font-semibold text-slate-200 leading-snug">
                                          {panelResumePromptText}
                                        </p>
                                      ) : (
                                        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-200">
                                          {unscoredLabel}
                                        </span>
                                      )}
                                    </div>
                                  );
                                }
                                return (
                                <div
                                  className="w-[132px] xl:w-44 shrink-0 rounded-xl sm:rounded-[16px] bg-gradient-to-b from-[#0B1630] via-[#0F2146] to-[#0A1B3D] text-white border border-blue-950/40 p-3 self-stretch my-0.5 mr-0.5 flex flex-col items-center justify-between min-h-[196px] text-center shadow-inner">
                                  {/* Owner, 17 Dec 2026: the tour's first step points at the SCORE BADGE, so the anchor is
                                      the badge itself (ring plus its label), not the whole stretched panel - the panel
                                      spans the card's full height, which is what made the spotlight cover the card's
                                      middle and the Apply row on the widths where the card stacks. */}
                                  <div data-tour={index === 0 ? "tour-score" : undefined} className="flex flex-col items-center w-full pt-1">
                                    {/* Laptop only (owner, 28 Nov): full circle, track + arc driven by the real score.
                                        Arc colour (owner, 5 Dec): the exact Apply-button lime #d8ff49. */}
                                    <CircularMatchRing
                                      score={cardScore}
                                      size={76}
                                      strokeWidth={4}
                                      shape="circle"
                                      isPro={isPro}
                                    />
                                    {/* The verdict under the ring is the second place this rule lives: it is derived from
                                        the same score value (matchTier + MATCH_TIER_CARD_LABEL), and its old "FAIR MATCH"
                                        fallback invented a verdict for a score the table could not classify. A verdict
                                        prints only when a score was actually computed; this branch only renders for a
                                        computed positive score, and an unclassifiable one gets no label at all. */}
                                    {(() => {
                                      if (scoreDescription) return <div data-testid="card-score-verdict" className="text-[11px] font-bold uppercase tracking-wider text-slate-100 mt-2">PREVIEW SCORE</div>;
                                      // A computed 0% gets no verdict: the tier table's lowest band is "fair" for anything under
                                      // 60, and a 0 beside a match label reads as a rating the number
                                      // does not support. The 0% is the whole answer.
                                      if (cardScore <= 0) return null;
                                      // Owner report, 14 Dec: a 34% card labelled as an experience match sat beside a 34%
                                      // FAIR MATCH in one list, and every card on a deep page carried that other label.
                                      // Two labels for one number is the same
                                      // defect the single tier table exists to prevent (see matchLabel.ts), so the verdict now
                                      // derives from the score and nothing else. Whether the row's skills matched is a fact about
                                      // the breakdown, not about the band, and it stays in the breakdown where it can be read
                                      // without contradicting the ring.
                                      const tier = matchTier(cardScore);
                                      const verdict = tier ? MATCH_TIER_CARD_LABEL[tier] : null;
                                      return (
                                        <>
                                          {verdict ? <div data-testid="card-score-verdict" className="text-[11px] font-bold uppercase tracking-wider text-slate-100 mt-2">{verdict}</div> : null}
                                        </>
                                      );
                                    })()}

                                    {/* Ticked lines live INSIDE the panel, under the band, where the reference puts
                                        them ("H1B Sponsor Likely", "Growth Opportunities"). A line prints only on a
                                        fact the row carries; growth has no source in our data, so it is absent. */}
                                    {chips.length > 0 && (
                                      <div data-testid="card-panel-ticks" className="w-full mt-2 space-y-0.5 text-left pl-1">
                                        {chips.map((chip) => (
                                          <div key={chip} className="flex items-center gap-1 text-[10px] text-slate-300">
                                            <span className="text-blue-300 font-bold">✓</span>
                                            <span className="truncate">+ {chip}</span>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>

                                  {isPro && job.applyUrl && showDestinationLabel && <div data-testid="desktop-apply-destination" className="text-[10px] text-slate-300" title="Initial apply URL only. Employer ownership and redirects have not been verified.">{destinationLabel}</div>}
                                </div>
                                );
                              })()}
                            </div>

                            {/* MOBILE VIEW (under sm: 390px, 360px) */}
                            <div data-testid="mobile-reference-card" className="flex sm:hidden flex-col justify-between w-full space-y-3">
                              {/* Top row: company and 52px match ring; menu sits beside the heart below. */}
                              <div className="flex items-center justify-between gap-3">
                                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                  {mobilePreviewLogo || <CompanyLogo
                                    company={job.company}
                                    locked={!identityVisible}
                                    maskSeed={job.id}
                                    maskedPalette="job-list-preview"
                                    applyUrl={job.applyUrl}
                                    logoUrl={job.logoUrl}
                                    companyLogoUrl={job.companyLogoUrl}
                                    onUnresolved={isPro ? onLogoUnresolved : undefined}
                                    domain={job.companyDomain}
                                    className="w-8 h-8 rounded-lg shrink-0 object-contain p-0.5 border border-[#E2E8F0] bg-white"
                                  />}
                                  {/* The tour anchors on the first card, and the phone layout is a different tree from the
                                      desktop one (owner, 14 Dec: same behaviour on phone and PC). Without these the
                                      tour silently drops the company, facts and score steps at 390px. */}
                                  <div className="min-w-0 flex-1" data-tour={index === 0 ? "tour-company" : undefined}>
                                    <div className="flex items-center gap-1.5 text-[14px] text-[#475569] truncate h-5">
                                      <span className={`inline-flex items-center h-5 leading-none ${!identityVisible ? "filter blur-[4px] select-none font-semibold text-[#0F172A]" : "font-semibold text-[#0F172A]"}`}>
                                        {identityVisible ? (mobilePreviewCompany || job.company) : "Company hidden"}
                                      </span>
                                    </div>
                                    {companyPills[0] ? (
                                      <div data-testid="mobile-card-category" className="text-xs text-[#475569] truncate mt-0.5">
                                        <span className="capitalize">{companyPills[0]}</span>
                                      </div>
                                    ) : null}
                                  </div>
                                </div>

                                {/* Compact match badge at top right */}
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {(() => {
                                    const cardScore = matchScore;
                                    // Same rule as the desktop panel, demo exception included: the phone card is the
                                    // only score surface below sm, so a demo guest must get it here too - masked row
                                    // or not (owner, 19 Dec).
                                    if (!signedIn && !demoUnlocked && !demoScoreVisible) return null;
                                    // Same rule as the desktop panel: a computed 0 prints 0%, and the placeholder is
                                    // only for a row nobody scored (scoreIsComputed).
                                    if (!scoreIsComputed(cardScore, job.scoreBasis) || panelCarriesResumePrompt) {
                                      // Owner, 28 Dec 2026: same number as the laptop slot, drawn by the same gauge
                                      // the phone already uses for a score, so the two widths cannot disagree. The
                                      // band says PREVIEW for the same reason the laptop panel does.
                                      if (showPreviewScore) {
                                        return (
                                          <div
                                            data-testid="mobile-card-score-preview"
                                            data-tour={index === 0 ? "tour-score" : undefined}
                                            className="flex flex-col items-center gap-1 shrink-0"
                                            role="img"
                                            title={`Preview score: ${formatWholeNumber(previewScore)}%, not your own yet`}
                                            aria-label={`Preview score: ${formatWholeNumber(previewScore)}%, not your own yet`}
                                          >
                                            <CircularMatchRing score={previewScore} size={44} strokeWidth={3.5} shape="circle" glow />
                                            {/* Same label the laptop panel carries, and the same testid, so the two widths cannot
                                                disagree about what the number is (owner, 28 Dec 2026: "preview score ko bhi ese
                                                round me rakho"). */}
                                            <span data-testid="card-score-verdict" className="text-[8px] font-bold uppercase tracking-wider text-[#475569] leading-none">PREVIEW SCORE</span>
                                          </div>
                                        );
                                      }
                                      // Owner, 29 Dec 2026: the sentence goes where the score is, on the phone too. This
                                      // state's slot grows to hold it - a taller slot for a reader with no resume is
                                      // honest, a shortened sentence is not. "Not scored yet" stays for the state it
                                      // describes: a reader who has a resume and no computed score yet.
                                      if (panelCarriesResumePrompt) {
                                        return (
                                          <span
                                            data-testid="mobile-card-score-unavailable"
                                            data-state="resume-prompt"
                                            className="max-w-[132px] px-2.5 py-1.5 rounded-xl border border-slate-300 bg-slate-100 flex items-center justify-center text-[11px] font-semibold leading-snug text-slate-600"
                                          >
                                            {panelResumePromptText}
                                          </span>
                                        );
                                      }
                                      return (
                                        <span
                                          data-testid="mobile-card-score-unavailable"
                                          className="h-[30px] px-2.5 rounded-full border border-slate-300 bg-slate-100 flex items-center justify-center text-[11px] font-bold text-slate-500"
                                          title={unscoredLabel}
                                        >
                                          {unscoredLabel}
                                        </span>
                                      );
                                    }
                                    // Owner, 14 Dec: "wo pop karna hai neon me" - the phone card carries the same
                                    // gauge as the laptop, glow included, in place of the outlined pill he had before.
                                    // The band label stays: the number is the measurement, the band is what it means.
                                    const mobileTier = cardScore > 0 ? matchTier(cardScore) : null;
                                    const mobileVerdict = mobileTier ? MATCH_TIER_CARD_LABEL[mobileTier] : null;
                                    return (
                                    <div
                                      data-testid="mobile-card-score"
                                      data-tour={index === 0 ? "tour-score" : undefined}
                                      className="flex flex-col items-center gap-1 shrink-0"
                                      role="img"
                                      title={scoreDescription || `Fit Match: ${formatWholeNumber(cardScore)}%`}
                                      aria-label={scoreDescription || `Fit Match: ${formatWholeNumber(cardScore)}%`}
                                    >
                                      <CircularMatchRing score={cardScore} size={44} strokeWidth={3.5} shape="circle" glow />
                                      {scoreDescription ? (
                                        <span data-testid="mobile-card-score-band" className="text-[8px] font-bold uppercase tracking-wider text-[#475569] leading-none">PREVIEW</span>
                                      ) : mobileVerdict ? (
                                        <span data-testid="mobile-card-score-band" className="text-[8px] font-bold uppercase tracking-wider text-[#475569] leading-none">{mobileVerdict}</span>
                                      ) : null}
                                    </div>
                                    );
                                  })()}


                                </div>
                              </div>

                              {/* Owner, 29 Dec 2026 (verbatim): "Jidhar preview score he udhar upload your resume mat likho."
                                  The full-width line that sat under this badge is gone. The badge above keeps its ring, its
                                  size and its place, and the body chip stays gated off in this state, so nothing is drawn
                                  twice and no score changes. */}

                              {/* Title: 16px/700 below the top row */}
                              <h2 className="text-[16px] font-bold text-[#0F172A] leading-snug line-clamp-2 mt-1">
                                {mobilePreviewTitle || job.title}
                              </h2>

                              {isPro && job.applyUrl && showDestinationLabel && <p data-testid="mobile-apply-destination" className="text-[11px] text-[#64748B]" title="Initial apply URL only. Employer ownership and redirects have not been verified.">{destinationLabel}</p>}

                              {/* Title and metadata remain one uninterrupted group. */}

                              {/* Card facts as a 3-column x 2-row grid: the same six facts as the detail
                                  (owner, 12 Dec: "isme 6 he to card me bhi 6 dikhna chyiye"). Chips ~24px high, 12px
                                  text. Owner, 14 Dec: row 1 is location / job type / experience and row 2 is work
                                  model / level / salary, the same reading order as the laptop card. Three columns
                                  fit at 390px: every value is a short chip that truncates instead of wrapping, so the
                                  card keeps the height it had, and a two-column grid would add a third row and 24px
                                  for no more readable text. Experience always draws, "0+ years" when the job states
                                  no requirement. Chips carry 4px of horizontal padding, not 6: a 1fr column is 82px
                                  at 360, and 6px a side left 70px of text, which clipped "Mid-Senior" (74px) and a US
                                  range like "$120-160k" (72px). Main, 14 Dec: the box changes, the fact does not.
                                  Nothing else in the grid moved - no font size, no column width, no row height. */}
                              <div className="grid grid-cols-3 grid-rows-2 gap-1 pt-1" style={{ gridTemplateColumns: "minmax(0,1.5fr) minmax(0,1fr) minmax(0,1fr)" }} data-testid="mobile-card-facts" data-tour={index === 0 ? "tour-card-facts" : undefined}>
                                {showLocation && <span title={canSeeLocation ? facts.location : undefined} className="col-start-1 row-start-1 h-6 px-1 py-0.5 rounded-md bg-[#F1F5F9] text-[#1E293B] text-[12px] font-semibold inline-flex items-center gap-1 min-w-0 truncate">
                                  {canSeeLocation ? (
                                    <>
                                      {/* The location is the fact the reader came for, so it gets the width first: it never
                                          shrinks below a readable prefix, and the count takes what is left. */}
                                      <span className="truncate min-w-[7ch]">{cityCell}</span>
                                      {/* The laptop card has carried "+N more" since 14 Dec; the phone card dropped it, so a
                                          job that lists several places printed one of them and nothing else - a Bengaluru
                                          row in the middle of a Kolkata feed, looking like a row that should not be there
                                          (row 101, live 20 Dec). The marker is the laptop's, unchanged, and it fits: at
                                          390px the chip is 143px, "Bengaluru" needs 63 and "+11 more" needs 58. Only the
                                          city truncates further when a long place name shares the chip, which is what
                                          every value in this grid already does. */}
                                      {location.extra > 0 && (
                                        <span data-testid="card-location-more-mobile" className="shrink-0 text-[#2563EB] font-semibold">+{location.extra} more</span>
                                      )}
                                      {/* Measured on a 390px and a 430px phone: the chip is about 111-125px wide and the
                                          location needs 104px of it, so the word never fits beside a readable place. The
                                          phone prints the bare number with its tooltip and the location keeps its width;
                                          the desktop branch, from 640px up, carries the full "N openings". */}
                                      {openings && openings.count > 1 && (
                                        <button
                                          type="button"
                                          data-testid="openings-toggle-mobile"
                                          aria-expanded={openingsOpen}
                                          aria-label={`${openings.count} openings, show them`}
                                          onClick={(e) => { e.stopPropagation(); setOpeningsOpen((v) => !v); }}
                                          title={`${openings.count} openings`}
                                          className="relative shrink-0 text-[11px] font-semibold text-[#475569] underline-offset-2 before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[13px] [@media(pointer:coarse)]:before:-inset-x-2"
                                        >
                                          {openings.count}
                                        </button>
                                      )}
                                    </>
                                  ) : (
                                    <span className="filter blur-[3px] select-none text-[#64748B]" aria-label="Location locked">••••••••</span>
                                  )}
                                </span>}
                                {facts.jobType && <span className="col-start-2 row-start-1 h-6 px-1 py-0.5 rounded-md bg-[#F1F5F9] text-[#1E293B] text-[12px] font-semibold inline-flex items-center gap-1 min-w-0 truncate">
                                  <span className="truncate">{facts.jobType}</span>
                                </span>}
                                <span data-testid="mobile-card-experience" className="col-start-3 row-start-1 h-6 px-1 py-0.5 rounded-md bg-[#F1F5F9] text-[#1E293B] text-[12px] font-semibold inline-flex items-center gap-1 min-w-0 truncate">
                                  <span className="truncate">{facts.experience}</span>
                                </span>
                                <span className="col-start-1 row-start-2 h-6 px-1 py-0.5 rounded-md bg-[#F1F5F9] text-[#1E293B] text-[12px] font-semibold inline-flex items-center gap-1 min-w-0 truncate">
                                  {facts.workModel}
                                </span>
                                <span data-testid="mobile-card-level" className="col-start-2 row-start-2 h-6 px-1 py-0.5 rounded-md bg-[#F1F5F9] text-[#1E293B] text-[12px] font-semibold inline-flex items-center gap-1 min-w-0 truncate">
                                  <span className="truncate">{facts.level}</span>
                                </span>
                                <span className="col-start-3 row-start-2 h-6 px-1 py-0.5 rounded-md bg-[#F1F5F9] text-[#1E293B] text-[12px] font-semibold inline-flex items-center gap-1 min-w-0 truncate"
                                  title={canSeeSalary ? salaryFull : undefined}
                                  aria-label={canSeeSalary ? salaryFull : undefined}>
                                  {(canSeeSalary ? Boolean(job.salary?.trim()) : true) && <SalaryIcon salary={job.salary} className="w-3 h-3 text-[#475569] shrink-0" />}
                                  {canSeeSalary ? (
                                    <span className="truncate">
                                      {salaryCell}
                                      {job.salary_original && job.salary_original !== job.salary && (
                                        <span className="font-normal text-[#64748B]">({job.salary_original})</span>
                                      )}
                                    </span>
                                  ) : (
                                    <span className="filter blur-[3px] select-none text-[#64748B]" aria-label="Salary locked">••••••••</span>
                                  )}
                                </span>
                              </div>
                              {openingsList("openings-list-mobile", "card-mobile")}
                              {whyBlock}

                              {/* Same box as the laptop line, and the same one the fact chips above it use. Gated off when the
                                  preview badge above already carries his line, and when the score slot itself carries the
                                  sentence (owner, 29 Dec 2026), so the sentence cannot render twice. */}
                              {showResumePrompt && !showPreviewScore && !panelCarriesResumePrompt && (
                                <p data-testid="card-resume-prompt-mobile" className="mt-2">
                                  {resumeChip}
                                </p>
                              )}

                              {isRecent && (
                                <span data-mobile-early="true" className="mt-1.5 self-start h-6 px-2.5 py-0.5 rounded-md text-[12px] font-semibold bg-[#EFF6FF] text-[#1E40AF] shadow-[0_0_0_1px_rgba(37,99,235,0.18),0_1px_9px_rgba(37,99,235,0.42)] inline-flex items-center">
                                  Early applicant
                                </span>
                              )}

                              {/* Footer divider, posted time on left, existing actions on right with 44px targets */}
                              <div className="flex items-center justify-between pt-3 border-t border-[#E2E8F0] mt-1">
                                {/* Use the card's arrival age. An unknown arrival never borrows the employer's date. */}
                                <span data-testid="cm-arrival-age" className="text-xs text-[#475569] truncate">
                                  {footerText || (arrivalAt ? formatRelativeTime(arrivalAt) : "Recently")}
                                </span>

                                {footerActions || <div className="flex items-center gap-1.5">
                                  <JobCardMenu
                                    job={job}
                                    locked={!isPro}
                                    onAlreadyApplied={() => handleToggleApplied(job)}
                                    isApplied={isApplied}
                                  />
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleSaveJob(job);
                                    }}
                                    aria-label={isSaved ? "Unlike job" : "Save job"}
                                    className={`w-10 h-10 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full border transition cursor-pointer ${
                                      isSaved
                                        ? "border-rose-200 bg-rose-50 text-rose-600"
                                        : "border-[#E2E8F0] bg-[#F1F5F9] text-[#475569] hover:bg-[#E2E8F0] hover:text-[#0F172A]"
                                    }`}
                                  >
                                    <Heart className={`w-4 h-4 ${isSaved ? "fill-rose-500 text-rose-500" : ""}`} />
                                  </button>

                                  {isPro || planUnknown ? (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        trackCardApply("card-mobile", "detail");
                                        handleSelectJob(job);
                                      }}
                                      data-mobile-list-apply="true"
                                      className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[44px] rounded-full bg-[#d8ff49] hover:bg-[#c6f02e] active:bg-[#b3e019] text-[#1A2E05] text-xs font-bold transition cursor-pointer"
                                    >
                                      <span>Apply</span>
                                      <ArrowRight className="w-3.5 h-3.5" />
                                    </button>
                                  ) : serverOpenedRow && job.applyUrl ? (
                                    // Same rule as the desktop Apply button above: an open row's apply opens the payment
                                    // screen with the job as the return target, never the employer's site. A guest goes
                                    // to /signup carrying the same return target.
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        trackCardApply("card-mobile", signedIn ? "plans" : "signup");
                                        handleLockedAction(e, job.id, "card_apply");
                                      }}
                                      data-mobile-list-apply="true"
                                      data-testid="card-open-apply-paywall"
                                      className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[44px] rounded-full bg-[#d8ff49] hover:bg-[#c6f02e] active:bg-[#b3e019] text-[#1A2E05] text-xs font-bold transition cursor-pointer"
                                    >
                                      <span>Apply</span>
                                      <ArrowRight className="w-3.5 h-3.5" />
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        trackCardApply("card-mobile", signedIn ? "plans" : "signup");
                                        handleLockedAction(e, job.id, "card_apply");
                                      }}
                                      data-mobile-list-apply="true"
                                      className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[44px] rounded-full bg-[#d8ff49] hover:bg-[#c6f02e] active:bg-[#b3e019] text-[#1A2E05] text-xs font-bold transition cursor-pointer"
                                    >
                                      <Lock className="w-3.5 h-3.5" />
                                      <span>Apply</span>
                                    </button>
                                  )}
                                </div>}
                              </div>
                            </div>
  </>;
}

function CircularMatchRing({
  score,
  size = 56,
  strokeWidth = 4.5,
  light = false,
  shape = "capsule",
  glow = false,
}: {
  score: number;
  size?: number;
  strokeWidth?: number;
  isPro?: boolean; // accepted for call-site compatibility; not rendered
  /** White-card variant (mobile list): pale track, dark text. The arc is the Apply-button lime everywhere (owner, 5 Dec). */
  light?: boolean;
  /** Desktop ring (pre-#726): full circle; the mobile reference stays a capsule. */
  shape?: "capsule" | "circle";
  /**
   * Owner, 14 Dec: "wo pop karna hai neon me" - the phone card carries the same gauge as the laptop, and the glow is
   * the reason he asked for it. A lime arc on a white card has nothing to glow against, so the glow variant sits on a
   * small dark plate (the same gradient as the laptop panel) and the arc carries a lime drop shadow. The number and
   * the arc are unchanged; only what is behind them is.
   */
  glow?: boolean;
}) {
  const displayScore = Math.min(100, Math.max(0, score));
  const formattedDisplayScore = formatWholeNumber(displayScore);
  const textClass = size >= 75 ? "text-2xl font-black" : size >= 65 ? "text-xl font-black" : size >= 50 ? "text-[16px] font-bold" : "text-[13px] font-bold";

  const capsuleTextClass = size >= 65 ? "text-[21px] font-extrabold" : "text-[17px] font-extrabold";

  if (shape === "circle") {
    const radius = (size - strokeWidth) / 2;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference - (displayScore / 100) * circumference;
    // A glowing ring is read against the dark plate, so it takes the light-on-dark text even when the card is white.
    const onDark = !light || glow;
    return (
      <div
        className={`relative inline-flex items-center justify-center shrink-0 rounded-full${
          glow
            ? " bg-gradient-to-b from-[#0B1630] via-[#0F2146] to-[#0A1B3D] shadow-[0_0_0_1px_rgba(216,255,73,0.22),0_0_12px_rgba(216,255,73,0.30)]"
            : ""
        }`}
        style={{ width: size, height: size }}
      >
        {/* overflow-visible so the lime drop shadow below paints as a ring: clipped to the SVG's square viewport it
            reads as a pale box behind the gauge, which is the opposite of a glow. */}
        <svg aria-hidden="true" className="w-full h-full -rotate-90 overflow-visible" viewBox={`0 0 ${size} ${size}`}>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke={onDark ? "#1E293B" : "#DBEAFE"}
            strokeWidth={strokeWidth}
            fill="transparent"
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke="#d8ff49"
            strokeWidth={strokeWidth}
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            strokeLinecap="round"
            fill="transparent"
            className="transition-all duration-300 ease-out"
            style={glow ? { filter: "drop-shadow(0 0 2px rgba(216,255,73,0.95)) drop-shadow(0 0 6px rgba(216,255,73,0.6))" } : undefined}
          />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center">
          <span className={`${textClass} ${onDark ? "text-white" : "text-[#0F172A]"} leading-none tracking-tight`}>
            {formattedDisplayScore}<span className="text-[0.6em] font-semibold ml-px">%</span>
          </span>
        </div>
      </div>
    );
  }

  // Reference is a capsule: straight top/bottom, semicircular ends, not an ellipse.
  // The arc starts where the bottom edge meets the right end, runs clockwise (left along the bottom, up the
  // left end, right along the top) and the unfilled remainder is the pale track on the lower right.
  const height = Math.round(size * (58 / 104));
  const radius = (height - strokeWidth) / 2;
  const inset = strokeWidth / 2;
  const left = height / 2;
  const right = size - left;
  const outline = `M ${right} ${height - inset} H ${left} A ${radius} ${radius} 0 0 1 ${left} ${inset} H ${right} A ${radius} ${radius} 0 0 1 ${right} ${height - inset}`;
  const offset = 100 - displayScore;

  return (
    <div
      className="relative inline-flex items-center justify-center shrink-0 rounded-full bg-white"
      style={{ width: size, height }}
    >
      <svg aria-hidden="true" className="w-full h-full" viewBox={`0 0 ${size} ${height}`}>
        <path
          d={outline}
          stroke={light ? "#E2E8F0" : "#1E293B"}
          strokeWidth={strokeWidth}
          fill="transparent"
        />
        {displayScore > 0 && (
        <path
          d={outline}
          stroke="#d8ff49"
          strokeWidth={strokeWidth}
          pathLength={100}
          strokeDasharray={100}
          strokeDashoffset={offset}
          strokeLinecap="round"
          fill="transparent"
          className="transition-all duration-300 ease-out"
        />
        )}
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">
        <span className={`${capsuleTextClass} ${light ? "text-[#0B1220]" : "text-white"} leading-none tracking-tight`}>
          {formattedDisplayScore}<span className="text-[0.62em] font-bold ml-px">%</span>
        </span>
      </div>
    </div>
  );
}
