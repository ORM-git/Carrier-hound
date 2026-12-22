"""Normalized required/preferred skills evaluator (86-list row 27). OFFLINE and UNWIRED.

Skills come only from (a) explicit structured skill fields (`skills`, `requiredSkills`, `preferredSkills`) or
(b) bullets under an explicit skills / requirements / preferred heading. Names are normalized through the explicit
alias table scripts/fixtures/extract_skills_alias_table.json (a mirror of the scorer's GENUINE_SKILL_ALIASES).
Required vs preferred is separated ONLY when the source separates them (separate fields, separate headings, or a cue
word in the bullet). A bucket the source never states is null with a reason; nothing is inferred from prose.
Rules follow the merged TS contract src/lib/jobs/skillRequirements.ts (#928), simplified. Design: docs/extract-skills.md.

    python scripts/analysis/extract_skills.py
"""
from __future__ import annotations

import html
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
TABLE_PATH = ROOT / "scripts/fixtures/extract_skills_alias_table.json"
NOT_STATED = "not stated in source"

HEADINGS = [  # (bucket, whole-line heading pattern)
    ("required", r"(?:(?:required|minimum|basic|essential) )?(?:qualifications|requirements)|required skills|what you(?:'|’)ll need|must have"),
    ("preferred", r"(?:preferred|desired|bonus) (?:qualifications|requirements|skills)|nice.to.haves?"),
    ("unspecified", r"(?:technical |key )?skills|tech(?:nology)? stack|technologies|tools"),
]
HEADING_RE = [(b, re.compile(rf"^(?:{p})$", re.I)) for b, p in HEADINGS]
BULLET = re.compile(r"^\s*(?:[-*•●▪◦]|\d+[.)])\s+(.+)$")
PREFERRED_CUE = re.compile(r"\b(?:preferred|nice[- ]to[- ]have|a plus|bonus|ideally|desirable|advantageous)\b", re.I)
REQUIRED_CUE = re.compile(r"\b(?:required|mandatory|must|essential)\b", re.I)
NEGATED = re.compile(r"\bnot (?:required|necessary|needed|mandatory)\b|\b(?:do|does) not need\b|\bno need\b", re.I)
ALTERNATIVE = re.compile(r"\bor\b|\beither\b|\bone of\b", re.I)
STRUCTURED = {"requiredSkills": "required", "preferredSkills": "preferred", "skills": "unspecified"}


def load_table(path: pathlib.Path = TABLE_PATH) -> dict:
    t = json.loads(path.read_text(encoding="utf-8"))
    by_alias = {a: s for s in t["skills"] for a in s["aliases"]}
    patterns = []
    for alias in sorted(by_alias, key=len, reverse=True):  # longest first: "react native" before "react"
        if alias in t["excludedInText"]:
            continue
        exact = t["caseSensitiveInText"].get(alias)
        body = re.escape(exact or alias)
        # Lookarounds stop "JavaScript" matching "java" and "Go-getter" matching "go".
        patterns.append((by_alias[alias], re.compile(rf"(?<![A-Za-z0-9+#.]){body}(?![A-Za-z0-9+#]|-[a-z])", 0 if exact else re.I)))
    return {**t, "byAlias": by_alias, "patterns": patterns}


def clean_lines(raw: str | None) -> list[str]:
    text = raw or ""
    for _ in range(3):  # double-escaped feeds
        if not re.search(r"&(?:[a-zA-Z]+|#\d+);", text):
            break
        text = html.unescape(text)
    text = re.sub(r"<(script|style)\b[^>]*>.*?</\1\s*>", " ", text, flags=re.I | re.S)
    text = re.sub(r"<li\b[^>]*>", "\n- ", text, flags=re.I)
    text = re.sub(r"</?(?:p|div|br|li|ul|ol|h[1-6])\b[^>]*>", "\n", text, flags=re.I)
    text = html.unescape(re.sub(r"<[^>]+>", "", text))
    return [re.sub(r"\s+", " ", ln).strip() for ln in text.splitlines() if ln.strip()]


