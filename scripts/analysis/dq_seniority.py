"""Row 16 seniority level + years-of-experience evaluator (Pack 5 A-3). OFFLINE, read-only.

Explicit statements only, never inferred from salary, company or anything else:
  - level from the TITLE: leading seniority tokens / trailing level tokens, using row 24's token lists (#1073,
    scripts/analysis/title-occupation-map.v1.json, READ only; a pinned copy with provenance is used until #1073 merges)
    and the same positional rule (leading tokens from seniorityLeading, trailing from seniorityTrailing);
  - level from the DESCRIPTION: only the explicit level phrases main's experienceLevels.ts LEVEL_ALIASES already
    accepts ("entry level", "mid-level", "senior level", "new grad", "internship");
  - years: main's merged extractYearsEvidence (src/lib/jobs/requiredYears.ts) run through tsx, evidence included.
Absent => null + "not stated in source". Conflicts (title Junior vs 10+ years, title vs description level) are
flagged with both evidences and never resolved. Levels use main's CANONICAL_EXPERIENCE_LEVELS scale.
Design note: docs/dq-seniority.md.

    python scripts/analysis/dq_seniority.py     # report over scripts/fixtures/dq_seniority_cases.json + repo corpus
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
CASES = ROOT / "scripts" / "fixtures" / "dq_seniority_cases.json"
TOKENS_PINNED = ROOT / "scripts" / "fixtures" / "dq_seniority_tokens.json"
TOKENS_ROW24 = ROOT / "scripts" / "analysis" / "title-occupation-map.v1.json"  # present once #1073 merges
YEARS_TS = ROOT / "src" / "lib" / "jobs" / "requiredYears.ts"

LEVELS = ["intern", "entry", "mid", "senior", "lead", "director"]  # = CANONICAL_EXPERIENCE_LEVELS (experienceLevels.ts)
# Title token -> level. Each value cites where main already says so; tokens with no source mapping stay unmapped.
TOKEN_LEVEL = {
    "intern": "intern",       # LEVEL_ALIASES intern
    "junior": "entry",        # LEVEL_ALIASES junior; ENTRY_KEYWORDS
    "jr": "entry",            # abbreviation of junior (row 24 lists both)
    "associate": "entry",     # ENTRY_KEYWORDS associate
    "entry-level": "entry",   # LEVEL_ALIASES entry-level
    "mid": "mid",             # LEVEL_ALIASES mid
    "mid-level": "mid",       # LEVEL_ALIASES mid-level
    "senior": "senior",       # LEVEL_ALIASES senior; SENIOR_KEYWORDS
    "sr": "senior",           # SENIOR_KEYWORDS "sr."
    "lead": "lead",           # LEVEL_ALIASES lead; LEAD_KEYWORDS
    "staff": "lead",          # LEVEL_ALIASES staff; LEAD_KEYWORDS
    "principal": "lead",      # LEAD_KEYWORDS principal; label "Staff / Principal / Lead"
}
# "graduate" and the trailing level tokens (I, II, L3, ...) have no agreed level: reported as evidence, level null.
DESC_PHRASES = [("intern", r"\binternship\b|\bnew grads?\b"), ("entry", r"\bentry[- ]level\b"),
                ("mid", r"\bmid[- ]level\b"), ("senior", r"\bsenior[- ]level\b")]
# Conflict rules (documented config): a title level vs the stated minimum / maximum years.
CONFLICT = {"junior_max_min_years": 5,   # intern/entry title with min years >= 5
            "senior_min_max_years": 2}   # senior/lead/director title with an upper bound <= 2 years

_DRIVER = """
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
const mod = await import(pathToFileURL(process.env.DQ_YEARS!).href);
const texts = JSON.parse(readFileSync(process.env.DQ_INPUT!, "utf8"));
process.stdout.write(JSON.stringify(texts.map((t: string | null) => mod.extractYearsEvidence(t))));
"""


def tokens_source() -> dict:
    """Row 24's token lists: the real file when #1073 is in the checkout, else the pinned copy."""
    if TOKENS_ROW24.exists():
        m = json.loads(TOKENS_ROW24.read_text(encoding="utf-8"))
        return {"seniorityLeading": m["seniorityLeading"], "seniorityTrailing": m["seniorityTrailing"], "from": str(TOKENS_ROW24.relative_to(ROOT))}
    p = json.loads(TOKENS_PINNED.read_text(encoding="utf-8"))
    return {"seniorityLeading": p["seniorityLeading"], "seniorityTrailing": p["seniorityTrailing"], "from": f"pinned copy of #1073 @ {p['provenance']['head']}"}


