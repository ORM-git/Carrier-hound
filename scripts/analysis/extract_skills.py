"""Row 27 offline evaluator: normalized required/preferred skills from explicit sources only.

Sources, and the bucket each one states:
- structured fields: `required_skills` -> required, `preferred_skills` -> preferred, `skills` -> unspecified
- explicit headed bullet lists (via extract_description.lift_sections): Requirements/Required skills -> required,
  Preferred/Nice-to-have -> preferred, Skills/Technical skills -> unspecified. Prose anywhere is never read.
A bucket with no source is null with a reason; an empty list means a source exists but names no known skill.
Normalization uses only scripts/fixtures/extract_skills_aliases.json (ids = TS GENUINE_SKILL_ALIASES keys).

Usage: python -m scripts.analysis.extract_skills [case.json ...]   (default: repo fixtures)
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from scripts.analysis import extract_description as ed

ALIASES: dict[str, dict] = {k: v for k, v in json.loads((ed.FIXTURES / "extract_skills_aliases.json").read_text(encoding="utf-8")).items() if not k.startswith("_")}

SKILL_HEADINGS = {
    **{k: ed.HEADINGS[k] for k in ("requirements", "preferred")},
    "required_skills": re.compile(r"^(?:required|must.have) skills$", re.I),
    "skills": re.compile(r"^(?:(?:key|technical|core) )?skills(?: (?:&|and) (?:experience|qualifications))?$", re.I),
}
BUCKET_OF = {"requirements": "required", "required_skills": "required", "preferred": "preferred", "skills": "unspecified",
             "required_skills_field": "required", "preferred_skills_field": "preferred", "skills_field": "unspecified"}
BUCKETS = ("required", "preferred", "unspecified")
PREFERRED_CUE = re.compile(r"\b(?:preferred|nice[- ]to[- ]have|a plus|bonus|ideally|desirable)\b", re.I)
REQUIRED_CUE = re.compile(r"\b(?:required|must|mandatory|essential)\b", re.I)
# shortcut: very short / common-word aliases match only as "GO", "Go", "REST"... so "go" or "rest of" in prose is not a skill; upgrade to context rules if real postings need lowercase.
CASE_SENSITIVE = {"go", "js", "ts", "pg", "py", "rest", "node", "spark"}


def _pattern(alias: str) -> re.Pattern[str]:
    body = re.escape(alias)
    if alias in CASE_SENSITIVE:
        body = "|".join(re.escape(f) for f in {alias.upper(), alias.capitalize()})
        return re.compile(rf"(?<![\w+#.])(?:{body})(?![\w+#])")
    return re.compile(rf"(?<![\w+#.])(?:{body})(?![\w+#])", re.I)


MATCHERS = sorted(((len(a), _pattern(a), sid) for sid, v in ALIASES.items() for a in v["aliases"]), key=lambda t: -t[0])


def find_skills(text: str) -> list[tuple[str, str]]:
    """(canonical id, raw matched text), longest alias first, no overlapping spans."""
    taken: list[tuple[int, int]] = []
    found = []
    for _, rx, sid in MATCHERS:
        for m in rx.finditer(text):
            if any(m.start() < e and s < m.end() for s, e in taken):
                continue
            taken.append(m.span())
            found.append((m.start(), sid, m.group(0)))
    return [(sid, raw) for _, sid, raw in sorted(found)]


def extract(record: dict) -> dict:
    out = {"id": record.get("id"), "status": "not_stated", **{b: None for b in BUCKETS}, "ambiguous": [], "unrecognized": [], "reasons": {}}
    evidence: list[tuple[str, str]] = []  # (source label, text)
    for field in ("required_skills", "preferred_skills", "skills"):
        values = record.get(field)
        if isinstance(values, list):
            evidence += [(f"{field}_field", v) for v in values if isinstance(v, str) and v.strip()]
    desc = record.get("description")
    if isinstance(desc, str) and desc.strip():
        sections, _ = ed.lift_sections(ed.clean(desc), SKILL_HEADINGS, prose=set())
        evidence += [(name, it["text"]) for name, items in sections.items() for it in items]

    stated = {BUCKET_OF[src] for src, _ in evidence}
    for b in BUCKETS:
        if b in stated:
            out[b] = []
        else:
            out["reasons"][b] = f"no explicit {b} skills field or section" if b != "unspecified" else "no skills field or section without a stated level"
    if not evidence:
        out["reasons"] = {"all": "no explicit skills field or skills/requirements section"}
        return out

    for src, text in evidence:
        bucket = BUCKET_OF[src]
        skills = find_skills(text)
        if not skills:
            out["unrecognized"].append({"source": src, "text": text})
            continue
        if not src.endswith("_field") and ((bucket == "required" and PREFERRED_CUE.search(text)) or (bucket == "preferred" and REQUIRED_CUE.search(text))):
            out["ambiguous"].append({"source": src, "text": text, "reason": f"{'preferred' if bucket == 'required' else 'required'} cue inside a {bucket} list"})
            continue
        for sid, raw in skills:
            if sid not in (i["skill"] for i in out[bucket]):
                out[bucket].append({"skill": sid, "display": ALIASES[sid]["display"], "raw": raw, "source": src, "evidence": text})

    both = {i["skill"] for i in out["required"] or []} & {i["skill"] for i in out["preferred"] or []}
    for sid in sorted(both):
        ev = [i for b in ("required", "preferred") for i in out[b] if i["skill"] == sid]
        out["ambiguous"].append({"skill": sid, "reason": "stated as both required and preferred", "evidence": [i["evidence"] for i in ev]})
        for b in ("required", "preferred"):
            out[b] = [i for i in out[b] if i["skill"] != sid]
    out["status"] = "extracted" if any(out[b] for b in BUCKETS) else "not_stated"
    return out


def verify(result: dict, record: dict) -> list[str]:
    """Honesty check: each skill is an alias-table hit inside an explicit source of its own bucket."""
    errors = []
    fields = {f"{f}_field": [v for v in record.get(f) or [] if isinstance(v, str)] for f in ("required_skills", "preferred_skills", "skills")}
    desc = record.get("description")
    sections = ed.lift_sections(ed.clean(desc), SKILL_HEADINGS, prose=set())[0] if isinstance(desc, str) else {}
    for b in BUCKETS:
        if result[b] is None and b not in result["reasons"] and "all" not in result["reasons"]:
            errors.append(f"{b}: null without a reason")
        for it in result[b] or []:
            texts = fields.get(it["source"]) or [i["text"] for i in sections.get(it["source"], [])]
            if it["evidence"] not in texts:
                errors.append(f"{b}: {it['skill']!r} evidence is not an explicit {it['source']} item")
            if BUCKET_OF.get(it["source"]) != b:
                errors.append(f"{b}: {it['skill']!r} from {it['source']} which states {BUCKET_OF.get(it['source'])}")
            if (it["skill"], it["raw"]) not in find_skills(it["evidence"]):
                errors.append(f"{b}: {it['skill']!r} not found via alias table in its evidence")
    return errors


def records(paths: list[Path] | None = None):
    if paths:
        for p in paths:
            yield from json.loads(p.read_text(encoding="utf-8"))
        return
    for rid, _, desc in ed.fixture_records():
        if not rid.startswith("case:"):
            yield {"id": rid, "description": desc}
    yield from records([ed.FIXTURES / "extract_skills_cases.json"])


def main(argv: list[str]) -> int:
    recs = list(records([Path(a) for a in argv] or None))
    results = [extract(r) for r in recs]
    bad = {r["id"]: e for r, rec in zip(results, recs) if (e := verify(r, rec))}
    print(json.dumps({"results": results, "honesty_errors": bad}, indent=2, ensure_ascii=False))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
