/**
 * CareerMonke analytics taxonomy: every product event the app sends to PostHog, in one registry.
 *
 * Why a registry
 * --------------
 * Event names used to be loose strings at each call site, so nothing could answer "what do we measure?"
 * without grepping, and nothing stopped two call sites sending different property shapes under one name.
 * Here each event is declared once with the properties it may carry, a one-line description and the
 * moment it fires. `track()` validates against that declaration: a property nobody declared is dropped,
 * a value of the wrong type is dropped, a string is capped. The result is that the shapes in PostHog are
 * the shapes in this file, and the table in docs/analytics-events.md is generated from it.
 *
 * Contracts
 * ---------
 * - Fire-and-forget. `track()` is synchronous, swallows every error, and never returns a promise, so a
 *   call site can put it anywhere - including a render path or an onClick - without changing behaviour.
 *   It never throws into React.
 * - Consent-gated downstream: phCapture() drops everything without an analytics consent record, so an
 *   event queued before consent is not sent either.
 * - No personal data. Properties carry ids, counts, machine codes and enumerated values only. Search
 *   text is reduced to its shape (length, word count, quotes, boolean operators) - never the words.
 *   Free text the user typed (resume content, notes, email, name) never appears in an event.
 * - snake_case names, past tense where it reads naturally: `job_viewed`, `filter_changed`, `payment_failed`.
 *
 * Naming map for the journey: acquisition (landing_viewed) -> browse (search_submitted, filter_changed,
 * sort_changed, pagination_loaded) -> job (job_viewed, job_saved, job_apply_clicked, job_apply_outbound)
 * -> account (signup_started, signup_completed, signup_failed, login, login_failed, logout,
 * onboarding_step_viewed, onboarding_completed, resume_uploaded, resume_parsed, resume_parse_failed)
 * -> money (pricing_viewed, plan_selected, upgrade_clicked, payment_started, payment_completed,
 * payment_failed) -> retention (session_started, session_ended, return_visit).
 */
import { phCapture } from "@/lib/analytics/posthog";

type PropType = "string" | "number" | "boolean" | "string_array";

interface PropSpec {
  type: PropType;
  /** Cap for string values, and for each string in a string array. */
  maxLength?: number;
  /** How many entries a string array may carry. */
  maxItems?: number;
  note: string;
}

interface EventSpec {
  /** What the event means, in one line. */
  description: string;
  /** The exact moment it fires. */
  fires: string;
  props: Record<string, PropSpec>;
}

const s = (note: string, maxLength = 120): PropSpec => ({ type: "string", maxLength, note });
const n = (note: string): PropSpec => ({ type: "number", note });
const b = (note: string): PropSpec => ({ type: "boolean", note });
const arr = (note: string, maxItems = 20): PropSpec => ({
  type: "string_array",
  maxLength: 60,
  maxItems,
  note,
});

