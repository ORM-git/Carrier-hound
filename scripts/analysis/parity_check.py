"""TS <-> Python parity harness for the Pack 1-2 TS evaluators (rows 20, 24, 30, 34, 37, 38, 84).

Each TS evaluator's CHECK LOGIC is re-implemented here; shared DATA (inputs, maps, alias tables, country names)
is read from the same files by both sides. Both run over scripts/fixtures/parity_cases.json (+ the repo adapter
fixtures where the evaluator reads them) and the findings must be identical.

TS side, per row:
- live:   the evaluator file exists in this checkout and tsx is installed -> run it now (npx tsx, temp runner).
- golden: otherwise -> scripts/fixtures/parity_ts_golden.json, captured from the PR head named in SOURCES.
Capture (after editing parity_cases.json, or when a PR head moves):
    python -m scripts.analysis.parity_check --capture <checkout containing the TS files>
Report:  python -m scripts.analysis.parity_check
"""
from __future__ import annotations

import calendar
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import unicodedata
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

REPO = Path(__file__).resolve().parents[2]
FIXTURES = REPO / "scripts" / "fixtures"
CASES = FIXTURES / "parity_cases.json"
GOLDEN = FIXTURES / "parity_ts_golden.json"

# row -> (TS file, PR, head SHA the golden was captured from). Update the SHA when re-capturing.
SOURCES = {
    "row20": ("scripts/analysis/canonical-vacancy-evaluator.ts", 1064, "d7bf2b00a67911119800342034bdbf8c6b878237"),
    "row24": ("scripts/analysis/title-occupation-evaluator.ts", 1073, "f738fa260c4b59c7f7a00ea8d7338f19c6606a6d"),
    "row30": ("scripts/analysis/employer-fact-provenance.ts", 1069, "bdd8c43b03f3dbed3b6062d73f325d386c53e0e6"),
    "row34": ("scripts/analysis/employer-alias-agency.ts", 1065, "5289b8323f65c6710f193486dcf3278bde9fbe4f"),
    "row37": ("scripts/analysis/source-destination-leaks.ts", 1070, "972bf3d975345f54f12e6ae1e55575dddfba4e46"),
    "row38": ("scripts/analysis/timestamp-freshness-evaluator.ts", 1067, "d0d6ea9932eda7d8c0fd1f696f786837132ffb56"),
    "row84": ("scripts/analysis/supplemental-fields-evaluator.ts", 1071, "611fe575746fb49ede8be9af43098a5ae3220b16"),
}
# Date.parse inputs whose JS result the port does NOT reproduce, on purpose (pinned by a test, never in parity_cases).
DATE_PROBES = ["2026-11-28", "2026-12-03T01:00:00+05:30", "2026-11-29T10:00:04.999Z", "2026-11-28 09:00:00Z", "2026-02-30",
               "2026-11-28T09:00Z", "+002026-11-28T00:00:00Z", "2026-13-01", "last Tuesday", "Dec 1, 2026"]
KNOWN_DATE_DIVERGENCE = {"Dec 1, 2026": "V8 parses non-ISO dates in the machine's LOCAL zone; the port follows the ISO format only (NaN)"}

TS_RUNNER = r"""
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const root = process.cwd();
const cases = JSON.parse(fs.readFileSync(process.env.PARITY_CASES!, "utf8"));
const only = new Set((process.env.PARITY_ONLY ?? "").split(",").filter(Boolean));
const out: Record<string, unknown> = {};
const imp = (f: string) => import(pathToFileURL(path.join(root, f)).href);
async function main() {
  if (only.has("row20")) { const m = await imp("scripts/analysis/canonical-vacancy-evaluator.ts"); out.row20 = m.evaluate(cases.row20.rows, cases.row20.policy); }
  if (only.has("row24")) { const m = await imp("scripts/analysis/title-occupation-evaluator.ts"); const c = cases.row24;
    out.row24 = { synthetic: c.titles.map((t: unknown) => m.evaluateTitle(t, c.map)), adapters: m.fixtureTitles(root).map((t: unknown) => m.evaluateTitle(t, c.map)) }; }
  if (only.has("row30")) { const m = await imp("scripts/analysis/employer-fact-provenance.ts"); out.row30 = m.evaluate(cases.row30.employers); }
  if (only.has("row34")) { const m = await imp("scripts/analysis/employer-alias-agency.ts"); const c = cases.row34;
    out.row34 = { classify: c.names.map((n: unknown) => m.classifyAgency(n)), resolve: c.names.map((n: unknown) => m.resolveAlias(c.table, n)) }; }
  if (only.has("row37")) { const m = await imp("scripts/analysis/source-destination-leaks.ts");
    out.row37 = { synthetic: m.scan(cases.row37.rows, m.DEFAULT_DENYLIST), adapters: m.scan(m.adapterFixtureRows(root), m.DEFAULT_DENYLIST) }; }
  if (only.has("row38")) { const m = await imp("scripts/analysis/timestamp-freshness-evaluator.ts"); out.row38 = m.evaluateTimestamps(cases.row38.rows, cases.row38.params); }
  if (only.has("row84")) { const m = await imp("scripts/analysis/supplemental-fields-evaluator.ts"); const c = cases.row84;
    out.row84 = { synthetic: c.jobs.map((j: any) => m.evaluateJob(j, c.mapping)), adapters: m.adapterFixtureJobs(root).map((j: any) => m.evaluateJob(j, m.FIXTURE_MAPPING)) }; }
  out.dateProbes = JSON.parse(process.env.PARITY_PROBES!).map((s: string) => Date.parse(s)).map((n: number) => (Number.isFinite(n) ? n : null));
  process.stdout.write(JSON.stringify(out));
}
main().catch((e) => { process.stderr.write(String(e?.stack ?? e)); process.exit(1); });
"""


