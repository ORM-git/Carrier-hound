/**
 * Offline test for the outbox / SKIP LOCKED queue (Database rows "SKIP LOCKED
 * work queue" and "Queue / outbox table"). Covers src/lib/queue/outbox.ts with a
 * fake Supabase client, and static checks of migration 20261107c_outbox_queue.sql
 * against the helper's RPC names and argument names. The migration is NOT APPLIED;
 * live SQL behavior (locking, lease expiry) is unproven here.
 * Run: npx tsx scripts/test-outbox-queue.ts
 */
import * as fs from "fs";
import { enqueueOutbox, claimOutboxBatch, ackOutbox, failOutbox } from "../src/lib/queue/outbox";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

function fake(result: any, err?: string) {
  const calls: Array<{ fn: string; args: any }> = [];
  return {
    calls,
    rpc(fn: string, args: any) {
      calls.push({ fn, args });
      return Promise.resolve(err ? { data: null, error: { message: err } } : { data: result, error: null });
    },
  };
}
async function rejects(p: Promise<unknown>): Promise<boolean> { try { await p; return false; } catch { return true; } }

async function main() {
  let c = fake("id-1");
  const id = await enqueueOutbox(c, { topic: "t", payload: { a: 1 }, maxAttempts: 3, dedupeKey: "k" });
  check("enqueue: calls outbox_enqueue with p_ args and returns id", id === "id-1" && c.calls[0].fn === "outbox_enqueue" && c.calls[0].args.p_topic === "t" && c.calls[0].args.p_max_attempts === 3 && c.calls[0].args.p_dedupe_key === "k");
  c = fake("id-2");
  await enqueueOutbox(c, { topic: "t", payload: undefined, maxAttempts: 1 });
  check("enqueue: no dedupe key omits p_dedupe_key, payload defaults to {}", !("p_dedupe_key" in c.calls[0].args) && JSON.stringify(c.calls[0].args.p_payload) === "{}");
  check("enqueue: maxAttempts required positive integer (no default)", await rejects(enqueueOutbox(fake("x"), { topic: "t", payload: {}, maxAttempts: 0 })) && await rejects(enqueueOutbox(fake("x"), { topic: "t", payload: {}, maxAttempts: undefined as any })) && await rejects(enqueueOutbox(fake("x"), { topic: "t", payload: {}, maxAttempts: 1.5 })));
  check("enqueue: empty topic rejected before any rpc", await rejects(enqueueOutbox(fake("x"), { topic: "", payload: {}, maxAttempts: 1 })));
  check("rpc error surfaces as thrown Error", await rejects(enqueueOutbox(fake(null, "boom"), { topic: "t", payload: {}, maxAttempts: 1 })));

  c = fake([{ id: "r1", status: "processing" }]);
  const rows = await claimOutboxBatch(c, { topic: "t", limit: 5, leaseSeconds: 60, worker: "w1" });
  check("claim: maps args and returns rows", rows.length === 1 && c.calls[0].fn === "outbox_claim_batch" && c.calls[0].args.p_limit === 5 && c.calls[0].args.p_lease_seconds === 60 && c.calls[0].args.p_worker === "w1");
  check("claim: null data gives empty list", (await claimOutboxBatch(fake(null), { topic: "t", limit: 1, leaseSeconds: 1, worker: "w" })).length === 0);
  check("claim: limit, lease and worker validated, no defaults", await rejects(claimOutboxBatch(fake([]), { topic: "t", limit: 0, leaseSeconds: 1, worker: "w" })) && await rejects(claimOutboxBatch(fake([]), { topic: "t", limit: 1, leaseSeconds: undefined as any, worker: "w" })) && await rejects(claimOutboxBatch(fake([]), { topic: "t", limit: 1, leaseSeconds: 1, worker: "" })));

  c = fake(true);
  check("ack: true only when rpc returns true, passes the fencing token", (await ackOutbox(c, { id: "i", worker: "w", attempt: 2 })) === true && c.calls[0].fn === "outbox_ack" && c.calls[0].args.p_attempt === 2 && (await ackOutbox(fake(false), { id: "i", worker: "w", attempt: 1 })) === false);
  c = fake("retry");
  check("fail: maps args incl. fencing token, returns retry/dead/null", (await failOutbox(c, { id: "i", worker: "w", attempt: 3, error: "e", retryDelaySeconds: 0 })) === "retry" && c.calls[0].args.p_retry_delay_seconds === 0 && c.calls[0].args.p_attempt === 3 && (await failOutbox(fake("dead"), { id: "i", worker: "w", attempt: 1, error: "e", retryDelaySeconds: 5 })) === "dead" && (await failOutbox(fake(null), { id: "i", worker: "w", attempt: 1, error: "e", retryDelaySeconds: 5 })) === null);
  check("fail: retryDelaySeconds required non-negative integer", await rejects(failOutbox(fake("retry"), { id: "i", worker: "w", attempt: 1, error: "e", retryDelaySeconds: -1 })) && await rejects(failOutbox(fake("retry"), { id: "i", worker: "w", attempt: 1, error: "e", retryDelaySeconds: undefined as any })));
  check("ack and fail refuse a missing or invalid attempt before any rpc", await rejects(ackOutbox(fake(true), { id: "i", worker: "w", attempt: undefined as any })) && await rejects(ackOutbox(fake(true), { id: "i", worker: "w", attempt: 0 })) && await rejects(failOutbox(fake("retry"), { id: "i", worker: "w", attempt: 1.5, error: "e", retryDelaySeconds: 1 })));

  // Static checks against the real DDL.
  const sql = fs.readFileSync("supabase/migrations/20261107c_outbox_queue.sql", "utf8");
  const code = sql.split("\n").filter((l) => !/^\s*--/.test(l)).join("\n");
  // 2026-12-28: production has public.outbox and outbox_dedupe_key_uidx (SQL lane read). The header
  // said NOT APPLIED; it says APPLIED now. Asserts the header and its evidence line, not the stale claim.
  check("migration: header says APPLIED with its production evidence", /Status:\s+APPLIED/.test(sql) && /production evidence/.test(sql));
  check("migration: claim uses FOR UPDATE SKIP LOCKED", /FOR UPDATE SKIP LOCKED/.test(code));
  const fnNames = ["outbox_enqueue", "outbox_claim_batch", "outbox_ack", "outbox_fail"];
  const helperSrc = fs.readFileSync("src/lib/queue/outbox.ts", "utf8");
  check("helper RPC names all exist as functions in the DDL", fnNames.every((n) => new RegExp(`CREATE OR REPLACE FUNCTION public\\.${n}\\(`).test(code) && helperSrc.indexOf(`"${n}"`) !== -1));
  const argsUsed = ["p_topic", "p_payload", "p_max_attempts", "p_dedupe_key", "p_limit", "p_lease_seconds", "p_worker", "p_id", "p_error", "p_retry_delay_seconds"];
  check("helper argument names all declared in the DDL", argsUsed.every((a) => new RegExp(`\\b${a}\\s+(TEXT|JSONB|INTEGER|UUID)`).test(code) && helperSrc.indexOf(a) !== -1));
  check("migration: every function is SECURITY DEFINER with pinned search_path", (code.match(/SECURITY DEFINER/g) || []).length === 4 && (code.match(/SET search_path = public/g) || []).length === 4);
  check("migration: each function revoked from PUBLIC/anon/authenticated and granted to service_role only", fnNames.every((n) => new RegExp(`REVOKE ALL ON FUNCTION public\\.${n}\\([^)]*\\) FROM PUBLIC, anon, authenticated`).test(code) && new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${n}\\([^)]*\\) TO service_role`).test(code)));
  check("migration: RLS on and table locked to service_role", /ENABLE ROW LEVEL SECURITY/.test(code) && /REVOKE ALL ON public\.outbox FROM PUBLIC, anon, authenticated/.test(code) && /GRANT ALL ON public\.outbox TO service_role/.test(code));
  check("migration: status check values match the TS type", ["pending", "processing", "done", "dead"].every((s) => code.indexOf(`'${s}'`) !== -1) && /status\s+IN \('pending', 'processing', 'done', 'dead'\)/.test(code));
  check("migration: no baked-in numeric defaults for attempts, lease or delay", !/max_attempts\s+INTEGER\s+NOT NULL\s+DEFAULT/.test(code) && !/p_(max_attempts|lease_seconds|retry_delay_seconds|limit)\s+INTEGER\s+DEFAULT/.test(code));
  check("migration: rollback block drops all four functions, indexes and table", fnNames.every((n) => new RegExp(`--\\s+DROP FUNCTION IF EXISTS public\\.${n}\\(`).test(sql)) && /--\s+DROP TABLE IF EXISTS public\.outbox;/.test(sql) && /--\s+DROP INDEX IF EXISTS public\.outbox_claim_idx/.test(sql));
  // Fencing follow-up migration 20261107e.
  const sqlE = fs.readFileSync("supabase/migrations/20261107e_outbox_fencing.sql", "utf8");
  const codeE = sqlE.split("\n").filter((l) => !/^\s*--/.test(l)).join("\n");
  check("fencing migration: NOT APPLIED header + record-migration command + ordering note", /STATUS: NOT APPLIED/.test(sqlE) && /record-migration\.cjs 20261107e_outbox_fencing/.test(sqlE) && /AFTER\s*\n--\s*20261107c_outbox_queue\.sql/.test(sqlE));
  check("fencing migration: old ack/fail signatures dropped, new ones require p_attempt", /DROP FUNCTION IF EXISTS public\.outbox_ack\(UUID, TEXT\)/.test(codeE) && /DROP FUNCTION IF EXISTS public\.outbox_fail\(UUID, TEXT, TEXT, INTEGER\)/.test(codeE) && /outbox_ack\(p_id UUID, p_worker TEXT, p_attempt INTEGER\)/.test(codeE) && /p_attempt\s+INTEGER,\s*p_error/.test(codeE));
  check("fencing migration: ack and fail both match on attempts = p_attempt", (codeE.match(/attempts = p_attempt/g) || []).length === 2);
  check("fencing migration: expired-final-attempt cleanup selects FOR UPDATE SKIP LOCKED before updating", /WITH expired AS \([\s\S]*?FOR UPDATE SKIP LOCKED\s*\)\s*UPDATE public\.outbox/.test(codeE) && /FOR UPDATE SKIP LOCKED/.test(codeE.split("RETURN QUERY")[1] || ""));
  check("fencing migration: functions definer + pinned path, revoked, service_role only, new signatures", (codeE.match(/SECURITY DEFINER/g) || []).length === 3 && (codeE.match(/SET search_path = public/g) || []).length === 3 && /REVOKE ALL ON FUNCTION public\.outbox_ack\(UUID, TEXT, INTEGER\) FROM PUBLIC, anon, authenticated/.test(codeE) && /GRANT EXECUTE ON FUNCTION public\.outbox_fail\(UUID, TEXT, INTEGER, TEXT, INTEGER\) TO service_role/.test(codeE));
  check("fencing migration: helper arg order matches DDL (p_attempt present for ack and fail)", /p_attempt/.test(helperSrc) && (helperSrc.match(/p_attempt:/g) || []).length === 2);
  check("fencing migration: rollback block present", /ROLLBACK/.test(sqlE) && /--\s+DROP FUNCTION IF EXISTS public\.outbox_ack\(UUID, TEXT, INTEGER\)/.test(sqlE));
  check("helper: no network or mail code", !/fetch\(|resend|nodemailer/i.test(helperSrc));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