export const ANALYTICS_EVENTS = {
  // ---------------------------------------------------------------- acquisition
  landing_viewed: {
    description: "A visit began, with where it came from.",
    fires:
      "Once per session, on the first pageview, when the session carries a referrer or campaign parameters.",
    props: {
      landing_path: s("Path the visit started on, e.g. /jobs."),
      referrer_domain: s("Hostname of the referring page, or $direct."),
      utm_source: s("utm_source from the landing URL."),
      utm_medium: s("utm_medium from the landing URL."),
      utm_campaign: s("utm_campaign from the landing URL."),
      utm_term: s("utm_term from the landing URL."),
      utm_content: s("utm_content from the landing URL."),
      is_returning: b("True when this browser had an earlier session."),
    },
  },

  // ---------------------------------------------------------------- retention
  session_started: {
    description: "A browsing session began.",
    fires: "Once per session, on the first pageview after a fresh load (a new session id).",
    props: {
      session_count: n("How many sessions this browser has recorded, this one included."),
      is_returning: b("True when an earlier session exists on this browser."),
      landing_path: s("Path the session started on."),
    },
  },
  session_ended: {
    description: "A browsing session ended.",
    fires: "On pagehide or when the tab is hidden for the last time, once per session.",
    props: {
      duration_ms: n("Session length in milliseconds."),
      page_count: n("Pageviews in the session."),
      last_path: s("Last path the session was on."),
    },
  },
  return_visit: {
    description: "A browser came back on a later day.",
    fires: "With session_started, when the previous session was on an earlier calendar day.",
    props: {
      days_since_last_visit: n("Whole days between the previous session and this one."),
      session_count: n("How many sessions this browser has recorded, this one included."),
    },
  },

  // ---------------------------------------------------------------- browse
  search_submitted: {
    description: "A job search was run.",
    fires: "When the debounced search box commits a non-empty query to the feed.",
    props: {
      query_length: n("Characters in the query."),
      query_words: n("Words in the query."),
      query_has_quotes: b("True when the query uses quoted phrases."),
      query_has_boolean_operators: b("True when the query uses AND/OR/NOT or a leading -."),
      active_filter_count: n("Filters active alongside the search."),
      active_filter_keys: arr('Names of the active filters, e.g. ["location","level"].'),
      tab: s("Feed tab the search ran on."),
    },
  },
  search_cleared: {
    description: "A job search was cleared.",
    fires: "When the search box goes from a non-empty query to empty.",
    props: {
      previous_query_length: n("Characters in the query that was cleared."),
      tab: s("Feed tab."),
    },
  },
  search_zero_results: {
    description: "A search or filter set came back empty.",
    fires:
      "When the first page for a non-empty query or an active filter set resolves with no jobs.",
    props: {
      query_length: n("Characters in the query, 0 when only filters were set."),
      query_words: n("Words in the query."),
      active_filter_count: n("Filters active when the empty page arrived."),
      active_filter_keys: arr("Names of the active filters."),
      tab: s("Feed tab."),
    },
  },
  filter_changed: {
    description: "The job feed's filters changed.",
    fires: "When a filter control changes, and when the All Filters drawer applies a set.",
    props: {
      path: s("Path the change happened on."),
      changed_keys: arr("Filter names this change touched."),
      active_filter_count: n("Filters active after the change."),
      active_filter_keys: arr("All filters active after the change."),
      tab: s("Feed tab."),
      source: s("Where the change came from: control, drawer, saved_filter, url."),
    },
  },
  filters_cleared: {
    description: "Every filter was cleared.",
    fires: "On Reset All in the drawer, and on Clear in the empty state.",
    props: {
      previous_active_filter_count: n("Filters active before the reset."),
      source: s("Which control cleared them: drawer, empty_state, url."),
      tab: s("Feed tab."),
    },
  },
  sort_changed: {
    description: "The feed's sort order changed.",
    fires: "When the reader switches between best match and newest.",
    props: {
      sort_from: s("Previous sort order."),
      sort_to: s("New sort order."),
      tab: s("Feed tab."),
    },
  },
  pagination_loaded: {
    description: "Another page of jobs arrived in the feed.",
    fires: "When a page past the first is applied to the list, whether scrolled into or asked for.",
    props: {
      page: n("Page number that arrived."),
      trigger: s("What asked for it: auto (scroll) or button (Load More)."),
      tab: s("Feed tab."),
    },
  },

  // ---------------------------------------------------------------- job
  job_viewed: {
    description: "A job detail was opened.",
    fires: "When a job detail opens, once per job identity.",
    props: {
      job_id: s("Job id."),
      job_source: s("Source/board the job came from, when known."),
      job_city: s("Job city, when known."),
      job_country: s("Job country code, when known."),
      job_level: s("Job level, when known."),
      tab: s("Feed tab the job was opened from."),
    },
  },
  job_saved: {
    description: "A job was saved to Liked Jobs.",
    fires: "When the save succeeds and the job is now saved.",
    props: { job_id: s("Job id."), job_source: s("Job source, when known.") },
  },
  job_unsaved: {
    description: "A job was removed from Liked Jobs.",
    fires: "When the remove succeeds and the job is no longer saved.",
    props: { job_id: s("Job id.") },
  },
  job_apply_clicked: {
    description: "The Apply action was pressed on a job.",
    fires: "On the detail Apply action, before the paywall decides anything.",
    props: {
      job_id: s("Job id."),
      destination_host: s("Hostname of the employer apply link, when the link is visible."),
      locked: b("True when the press hit the Pro paywall instead of leaving the site."),
      is_pro: b("True when the reader had Pro fields unlocked."),
    },
  },
  job_apply_outbound: {
    description: "The reader followed the employer's apply link off-site.",
    fires: "On the apply anchor when it is unlocked and clicked.",
    props: { job_id: s("Job id."), destination_host: s("Hostname of the employer apply link.") },
  },

  // ---------------------------------------------------------------- account
  signup_started: {
    description: "A signup attempt began.",
    fires: "When the signup form is submitted, before the provider call.",
    props: { method: s("email or google.") },
  },
  signup_completed: {
    description: "A new account finished signing up.",
    fires:
      "On the sign-in that follows a fresh signup, and from the auth callback for link-based confirmation.",
    props: { method: s("How they signed up, when known.") },
  },
  signup_failed: {
    description: "A signup attempt failed.",
    fires: "When the signup form or its verification step reports an error to the reader.",
    props: {
      method: s("email or google."),
      reason: s("Machine code for the failure, never provider prose."),
    },
  },
  login: {
    description: "A signed-in session started.",
    fires: "On SIGNED_IN, once per sign-in (a refocus that re-fires the event does not count).",
    props: { method: s("How they signed in, when known.") },
  },
  login_failed: {
    description: "A sign-in attempt failed.",
    fires: "When the login form reports an error to the reader.",
    props: {
      method: s("email, google or reset."),
      reason: s("Machine code for the failure, never provider prose."),
    },
  },
  logout: {
    description: "The reader signed out.",
    fires: "On SIGNED_OUT, before the analytics identity is reset.",
    props: {},
  },
  onboarding_completed: {
    description: "Onboarding was finished and saved.",
    fires: "After the preferences save succeeds and the reader is sent to the feed.",
    props: { step_count: n("Steps in the flow.") },
  },
  onboarding_step_viewed: {
    description: "An onboarding step was shown.",
    fires: "When an onboarding step becomes the visible step.",
    props: { step_index: n("Zero-based step position."), step_name: s("Step identifier.") },
  },
  resume_uploaded: {
    description: "A resume file was chosen and accepted.",
    fires: "When a resume file passes validation and parsing starts.",
    props: {
      file_type: s("Extension or mime family, e.g. pdf."),
      size_kb: n("File size in kilobytes, rounded."),
      source: s("upload or paste."),
    },
  },
  resume_parsed: {
    description: "A resume parsed successfully.",
    fires: "When parsing returns a usable profile.",
    props: { source: s("upload or paste."), duration_ms: n("Parse duration in milliseconds.") },
  },
  resume_parse_failed: {
    description: "A resume could not be parsed.",
    fires: "When parsing throws or returns nothing usable.",
    props: { source: s("upload or paste."), reason: s("Machine code for the failure.") },
  },

  // ---------------------------------------------------------------- money
  pricing_viewed: {
    description: "The pricing page was opened.",
    fires: "Once per mount of the pricing page.",
    props: {
      entry_path: s("Path the reader came from, when known."),
      plans_shown: n("Plans rendered."),
    },
  },
  plan_selected: {
    description: "A plan was chosen on the pricing page.",
    fires: "When the selected plan changes to a different plan.",
    props: {
      plan_code: s("Plan code, e.g. monthly."),
      billing_mode: s("one_time or subscription."),
      price_amount: n("Displayed price in major units."),
      currency: s("Currency code."),
    },
  },
  upgrade_clicked: {
    description: "The upgrade call to action was pressed.",
    fires: "When a plan's upgrade button starts checkout.",
    props: { plan: s("Plan code."), entry: s("Where the press came from, e.g. pricing.") },
  },
  payment_started: {
    description: "Checkout opened with the payment provider.",
    fires: "When the provider order is created and the checkout sheet opens.",
    props: {
      plan: s("Plan code."),
      mode: s("one_time or subscription."),
      amount: n("Order amount in major units."),
      currency: s("Currency code."),
    },
  },
  payment_completed: {
    description: "A payment was confirmed by the provider.",
    fires: "Server-side, from the fulfilment that confirms the payment, once per order.",
    props: {
      plan: s("Plan code."),
      amount: n("Amount paid in major units."),
      currency: s("Currency code."),
    },
  },
  payment_failed: {
    description: "A payment was attempted and did not complete.",
    fires: "Server-side, from the webhook or verify path, once per failed order.",
    props: { plan: s("Plan code."), reason: s("Machine code for the failure.") },
  },
} as const satisfies Record<string, EventSpec>;