def tsx_bin() -> pathlib.Path | None:
    if os.environ.get("DQ_TSX"):
        return pathlib.Path(os.environ["DQ_TSX"])
    for name in ("tsx.cmd", "tsx"):
        p = ROOT / "node_modules" / ".bin" / name
        if p.exists():
            return p
    return None


def years_batch(texts: list[str | None]) -> list[dict]:
    tsx = tsx_bin()
    if tsx is None:
        raise RuntimeError("tsx not found: run npm ci, or set DQ_TSX to a tsx binary")
    with tempfile.TemporaryDirectory() as tmp:
        drv, inp = pathlib.Path(tmp) / "dq-years-driver.mts", pathlib.Path(tmp) / "input.json"
        drv.write_text(_DRIVER, encoding="utf-8")
        inp.write_text(json.dumps(texts), encoding="utf-8")
        env = {**os.environ, "TZ": "UTC", "DQ_YEARS": str(YEARS_TS), "DQ_INPUT": str(inp)}
        proc = subprocess.run([str(tsx), "--tsconfig", str(ROOT / "tsconfig.json"), str(drv)], cwd=str(ROOT), env=env,
                              capture_output=True, text=True, encoding="utf-8", timeout=600)
    if proc.returncode != 0:
        raise RuntimeError(f"years driver failed:\n{proc.stderr[-4000:]}")
    return json.loads(proc.stdout)


def _title_tokens(title: str) -> list[str]:
    t = re.sub(r"\s*[(\[{][^)\]}]*[)\]}]", " ", title)  # bracketed parts are not the title core (row 24 rule)
    return [w.strip(".-") for w in re.split(r"[^\w.\-]+", t.lower()) if w.strip(".-")]


def title_level(title, toks: dict) -> list[dict]:
    if not isinstance(title, str) or not title.strip():
        return []
    words = _title_tokens(title)
    lead, trail = set(toks["seniorityLeading"]), set(toks["seniorityTrailing"])
    found = []
    while len(words) > 1 and words[0] in lead:
        found.append(words.pop(0))
    while len(words) > 1 and words[-1] in trail:
        found.append(words.pop())
    return [{"token": w, "level": TOKEN_LEVEL.get(w), "field": "title", "quote": title} for w in found]


def desc_levels(desc) -> list[dict]:
    if not isinstance(desc, str):
        return []
    out = []
    for level, rx in DESC_PHRASES:
        for m in re.finditer(rx, desc, re.I):
            out.append({"token": m.group(0), "level": level, "field": "description", "quote": _sentence(desc, m.start())})
    return out


def _sentence(text: str, at: int) -> str:
    start = max(text.rfind(c, 0, at) for c in ".!?\n") + 1
    ends = [i for i in (text.find(c, at) for c in ".!?\n") if i != -1]
    return text[start:(min(ends) + 1 if ends else len(text))].strip()


