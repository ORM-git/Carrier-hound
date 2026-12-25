/**
 * Tier continuation contract (checklist row 71, offline half). Pure and UNWIRED: nothing imports it and it imports
 * nothing. It encodes the owner's settled policy (1 Dec, rows 49/50) and fills the row71_tier_continuation slot #986
 * left undecided:
 *   row 49 - when a pool runs out, widen and show the widened jobs; no end message.
 *   row 50 - unknown eligibility/requirements pass by default: no label, no rank or score change.
 * Widening shape (owner, 9 Dec, reading B): each tier relaxes ONLY its own filter; every other filter stays strict,
 * and the feed keeps stepping down one filter at a time. Approved ladder: role, salary, seniority, place, work
 * model, date, job type, then other countries last (other countries: Free and paid alike, worldwide/open remote
 * only, no restricted-region or on-site rows, no label).
 * Snapshot freshness uses #986's states ("fresh" | "stale_servable" | "expired"), supplied by the caller.
 * See docs/proposed/tier_continuation_schema.md.
 */

export const CONTRACT_VERSION = "tier-continuation-v2";
export const CLAIM = "contract_only" as const;
export const EVIDENCE_BASIS = "fixture-derived" as const;
/** Owner decisions, 1 Dec 14:14 (row 49) and 14:41 IST (row 50); widening shape re-decided 9 Dec (reading B). */
export const POLICY_ID = "owner-2026-12-01-row49-row50+2026-12-09-reading-b" as const;
export const FILLS_SLOT = "row71_tier_continuation" as const;

export const RELAXATIONS = ["category", "job_function", "salary", "seniority", "place", "work_model", "date", "job_type", "experience", "other_countries"] as const;
export type Relaxation = (typeof RELAXATIONS)[number];
export interface TierDefinition { tier: number; relaxes: Relaxation | null }
export interface TierPlan { declaredOrder: Relaxation[]; tiers: TierDefinition[] }

const base = { contractVersion: CONTRACT_VERSION, row: "71", claim: CLAIM, evidenceBasis: EVIDENCE_BASIS, policy: POLICY_ID } as const;
const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** Tier 0 is strict; tier k (k >= 1) relaxes ONLY declaredOrder[k-1] - every other filter stays strict (9 Dec, B). */
export function validateTierPlan(plan: TierPlan | null | undefined): string[] {
  const order = plan?.declaredOrder, tiers = plan?.tiers;
  if (!Array.isArray(order) || !Array.isArray(tiers) || tiers.length === 0) return ["declaredOrder and tiers are required"];
  const errors: string[] = [];
  if (order.some((r) => !RELAXATIONS.includes(r))) errors.push(`declaredOrder has an undeclared relaxation: ${order.filter((r) => !RELAXATIONS.includes(r)).join(", ")}`);
  if (new Set(order).size !== order.length) errors.push("declaredOrder repeats a relaxation");
  tiers.forEach((t, i) => {
    if (t?.tier !== i) errors.push(`tier at position ${i} is numbered ${String(t?.tier)}`);
    if (i === 0 && t?.relaxes !== null) errors.push("tier 0 must be strict (relaxes null)");
    if (i > 0 && t?.relaxes !== order[i - 1]) errors.push(`tier ${i} relaxes ${String(t?.relaxes)}; declared order expects ${String(order[i - 1] ?? "nothing")}`);
  });
  return errors;
}

/** The single relaxation in effect for a tier (reading B): tier 0 is strict, tier k relaxes only its own filter. */
const relaxationsAt = (plan: TierPlan, tier: number): Relaxation[] => (tier <= 0 ? [] : [plan.declaredOrder[tier - 1]]);

// ---------------------------------------------------------------------------------------------------------------
// Continuation. Pools are ranked best-first within each tier. Any eligibility/requirements field on an input job is
// accepted and ignored (row 50): it never reaches the output and never changes order.

export interface PoolJob { canonicalJobId: string; requirementsKnown?: boolean; eligibility?: "eligible" | "unknown" }
export type PoolFreshness = "fresh" | "stale_servable";
export interface TierPool { tier: number; freshness: PoolFreshness; jobs: PoolJob[] }
export interface ContinuationCursor { tier: number; offset: number }
export interface OutputJob { canonicalJobId: string; tier: number; relaxations: Relaxation[]; rankInTier: number }

