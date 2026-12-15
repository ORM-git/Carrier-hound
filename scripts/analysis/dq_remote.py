"""Row 19 remote-allowed countries / regions / timezones data-quality evaluator (Pack 5 A-2). OFFLINE, read-only.

The extraction itself is NOT re-implemented: it runs main's merged extractor
`src/lib/jobs/remoteEligibilityDetails.ts` (extractRemoteEligibilityDetails, explicit statements only, every item with
its quote) through tsx, in one batch. This script adds the data-quality layer on top:
  - one output per job: allowed countries / regions / timezones, each with its evidence quote;
  - regions (EMEA, APAC, ...) are reported as REGIONS and never expanded into countries (docs/dq-remote.md has the
    proposed explicit table format; it is not applied here);
  - nothing stated (bare "Remote", plain city) => status "unknown", value null, reason "scope not stated";
  - flags: conflicting statements (from the extractor), and stored remote fields that disagree with the text.
Design note: docs/dq-remote.md.

    python scripts/analysis/dq_remote.py      # report over scripts/fixtures/dq_remote_cases.json + repo corpus
"""
from __future__ import annotations

import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
CASES = ROOT / "scripts" / "fixtures" / "dq_remote_cases.json"
EXTRACTOR = ROOT / "src" / "lib" / "jobs" / "remoteEligibilityDetails.ts"

# Honesty-check vocabularies, mirroring the extractor's own worldwide / region wording (read from the .ts, not imported).
WORLDWIDE_WORDS = re.compile(r"worldwide|anywhere|global|all regions|all time ?zones|any country", re.I)
REGION_WORDS = re.compile(r"\b(EMEA|APAC|LATAM|EU|DACH|ANZ|North America|South America|Latin America|Americas|European Union|"
                          r"Europe|Asia Pacific|Asia|Africa|Middle East|Nordics|Oceania)\b", re.I)

_DRIVER = """
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
const mod = await import(pathToFileURL(process.env.DQ_EXTRACTOR!).href);
const inputs = JSON.parse(readFileSync(process.env.DQ_INPUT!, "utf8"));
process.stdout.write(JSON.stringify(inputs.map((i: any) => mod.extractRemoteEligibilityDetails({ location: i.location ?? null, description: i.description ?? null }))));
"""


def tsx_bin() -> pathlib.Path | None:
    if os.environ.get("DQ_TSX"):
        return pathlib.Path(os.environ["DQ_TSX"])
    for name in ("tsx.cmd", "tsx"):
        p = ROOT / "node_modules" / ".bin" / name
        if p.exists():
            return p
    return None


def extract_batch(records: list[dict]) -> list[dict]:
    """Run main's TS extractor over every record in one tsx process."""
    tsx = tsx_bin()
    if tsx is None:
        raise RuntimeError("tsx not found: run npm ci, or set DQ_TSX to a tsx binary")
    with tempfile.TemporaryDirectory() as tmp:
        drv, inp = pathlib.Path(tmp) / "dq-remote-driver.mts", pathlib.Path(tmp) / "input.json"
        drv.write_text(_DRIVER, encoding="utf-8")
        inp.write_text(json.dumps([{"location": r.get("location"), "description": r.get("description")} for r in records]), encoding="utf-8")
        env = {**os.environ, "TZ": "UTC", "DQ_EXTRACTOR": str(EXTRACTOR), "DQ_INPUT": str(inp)}
        proc = subprocess.run([str(tsx), "--tsconfig", str(ROOT / "tsconfig.json"), str(drv)], cwd=str(ROOT), env=env,
                              capture_output=True, text=True, encoding="utf-8", timeout=600)
    if proc.returncode != 0:
        raise RuntimeError(f"extractor driver failed:\n{proc.stderr[-4000:]}")
    return json.loads(proc.stdout)


def _quote(ev: dict) -> dict:
    return {"field": ev["sourceField"], "quote": ev["sourceText"], "matched": ev["matched"]}


