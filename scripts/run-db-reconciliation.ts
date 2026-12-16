/**
 * Scheduled Database Reconciliation Runner (Database sheet: Scheduled Reconciliation).
 *
 * Executes the reconciliation checks defined in supabase/scripts/reconciliation.sql:
 *   1. jobs vs. jobs_public view (active job count parity, leak & missing checks, remote-arm equivalence)
 *   2. subscriptions vs. user_addon_credits (balance bounds, orphan links, order status)
 *   3. funnel_events vs. page_views sanity bounds (volume ratio, progression monotonicity, 90d retention)
 *
 * Safety & Privacy:
 * - Strictly READ-ONLY operations.
 * - Prints aggregate counts and status verdicts ONLY; NEVER prints row data or user PII.
 * - Uses bounded pagination (.range) on row queries so PostgREST result caps never truncate checks.
 * - Fails with exit code 1 if any discrepancy or query error is detected or if credentials are missing.
 *
 * Usage:
 *   npx tsx scripts/run-db-reconciliation.ts
 */

import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { remoteArmViolations, REMOTE_ARM_VIOLATION_DESCRIPTION } from "../src/lib/jobs/remoteArmEquivalence";

export const DEFAULT_PAGE_SIZE = 1000;

export interface ReconciliationOptions {
  pageSize?: number;
}

export interface ReconciliationCheckResult {
  checkName: string;
  status: "PASS" | "FAIL";
  expectedCount?: number;
  actualCount?: number;
  discrepancy: number;
  description: string;
}

export interface ReconciliationReport {
  timestamp: string;
  healthy: boolean;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  results: ReconciliationCheckResult[];
}

/**
 * Reads all rows from a query by paginating with .range(from, to) until all pages are retrieved.
 */