# ---------------------------------------------------------------- shared JS-semantics helpers
def js_str_ok(v) -> bool:
    return isinstance(v, str) and v.strip() != ""


def js_round(x: float) -> float:
    return math.floor(x + 0.5)


def js_string(v) -> str:
    if v is True:
        return "true"
    if v is False:
        return "false"
    if v is None:
        return "null"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def js_json(v) -> str:
    return json.dumps(v, ensure_ascii=False, separators=(",", ":"))


_ISO = re.compile(r"^([+-]\d{6}|\d{4})(?:-(\d\d)(?:-(\d\d))?)?(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?(Z|[+-]\d\d:\d\d)?)?$")


def js_date_parse(s) -> int | None:
    """Date.parse for the ISO shapes V8 accepts (day overflow rolls over, like V8). Non-ISO -> None.
    shortcut: a date-time without an offset is read as UTC (V8 uses local time); keep such inputs out of parity_cases."""
    m = _ISO.match(s) if isinstance(s, str) else None
    if not m:
        return None
    y, mo, d, hh, mi, ss, frac, off = m.groups()
    mo, d = int(mo or 1), int(d or 1)
    if not (1 <= mo <= 12 and 1 <= d <= 31) or (hh and (int(hh) > 24 or int(mi) > 59 or int(ss or 0) > 59)):
        return None
    base = datetime(1970, 1, 1, tzinfo=timezone.utc)
    days = (datetime(int(y), mo, 1, tzinfo=timezone.utc) - base).days + d - 1 if 1 <= int(y) <= 9999 else None
    if days is None:
        return None
    ms = days * 86400000 + (int(hh or 0) * 3600 + int(mi or 0) * 60 + int(ss or 0)) * 1000 + int((frac or "0")[:3].ljust(3, "0"))
    if off and off != "Z":
        sign = 1 if off[0] == "+" else -1
        ms -= sign * (int(off[1:3]) * 60 + int(off[4:6])) * 60000
    return ms


_WS = re.compile(r"[ \t\n\r\f\v\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+")
_SUFFIX = re.compile(r"(?<!\w)(inc|llc|ltd|corp|corporation|limited|pvt|private|gmbh|plc|co)\.?(?!\w)", re.I)


def _fold_base(s: str) -> str:
    s = unicodedata.normalize("NFKC", s).lower()
    s = re.sub("İ|\u0130", "i", s).replace("i\u0307", "i")
    return re.sub("ς|\u03c2", "\u03c3", s).replace("ß", "ss").replace("\u0085", " ")


def clean_company(c) -> str:
    if not isinstance(c, str) or not c:
        return ""
    return _WS.sub(" ", _SUFFIX.sub(" ", _fold_base(c))).strip()


def clean_title(t) -> str:
    if not isinstance(t, str) or not t:
        return ""
    return _WS.sub(" ", _fold_base(t)).strip()


def _read(f: str):
    return json.loads((FIXTURES / f).read_text(encoding="utf-8"))


# ---------------------------------------------------------------- row 20: canonical vacancy (#1064)
def _frame(parts):
    return "|".join(f"{len(p.encode())}:{p}" for p in parts)


def _shingles(text: str) -> set:
    words = [w for w in re.split(r"[^0-9a-z\u00c0-\uffff]+", unicodedata.normalize("NFKC", re.sub(r"<[^>]*>", " ", text)).lower()) if w]
    return {" ".join(words[i:i + 3]) for i in range(len(words) - 2)}


def _jaccard(a: set, b: set) -> float:
    if not a or not b:
        return 0
    inter = len(a & b)
    return inter / (len(a) + len(b) - inter)


