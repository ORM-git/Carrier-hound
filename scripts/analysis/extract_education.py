"""Education + language requirements evaluator (86-list row 28). OFFLINE and UNWIRED.

Reads only bullets under explicit Education / Languages / Requirements / Preferred headings. Emits
field -> value + evidence quote (the whole bullet, verbatim), or {value: null, reason: "not stated in source"}.
A Requirements/Preferred bullet counts for education only if it names a degree level or says degree/diploma, and for
languages only if it names a language with a proficiency or a speaking/writing/language word. Negations and
contradictory cues go to `ambiguous`, never to a value. Nothing comes from title, country, seniority or prose.
Simplified Python mirror of the merged TS contract src/lib/jobs/educationLanguageRequirements.ts (#914).
Design: docs/extract-education.md.

    python scripts/analysis/extract_education.py
"""
from __future__ import annotations

import html
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
VERSION = "row28-extract-education-v1"
NOT_STATED = "not stated in source"

HEADINGS = [
    ("education", r"education(?: requirements)?|educational qualifications"),
    ("languages", r"languages?|language requirements"),
    ("requirements", r"(?:(?:required|minimum|basic|essential) )?(?:qualifications|requirements)|what you(?:'|’)ll need"),
    ("preferred", r"(?:preferred|desired|bonus) (?:qualifications|requirements|skills)|nice.to.haves?"),
]
HEADING_RE = [(s, re.compile(rf"^(?:{p})$", re.I)) for s, p in HEADINGS]
BULLET = re.compile(r"^\s*(?:[-*•●▪◦]|\d+[.)])\s+(.+)$")

# Words are case-insensitive; abbreviations are case-sensitive and may not precede a capitalised word ("MS Office").
LEVELS = [
    ("high_school", [re.compile(r"\bhigh[- ]school\b|\bsecondary school\b", re.I), re.compile(r"\bGED\b")]),
    ("associate", [re.compile(r"\bassociate(?:['’]s)? degree\b", re.I)]),
    ("bachelor", [re.compile(r"\bbachelor(?:['’]?s\b| of\b| degree\b)|\bundergraduate degree\b", re.I),
                  re.compile(r"\b(?:BSc|BS|BA|B\.S\.|B\.A\.|BEng|B\.Tech|BTech)(?![A-Za-z]|\s+[A-Z])")]),
    ("master", [re.compile(r"\bmaster(?:['’]?s\b| of\b| degree\b)", re.I),
                re.compile(r"\b(?:MSc|MS|MA|MBA|M\.S\.|M\.A\.|MEng|M\.Tech|MTech)(?![A-Za-z]|\s+[A-Z])")]),
    ("doctorate", [re.compile(r"\bdoctorate\b|\bdoctoral\b|\bPh\.?D\b", re.I)]),
]
DEGREE_WORD = re.compile(r"\bdegree\b|\bdiploma\b", re.I)
FIELD = re.compile(r"\b(?:degree|diploma|bachelor(?:['’]?s)?|master(?:['’]?s)?|BSc|BS|BA|MSc|MS|MA|Ph\.?D)\b(?: degree)?\s+in\s+([^,.;()]+?)(?=\s+(?:or equivalent|preferred|required|is|are|from|with)\b|[,.;()]|$)", re.I)
EQUIVALENT = re.compile(r"\bor (?:an? )?equivalent\b", re.I)

LANGUAGE_NAMES = ["English", "Spanish", "French", "German", "Portuguese", "Italian", "Dutch", "Mandarin", "Chinese", "Cantonese",
                  "Japanese", "Korean", "Hindi", "Arabic", "Russian", "Polish", "Turkish", "Swedish", "Norwegian", "Danish",
                  "Finnish", "Hebrew", "Greek", "Vietnamese", "Thai", "Indonesian", "Malay", "Tagalog", "Bengali", "Urdu",
                  "Tamil", "Telugu", "Marathi", "Czech", "Hungarian", "Romanian", "Ukrainian", "Persian", "Swahili"]