async function fetchAllRows<T = any>(
  queryBuilderFactory: (from: number, to: number) => any,
  pageSize = DEFAULT_PAGE_SIZE
): Promise<{ data: T[]; error: any }> {
  const allRows: T[] = [];
  let from = 0;

  while (true) {
    const to = from + pageSize - 1;
    const { data, error } = await queryBuilderFactory(from, to);
    if (error) {
      return { data: allRows, error };
    }
    if (!data || !Array.isArray(data) || data.length === 0) {
      break;
    }
    allRows.push(...data);
    if (data.length < pageSize) {
      break; // Reached last page
    }
    from += pageSize;
  }

  return { data: allRows, error: null };
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Executes reconciliation audit queries against a provided Supabase client.
 * Emits strictly aggregate counts and statuses matching supabase/scripts/reconciliation.sql.
 */
export async function executeReconciliation(
  supabase: SupabaseClient<any, any, any>,
  options: ReconciliationOptions = {}
): Promise<ReconciliationReport> {
  const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
  const results: ReconciliationCheckResult[] = [];

  // ============================================================================
  // 1. JOBS vs. JOBS_PUBLIC VIEW RECONCILIATION
  // ============================================================================
  // 1.1 Jobs vs jobs_public count parity
  //
  // The raw side counts the view's own predicate (`is_active = true OR status = 'active'`, the definition in
  // 20261203a_jobs_public_signed_in_salary.sql), so the two halves ask the same question.
  //
  // They are still two counts taken moments apart against a live ingest, and on 14 Dec one concurrent write made
  // them disagree by one row - a red check about nothing, reported twice (1.3 just re-reported this number). So a
  // disagreement is not believed on first sight: the pair is read again, and only a disagreement that survives the
  // second pair fails the check. A transient write cannot survive both; real drift does.
  //
  // This is a confirmation, not a snapshot. The snapshot-safe shape is one statement computing both sides (the CTE
  // in supabase/scripts/reconciliation.sql is exactly that), which the runner cannot express through PostgREST
  // without an RPC - that is a migration, and it is not taken here. Recorded as the follow-up this check wants.
  const readParityPair = async () => {
    const raw = await supabase
      .from("jobs")
      .select("id", { count: "exact", head: true })
      .or("is_active.eq.true,status.eq.active");
    const view = await supabase.from("jobs_public").select("id", { count: "exact", head: true });
    const failed = Boolean(
      raw.error || view.error || raw.count === null || view.count === null ||
      raw.count === undefined || view.count === undefined
    );
    return {
      failed,
      rawCount: raw.count ?? 0,
      viewCount: view.count ?? 0,
      diff: failed ? 1 : Math.abs((raw.count ?? 0) - (view.count ?? 0)),
    };
  };

  const firstPair = await readParityPair();
  const secondPair = firstPair.failed || firstPair.diff !== 0 ? await readParityPair() : null;
  const confirmed = secondPair ? secondPair : firstPair;
  const hasParityError = confirmed.failed;
  const activeCountVal = confirmed.rawCount;
  const viewCountVal = confirmed.viewCount;
  const countDiff = confirmed.diff;
  const parityTransient = Boolean(secondPair && !secondPair.failed && secondPair.diff === 0);
  results.push({
    checkName: "jobs_vs_jobs_public_count",
    status: !hasParityError && countDiff === 0 ? "PASS" : "FAIL",
    expectedCount: activeCountVal,
    actualCount: viewCountVal,
    discrepancy: countDiff,
    description: parityTransient
      ? "Public view must expose exactly all active jobs (first pair disagreed; the re-read agreed, so that was a write landing between the two counts, not drift)"
      : "Public view must expose exactly all active jobs (counts agree, or disagreed on both paired reads)",
  });

  // 1.2 Detect inactive jobs leaking into jobs_public view
  const { count: leakCount, error: errLeak } = await supabase
    .from("jobs_public")
    .select("id", { count: "exact", head: true })
    .not("is_active", "eq", true)
    .not("status", "eq", "active");

  const hasLeakError = Boolean(errLeak || leakCount === null || leakCount === undefined);
  const leakCountVal = hasLeakError ? 1 : (leakCount ?? 0);
  results.push({
    checkName: "jobs_public_inactive_leak",
    status: !hasLeakError && leakCountVal === 0 ? "PASS" : "FAIL",
    expectedCount: 0,
    actualCount: leakCountVal,
    discrepancy: leakCountVal,
    description: "View must contain zero rows where is_active is false and status is not active",
  });

  // 1.3 Inherits 1.1's parity verdict, and says so. It used to carry the same number under a name that claimed an
  // independent measurement ("active jobs missing from the view"), which read as two faults when there was one - on
  // 14 Dec a single row of disagreement produced two failed checks. A real set-difference needs a statement over both
  // relations (reconciliation.sql's CTE), which this runner cannot express through PostgREST; until that RPC exists,
  // saying "inherits 1.1" is the honest description rather than a second copy dressed as a second check.
  results.push({
    checkName: "jobs_active_missing_from_view",
    status: !hasParityError && countDiff === 0 && leakCountVal === 0 ? "PASS" : "FAIL",
    expectedCount: 0,
    actualCount: countDiff,
    discrepancy: countDiff,
    description: "Inherits check 1.1: no active raw job may be missing from jobs_public (same count as the parity check, not an independent measurement)",
  });

  // 1.4 The feed's remote arm reads `remote = true` alone, so no row the arm's relation serves may be
  // worldwide-scoped or worldwide-eligible while remote is not true - such a row would leave the pool without a trace
  // (owner, 16 Dec).
  //
  // The relation matters, and it is not one relation: the route's pool reads `jobs` when the service key is present
  // (route.ts:299, targetTable = hasServiceKey ? "jobs" : "jobs_public"), which is every server-side pool read, and
  // `jobs_public` for a keyless guest pool. So the rule is asserted against BOTH, and each check says which relation
  // it proved. A guard on the view alone would stay green while the table the arm actually reads drifted - and these
  // two objects already diverge in production (the view's WHERE differs from every migration's).
  const armViolationRows = (relation: "jobs" | "jobs_public", from: number, to: number) => {
    let q = supabase
      .from(relation)
      .select("id, remote, remote_scope, remote_eligibility")
      // Substring, case-insensitive, on all three terms: the rule lowercases AND trims before comparing, so
      // 'Worldwide' and ' worldwide ' are both violations, and an equality fetch would miss both - a PASS on a row
      // the arm drops. Over-fetching is harmless here because remoteArmViolations decides afterwards; the rule is
      // the authority, the query is only the permissive side. Padding is possible on any text column, so the same
      // wildcard applies to remote_scope and remote_eligibility rather than being reasoned away per term.
      // The SQL mirror does NOT widen: it has no filter behind it, so it writes the rule exactly instead.
      .or("remote_scope.ilike.*worldwide*,remote_scope.ilike.*any*,remote_eligibility.ilike.*worldwide*")
      .not("remote", "is", true);
    // The arm on `jobs` carries the route's own active filters; the view already is the active set.
    if (relation === "jobs") q = q.eq("status", "active").eq("is_active", true);
    // Deliberately NOT filtered by VISIBLE_SOURCE_FILTER: this check can therefore redden on a worldwide-scoped row
    // the pool would never serve (a jobspy row, say). That over-strictness is the safe direction - a red here means
    // the guard fired on data the arm's equality would drop, not that the feed is serving badly - so a future reader
    // should treat a red on this check as a data question before a feed fault.
    return q.order("id", { ascending: true }).range(from, to);
  };

  for (const relation of ["jobs", "jobs_public"] as const) {
    const { data: armRows, error: errArm } = await fetchAllRows(
      (from, to) => armViolationRows(relation, from, to),
      pageSize
    );
    // The query above is the filter; remoteArmViolations is the same rule written once, so this verdict cannot say
    // PASS on rows the rule calls violations.
    const armViolationCount = remoteArmViolations((armRows as any[]) ?? []).length;
    const hasArmError = Boolean(errArm);
    results.push({
      checkName: relation === "jobs" ? "jobs_remote_arm_equivalence" : "jobs_public_remote_arm_equivalence",
      status: !hasArmError && armViolationCount === 0 ? "PASS" : "FAIL",
      expectedCount: 0,
      actualCount: hasArmError ? 1 : armViolationCount,
      discrepancy: hasArmError ? 1 : armViolationCount,
      description:
        `${REMOTE_ARM_VIOLATION_DESCRIPTION} [relation: public.${relation}, which the ${relation === "jobs" ? "service-key pool arm (the server path)" : "keyless guest pool arm"} reads]`,
    });
  }

  // ============================================================================
  // 2. SUBSCRIPTIONS vs. USER_ADDON_CREDITS RECONCILIATION
  // ============================================================================
  // 2.1 Add-on credit balance sanity bounds (0 <= sets_remaining <= sets_total)
  const { data: creditsData, error: errCredits } = await fetchAllRows(
    (from, to) =>
      supabase
        .from("user_addon_credits")
        .select("id, sets_remaining, sets_total")
        .order("id", { ascending: true })
        .range(from, to),
    pageSize
  );

  let invalidCreditsCount = 0;
  if (errCredits) {
    invalidCreditsCount = 1;
  } else {
    for (const row of creditsData) {
      const remaining = Number(row.sets_remaining);
      const total = Number(row.sets_total);
      if (isNaN(remaining) || isNaN(total) || remaining < 0 || remaining > total) {
        invalidCreditsCount++;
      }
    }
  }

  results.push({
    checkName: "addon_credits_balance_bounds",
    status: errCredits || invalidCreditsCount > 0 ? "FAIL" : "PASS",
    expectedCount: 0,
    actualCount: invalidCreditsCount,
    discrepancy: invalidCreditsCount,
    description: "Add-on credits remaining must satisfy 0 <= sets_remaining <= sets_total",
  });

  // 2.2 Active add-on credits held by users without subscriptions (orphan users check)
  const nowIso = new Date().toISOString();
  const { data: activeCreditsData, error: errActiveCredits } = await fetchAllRows(
    (from, to) =>
      supabase
        .from("user_addon_credits")
        .select("id, user_id, sets_remaining, expires_at")
        .gt("sets_remaining", 0)
        .gt("expires_at", nowIso)
        .order("id", { ascending: true })
        .range(from, to),
    pageSize
  );

  let orphanUsersCount = 0;
  let orphanHasError = Boolean(errActiveCredits);

  if (errActiveCredits) {
    orphanUsersCount = 1;
  } else if (activeCreditsData.length > 0) {
    const activeUserIds = Array.from(new Set(activeCreditsData.map((c: any) => c.user_id).filter(Boolean)));
    const userIdChunks = chunkArray(activeUserIds, 500);

    const subUserSet = new Set<string>();
    for (const chunk of userIdChunks) {
      const { data: subsData, error: errSubs } = await fetchAllRows(
        (from, to) =>
          supabase
            .from("subscriptions")
            .select("id, user_id")
            .in("user_id", chunk)
            .order("id", { ascending: true })
            .range(from, to),
        pageSize
      );
      if (errSubs) {
        orphanHasError = true;
        orphanUsersCount = activeUserIds.length;
        break;
      }
      for (const s of subsData) {
        if (s?.user_id) subUserSet.add(s.user_id);
      }
    }

    if (!orphanHasError) {
      for (const uid of activeUserIds) {
        if (!subUserSet.has(uid)) {
          orphanUsersCount++;
        }
      }
    }
  }

  results.push({
    checkName: "addon_credits_orphan_users",
    status: orphanHasError || orphanUsersCount > 0 ? "FAIL" : "PASS",
    expectedCount: 0,
    actualCount: orphanUsersCount,
    discrepancy: orphanUsersCount,
    description: "Active add-on credits should map to a user with a subscriptions entry",
  });

  // 2.3 Add-on credits linked to payment_orders status reconciliation
  // Joins credits to referenced orders; pending/abandoned orders without credits are NOT a failure.
  const { data: linkedCreditsData, error: errLinkedCredits } = await fetchAllRows(
    (from, to) =>
      supabase
        .from("user_addon_credits")
        .select("id, user_id, order_id")
        .not("order_id", "is", null)
        .order("id", { ascending: true })
        .range(from, to),
    pageSize
  );

  let unconfirmedOrderCredits = 0;
  let orderLinkHasError = Boolean(errLinkedCredits);

  if (errLinkedCredits) {
    unconfirmedOrderCredits = 1;
  } else if (linkedCreditsData.length > 0) {
    const orderIds = Array.from(new Set(linkedCreditsData.map((c: any) => c.order_id).filter(Boolean)));
    const orderIdChunks = chunkArray(orderIds, 500);
    const orderMap = new Map<string, any>();

    for (const chunk of orderIdChunks) {
      const { data: ordersData, error: errOrders } = await fetchAllRows(
        (from, to) =>
          supabase
            .from("payment_orders")
            .select("id, user_id, status")
            .in("id", chunk)
            .order("id", { ascending: true })
            .range(from, to),
        pageSize
      );
      if (errOrders) {
        orderLinkHasError = true;
        unconfirmedOrderCredits = linkedCreditsData.length;
        break;
      }
      for (const o of ordersData) {
        if (o?.id) orderMap.set(o.id, o);
      }
    }

    if (!orderLinkHasError) {
      for (const credit of linkedCreditsData) {
        const po = orderMap.get(credit.order_id);
        if (!po || po.status !== "paid" || (po.user_id && po.user_id !== credit.user_id)) {
          unconfirmedOrderCredits++;
        }
      }
    }
  }

  results.push({
    checkName: "addon_credits_order_status",
    status: orderLinkHasError || unconfirmedOrderCredits > 0 ? "FAIL" : "PASS",
    expectedCount: 0,
    actualCount: unconfirmedOrderCredits,
    discrepancy: unconfirmedOrderCredits,
    description: "Add-on credits referencing an order must point to a paid order for the same user",
  });

  // ============================================================================
  // 3. FUNNEL_EVENTS vs. PAGE_VIEWS SANITY BOUNDS
  // ============================================================================
  // 3.1 Overall volume ratio sanity bound (funnel_events vs. page_views)
  const { count: funnelCount, error: errFunnel } = await supabase
    .from("funnel_events")
    .select("id", { count: "exact", head: true });

  const { count: pageviewCount, error: errPv } = await supabase
    .from("page_views")
    .select("id", { count: "exact", head: true });

  const hasTelemetryError = Boolean(
    errFunnel || errPv || funnelCount === null || pageviewCount === null ||
    funnelCount === undefined || pageviewCount === undefined
  );

  const fCount = funnelCount ?? 0;
  const pvCount = pageviewCount ?? 0;
  const ratioPass = !hasTelemetryError && ((pvCount === 0 && fCount === 0) || (pvCount > 0 && fCount <= pvCount));

  results.push({
    checkName: "telemetry_volume_ratio",
    status: ratioPass ? "PASS" : "FAIL",
    expectedCount: pvCount,
    actualCount: fCount,
    discrepancy: ratioPass ? 0 : Math.max(1, fCount - pvCount),
    description: "Total funnel events count should reasonably not exceed total page views",
  });

  // 3.2 Funnel stage progression monotonicity bounds
  // Every query error and null count must fail the run explicitly!
  const stages = [
    { start: "signup_started", end: "signup_completed" },
    { start: "onboarding_started", end: "onboarding_completed" },
    { start: "apply_started", end: "apply_completed" },
  ];

  let progressionDiscrepancies = 0;
  let progressionHasError = false;

  for (const { start, end } of stages) {
    const { count: startCount, error: errStart } = await supabase
      .from("funnel_events")
      .select("id", { count: "exact", head: true })
      .eq("event", start);

    const { count: endCount, error: errEnd } = await supabase
      .from("funnel_events")
      .select("id", { count: "exact", head: true })
      .eq("event", end);

    if (
      errStart ||
      errEnd ||
      startCount === null ||
      startCount === undefined ||
      endCount === null ||
      endCount === undefined
    ) {
      progressionHasError = true;
      progressionDiscrepancies++;
      continue;
    }

    if (endCount > startCount) {
      progressionDiscrepancies += endCount - startCount;
    }
  }

  results.push({
    checkName: "funnel_stage_progression_bounds",
    status: !progressionHasError && progressionDiscrepancies === 0 ? "PASS" : "FAIL",
    expectedCount: 0,
    actualCount: progressionDiscrepancies,
    discrepancy: progressionDiscrepancies,
    description: "Each completed funnel stage count must be <= its respective started count",
  });

  // 3.3 90-Day Data Retention Window Consistency (+1-day grace = 91 days)
  const grace91DaysAgo = new Date(Date.now() - 91 * 86400000).toISOString();

  const { count: oldPv, error: errOldPv } = await supabase
    .from("page_views")
    .select("id", { count: "exact", head: true })
    .lt("created_at", grace91DaysAgo);

  const { count: oldFe, error: errOldFe } = await supabase
    .from("funnel_events")
    .select("id", { count: "exact", head: true })
    .lt("created_at", grace91DaysAgo);

  const hasRetentionError = Boolean(
    errOldPv || errOldFe || oldPv === null || oldFe === null ||
    oldPv === undefined || oldFe === undefined
  );

  const unpurgedPv = oldPv ?? 0;
  const unpurgedFe = oldFe ?? 0;
  const totalUnpurged = hasRetentionError ? 1 : unpurgedPv + unpurgedFe;

  results.push({
    checkName: "retention_90d_purge_health",
    status: !hasRetentionError && totalUnpurged === 0 ? "PASS" : "FAIL",
    expectedCount: 0,
    actualCount: totalUnpurged,
    discrepancy: totalUnpurged,
    description: "No records older than 90 days (+1d grace) should persist in page_views or funnel_events",
  });

  const passedChecks = results.filter((r) => r.status === "PASS").length;
  const failedChecks = results.filter((r) => r.status === "FAIL").length;

  return {
    timestamp: new Date().toISOString(),
    healthy: failedChecks === 0,
    totalChecks: results.length,
    passedChecks,
    failedChecks,
    results,
  };
}

async function main(): Promise<void> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceKey) {
    console.error("DB reconciliation configuration missing (values redacted).");
    process.exitCode = 1;
    return;
  }

  try {
    const supabase = createClient(url, serviceKey, {
      auth: { persistSession: false },
    });

    const report = await executeReconciliation(supabase);

    // Output aggregate metrics ONLY: no rows, no candidate records, no PII
    console.log(
      JSON.stringify(
        {
          timestamp: report.timestamp,
          healthy: report.healthy,
          totalChecks: report.totalChecks,
          passedChecks: report.passedChecks,
          failedChecks: report.failedChecks,
          results: report.results.map((r) => ({
            checkName: r.checkName,
            status: r.status,
            discrepancy: r.discrepancy,
          })),
        },
        null,
        2
      )
    );

    if (!report.healthy) {
      console.error(`Reconciliation audit failed: ${report.failedChecks} check(s) mismatched.`);
      process.exitCode = 1;
    } else {
      console.log("Reconciliation audit PASSED: all cross-table checks in parity.");
    }
  } catch {
    console.error("DB reconciliation probe unavailable. Check migration/configuration privately.");
    process.exitCode = 1;
  }
}

// Only execute when invoked directly as a CLI script, not when imported
const isDirectCli = typeof process !== "undefined" && process.argv[1] && (
  process.argv[1].endsWith("run-db-reconciliation.ts") ||
  process.argv[1].endsWith("run-db-reconciliation")
);

if (isDirectCli) {
  void main();
}