def row20(rows, p):
    risk_kinds = ["key_match_below_threshold", "borderline_merge", "transitive_chain", "description_unstated"]
    res = {"status": "ok", "policyVersion": p.get("policyVersion") if js_str_ok((p or {}).get("policyVersion")) else None,
           "excluded": [], "exactDuplicates": [], "groups": [], "risks": [],
           "summary": {"rows": 0, "excluded": 0, "exactDuplicates": 0, "groups": 0, "multiMemberGroups": 0, "largestGroup": 0, "risks": {k: 0 for k in risk_kinds}}}
    t, m = (p or {}).get("similarityThreshold"), (p or {}).get("borderlineMargin")
    num = lambda x: isinstance(x, (int, float)) and not isinstance(x, bool)
    if not js_str_ok((p or {}).get("policyVersion")) or not num(t) or not (0 < t <= 1) or not num(m) or m < 0 or not isinstance(p.get("employerAliases"), dict):
        return {**res, "status": "invalid", "reason": "policy needs policyVersion, similarityThreshold in (0,1], borderlineMargin >= 0, employerAliases{}"}
    if not isinstance(rows, list):
        return {**res, "status": "invalid", "reason": "rows must be an array"}

    def key_of(r):
        if not (js_str_ok(r.get("id")) and js_str_ok(r.get("source")) and js_str_ok(r.get("source_job_id"))):
            return {"reason": "missing_identity"}
        title = clean_title(r.get("title"))
        if not title:
            return {"reason": "missing_title"}
        name = clean_company(r.get("company"))
        employer = f"id:{r['company_id'].strip()}" if js_str_ok(r.get("company_id")) else f"name:{clean_company(p['employerAliases'].get(name, name))}" if name else ""
        if not employer:
            return {"reason": "missing_employer"}
        cc = r["country_code"].strip().upper() if js_str_ok(r.get("country_code")) else ""
        bucket = cc if re.fullmatch(r"[A-Z]{2}", cc) else "remote" if r.get("remote") is True and not cc else ""
        if not bucket:
            return {"reason": "location_bucket_unstated"}
        return {"employer": employer, "title": title, "bucket": bucket}

    seen, by_key = {}, {}
    for r in rows:
        k = key_of(r) if isinstance(r, dict) else {"reason": "missing_identity"}
        if "reason" in k:
            rid = r.get("id") if isinstance(r, dict) else None
            res["excluded"].append({"id": "" if rid is None else js_string(rid), "reason": k["reason"]})
            continue
        ident = f"{r['source']}\0{r['source_job_id']}"
        if ident in seen:
            res["exactDuplicates"].append({"id": r["id"], "of": seen[ident]})
            continue
        seen[ident] = r["id"]
        by_key.setdefault(_frame([k["employer"], k["title"], k["bucket"]]), (k, []))[1].append(r)

    for k, rs in by_key.values():
        sh = [_shingles(r["description"]) if js_str_ok(r.get("description")) else None for r in rs]
        if any(not s for s in sh) and len(rs) > 1:
            res["risks"].append({"kind": "description_unstated", "ids": [r["id"] for r in rs], "similarity": None})
        parent = list(range(len(rs)))

        def find(i):
            if parent[i] != i:
                parent[i] = find(parent[i])
            return parent[i]
        sim = [dict() for _ in rs]
        for i in range(len(rs)):
            for j in range(i + 1, len(rs)):
                if not sh[i] or not sh[j]:
                    continue
                s = sim[i][j] = sim[j][i] = _jaccard(sh[i], sh[j])
                if s >= t:
                    ri = find(i)
                    parent[ri] = find(j)
                    if s < t + m:
                        res["risks"].append({"kind": "borderline_merge", "ids": [rs[i]["id"], rs[j]["id"]], "similarity": js_round(s * 1000) / 1000})
                else:
                    res["risks"].append({"kind": "key_match_below_threshold", "ids": [rs[i]["id"], rs[j]["id"]], "similarity": js_round(s * 1000) / 1000})
        comps = {}
        for i in range(len(rs)):
            comps.setdefault(find(i), []).append(i)
        for idx in comps.values():
            members = [rs[i] for i in idx]
            for a in range(len(idx)):
                for b in range(a + 1, len(idx)):
                    s = sim[idx[a]].get(idx[b])
                    if s is not None and s < t:
                        res["risks"].append({"kind": "transitive_chain", "ids": [rs[idx[a]]["id"], rs[idx[b]]["id"]], "similarity": js_round(s * 1000) / 1000})
            anchor = sorted(f"{x['source']}:{x['source_job_id']}" for x in members)[0]
            res["groups"].append({
                "canonicalVacancyId": "cv1:" + hashlib.sha256(_frame(["cv1", k["employer"], k["title"], k["bucket"], anchor]).encode()).hexdigest(),
                "employer": k["employer"], "title": k["title"], "bucket": k["bucket"], "members": [x["id"] for x in members],
                "locations": list(dict.fromkeys(x["location"] for x in members if js_str_ok(x.get("location")))),
                "sources": list(dict.fromkeys(x["source"] for x in members)),
            })
    res["groups"].sort(key=lambda g: (-len(g["members"]), g["canonicalVacancyId"]))
    for r in res["risks"]:
        res["summary"]["risks"][r["kind"]] += 1
    res["summary"].update(rows=len(rows), excluded=len(res["excluded"]), exactDuplicates=len(res["exactDuplicates"]), groups=len(res["groups"]),
                          multiMemberGroups=sum(len(g["members"]) > 1 for g in res["groups"]), largestGroup=len(res["groups"][0]["members"]) if res["groups"] else 0)
    return res


# ---------------------------------------------------------------- row 38: timestamp freshness (#1067)
TS_FIELDS = ["posted_at", "created_at", "first_seen_at", "discovered_at", "last_seen_at", "expires_at"]
VIOLATIONS = ["unparseable_timestamp", "future_timestamp", "missing_first_seen", "last_seen_before_first_seen", "posted_after_first_seen",
              "created_after_last_seen", "suspected_stamped_posted_at", "missing_last_seen_while_listed", "stale_but_listed", "expired_but_listed"]


def row38(rows, p):
    res = {"status": "ok", "rows": [], "counts": {v: 0 for v in VIOLATIONS}, "clean": 0}
    now = js_date_parse(js_string((p or {}).get("now")))
    num = lambda x: isinstance(x, (int, float)) and not isinstance(x, bool)
    if now is None or not num(p.get("staleAfterHours")) or not p["staleAfterHours"] > 0 or not num(p.get("stampToleranceSeconds")) or p["stampToleranceSeconds"] < 0:
        return {**res, "status": "invalid", "reason": "params need now (ISO), staleAfterHours > 0, stampToleranceSeconds >= 0; no defaults"}
    if not isinstance(rows, list):
        return {**res, "status": "invalid", "reason": "rows must be an array"}
    for r in rows:
        r = r if isinstance(r, dict) else {}
        v = []
        add = lambda kind, detail: v.append({"kind": kind, "detail": detail})
        t = {}
        for f in TS_FIELDS:
            raw = r.get(f)
            if raw is None or raw == "":
                continue
            ms = js_date_parse(raw) if isinstance(raw, str) else None
            if ms is None:
                add("unparseable_timestamp", f"{f}={js_json(raw)}")
                continue
            t[f] = ms
            if f != "expires_at" and ms > now:
                add("future_timestamp", f"{f}={raw} is after now")
        listed = r.get("is_active") is True and r.get("status") == "active"
        if "first_seen_at" not in t:
            add("missing_first_seen", "first_seen_at not stated")
        if "first_seen_at" in t and "last_seen_at" in t and t["last_seen_at"] < t["first_seen_at"]:
            add("last_seen_before_first_seen", f"{r['last_seen_at']} < {r['first_seen_at']}")
        if "posted_at" in t and "first_seen_at" in t:
            d = (t["posted_at"] - t["first_seen_at"]) / 1000
            if abs(d) <= p["stampToleranceSeconds"]:
                add("suspected_stamped_posted_at", f"posted_at within {js_string(p['stampToleranceSeconds'])}s of first_seen_at")
            elif d > 0:
                add("posted_after_first_seen", f"posted_at is {int(js_round(d))}s after first_seen_at")
        if "created_at" in t and "last_seen_at" in t and t["created_at"] > t["last_seen_at"]:
            add("created_after_last_seen", f"{r['created_at']} > {r['last_seen_at']}")
        if listed and "last_seen_at" not in t:
            add("missing_last_seen_while_listed", "active row with no last_seen_at")
        if listed and "last_seen_at" in t and now - t["last_seen_at"] > p["staleAfterHours"] * 3600e3:
            add("stale_but_listed", f"not seen for {int(js_round((now - t['last_seen_at']) / 3600e3))}h > {js_string(p['staleAfterHours'])}h")
        if listed and "expires_at" in t and t["expires_at"] <= now:
            add("expired_but_listed", f"expires_at {r['expires_at']} <= now")
        res["rows"].append({"id": "" if r.get("id") is None else js_string(r.get("id")), "violations": v})
        for x in v:
            res["counts"][x["kind"]] += 1
        res["clean"] += not v
    return res