def evaluate(rec: dict, details: dict) -> dict:
    """Data-quality view of one record given main's extractor output for it."""
    countries = [{"code": c["code"], **_quote(c["evidence"])} for c in details["allowedCountries"]]
    regions = [{"region": a["evidence"]["matched"], **_quote(a["evidence"])} for a in details["ambiguous"] if a["reason"] == "region"]
    timezones = [{k: v for k, v in t.items() if k != "evidence"} | _quote(t["evidence"]) for t in details["timezones"]]
    worldwide = [_quote(e) for e in details["worldwide"]]
    ambiguous = [{"reason": a["reason"], **_quote(a["evidence"])} for a in details["ambiguous"] if a["reason"] != "region"]
    flags = []
    for c in details["conflicts"]:
        flags.append({"code": f"conflicting_{c['domain']}", "reason": f"source statements disagree on {c['domain']}",
                      "evidence": [_quote(e) for e in c["evidence"]]})

    stated = bool(countries or regions or timezones or worldwide)
    if details["scope"] == "conflicting" or flags:
        status = "conflicting"
    elif countries:
        status = "countries"
    elif worldwide:
        status = "worldwide"
    elif regions:
        status = "regions"
    elif timezones:
        status = "timezones_only"
    else:
        status = "unknown"

    # Stored fields vs text (report only; neither side is corrected).
    elig = (rec.get("remote_eligibility") or "").strip().lower()
    if elig == "worldwide" and (countries or regions):
        flags.append({"code": "stored_worldwide_but_text_restricts", "reason": "remote_eligibility is worldwide but the text names countries/regions",
                      "evidence": {"remote_eligibility": rec.get("remote_eligibility"), "countries": [c["code"] for c in countries], "regions": [r["region"] for r in regions]}})
    if elig == "country_restricted" and worldwide and not countries:
        flags.append({"code": "stored_restricted_but_text_worldwide", "reason": "remote_eligibility is country_restricted but the text says worldwide",
                      "evidence": {"remote_eligibility": rec.get("remote_eligibility"), "worldwide": [w["matched"] for w in worldwide]}})
    if rec.get("remote") is False and (worldwide or countries) and any(e["field"] == "location" for e in worldwide + countries):
        flags.append({"code": "stored_not_remote_but_location_remote", "reason": "remote is false but the location field is a remote label",
                      "evidence": {"remote": False, "location": rec.get("location")}})

    return {
        "id": rec.get("id"),
        "status": status,
        "countries": countries or None,
        "regions": regions or None,
        "timezones": timezones or None,
        "worldwide": worldwide or None,
        "ambiguous": ambiguous,
        "reason": None if stated else "scope not stated",
        "flags": flags,
    }


def honesty_violations(rec: dict, out: dict) -> list[str]:
    """Every reported quote must appear verbatim in the record's location or description."""
    text = {"location": rec.get("location") or "", "description": rec.get("description") or ""}
    bad = []
    for key in ("countries", "regions", "timezones", "worldwide"):
        for item in out[key] or []:
            if item["quote"] not in text[item["field"]] or item["matched"] not in item["quote"]:
                bad.append(f"{key} item {item.get('code') or item.get('region') or item['matched']!r} has no verbatim source quote")
    for item in out["worldwide"] or []:  # "Remote" alone is never worldwide
        if not WORLDWIDE_WORDS.search(item["matched"]):
            bad.append(f"worldwide from {item['matched']!r}, which is not a worldwide statement")
    for item in out["countries"] or []:  # regions are never expanded into countries
        if REGION_WORDS.search(item["matched"]):
            bad.append(f"country {item['code']} derived from region text {item['matched']!r}")
    if out["status"] == "unknown" and (out["reason"] != "scope not stated" or any(out[k] for k in ("countries", "regions", "timezones", "worldwide"))):
        bad.append("unknown status must carry null values and reason 'scope not stated'")
    return bad


def load_cases() -> list[dict]:
    return json.loads(CASES.read_text(encoding="utf-8"))["cases"]


def corpus_records() -> list[dict]:
    """Repo corpus: the synthetic ranking fixture's jobs (location, description, stored remote fields)."""
    return json.loads((ROOT / "scripts/eval/ranking/synthetic-v1.json").read_text(encoding="utf-8"))["jobs"]


def run(records: list[dict]) -> list[dict]:
    return [evaluate(r, d) for r, d in zip(records, extract_batch(records))]


def summarize(outs: list[dict]) -> dict:
    status, flags = {}, {}
    for o in outs:
        status[o["status"]] = status.get(o["status"], 0) + 1
        for f in o["flags"]:
            flags[f["code"]] = flags.get(f["code"], 0) + 1
    return {"records": len(outs), "status": dict(sorted(status.items())), "flags": dict(sorted(flags.items()))}


def report() -> dict:
    return {"fixture_cases": summarize(run([c["record"] for c in load_cases()])), "repo_corpus": summarize(run(corpus_records()))}


if __name__ == "__main__":
    print(json.dumps(report(), indent=2))
    sys.exit(0)