def section_bullets(description: str | None) -> list[tuple[str, str, str]]:
    """(bucket, heading, bullet) for bullets directly under an explicit heading line."""
    out, current = [], None
    for line in clean_lines(description):
        h = re.sub(r"^#{1,6}\s*|^\*\*|\*\*$", "", line).rstrip(":").strip()
        hit = next(((b, h) for b, r in HEADING_RE if r.match(h)), None)
        if hit:
            current = hit
            continue
        m = BULLET.match(line)
        if current and m:
            out.append((current[0], current[1], m.group(1).strip()))
        else:
            current = None  # prose or an unknown heading ends the list
    return out


def match_skills(text: str, table: dict) -> list[tuple[dict, str]]:
    taken: list[tuple[int, int]] = []
    found = []
    for skill, rx in table["patterns"]:
        for m in rx.finditer(text):
            if any(m.start() < e and s < m.end() for s, e in taken):
                continue
            taken.append((m.start(), m.end()))
            if all(skill["id"] != f[1]["id"] for f in found):
                found.append((m.start(), skill, m.group(0)))
    return [(skill, raw) for _, skill, raw in sorted(found, key=lambda f: f[0])]  # text order


def evaluate(job: dict, table: dict) -> dict:
    buckets: dict[str, list | None] = {"required": None, "preferred": None, "unspecified": None}
    ambiguous: list[dict] = []
    unrecognized: list[str] = []

    def add(bucket: str, skill: dict, raw: str, evidence: str, provenance: str) -> None:
        lst = buckets[bucket] if buckets[bucket] is not None else []
        if all(e["id"] != skill["id"] for e in lst):
            lst.append({"skill": skill["name"], "id": skill["id"], "raw": raw, "evidence": evidence, "provenance": provenance})
        buckets[bucket] = lst

    for field, bucket in STRUCTURED.items():
        values = job.get(field)
        if not isinstance(values, list):
            continue
        buckets[bucket] = buckets[bucket] or []  # the source states this bucket, even if nothing in it is recognized
        for v in values:
            skill = table["byAlias"].get(str(v).strip().lower()) if isinstance(v, str) else None
            if skill:
                add(bucket, skill, v, f"{field}: {v}", f"structured:{field}")
            else:
                unrecognized.append(f"{field}: {v}")

    for section, heading, bullet in section_bullets(job.get("description")):
        found = match_skills(bullet, table)
        if not found:
            continue
        req, pref = bool(REQUIRED_CUE.search(bullet)), bool(PREFERRED_CUE.search(bullet))
        if NEGATED.search(bullet):
            ambiguous.append({"text": bullet, "reason": "negated", "skills": [s["name"] for s, _ in found]})
            continue
        if ALTERNATIVE.search(bullet):  # "Go or Rust": any one of, never a requirement of each
            ambiguous.append({"text": bullet, "reason": "alternatives (any one of)", "skills": [s["name"] for s, _ in found]})
            continue
        if req and pref or (section == "preferred" and req):
            ambiguous.append({"text": bullet, "reason": "mixed required/preferred cues", "skills": [s["name"] for s, _ in found]})
            continue
        bucket = "preferred" if pref else "required" if req else section
        for skill, raw in found:
            add(bucket, skill, raw, bullet, f"section:{heading}")

    recognized = [e for b in buckets.values() if b for e in b]
    has_source = any(isinstance(job.get(f), list) for f in STRUCTURED) or bool(section_bullets(job.get("description")))
    if not recognized:
        reason = (f"skill sources present but no skill in {table['version']}" if has_source or ambiguous
                  else "no skills field or skills/requirements section in source")
        return {"version": table["version"], "status": "not_stated", "reason": reason, "required": None, "preferred": None,
                "unspecified": None, "bucketReasons": {b: reason for b in buckets}, "ambiguous": ambiguous, "unrecognizedStructured": unrecognized}
    return {"version": table["version"], "status": "extracted", "reason": None, **buckets,
            "bucketReasons": {b: NOT_STATED for b, v in buckets.items() if v is None},
            "ambiguous": ambiguous, "unrecognizedStructured": unrecognized}