# ---------------------------------------------------------------- row 30: employer fact provenance (#1069)
SOURCE_FIELDS = {
    "overview": ["jsonld:Organization.description", "html:meta[name=description]"],
    "website": ["jsonld:Organization.url", "wikidata:P856"],
    "headquarters": ["jsonld:Organization.headquarters", "wikidata:P159"],
    "founded_year": ["jsonld:Organization.foundingDate", "wikidata:P571"],
    "employee_count_range": ["jsonld:Organization.numberOfEmployees", "wikidata:P1128"],
    "linkedin_url": ["jsonld:Organization.sameAs", "wikidata:P4264"],
    "twitter_url": ["jsonld:Organization.sameAs", "wikidata:P2002"],
    "industry": [],
}
FLAGS30 = ["missing_provenance", "incomplete_provenance", "no_source_field", "unregistered_fact_key", "dangling_source_field",
           "source_field_not_in_snapshot", "value_not_stated_by_source", "orphan_provenance"]


def _norm30(s: str) -> str:
    t = unicodedata.normalize("NFKC", s).strip()
    if re.match(r"^https?://", t, re.I):
        # shortcut: WHATWG href approximated (lowercase, default port dropped, empty path -> "/"); percent-encoding not mirrored.
        u = urlsplit(t)
        if u.hostname:
            port = "" if u.port in (None, 80 if u.scheme.lower() == "http" else 443) else f":{u.port}"
            href = f"{u.scheme}://{u.hostname}{port}{u.path or '/'}" + (f"?{u.query}" if u.query else "") + (f"#{u.fragment}" if u.fragment else "")
            return href.lower()
    return re.sub(r"\s+", " ", t.lower())


def _snapshot_field(snap, field):
    if field == "html:meta[name=description]":
        return [snap["metaDescription"]] if js_str_ok(snap.get("metaDescription")) else None
    m = re.fullmatch(r"jsonld:Organization\.(\w+)", field)
    if not m:
        return None
    org = next((o for o in snap.get("jsonld", []) if "Organization" in (o.get("@type") if isinstance(o.get("@type"), list) else [o.get("@type")])), None)
    v = (org or {}).get(m.group(1))
    if v is None or v == "":
        return None
    if isinstance(v, list):
        return [x for x in v if js_str_ok(x)]
    if isinstance(v, dict):
        if isinstance(v.get("value"), (int, float)) and not isinstance(v.get("value"), bool):
            return [js_string(v["value"])]
        return [", ".join(v[k] for k in v if not k.startswith("@") and js_str_ok(v[k]))]
    return [js_string(v)]


def row30(employers):
    r = {"facts": 0, "verified": 0, "snapshotChecked": 0, "findings": [], "counts": {f: 0 for f in FLAGS30}}

    def flag(eid, key, f, reason):
        r["findings"].append({"employerId": eid, "factKey": key, "flag": f, "reason": reason})
        r["counts"][f] += 1
    for e in employers:
        for p in e["provenance"]:
            if not e["facts"].get(p["factKey"]):
                flag(e["employerId"], p["factKey"], "orphan_provenance", "provenance names a fact the employer does not have")
        for key, fact in e["facts"].items():
            r["facts"] += 1
            before = len(r["findings"])
            p = next((x for x in e["provenance"] if x["factKey"] == key), None)
            if key not in SOURCE_FIELDS:
                flag(e["employerId"], key, "unregistered_fact_key", f'no extractor defines fact "{key}"')
            if not p:
                flag(e["employerId"], key, "missing_provenance", "no provenance record")
                continue
            gaps = [k for k in ("sourceUrl", "sourceKind", "retrievedAt") if not js_str_ok(p.get(k))]
            if gaps:
                flag(e["employerId"], key, "incomplete_provenance", f"missing {', '.join(gaps)}")
            sf, allowed = p.get("sourceField"), SOURCE_FIELDS.get(key, [])
            if not js_str_ok(sf):
                flag(e["employerId"], key, "no_source_field", "provenance names no source field (page-level only)")
            elif sf not in allowed:
                flag(e["employerId"], key, "dangling_source_field", f'"{sf}" is not a field any extractor reads for {key}' if allowed else f"no source field exists for {key} in this repo")
            elif e.get("snapshot") and e["snapshot"].get("url") == p.get("sourceUrl") and not sf.startswith("wikidata:"):
                r["snapshotChecked"] += 1
                stated = _snapshot_field(e["snapshot"], sf)
                if stated is None:
                    flag(e["employerId"], key, "source_field_not_in_snapshot", f"{sf} is absent from {p.get('sourceUrl')}")
                elif not any(_norm30(s) == _norm30(fact["value"]) or (key == "founded_year" and _norm30(s).startswith(_norm30(fact["value"]))) for s in stated):
                    flag(e["employerId"], key, "value_not_stated_by_source", f"source states {js_json(stated)}, fact is {js_json(fact['value'])}")
            if len(r["findings"]) == before:
                r["verified"] += 1
    return r


