#!/usr/bin/env python3
"""Free-tier job enrichment, first slice.

Reads a job description, asks gpt-oss-20b for salary, years of experience and
seniority, keeps only values that carry a verbatim quote from the posting, and
fills the empty columns on jobs.

Runs on the secrets the scheduled workflows already have - SUPABASE_URL /
NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, GROQ_API_KEY (and optional
GROQ_API_KEYS) - through PostgREST, so it needs no new secret and no database
driver. Standard library only.

Rules this file enforces:
  * a hard daily request cap counted from enrichment_runs before any call;
  * the run stops instead of retrying into a paid tier or another key;
  * resumable: a row is done only when status='ok' and body_hash matches;
  * a field is left empty rather than filled wrong (quote gate);
  * one log line per run, and the run row is updated after every batch so a
    crash still records what was spent.
"""

import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
MODEL = os.environ.get("ENRICH_MODEL", "openai/gpt-oss-20b")
PROMPT_VERSION = os.environ.get("ENRICH_PROMPT_VERSION", "job-core-v1")
DAILY_CAP = int(os.environ.get("ENRICH_DAILY_CAP", "950"))
MAX_MINUTES = int(os.environ.get("ENRICH_MAX_MINUTES", "170"))
BATCH = int(os.environ.get("ENRICH_BATCH", "20"))
FRESH_DAYS = int(os.environ.get("ENRICH_FRESH_DAYS", "14"))
TPM = int(os.environ.get("ENRICH_TPM", "8000"))
DRY_RUN = os.environ.get("ENRICH_DRY_RUN", "0") == "1"
MAX_BODY_CHARS = 6000
PRICE_IN, PRICE_OUT = 0.17, 0.36          # gpt-oss-20b, USD per million tokens, 12 Dec 2026
VALID_PERIODS = {"hour", "day", "week", "month", "year"}
VALID_LEVELS = {"intern", "entry", "junior", "mid", "senior", "lead", "principal",
                "manager", "director", "executive"}
VALID_WORK = {"onsite", "hybrid", "remote"}

SYSTEM_PROMPT = (
    "You extract structured facts from a single job posting. Reply with JSON only, "
    "no commentary, using exactly these keys: salary_min, salary_max, currency, "
    "salary_period, seniority, years_min, years_max, work_model, evidence. "
    "salary_min and salary_max are numbers in the currency the posting states. "
    "salary_period is one of hour, day, week, month, year. seniority is one of "
    "intern, entry, junior, mid, senior, lead, principal, manager, director, executive. "
    "years_min and years_max are numbers of years of experience. work_model is one of "
    "onsite, hybrid, remote. evidence maps every key you filled to a verbatim quote "
    "copied from the posting that supports it. Use null for anything the posting does "
    "not state. Never infer, never guess, never convert currencies."
)


# ---------------------------------------------------------------- text helpers

def normalize(text):
    t = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", text, flags=re.S | re.I)
    t = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    t = re.sub(r"</(p|li|div|h[1-6])>", "\n", text, flags=re.I)
    t = re.sub(r"<[^>]+>", " ", t)
    t = html.unescape(t)
    t = re.sub(r"[ \t\u00a0]+", " ", t)
    t = re.sub(r"\n\s*\n+", "\n", t)
    return t.strip()


def squash(text):
    return re.sub(r"\s+", " ", text).strip().casefold()


def body_hash(raw_body):
    return hashlib.sha256(raw_body.encode("utf-8")).hexdigest()


def cost_usd(tokens_in, tokens_out):
    return round(tokens_in / 1e6 * PRICE_IN + tokens_out / 1e6 * PRICE_OUT, 6)


def _number(value):
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    m = re.search(r"-?\d+(?:[.,]\d+)?", str(value).replace(",", ""))
    return float(m.group(0)) if m else None