export function continueAcrossTiers(input: { plan: TierPlan; pools: TierPool[]; cursor: ContinuationCursor | null; pageSize: number; shownIds: string[] }) {
  const planErrors = validateTierPlan(input?.plan);
  if (planErrors.length) return { ...base, state: "rejected" as const, reason: planErrors.join("; "), jobs: [] as OutputJob[], nextCursor: null, tiers: [] };
  const { plan } = input;
  if (!(Number.isSafeInteger(input.pageSize) && input.pageSize > 0)) return { ...base, state: "rejected" as const, reason: "pageSize must be a positive integer", jobs: [], nextCursor: null, tiers: [] };
  const pools = new Map<number, TierPool>();
  for (const p of input.pools ?? []) {
    if (!plan.tiers.some((t) => t.tier === p?.tier)) return { ...base, state: "rejected" as const, reason: `pool for undeclared tier ${String(p?.tier)}`, jobs: [], nextCursor: null, tiers: [] };
    if (p.freshness !== "fresh" && p.freshness !== "stale_servable")
      return { ...base, state: "rejected" as const, reason: `tier ${p.tier} pool is ${String(p.freshness)}: drop and backfill it first (snapshotServing)`, jobs: [], nextCursor: null, tiers: [] };
    pools.set(p.tier, p);
  }

  const seen = new Set(input.shownIds ?? []);
  const jobs: OutputJob[] = [];
  let tier = input.cursor?.tier ?? 0, offset = input.cursor?.offset ?? 0;
  // Walk tiers in declared order; a job already shown in a stricter tier keeps that stricter provenance.
  while (tier < plan.tiers.length && jobs.length < input.pageSize) {
    const pool = pools.get(tier)?.jobs ?? [];
    if (offset >= pool.length) { tier += 1; offset = 0; continue; }
    const j = pool[offset];
    offset += 1;
    if (!str(j?.canonicalJobId) || seen.has(j.canonicalJobId)) continue;
    seen.add(j.canonicalJobId);
    jobs.push({ canonicalJobId: j.canonicalJobId, tier, relaxations: relaxationsAt(plan, tier), rankInTier: offset });
  }
  // Advance past fully consumed tiers so the cursor never points at an empty tail.
  while (tier < plan.tiers.length && offset >= (pools.get(tier)?.jobs.length ?? 0)) { tier += 1; offset = 0; }
  const exhausted = tier >= plan.tiers.length;
  return {
    ...base,
    fillsSlot: FILLS_SLOT,
    // Terminal value is a data state only (row 49): nothing in the output is a message for the reader.
    state: exhausted ? ("exhausted_all_tiers" as const) : ("has_more" as const),
    reason: exhausted ? "every declared tier consumed" : `continues at tier ${tier}`,
    jobs,
    nextCursor: exhausted ? null : { tier, offset },
    tiers: plan.tiers.map((t) => ({ tier: t.tier, relaxations: relaxationsAt(plan, t.tier), freshness: pools.get(t.tier)?.freshness ?? null })),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Snapshot drop/backfill, over #986's freshness states.

export type SnapshotFreshness = "fresh" | "stale_servable" | "expired";

export function snapshotServing(s: { snapshotId: string; tier: number; freshness: SnapshotFreshness }) {
  if (!str(s?.snapshotId) || !Number.isSafeInteger(s?.tier)) return { ...base, serve: "not_served" as const, reason: "snapshotId and tier required", backfill: null };
  switch (s.freshness) {
    case "fresh":
      return { ...base, snapshotId: s.snapshotId, tier: s.tier, serve: "current" as const, reason: "fresh", backfill: null };
    case "stale_servable":
      // Labeled, never silently refreshed: serving does not trigger a rebuild.
      return { ...base, snapshotId: s.snapshotId, tier: s.tier, serve: "labeled_stale" as const, label: "stale_servable" as const, reason: "stale but within its servable window", backfill: null };
    case "expired":
      return { ...base, snapshotId: s.snapshotId, tier: s.tier, serve: "dropped" as const, reason: "expired snapshot dropped from serving",
        backfill: { decision: "rebuild" as const, snapshotId: s.snapshotId, tier: s.tier, reason: `snapshot ${s.snapshotId} (tier ${s.tier}) expired` } };
    default:
      return { ...base, snapshotId: s.snapshotId, tier: s.tier, serve: "not_served" as const, reason: `unknown freshness ${String(s.freshness)}`, backfill: null };
  }
}

/** Row 71 verification matrix entry. Never closed here. */
export const ROW71_MATRIX = {
  row: "71",
  closeout: "Partial",
  provenOffline: ["tier plans reject undeclared or out-of-order relaxations", "continuation follows declared tier order with per-job tier provenance", "each tier relaxes only its own filter (9 Dec, reading B)",
    "exhausted_all_tiers is a data state only (row 49)", "unknown eligibility/requirements pass unchanged (row 50)",
    "expired snapshots dropped with a backfill rebuild; stale_servable labeled, not silently refreshed"],
  ownerGates: ["route wiring (backend lane)", "snapshot store", "serving changes in Recommended and Search", "live behavior verification"],
  claim: CLAIM,
  evidenceBasis: EVIDENCE_BASIS,
} as const;