# ---------------------------------------------------------------- row 34: alias + agency (#1065)
AGENCY_RULES = [
    ("staffing", r"\bstaffing\b"), ("recruitment", r"\brecruitment\b"),
    ("recruiting_firm", r"\brecruiting (?:firm|agency|group|partners|solutions)\b"), ("recruiters", r"\brecruiters\b"),
    ("headhunting", r"\bhead ?hunt(?:ers?|ing)\b"), ("executive_search", r"\bexecutive search\b"),
    ("employment_agency", r"\b(?:employment|placement|temp|temping) agency\b"), ("manpower_services", r"\bmanpower (?:services|solutions|consultants?)\b"),
]
NOT_AGENCY = {n: "ats_vendor" for n in ["smartrecruiters", "recruitee", "greenhouse", "lever", "workable", "jazzhr", "breezy hr", "zoho recruit"]}


def _fold34(s: str) -> str:
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", s).lower()).strip()


def classify_agency(name):
    if not js_str_ok(name):
        return {"flagged": False, "rule": None, "reason": "no_name_stated"}
    n = _fold34(name)
    if n in NOT_AGENCY:
        return {"flagged": False, "rule": None, "reason": f"control:{NOT_AGENCY[n]}"}
    if not re.search(r"\s", n):
        return {"flagged": False, "rule": None, "reason": "single_token_not_read"}
    for rid, rx in AGENCY_RULES:
        if m := re.search(rx, n, re.I | re.A):  # JS \b is ASCII-only
            return {"flagged": True, "rule": rid, "reason": f'name contains "{m.group(0)}"'}
    return {"flagged": False, "rule": None, "reason": "no_explicit_agency_term"}


def resolve_alias(table, name):
    if not js_str_ok(name):
        return {"employer": None, "reason": "no_name_stated"}
    n = _fold34(name)
    row = next((r for r in table if _fold34(r["canonical"]) == n or any(_fold34(a["alias"]) == n for a in r["aliases"])), None)
    if not row:
        return {"employer": None, "reason": "no_alias_evidence"}
    return {"employer": row["canonical"], "reason": "canonical" if _fold34(row["canonical"]) == n else "alias"}


# ---------------------------------------------------------------- row 37: source/destination leaks (#1070)
DEST_FIELDS = ["title", "company", "location", "description"]
VENDOR_NAMES = ["greenhouse", "ashby", "ashbyhq", "smartrecruiters", "workday", "myworkdayjobs", "workable", "recruitee", "teamtailor",
                "bamboohr", "personio", "jazzhr", "eightfold", "zohorecruit", "zoho recruit", "successfactors", "icims", "taleo"]
URL_FRAGMENTS = ["boards.greenhouse.io", "job-boards.greenhouse.io", "boards-api.greenhouse.io", "jobs.lever.co", "api.lever.co", "jobs.ashbyhq.com",
                 "myworkdayjobs.com", "apply.workable.com", "smartrecruiters.com", ".recruitee.com", ".breezy.hr", ".bamboohr.com", ".jobs.personio.",
                 "join.com/companies", ".teamtailor.com", "jobs.jazzhr.com", ".applytojob.com", ".pinpointhq.com", "ats.rippling.com", ".eightfold.ai"]
_W = "0-9a-z\u00c0-\uffff"


def _token_re(tok: str):
    return re.compile(f"(^|[^{_W}]){re.escape(tok).replace(chr(92) + ' ', chr(92) + 's+')}(?=$|[^{_W}])", re.I)


def _opaque_slug(s) -> bool:
    return isinstance(s, str) and bool(re.fullmatch(r"[a-z0-9_-]{3,}", s, re.I)) and bool(re.search(r"[0-9_-]", s))


def _scan37(rows):
    leaks = []
    for row in rows:
        for field in DEST_FIELDS:
            text = row.get(field)
            if not isinstance(text, str) or not text:
                continue
            lower = text.lower()
            leaks += [{"id": row["id"], "field": field, "kind": "url_fragment", "token": f} for f in URL_FRAGMENTS if f.lower() in lower]
            leaks += [{"id": row["id"], "field": field, "kind": "vendor_name", "token": v} for v in VENDOR_NAMES if _token_re(v).search(text)]
            if _opaque_slug(row.get("board")) and _token_re(row["board"]).search(text):
                leaks.append({"id": row["id"], "field": field, "kind": "board_slug", "token": row["board"]})
    return {"rows": len(rows), "rowsWithLeak": len({x["id"] for x in leaks}), "leaks": leaks, "byField": {f: sum(x["field"] == f for x in leaks) for f in DEST_FIELDS}}


def _board(url):
    return urlsplit(url).path.split("/")[1]