LANGUAGE = re.compile(rf"\b({'|'.join(LANGUAGE_NAMES)})\b(?!-)")  # case-sensitive; "Spanish-speaking" is not a requirement
PROFICIENCY = re.compile(r"\b(?:native(?:[- ]level)?|bilingual|fluent|fluency|proficient|proficiency|conversational|basic|intermediate|advanced|business[- ]level|professional working|working knowledge|[ABC][12])\b", re.I)
LANGUAGE_CONTEXT = re.compile(r"\b(?:speak|speaker|speaking|spoken|written|writing|verbal|language|languages|communication)\b", re.I)

PREFERRED_CUE = re.compile(r"\b(?:preferred|nice[- ]to[- ]have|a plus|bonus|ideally|desirable|advantage|advantageous)\b", re.I)
REQUIRED_CUE = re.compile(r"\b(?:required|requirement|mandatory|must|essential|minimum)\b", re.I)
NEGATED = re.compile(r"\bno (?:\w+ ){0,2}(?:degree|diploma|qualification)s?\b|\bnot (?:required|necessary|needed|mandatory)\b", re.I)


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


def headed_bullets(description: str | None) -> list[tuple[str, str]]:
    out, current = [], None
    for line in clean_lines(description):
        h = re.sub(r"^#{1,6}\s*|^\*\*|\*\*$", "", line).rstrip(":").strip()
        hit = next((s for s, r in HEADING_RE if r.match(h)), None)
        if hit:
            current = hit
            continue
        m = BULLET.match(line)
        if current and m:
            out.append((current, m.group(1).strip()))
        else:
            current = None  # prose or an unknown heading ends the list
    return out


def levels_in(text: str) -> list[str]:
    hits = [(min(m.start() for m in found), level) for level, res in LEVELS
            if (found := [m for r in res for m in [r.search(text)] if m])]
    return [level for _, level in sorted(hits)]


def bucket_of(text: str, section: str) -> str | None:
    req, pref = bool(REQUIRED_CUE.search(text)), bool(PREFERRED_CUE.search(text))
    if req and pref or (section == "preferred" and req):
        return None
    if section == "preferred" or pref:
        return "preferred"
    if req or section == "requirements":
        return "required"
    return "unspecified"


def evaluate(description: str | None) -> dict:
    education, languages, ambiguous = [], [], []
    for section, quote in headed_bullets(description):
        if section not in ("education", "languages", "requirements", "preferred"):
            continue
        levels = levels_in(quote)
        if section == "education" or levels or (section != "languages" and DEGREE_WORD.search(quote)):
            bucket = bucket_of(quote, section)
            reason = ("negated" if NEGATED.search(quote) else "no degree level or degree word" if not levels and not DEGREE_WORD.search(quote)
                      else "mixed required/preferred cues" if bucket is None
                      else "several levels not joined by or" if len(levels) > 1 and not re.search(r"\bor\b|/", quote) else None)
            if reason:
                ambiguous.append({"field": "education", "reason": reason, "evidence": quote})
            else:
                field = FIELD.search(quote)
                education.append({"levels": levels, "field": field.group(1).strip() if field else None,
                                  "orEquivalent": bool(EQUIVALENT.search(quote)), "bucket": bucket, "evidence": quote})
        names = list(dict.fromkeys(LANGUAGE.findall(quote)))
        profs = [m.group(0) for m in PROFICIENCY.finditer(quote)]
        if section == "languages" or (names and section != "education" and (profs or LANGUAGE_CONTEXT.search(quote))):
            bucket = bucket_of(quote, section)
            reason = ("no language named" if not names else "negated" if NEGATED.search(quote)
                      else "mixed required/preferred cues" if bucket is None else None)
            if reason:
                ambiguous.append({"field": "languages", "reason": reason, "evidence": quote})
                continue
            clear = len(names) == 1 and len(profs) == 1  # a proficiency is attached only when unambiguous
            if profs and not clear:
                ambiguous.append({"field": "languages", "reason": "proficiency not attributable to one language", "evidence": quote})
            languages += [{"language": n, "proficiency": profs[0] if clear else None, "bucket": bucket, "evidence": quote} for n in names]
    cell = lambda items: {"value": items, "evidence": list(dict.fromkeys(i["evidence"] for i in items))} if items else {"value": None, "reason": NOT_STATED}
    return {"version": VERSION, "education": cell(education), "languages": cell(languages), "ambiguous": ambiguous}