export type AnalyticsEventName = keyof typeof ANALYTICS_EVENTS;

const STRING_CAP = 200;

function coerce(spec: PropSpec, value: unknown): unknown {
  switch (spec.type) {
    case "string": {
      if (typeof value !== "string") return undefined;
      const trimmed = value.trim();
      if (!trimmed) return undefined;
      return trimmed.slice(0, Math.min(spec.maxLength ?? STRING_CAP, STRING_CAP));
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
      return value;
    }
    case "boolean": {
      return typeof value === "boolean" ? value : undefined;
    }
    case "string_array": {
      if (!Array.isArray(value)) return undefined;
      const out = value
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim().slice(0, spec.maxLength ?? 60))
        .slice(0, spec.maxItems ?? 20);
      // An empty list is a fact ("no filters were active"), so it is kept rather than dropped: the
      // difference between "none" and "not reported" matters when reading a funnel.
      return out;
    }
    default:
      return undefined;
  }
}

/**
 * Keep only declared properties, in declared order, with declared types. Anything else - an undeclared
 * key, a null, an object, a string where a number belongs - is dropped rather than sent.
 */
export function sanitizeEventProps(
  name: AnalyticsEventName,
  props?: Record<string, unknown> | null
): Record<string, unknown> {
  const spec: EventSpec | undefined = (ANALYTICS_EVENTS as Record<string, EventSpec>)[name];
  if (!spec) return {};
  if (!props || typeof props !== "object") return {};
  const clean: Record<string, unknown> = {};
  for (const key of Object.keys(spec.props)) {
    const value = coerce(spec.props[key], (props as Record<string, unknown>)[key]);
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}

/**
 * Send one product event. Fire-and-forget: no promise, no throw, no return value the caller can await.
 * Unknown event names are dropped (the registry is the allowlist), which also keeps a typo from inventing
 * a metric nobody declared.
 */
export function track(name: AnalyticsEventName, props?: Record<string, unknown>): void {
  try {
    if (!(name in ANALYTICS_EVENTS)) return;
    const clean = sanitizeEventProps(name, props);
    if (Object.keys(clean).length > 0) phCapture(name, clean);
    else phCapture(name);
  } catch {
    // analytics is never a reason to break a user flow
  }
}

// ------------------------------------------------------------------ property builders
// Pure, dependency-free, and unit-tested: the call sites stay one line and the shape rules live here.

export interface QueryShape {
  query_length: number;
  query_words: number;
  query_has_quotes: boolean;
  query_has_boolean_operators: boolean;
}

/**
 * The shape of a search query, never its words. The query is a person's own text - a company name they
 * are watching for, a phrase that hints at their situation - so only these four facts leave the browser.
 */
export function searchQueryShape(query: string | null | undefined): QueryShape {
  const text = typeof query === "string" ? query.trim() : "";
  const words = text ? text.split(/\s+/).filter(Boolean) : [];
  return {
    query_length: text.length,
    query_words: words.length,
    query_has_quotes: /["“”]/.test(text),
    query_has_boolean_operators: /\b(AND|OR|NOT)\b/.test(text) || /(^|\s)-/.test(text),
  };
}

/**
 * A filter set as names only. Values are deliberately excluded: a location or company box holds whatever
 * the reader typed, and a saved filter can carry a personal shortlist.
 */
export function filterSignature(values: Record<string, unknown> | null | undefined): {
  active_filter_keys: string[];
  active_filter_count: number;
} {
  if (!values || typeof values !== "object")
    return { active_filter_keys: [], active_filter_count: 0 };
  const keys = Object.keys(values)
    .filter((key) => {
      const value = (values as Record<string, unknown>)[key];
      if (value === undefined || value === null || value === "" || value === false) return false;
      if (Array.isArray(value)) return value.length > 0;
      // The app's required-years control uses { mode: "inherit" } for "no explicit choice": that is the
      // absence of a filter, not a filter with an odd value.
      if (typeof value === "object" && (value as { mode?: string }).mode === "inherit")
        return false;
      return true;
    })
    .sort();
  return { active_filter_keys: keys.slice(0, 20), active_filter_count: keys.length };
}

/** Hostname of an outbound URL, or undefined for anything that is not an http(s) URL. */
export function destinationHost(url: string | null | undefined): string | undefined {
  if (typeof url !== "string" || !url.trim()) return undefined;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return parsed.hostname.toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}

/** Referrer hostname for a referrer string, `$direct` when there is none. */
export function referrerDomain(referrer: string | null | undefined): string {
  const host = destinationHost(referrer ?? undefined);
  return host ?? "$direct";
}