def adapter_rows37():
    gh = lambda f: [{"id": f"{f}#{j['id']}", "source": "greenhouse", "board": _board(j["absolute_url"]), "title": j.get("title"),
                     "location": (j.get("location") or {}).get("name"), "description": j.get("content")} for j in _read(f)["jobs"]]
    return [*gh("greenhouse-response.json"), *gh("python-greenhouse-canary.json"),
            *[{"id": f"lever-response.json#{j['id']}", "source": "lever", "board": _board(j["hostedUrl"]), "title": j.get("text"),
               "location": (j.get("categories") or {}).get("location"), "description": j["descriptionPlain"] if j.get("descriptionPlain") is not None else j.get("description")}
              for j in _read("lever-response.json")],
            *[{"id": f"ashby-response.json#{j['id']}", "source": "ashby", "board": _board(j["jobUrl"]), "title": j.get("title"), "location": j.get("location"),
               "description": j.get("descriptionHtml")} for j in _read("ashby-response.json")["jobs"]]]


def row37(rows):
    return {"synthetic": _scan37(rows), "adapters": _scan37(adapter_rows37())}


# ---------------------------------------------------------------- row 84: supplemental fields (#1071, contract #930)
_ENTITIES = {"amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'", "nbsp": "\u00a0", "ensp": "\u2002", "emsp": "\u2003", "thinsp": "\u2009",
             "ndash": "\u2013", "mdash": "\u2014", "lsquo": "\u2018", "rsquo": "\u2019", "ldquo": "\u201c", "rdquo": "\u201d", "bull": "\u2022",
             "middot": "\u00b7", "hellip": "\u2026", "copy": "\u00a9", "reg": "\u00ae"}


def _entity(m):
    key = m.group(1)
    if not key.startswith("#"):
        return _ENTITIES.get(key.lower(), m.group(0))
    hexa = key[1:2].lower() == "x"
    try:
        code = int(key[2:] if hexa else key[1:], 16 if hexa else 10)
    except ValueError:
        return "\ufffd"
    return "\ufffd" if code <= 0 or code > 0x10FFFF or 0xD800 <= code <= 0xDFFF else chr(code)