def verify(result: dict, description: str | None) -> list[str]:
    """Honesty check: every value is quoted from a headed bullet and its words are in that quote; nulls carry a reason."""
    problems = []
    bullets = {b for _, b in headed_bullets(description)}
    for field in ("education", "languages"):
        cell = result[field]
        if cell["value"] is None:
            if not cell.get("reason"):
                problems.append(f"{field} is null without a reason")
            continue
        if cell["value"] == []:
            problems.append(f"{field} is [] (must be null + reason)")
        for item in cell["value"]:
            ev = item.get("evidence")
            if ev not in bullets:
                problems.append(f"{field} evidence {ev!r} is not a headed bullet in the source")
                continue
            if field == "education" and item["levels"] != levels_in(ev):
                problems.append(f"education levels {item['levels']} are not what {ev!r} states")
            if field == "education" and item["field"] and item["field"] not in ev:
                problems.append(f"field of study {item['field']!r} is not in {ev!r}")
            if field == "languages" and item["language"] not in ev:
                problems.append(f"language {item['language']!r} is not in {ev!r}")
            if field == "languages" and item["proficiency"] and item["proficiency"] not in ev:
                problems.append(f"proficiency {item['proficiency']!r} is not in {ev!r}")
    return problems


def adapter_fixture_descriptions(root: pathlib.Path = ROOT) -> list[tuple[str, str | None]]:
    read = lambda f: json.loads((root / "scripts/fixtures" / f).read_text(encoding="utf-8"))
    out = []
    for f in ("greenhouse-response.json", "python-greenhouse-canary.json"):
        out += [(f"{f}#{j['id']}", j.get("content")) for j in read(f)["jobs"]]
    out += [(f"lever-response.json#{j['id']}", j.get("description") or j.get("descriptionPlain")) for j in read("lever-response.json")]
    out += [(f"ashby-response.json#{j['id']}", j.get("descriptionHtml")) for j in read("ashby-response.json")["jobs"]]
    return out


def coverage(results: list[dict]) -> dict:
    return {"descriptions": len(results),
            "educationStated": sum(r["education"]["value"] is not None for r in results),
            "languagesStated": sum(r["languages"]["value"] is not None for r in results),
            "ambiguous": sum(len(r["ambiguous"]) for r in results)}


def main() -> None:
    cases = json.loads((ROOT / "scripts/fixtures/extract_education_cases.json").read_text(encoding="utf-8"))["cases"]
    for name, docs in (("raw adapter fixtures (scripts/fixtures)", adapter_fixture_descriptions()),
                       ("synthetic cases", [(c["id"], c["description"]) for c in cases])):
        results = [evaluate(d) for _, d in docs]
        print(f"{name} ({VERSION}): {json.dumps(coverage(results))}")
        for (jid, _), r in zip(docs, results):
            if r["education"]["value"] or r["languages"]["value"] or r["ambiguous"]:
                edu = [(e["levels"], e["field"], e["bucket"]) for e in r["education"]["value"] or []]
                lang = [(l["language"], l["proficiency"], l["bucket"]) for l in r["languages"]["value"] or []]
                print(f"  {jid}: education={edu or None} languages={lang or None} ambiguous={[a['reason'] for a in r['ambiguous']]}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