def evaluate(rec: dict, years: dict, toks: dict) -> dict:
    flags = []
    t_items, d_items = title_level(rec.get("title"), toks), desc_levels(rec.get("description"))
    t_levels = sorted({i["level"] for i in t_items if i["level"]}, key=LEVELS.index)
    d_levels = sorted({i["level"] for i in d_items}, key=LEVELS.index)
    unmapped = [i["token"] for i in t_items if not i["level"]]

    if len(t_levels) > 1:
        flags.append({"code": "multiple_title_levels", "reason": "the title states more than one level", "evidence": {"title": rec.get("title"), "levels": t_levels}})
    if t_levels and d_levels and set(t_levels) != set(d_levels):
        flags.append({"code": "title_vs_description_level", "reason": "title and description state different levels",
                      "evidence": {"title": t_levels, "description": d_levels, "quotes": [i["quote"] for i in d_items]}})
    candidates = sorted(set(t_levels) | set(d_levels), key=LEVELS.index)
    if len(candidates) == 1:
        level = {"value": candidates[0], "evidence": [i for i in t_items + d_items if i["level"]], "reason": None}
    elif candidates:
        level = {"value": None, "candidates": candidates, "evidence": [i for i in t_items + d_items if i["level"]], "reason": "conflicting statements"}
    else:
        level = {"value": None, "evidence": [], "reason": "not stated in source" if not unmapped else f"level token {unmapped} has no agreed level"}
    if unmapped:
        level["unmappedTokens"] = unmapped

    b = years.get("bounds")
    ev = years.get("evidence") or []
    if b:
        yrs = {"min": b["min_experience_years"], "max": b["max_experience_years"],
               "evidence": [{"field": "description", "quote": e["text"], "matched": e["match"]} for e in ev if e["status"] == "requirement"], "reason": None}
    else:
        statuses = sorted({e["status"] for e in ev if e["status"] != "not_experience"})
        yrs = {"min": None, "max": None, "evidence": [{"field": "description", "quote": e["text"], "matched": e["match"], "status": e["status"]} for e in ev if e["status"] != "not_experience"],
               "reason": "not stated in source" if not statuses else f"years statement not usable: {', '.join(statuses)}"}

    junior = [l for l in t_levels if l in ("intern", "entry")]
    senior = [l for l in t_levels if l in ("senior", "lead", "director")]
    if junior and yrs["min"] is not None and yrs["min"] >= CONFLICT["junior_max_min_years"]:
        flags.append({"code": "junior_title_vs_years", "reason": f"{junior[0]} title but at least {yrs['min']} years required",
                      "evidence": {"title": rec.get("title"), "min_years": yrs["min"], "quote": yrs["evidence"][0]["quote"]}})
    if senior and yrs["max"] is not None and yrs["max"] <= CONFLICT["senior_min_max_years"]:
        flags.append({"code": "senior_title_vs_years", "reason": f"{senior[0]} title but at most {yrs['max']} years",
                      "evidence": {"title": rec.get("title"), "max_years": yrs["max"], "quote": yrs["evidence"][0]["quote"]}})
    return {"id": rec.get("id"), "level": level, "years": yrs, "flags": flags}


def honesty_violations(rec: dict, out: dict) -> list[str]:
    """Values must be backed by a verbatim quote from the title/description; absent values must say why."""
    text = {"title": rec.get("title") or "", "description": rec.get("description") or ""}
    bad = []
    lv = out["level"]
    if lv["value"] is not None:
        backing = [e for e in lv["evidence"] if e["level"] == lv["value"]]
        if not backing or any(e["quote"] not in text[e["field"]] or e["token"].lower() not in e["quote"].lower() for e in backing):
            bad.append(f"level {lv['value']!r} has no verbatim title/description evidence")
    elif not lv.get("reason"):
        bad.append("null level without a reason")
    y = out["years"]
    if y["min"] is not None or y["max"] is not None:
        if not y["evidence"] or any(e["quote"] not in text["description"] or e["matched"] not in e["quote"] for e in y["evidence"]):
            bad.append("years value has no verbatim description evidence")
        if not any(str(v) in e["matched"] for e in y["evidence"] for v in (y["min"], y["max"]) if v is not None):
            bad.append(f"years {y['min']}-{y['max']} not found in the quoted match")
    elif not y.get("reason"):
        bad.append("null years without a reason")
    return bad


def load_cases() -> list[dict]:
    return json.loads(CASES.read_text(encoding="utf-8"))["cases"]


def corpus_records() -> list[dict]:
    """Repo corpus: the synthetic ranking fixture's jobs (title + description)."""
    return json.loads((ROOT / "scripts/eval/ranking/synthetic-v1.json").read_text(encoding="utf-8"))["jobs"]


def run(records: list[dict]) -> list[dict]:
    toks = tokens_source()
    return [evaluate(r, y, toks) for r, y in zip(records, years_batch([r.get("description") for r in records]))]


def summarize(outs: list[dict]) -> dict:
    levels, flags = {}, {}
    for o in outs:
        k = o["level"]["value"] or ("conflicting" if o["level"].get("candidates") else "null")
        levels[k] = levels.get(k, 0) + 1
        for f in o["flags"]:
            flags[f["code"]] = flags.get(f["code"], 0) + 1
    return {"records": len(outs), "level": dict(sorted(levels.items())), "years_stated": sum(o["years"]["min"] is not None or o["years"]["max"] is not None for o in outs),
            "flags": dict(sorted(flags.items()))}


def report() -> dict:
    return {"tokens_from": tokens_source()["from"], "fixture_cases": summarize(run([c["record"] for c in load_cases()])),
            "repo_corpus": summarize(run(corpus_records()))}


if __name__ == "__main__":
    print(json.dumps(report(), indent=2))
    sys.exit(0)
