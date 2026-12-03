"""Row 28 offline evaluator: education level and language requirements from explicit statements only.

Reads only bullets under explicit Education, Languages, Requirements/Qualifications and Preferred headings
(extract_description.lift_sections). Title, responsibilities, benefits and prose are never read.
- Education: a degree level named in the bullet (rules mirror src/lib/jobs/educationLanguageRequirements.ts LEVELS).
  "degree" with no level, or a negation ("no degree required"), goes to `ambiguous`, never to a value.
- Language: a language name used as a language (not "German tax law"), in a Languages section or next to a
  proficiency/speaking word. Proficiency is attached only when the bullet names exactly one language and one level.
Output: field -> list of {value, evidence quote, source}, or null + reason "not stated in source".

Usage: python -m scripts.analysis.extract_education [case.json ...]   (default: repo fixtures)
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from scripts.analysis import extract_description as ed

NOT_STATED = "not stated in source"
EDU_HEADINGS = {k: ed.HEADINGS[k] for k in ("education", "languages", "requirements", "preferred")}

# Abbreviations are case-sensitive and may not precede a Capitalised word, so "MS Office" is not a degree.
LEVELS: list[tuple[str, list[re.Pattern[str]]]] = [
    ("high_school", [re.compile(r"\bhigh[- ]school\b|\bsecondary school\b", re.I), re.compile(r"\bGED\b")]),
    ("associate", [re.compile(r"\bassociate(?:['’]s)? degree\b", re.I)]),
    ("bachelor", [re.compile(r"\bbachelor(?:['’]?s\b| of\b| degree\b)|\bundergraduate degree\b", re.I),
                  re.compile(r"\b(?:BSc|BS|BA|B\.S\.|B\.A\.|BEng|B\.Tech|BTech)(?![A-Za-z]|\s+[A-Z])")]),
    ("master", [re.compile(r"\bmaster(?:['’]?s\b| of\b| degree\b)", re.I),
                re.compile(r"\b(?:MSc|MS|MA|MBA|M\.S\.|M\.A\.|MEng|M\.Tech|MTech)(?![A-Za-z]|\s+[A-Z])")]),
    ("doctorate", [re.compile(r"\bdoctorate\b|\bdoctoral\b|\bPh\.?D\b", re.I)]),
]
DEGREE_WORD = re.compile(r"\bdegree\b|\bdiploma\b", re.I)
NEGATED = re.compile(r"\bno (?:\w+ ){0,2}(?:degree|diploma|qualification)s?\b|\bnot (?:required|necessary|needed|mandatory)\b", re.I)

LANGUAGE_NAMES = ["English", "Spanish", "French", "German", "Portuguese", "Italian", "Dutch", "Mandarin", "Chinese", "Cantonese",
                  "Japanese", "Korean", "Hindi", "Arabic", "Russian", "Polish", "Turkish", "Swedish", "Norwegian", "Danish",
                  "Finnish", "Hebrew", "Greek", "Vietnamese", "Thai", "Indonesian", "Malay", "Tagalog", "Bengali", "Urdu",
                  "Tamil", "Telugu", "Marathi", "Gujarati", "Punjabi", "Kannada", "Malayalam", "Czech", "Hungarian",
                  "Romanian", "Ukrainian", "Farsi", "Persian", "Swahili"]
LANGUAGE = re.compile(rf"\b({'|'.join(LANGUAGE_NAMES)})\b(?!-)")
# shortcut: one-word lookahead, not the TS chain rule; "English and German GAAP" counts English. Upgrade by porting LANGUAGE_CHAIN.
USED_AS_LANGUAGE = re.compile(r"^(?:\s*(?:[,.;:()/!]|$)|\s+(?:and|or|is|are|required|preferred|mandatory|essential|desired|a plus|nice|speaker|speakers|language|languages|skills|proficiency|fluency|communication|level|[ABC][12])\b)")
PROFICIENCY = re.compile(r"\b(?:native(?:[- ]level)?|bilingual|fluent|fluency|proficient|proficiency|conversational|basic|intermediate|advanced|business[- ]level|professional working|working knowledge|[ABC][12])\b", re.I)
LANGUAGE_CONTEXT = re.compile(r"\b(?:speak|speaker|speakers|speaking|spoken|written|writing|verbal|language|languages|communication)\b", re.I)


def levels_in(text: str) -> list[str]:
    hits = [(min(m.start() for rx in rxs if (m := rx.search(text))), lvl) for lvl, rxs in LEVELS if any(rx.search(text) for rx in rxs)]
    return [lvl for _, lvl in sorted(hits)]


def languages_in(text: str) -> tuple[list[str], list[str]]:
    """(names used as languages, names used as modifiers), source order, deduped."""
    used, modifiers = [], []
    for m in LANGUAGE.finditer(text):
        target = used if USED_AS_LANGUAGE.match(text[m.end():]) else modifiers
        if m.group(1) not in target:
            target.append(m.group(1))
    return used, modifiers


def extract(record: dict) -> dict:
    out = {"id": record.get("id"), "education": None, "languages": None, "ambiguous": [], "reasons": {}}
    desc = record.get("description")
    sections = ed.lift_sections(ed.clean(desc), EDU_HEADINGS, prose=set())[0] if isinstance(desc, str) and desc.strip() else {}
    education, languages = [], []
    for source, items in sections.items():
        for it in items:
            quote = it["text"]
            ambiguous = lambda field, reason: out["ambiguous"].append({"field": field, "reason": reason, "evidence": quote, "source": source})
            levels = levels_in(quote)
            if source == "education" or levels or (source != "languages" and DEGREE_WORD.search(quote)):
                if NEGATED.search(quote):
                    ambiguous("education", "negated")
                elif levels:
                    education.append({"value": levels, "evidence": quote, "source": source})
                else:
                    ambiguous("education", "no degree level stated")
            used, modifiers = languages_in(quote)
            if source == "education" or not (used or modifiers):
                continue
            proficiencies = [m.group(0) for m in PROFICIENCY.finditer(quote)]
            if source != "languages" and not (proficiencies or LANGUAGE_CONTEXT.search(quote)):
                continue
            if modifiers:
                ambiguous("languages", f"language name used as a modifier: {', '.join(modifiers)}")
            if NEGATED.search(quote):
                ambiguous("languages", "negated")
                continue
            clear = len(used) == 1 and len(proficiencies) == 1
            if proficiencies and used and not clear:
                ambiguous("languages", "proficiency not attributable to one language")
            for lang in used:
                languages.append({"value": lang, "proficiency": proficiencies[0] if clear else None, "evidence": quote, "source": source})
    for field, values in (("education", education), ("languages", languages)):
        if values:
            out[field] = values
        else:
            out["reasons"][field] = NOT_STATED
    return out


def verify(result: dict, record: dict) -> list[str]:
    """Honesty check: each value is named in its evidence quote, and the quote is an explicit section bullet."""
    errors = []
    desc = record.get("description")
    sections = ed.lift_sections(ed.clean(desc), EDU_HEADINGS, prose=set())[0] if isinstance(desc, str) else {}
    for field in ("education", "languages"):
        if result[field] is None:
            if result["reasons"].get(field) != NOT_STATED:
                errors.append(f"{field}: null without reason {NOT_STATED!r}")
            continue
        if not result[field]:
            errors.append(f"{field}: empty list instead of null + reason")
        for v in result[field]:
            if v["evidence"] not in [i["text"] for i in sections.get(v["source"], [])]:
                errors.append(f"{field}: {v['value']!r} evidence is not a bullet under an explicit {v['source']} heading")
            if field == "education" and (not v["value"] or v["value"] != levels_in(v["evidence"])):
                errors.append(f"education: {v['value']!r} not stated in {v['evidence']!r}")
            if field == "languages":
                if v["value"] not in languages_in(v["evidence"])[0]:
                    errors.append(f"languages: {v['value']!r} not stated as a language in {v['evidence']!r}")
                if v["proficiency"] is not None and v["proficiency"].lower() not in v["evidence"].lower():
                    errors.append(f"languages: proficiency {v['proficiency']!r} not in {v['evidence']!r}")
    return errors


def records(paths: list[Path] | None = None):
    if paths:
        for p in paths:
            yield from json.loads(p.read_text(encoding="utf-8"))
        return
    for rid, _, desc in ed.fixture_records():
        if not rid.startswith("case:"):
            yield {"id": rid, "description": desc}
    yield from records([ed.FIXTURES / "extract_education_cases.json"])


def main(argv: list[str]) -> int:
    recs = list(records([Path(a) for a in argv] or None))
    results = [extract(r) for r in recs]
    bad = {r["id"]: e for r, rec in zip(results, recs) if (e := verify(r, rec))}
    print(json.dumps({"results": results, "honesty_errors": bad}, indent=2, ensure_ascii=False))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