def verify(result: dict, job: dict, table: dict) -> list[str]:
    """Honesty check: every skill traces to a structured value or a headed bullet, through a table alias."""
    problems = []
    bullets = {b for _, _, b in section_bullets(job.get("description"))}
    structured = {f"{f}: {v}" for f in STRUCTURED if isinstance(job.get(f), list) for v in job[f]}
    stated = {b for f, b in STRUCTURED.items() if isinstance(job.get(f), list)} | {b for b, _, _ in section_bullets(job.get("description"))}
    for bucket in ("required", "preferred", "unspecified"):
        items = result.get(bucket)
        if items == [] and bucket not in stated:
            problems.append(f"{bucket} is [] but the source never states that bucket (must be null + reason)")
        if items is None:
            if not result.get("bucketReasons", {}).get(bucket):
                problems.append(f"{bucket} is null without a reason")
            continue
        for e in items:
            if e["evidence"] not in bullets | structured:
                problems.append(f"{e['skill']!r} evidence is not a headed bullet or structured value")
            if e["raw"].lower() not in e["evidence"].lower():
                problems.append(f"{e['skill']!r} raw text {e['raw']!r} is not in its evidence")
            if table["byAlias"].get(e["raw"].lower(), {}).get("id") != e["id"]:
                problems.append(f"{e['skill']!r} is not reached by alias {e['raw']!r}")
    if result.get("status") == "not_stated" and not result.get("reason"):
        problems.append("not_stated without a reason")
    return problems


def adapter_fixture_jobs(root: pathlib.Path = ROOT) -> list[dict]:
    read = lambda f: json.loads((root / "scripts/fixtures" / f).read_text(encoding="utf-8"))
    jobs = []
    for f in ("greenhouse-response.json", "python-greenhouse-canary.json"):
        jobs += [{"id": f"{f}#{j['id']}", "description": j.get("content")} for j in read(f)["jobs"]]
    jobs += [{"id": f"lever-response.json#{j['id']}", "description": j.get("description") or j.get("descriptionPlain")} for j in read("lever-response.json")]
    jobs += [{"id": f"ashby-response.json#{j['id']}", "description": j.get("descriptionHtml")} for j in read("ashby-response.json")["jobs"]]
    return jobs  # no repo fixture carries a structured skills field


def coverage(results: list[dict]) -> dict:
    n = lambda b: sum(1 for r in results if r[b])
    return {"jobs": len(results), "extracted": sum(r["status"] == "extracted" for r in results),
            "notStated": sum(r["status"] == "not_stated" for r in results),
            "withRequired": n("required"), "withPreferred": n("preferred"), "withUnspecified": n("unspecified"),
            "ambiguousClauses": sum(len(r["ambiguous"]) for r in results),
            "unrecognizedStructured": sum(len(r["unrecognizedStructured"]) for r in results)}


def main() -> None:
    table = load_table()
    cases = json.loads((ROOT / "scripts/fixtures/extract_skills_cases.json").read_text(encoding="utf-8"))["cases"]
    for name, jobs in (("raw adapter fixtures (scripts/fixtures)", adapter_fixture_jobs()), ("synthetic cases", cases)):
        results = [evaluate(j, table) for j in jobs]
        print(f"{name} ({table['version']}): {json.dumps(coverage(results))}")
        for j, r in zip(jobs, results):
            if r["status"] == "extracted":
                parts = {b: [e["skill"] for e in r[b]] for b in ("required", "preferred", "unspecified") if r[b] is not None}
                print(f"  {j['id']}: {parts} ambiguous={len(r['ambiguous'])}")
            else:
                print(f"  {j['id']}: null ({r['reason']})")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