def job_description_text(s, preserve_blocks=False) -> str:
    """Port of src/lib/jobs/descriptionText.ts + security/xss.ts stripHtmlAndExecutableMarkup."""
    if not isinstance(s, str):
        return ""
    for _ in range(3):
        d = re.sub(r"&(#x[0-9a-f]+|#\d+|[a-z]+);", _entity, s, flags=re.I)
        if d == s:
            break
        s = d
    if preserve_blocks:
        s = re.sub(r"<(script|style|iframe|object)\b[^>]*>[\s\S]*?</\1>", "", s, flags=re.I)
        s = re.sub(r"<li\b[^>]*>", "\n\u2022 ", s, flags=re.I)
        s = re.sub(r"<br\s*/?>|</?(?:p|div|h[1-6]|ul|ol|section)\b[^>]*>", "\n", s, flags=re.I)
        s = re.sub(r"</li>", "\n", s, flags=re.I)
    s = re.sub(r"[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]", "", s)
    for tag in ("script", "style", "iframe", "object"):
        s = re.sub(rf"<{tag}\b[^>]*>[\s\S]*?</{tag}>", "", s, flags=re.I)
    s = re.sub(r"<embed\b[^>]*>", "", s, flags=re.I)
    s = re.sub(r"</?[a-zA-Z!/?][^>]*>", "", s)
    s = re.sub(r"""\bon[a-z]{2,}\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", "", s, flags=re.I)
    s = re.sub(r"""(?:javascript|vbscript|data\s*:\s*text/html)\s*:[^\s"'<>)]*""", "", s, flags=re.I)
    return s.replace("\u00a0", " ").strip()


HEADINGS84 = {  # src/lib/jobs/descriptionSections.ts headings
    "responsibilities": r"^(?:(?:(?:key|your|main) )?(?:responsibilities|duties)|what you(?:'|’)ll do)$",
    "requirements": r"^(?:(?:required|minimum|basic|essential) )?(?:qualifications|requirements)$",
    "preferred": r"^(?:preferred|desired|nice.to.have) (?:qualifications|requirements|skills)$",
    "benefits": r"^(?:(?:(?:employee|our) )?(?:benefits|perks)|what we offer)$",
    "education": r"^(?:education(?: requirements)?|educational qualifications)$",
    "languages": r"^(?:languages|language requirements)$",
}
_BULLET = re.compile(r"^\s*(?:[-*•●▪◦]|\d+[.)])\s+(.+)$")
_WHY_JOIN = re.compile(r"^why (?:join us|join our team|work with us|work for us|work here)\??$", re.I)


def _heading_text(line):
    return re.sub(r":$", "", re.sub(r"^\*\*|\*\*$", "", re.sub(r"^#{1,6}\s*", "", line))).strip()


def _benefit_items(desc):
    items, section = [], None
    for raw in re.split(r"\r?\n", job_description_text(desc, True)):
        line = raw.strip()
        if not line:
            continue
        found = next((k for k, rx in HEADINGS84.items() if re.search(rx, _heading_text(line), re.I)), None)
        if found:
            section = found
            continue
        m = _BULLET.match(line)
        if section and m:
            if section == "benefits" and m.group(1).strip() not in items:
                items.append(m.group(1).strip())
        else:
            section = None
    return items


def _why_join(desc):
    found, open_ = [], False
    for raw in re.split(r"\r?\n", job_description_text(desc, True)):
        line = raw.strip()
        if not line:
            continue
        h = _heading_text(line)
        if _WHY_JOIN.match(h):
            found.append({"kind": "headed_section", "extractor": "row84.whyJoinHeading", "heading": h, "items": []})
            open_ = True
            continue
        m = _BULLET.match(line)
        if open_ and m:
            found[-1]["items"].append(m.group(1).strip())
        else:
            open_ = False
    return [e for e in found if e["items"]]


def _empty84(v):
    return v is None or (isinstance(v, str) and not v.strip()) or (isinstance(v, (list, dict)) and len(v) == 0)


def _quote(e):
    if e["kind"] == "structured":
        return f"{e['name']}: {e['value'] if isinstance(e['value'], str) else js_json(e['value'])}"
    return f"{e['heading'] if e['heading'] is not None else '(benefits heading)'}: {' | '.join(e['items'])}"


def _evaluate_job(job, mapping):
    structured = [{"field": mapping[s["name"]], "name": s["name"], "value": s.get("value")} for s in (job.get("structured") or []) if s.get("name") in mapping]
    desc = job.get("description")

    def st(field):
        return [{"kind": "structured", "name": s["name"], "value": s["value"]} for s in structured if s["field"] == field and js_str_ok(s["name"]) and not _empty84(s["value"])]
    benefits = st("benefits")
    if items := _benefit_items(desc):
        benefits.append({"kind": "headed_section", "extractor": "descriptionSections.benefits", "heading": None, "items": items})
    ev = {"benefits": (benefits, "no structured benefits field and no explicit benefits heading with bullets"),
          "why_join": (st("why_join") + _why_join(desc), "no structured why-join field and no explicit why-join heading with bullets"),
          "recruiter": (st("recruiter"), "no source-supplied structured recruiter field"),
          "easy_apply": (st("easy_apply"), "no source-supplied structured easy-apply field")}
    fields = {}
    for f, (evidence, missing) in ev.items():
        values = [e["value"] if e["kind"] == "structured" else e["items"] for e in evidence]
        if not evidence:
            fields[f] = {"value": None, "reason": "not stated in source", "detail": missing}
        elif any(js_json(v) != js_json(values[0]) for v in values):
            fields[f] = {"value": None, "reason": "conflicting source values", "detail": " || ".join(map(_quote, evidence))}
        else:
            fields[f] = {"value": values[0], "evidence": " || ".join(map(_quote, evidence))}
    return {"id": job["id"], "fields": fields}


def adapter_jobs84():
    gh = lambda f: [{"id": f"{f}#{j['id']}", "source": "greenhouse", "description": j.get("content"), "structured": j.get("metadata")} for j in _read(f)["jobs"]]
    pick = lambda a, b: a if a is not None else b
    return [*gh("greenhouse-response.json"), *gh("python-greenhouse-canary.json"),
            *[{"id": f"lever-response.json#{j['id']}", "source": "lever", "description": pick(j.get("description"), j.get("descriptionPlain"))} for j in _read("lever-response.json")],
            *[{"id": f"ashby-response.json#{j['id']}", "source": "ashby", "description": pick(j.get("descriptionHtml"), j.get("descriptionPlain"))} for j in _read("ashby-response.json")["jobs"]]]


def row84(jobs, mapping):
    return {"synthetic": [_evaluate_job(j, mapping) for j in jobs], "adapters": [_evaluate_job(j, {}) for j in adapter_jobs84()]}


# ---------------------------------------------------------------- row 24: title / occupation (#1073, contract #919)
def normalize_title(title: str):
    s = re.sub(r"[\u2000-\u206f\u2e00-\u2e7f\u3000-\u303f]+", " ", clean_title(title))
    s = re.sub(r"[^A-Za-z0-9_\u00c0-\uffff+#.\s-]+|_+", " ", s)  # JS \w is ASCII
    tokens = [x for x in (re.sub(r"^-+|-+$", "", re.sub(r"\.+$", "", t)) for t in re.split(r"\s+", s)) if x]
    return " ".join(tokens) if tokens else None


def _countries():
    src = (REPO / "src" / "lib" / "countries.ts").read_text(encoding="utf-8")
    block = src.split("export const COUNTRY_CODE_TO_NAME", 1)[1].split("};", 1)[0]
    return dict(re.findall(r'^\s*"?([A-Z]{2})"?\s*:\s*"([^"]+)"', block, re.M))


def _evaluate_title(raw, mp, locations):
    def empty(reason):
        return {"rawTitle": raw if isinstance(raw, str) else None, "coreTitle": None, "stripped": {"brackets": [], "location": None, "seniority": []}, "occupation": None, "reason": reason}
    if not isinstance(raw, str) or not raw.strip():
        return empty("no title stated")
    brackets = []

    def br(m):
        brackets.append(m.group(1).strip())
        return " "
    t = re.sub(r"\s*[(\[{]([^)\]}]*)[)\]}]", br, raw).strip()
    location = None
    seg = re.match(r"^(.*?\S)\s*(?:\s[-–|/]\s|,\s*)(.+)$", t)
    if seg and all((normalize_title(x) or "") in locations for x in re.split(r"\s*(?:,|/|\bor\b|\band\b)\s*", seg.group(2), flags=re.I) if x):
        location, t = seg.group(2).strip(), seg.group(1)
    tokens = [x for x in (normalize_title(t) or "").split(" ") if x]
    seniority = []
    lead, trail = {normalize_title(x) or "" for x in mp["seniorityLeading"]}, {normalize_title(x) or "" for x in mp["seniorityTrailing"]}
    while len(tokens) > 1 and tokens[0] in lead:
        seniority.append(tokens.pop(0))
    while len(tokens) > 1 and tokens[-1] in trail:
        seniority.append(tokens.pop())
    core = " ".join(tokens) or None
    if not core:
        return {**empty("title empty after normalization"), "stripped": {"brackets": brackets, "location": location, "seniority": seniority}}
    hit = next((o for o in mp["occupations"] if core in [normalize_title(x) or "" for x in o["titles"]]), None)
    return {"rawTitle": raw, "coreTitle": core, "stripped": {"brackets": brackets, "location": location, "seniority": seniority},
            "occupation": {"code": hit["code"], "system": hit["system"], "label": hit["label"], "validated": False} if hit else None,
            "reason": None if hit else f'core title "{core}" is not in {mp["version"]}'}


def row24(titles, mp):
    c = _countries()
    locations = {normalize_title(x) or "" for x in [*mp["locationTerms"], *c.values(), *c.keys()]}
    fixture = [*(j["title"] for j in _read("greenhouse-response.json")["jobs"]), *(j["title"] for j in _read("python-greenhouse-canary.json")["jobs"]),
               *(j["text"] for j in _read("lever-response.json")), *(j["title"] for j in _read("ashby-response.json")["jobs"])]
    return {"synthetic": [_evaluate_title(x, mp, locations) for x in titles], "adapters": [_evaluate_title(x, mp, locations) for x in fixture]}


# ---------------------------------------------------------------- harness
def python_findings(cases: dict) -> dict:
    return {
        "row20": row20(cases["row20"]["rows"], cases["row20"]["policy"]),
        "row24": row24(cases["row24"]["titles"], cases["row24"]["map"]),
        "row30": row30(cases["row30"]["employers"]),
        "row34": {"classify": [classify_agency(n) for n in cases["row34"]["names"]], "resolve": [resolve_alias(cases["row34"]["table"], n) for n in cases["row34"]["names"]]},
        "row37": row37(cases["row37"]["rows"]),
        "row38": row38(cases["row38"]["rows"], cases["row38"]["params"]),
        "row84": row84(cases["row84"]["jobs"], cases["row84"]["mapping"]),
        "dateProbes": [js_date_parse(s) for s in DATE_PROBES],
    }


def cases_sha256() -> str:
    return hashlib.sha256(CASES.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def _node_modules() -> Path:
    """This checkout's node_modules, or PARITY_NODE_MODULES (for worktrees without their own install)."""
    return Path(os.environ.get("PARITY_NODE_MODULES") or REPO / "node_modules")


def run_ts(root: Path, rows: list[str]) -> dict:
    tsx = _node_modules() / ".bin" / ("tsx.cmd" if os.name == "nt" else "tsx")
    runner = root / f".parity-runner-{os.getpid()}.tmp.ts"
    runner.write_text(TS_RUNNER, encoding="utf-8")
    try:
        env = {**os.environ, "PARITY_CASES": str(CASES), "PARITY_ONLY": ",".join(rows), "PARITY_PROBES": json.dumps(DATE_PROBES),
               "NODE_PATH": str(_node_modules()), "TZ": "UTC"}
        p = subprocess.run([str(tsx), runner.name], cwd=root, env=env, capture_output=True, text=True, encoding="utf-8", timeout=300)
    finally:
        runner.unlink(missing_ok=True)
    if p.returncode:
        raise RuntimeError(f"tsx runner failed: {p.stderr[-2000:]}")
    return json.loads(p.stdout)


def ts_findings() -> tuple[dict, dict]:
    """(findings, mode per row). Live where the TS file is in this checkout and tsx is installed, else golden."""
    tsx_ok = (_node_modules() / ".bin").exists()
    live = [r for r, (f, _, _) in SOURCES.items() if tsx_ok and (REPO / f).exists()]
    golden = json.loads(GOLDEN.read_text(encoding="utf-8"))
    if golden["casesSha256"] != cases_sha256():
        raise RuntimeError("parity_cases.json changed since the golden was captured: re-run --capture (docs/parity-harness.md)")
    out = {r: golden["findings"][r] for r in SOURCES}
    out["dateProbes"] = golden["findings"]["dateProbes"]
    if live:
        fresh = run_ts(REPO, live)
        out.update({r: fresh[r] for r in live})
    return out, {r: ("live" if r in live else f"golden #{SOURCES[r][1]}@{SOURCES[r][2][:8]}") for r in SOURCES}


def diff(a, b, path="$") -> list[str]:
    if isinstance(a, dict) and isinstance(b, dict):
        return [d for k in sorted(set(a) | set(b), key=str) for d in diff(a.get(k, "<missing>"), b.get(k, "<missing>"), f"{path}.{k}")]
    if isinstance(a, list) and isinstance(b, list):
        out = [] if len(a) == len(b) else [f"{path}: length ts={len(a)} py={len(b)}"]
        return out + [d for i, (x, y) in enumerate(zip(a, b)) for d in diff(x, y, f"{path}[{i}]")]
    if isinstance(a, bool) or isinstance(b, bool) or not (isinstance(a, (int, float)) and isinstance(b, (int, float))):
        return [] if a == b and type(a) is type(b) else [f"{path}: ts={json.dumps(a, ensure_ascii=False)[:160]} py={json.dumps(b, ensure_ascii=False)[:160]}"]
    return [] if a == b else [f"{path}: ts={a} py={b}"]


def capture(ts_root: Path) -> None:
    fresh = run_ts(ts_root, list(SOURCES))
    GOLDEN.write_text(json.dumps({"_note": "TS evaluator outputs over parity_cases.json, captured by `parity_check --capture` from the PR heads in SOURCES. Do not hand-edit.",
                                  "casesSha256": cases_sha256(), "heads": {r: {"pr": pr, "sha": sha, "file": f} for r, (f, pr, sha) in SOURCES.items()},
                                  "findings": fresh}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")


def main(argv: list[str]) -> int:
    if argv[:1] == ["--capture"]:
        capture(Path(argv[1]).resolve())
        print(f"captured {GOLDEN}")
        return 0
    cases = json.loads(CASES.read_text(encoding="utf-8"))
    ts, mode = ts_findings()
    py = python_findings(cases)
    bad = 0
    for r in SOURCES:
        d = diff(ts[r], py[r], r)
        bad += bool(d)
        print(f"{r}: {mode[r]}: {'OK' if not d else f'{len(d)} mismatches'}")
        for line in d[:20]:
            print("   ", line)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