def validate(answer_text, body):
    """Return (accepted, evidence, rejected). Nothing passes without a quote."""
    try:
        parsed = json.loads(answer_text)
    except Exception as exc:                                   # noqa: BLE001
        return {}, {}, {"_parse": str(exc)[:200]}
    if not isinstance(parsed, dict):
        return {}, {}, {"_shape": "not an object"}

    haystack = squash(body)
    raw_evidence = parsed.get("evidence") if isinstance(parsed.get("evidence"), dict) else {}
    accepted, evidence, rejected = {}, {}, {}

    def take(key, value, check=None, why=""):
        if value is None or value == "":
            return
        quote = raw_evidence.get(key)
        if not isinstance(quote, str) or len(quote.strip()) < 3:
            rejected[key] = {"value": value, "reason": "no quote"}
            return
        if squash(quote) not in haystack:
            rejected[key] = {"value": value, "quote": quote[:160], "reason": "quote not in posting"}
            return
        if check is not None and not check(value):
            rejected[key] = {"value": value, "reason": why}
            return
        accepted[key] = value
        evidence[key] = quote.strip()[:300]

    take("salary_min", _number(parsed.get("salary_min")), lambda v: 0 < v <= 10_000_000, "salary out of range")
    take("salary_max", _number(parsed.get("salary_max")), lambda v: 0 < v <= 10_000_000, "salary out of range")
    period = parsed.get("salary_period")
    take("salary_period", period.lower() if isinstance(period, str) else None,
         lambda v: v in VALID_PERIODS, "bad period")
    currency = parsed.get("currency")
    take("currency", currency.upper() if isinstance(currency, str) else None,
         lambda v: bool(re.fullmatch(r"[A-Z]{3}", v)), "bad currency")
    seniority = parsed.get("seniority")
    take("seniority", seniority.lower() if isinstance(seniority, str) else None,
         lambda v: v in VALID_LEVELS, "bad seniority")
    take("years_min", _number(parsed.get("years_min")), lambda v: 0 <= v <= 40, "years out of range")
    take("years_max", _number(parsed.get("years_max")), lambda v: 0 <= v <= 40, "years out of range")
    work_model = parsed.get("work_model")
    take("work_model", work_model.lower() if isinstance(work_model, str) else None,
         lambda v: v in VALID_WORK, "bad work model")

    if "salary_min" in accepted and "salary_max" in accepted and accepted["salary_min"] > accepted["salary_max"]:
        rejected["salary_range"] = {"value": [accepted["salary_min"], accepted["salary_max"]],
                                    "reason": "min above max"}
        accepted.pop("salary_min", None)
        accepted.pop("salary_max", None)
    if "salary_min" in accepted or "salary_max" in accepted:
        missing = [f for f in ("salary_period", "currency") if f not in accepted]
        if missing:
            for k in ("salary_min", "salary_max"):
                if k in accepted:
                    rejected[k] = {"value": accepted.pop(k),
                                   "reason": "salary without " + " and ".join(missing)}
    if "years_min" in accepted and "years_max" in accepted and accepted["years_min"] > accepted["years_max"]:
        rejected["years_range"] = {"value": [accepted["years_min"], accepted["years_max"]],
                                   "reason": "min above max"}
        accepted.pop("years_min", None)
        accepted.pop("years_max", None)
    return accepted, evidence, rejected


# ---------------------------------------------------------------- PostgREST

class Db:
    def __init__(self, url, key):
        self.base = url.rstrip("/") + "/rest/v1"
        self.key = key

    def _call(self, method, path, params=None, body=None, prefer=None):
        url = self.base + path
        if params:
            url += "?" + urllib.parse.urlencode(params, safe=".,*()")
        headers = {
            "apikey": self.key,
            "Authorization": "Bearer " + self.key,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        if prefer:
            headers["Prefer"] = prefer
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                raw = resp.read().decode()
                return json.loads(raw) if raw.strip() else None
        except urllib.error.HTTPError as exc:
            raise DbError(exc.code, exc.read().decode()[:400]) from None

    def get(self, table, **params):
        return self._call("GET", "/" + table, params=params) or []

    def insert(self, table, row, upsert=False, returning=False):
        prefer = "return=representation" if returning else "return=minimal"
        if upsert:
            prefer = "resolution=merge-duplicates," + prefer
        return self._call("POST", "/" + table, body=row, prefer=prefer)

    def patch(self, table, match, row):
        return self._call("PATCH", "/" + table, params=match, body=row,
                          prefer="return=minimal")


class DbError(Exception):
    def __init__(self, status, detail):
        super().__init__(f"{status}: {detail}")
        self.status = status
        self.detail = detail


# ---------------------------------------------------------------- model call

class Pacer:
    def __init__(self, tpm):
        self.tpm = tpm
        self.window = []

    def wait(self, expected_tokens):
        now = time.time()
        self.window = [(t, n) for t, n in self.window if now - t < 60]
        used = sum(n for _, n in self.window)
        if used + expected_tokens <= self.tpm * 0.85 or not self.window:
            return
        time.sleep(max(60 - (now - self.window[0][0]) + 0.5, 1.0))

    def add(self, tokens):
        self.window.append((time.time(), tokens))


class GroqError(Exception):
    def __init__(self, status, detail, headers):
        super().__init__(f"{status}: {detail}")
        self.status = status
        self.detail = detail
        self.headers = headers


def call_groq(api_key, body, pacer):
    payload = {
        "model": MODEL,
        "temperature": 0,
        "reasoning_effort": "low",
        "max_completion_tokens": 700,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": body[:MAX_BODY_CHARS]},
        ],
    }
    pacer.wait(len(body) // 4 + 900)
    req = urllib.request.Request(
        GROQ_URL,
        data=json.dumps(payload).encode(),
        headers={
            "Authorization": "Bearer " + api_key,
            "Content-Type": "application/json",
            "User-Agent": "careermonke-enrichment/1.0",
            "Accept": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = json.loads(resp.read().decode())
            headers = {k.lower(): v for k, v in resp.headers.items()}
    except urllib.error.HTTPError as exc:
        raise GroqError(exc.code, exc.read().decode()[:400],
                        {k.lower(): v for k, v in exc.headers.items()}) from None
    usage = data.get("usage") or {}
    tin = int(usage.get("prompt_tokens") or 0)
    tout = int(usage.get("completion_tokens") or 0)
    pacer.add(tin + tout)
    content = (data.get("choices") or [{}])[0].get("message", {}).get("content") or ""
    return content, tin, tout


# ---------------------------------------------------------------- main

def log(line):
    print(line, flush=True)


def pick_keys():
    raw = (os.environ.get("GROQ_API_KEYS") or "").strip()
    if raw.startswith("["):
        keys = [k for k in json.loads(raw) if k]
    else:
        keys = [k.strip() for k in raw.split(",") if k.strip()]
    single = (os.environ.get("GROQ_API_KEY") or "").strip()
    if single and single not in keys:
        keys.append(single)
    return keys


def main():
    keys = pick_keys()
    url = os.environ.get("NEXT_PUBLIC_SUPABASE_URL") or os.environ.get("SUPABASE_URL")
    service_key = (os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
                   or os.environ.get("SUPABASE_SERVICE_KEY"))
    if not keys or not url or not service_key:
        log("worker: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and GROQ_API_KEY are required")
        return 2

    db = Db(url, service_key)
    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    started = time.time()

    today = datetime.now(timezone.utc).strftime("%Y-%m-%dT00:00:00Z")
    used_today = sum(int(r.get("requests_used") or 0)
                     for r in db.get("enrichment_runs", select="requests_used",
                                     started_at="gte." + today))
    remaining = DAILY_CAP - used_today
    if remaining <= 0:
        log(f"run={run_id} stop=daily_cap used_today={used_today} cap={DAILY_CAP}")
        return 0

    run_row = db.insert("enrichment_runs", {"run_id": run_id}, returning=True)[0]
    run_pk = run_row["id"]

    pacer = Pacer(TPM)
    stats = {"ok": 0, "failed": 0, "requests": 0, "tokens_in": 0, "tokens_out": 0}
    seen = []
    stop_reason = None
    consecutive_errors = 0
    key_index = 0

    def flush(reason=None):
        db.patch("enrichment_runs", {"id": "eq.%s" % run_pk}, {
            "requests_used": stats["requests"],
            "rows_ok": stats["ok"],
            "rows_failed": stats["failed"],
            "tokens_in": stats["tokens_in"],
            "tokens_out": stats["tokens_out"],
            "cost_usd": cost_usd(stats["tokens_in"], stats["tokens_out"]),
            "stop_reason": reason,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        })

    while stats["requests"] < remaining:
        if (time.time() - started) / 60 > MAX_MINUTES:
            stop_reason = "max_runtime"
            break

        fresh_from = datetime.fromtimestamp(
            time.time() - FRESH_DAYS * 86400, tz=timezone.utc).isoformat()
        params = {
            "select": "job_id,body_text,missing_count,first_seen_at",
            "order": "missing_count.desc,first_seen_at.desc",
            "limit": str(BATCH),
        }
        if seen:
            params["job_id"] = "not.in.(%s)" % ",".join(seen[-500:])
        rows = db.get("job_enrichment_queue", first_seen_at="gte." + fresh_from, **params)
        if not rows:
            rows = db.get("job_enrichment_queue", **params)
        if not rows:
            stop_reason = "no_rows"
            break

        for row in rows:
            if stats["requests"] >= remaining:
                stop_reason = "daily_cap"
                break
            job_id = row["job_id"]
            seen.append(job_id)
            raw_body = row["body_text"] or ""
            clean = normalize(raw_body)
            if len(clean) < 200:
                continue
            digest = body_hash(raw_body)

            try:
                content, tin, tout = call_groq(keys[key_index % len(keys)], clean, pacer)
            except GroqError as exc:
                stats["requests"] += 1
                if exc.status in (401, 402, 403):
                    stop_reason = "auth_or_payment_error"
                    break
                if exc.status == 429:
                    consecutive_errors += 1
                    if consecutive_errors > 1:
                        stop_reason = "rate_limited"
                        break
                    try:
                        time.sleep(min(float(exc.headers.get("retry-after", 20)), 60))
                    except ValueError:
                        time.sleep(20)
                    continue
                consecutive_errors += 1
                stats["failed"] += 1
                record_failure(db, job_id, digest, f"{exc.status}: {exc.detail[:200]}", run_id)
                if consecutive_errors >= 5:
                    stop_reason = "error_burst"
                    break
                continue

            consecutive_errors = 0
            stats["requests"] += 1
            stats["tokens_in"] += tin
            stats["tokens_out"] += tout

            accepted, evidence, rejected = validate(content, clean)
            if not accepted:
                stats["failed"] += 1
                record_failure(db, job_id, digest,
                               "no value passed validation: " + json.dumps(rejected)[:300],
                               run_id, tin, tout)
            else:
                stats["ok"] += 1
                record_success(db, row, digest, accepted, evidence, rejected, tin, tout, run_id)

        flush()

    if stop_reason is None:
        stop_reason = "daily_cap" if stats["requests"] >= remaining else "no_rows"
    flush(stop_reason)
    db.patch("enrichment_runs", {"id": "eq.%s" % run_pk},
             {"finished_at": datetime.now(timezone.utc).isoformat()})
    log(f"run={run_id} ok={stats['ok']} failed={stats['failed']} "
        f"requests={stats['requests']}/{remaining} tokens_in={stats['tokens_in']} "
        f"tokens_out={stats['tokens_out']} cost_usd={cost_usd(stats['tokens_in'], stats['tokens_out'])} "
        f"stop={stop_reason} elapsed_min={round((time.time() - started) / 60, 1)}")
    return 0


def record_failure(db, job_id, digest, error, run_id, tin=0, tout=0):
    if DRY_RUN:
        log(f"dry-run failure {job_id}: {error}")
        return
    existing = db.get("job_enrichment", select="attempts",
                      job_id="eq." + job_id, field_group="eq.job_core")
    attempts = (int(existing[0]["attempts"]) + 1) if existing else 1
    db.insert("job_enrichment", {
        "job_id": job_id, "field_group": "job_core", "body_hash": digest,
        "prompt_version": PROMPT_VERSION, "model": MODEL,
        "status": "parked" if attempts >= 3 else "failed",
        "attempts": attempts, "last_error": error[:500],
        "tokens_in": tin, "tokens_out": tout, "cost_usd": cost_usd(tin, tout),
        "run_id": run_id,
    }, upsert=True)


def record_success(db, row, digest, accepted, evidence, rejected, tin, tout, run_id):
    if DRY_RUN:
        log(f"dry-run {row['job_id']} accepted={json.dumps(accepted)} rejected={list(rejected)}")
        return
    db.insert("job_enrichment", {
        "job_id": row["job_id"], "field_group": "job_core", "body_hash": digest,
        "prompt_version": PROMPT_VERSION, "model": MODEL, "status": "ok", "attempts": 1,
        "output": accepted, "evidence": evidence, "rejected": rejected,
        "last_error": None, "tokens_in": tin, "tokens_out": tout,
        "cost_usd": cost_usd(tin, tout), "run_id": run_id,
    }, upsert=True)

    job = "eq." + row["job_id"]
    if "salary_min" in accepted or "salary_max" in accepted:
        db.patch("jobs", {"id": job, "salary_min": "is.null", "salary_max": "is.null"}, {
            "salary_min": accepted.get("salary_min"),
            "salary_max": accepted.get("salary_max"),
            "currency": accepted.get("currency"),
            "salary_period": accepted.get("salary_period"),
        })
    if "years_min" in accepted or "years_max" in accepted:
        db.patch("jobs", {"id": job, "experience_years_min": "is.null",
                          "experience_years_max": "is.null"}, {
            "experience_years_min": accepted.get("years_min"),
            "experience_years_max": accepted.get("years_max"),
        })
    if "seniority" in accepted:
        db.patch("jobs", {"id": job, "or": "(seniority_level.is.null,seniority_level.eq.)"},
                 {"seniority_level": accepted["seniority"]})


if __name__ == "__main__":
    sys.exit(main())
