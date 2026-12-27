"""Description cleaning + section splitting evaluator (86-list row 26). OFFLINE and UNWIRED.

Reads fixture/snapshot descriptions and reports, per job: markup found (and any residue left after cleaning),
boilerplate lines (cookie / EEO / legal) with the matched string, and sections split ONLY at explicit heading lines.
No heading => unsplit, with a reason. Nothing is inferred from prose keywords, title or employer.
Mirrors the heading discipline of the merged TS contract src/lib/jobs/descriptionSections.ts (#924), plus an
"about" section. Design note: docs/extract-description.md.

    python scripts/analysis/extract_description.py
"""
from __future__ import annotations

import html
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
VERSION = "row26-extract-description-v1"

# A heading is a whole line (after stripping "#", "**" and a trailing ":") that matches one of these exactly.
HEADINGS = {
    "responsibilities": r"(?:(?:key|your|main) )?(?:responsibilities|duties)|what you(?:'|’)ll do",
    "requirements": r"(?:(?:required|minimum|basic|essential) )?(?:qualifications|requirements)|what you(?:'|’)ll need",
    "preferred": r"(?:preferred|desired|nice.to.have|bonus) (?:qualifications|requirements|skills)|nice to have",
    "benefits": r"(?:(?:employee|our) )?(?:benefits|perks)|what we offer",
    "education": r"education(?: requirements)?|educational qualifications",
    "languages": r"languages|language requirements",
    "about": r"about (?:us|the company|the team|the role|the job)|who we are",
}
HEADING_RE = {k: re.compile(rf"^(?:{v})$", re.I) for k, v in HEADINGS.items()}
BULLET = re.compile(r"^\s*(?:[-*•●▪◦]|\d+[.)])\s+(.+)$")
PROSE_SECTIONS = {"about"}  # every other section takes bullets only, so footer prose cannot bleed in

BOILERPLATE = [
    ("cookie", re.compile(r"we use cookies|cookie (?:policy|settings|preferences)|accept (?:all )?cookies", re.I)),
    ("eeo", re.compile(r"equal (?:employment )?opportunity employer|without regard to (?:race|age|sex|religion)|\bEEO\b|affirmative action employer", re.I)),
    ("legal", re.compile(r"e-verify|reasonable accommodations?|privacy (?:notice|policy)|all rights reserved|applicant privacy", re.I)),
]

BLOCK_TAGS = re.compile(r"</?(?:p|div|br|li|ul|ol|h[1-6]|tr|section|article)\b[^>]*>", re.I)
TAG = re.compile(r"<\s*/?\s*([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>")
DROP_BLOCKS = re.compile(r"<(script|style)\b[^>]*>.*?</\1\s*>", re.I | re.S)
ENTITY = re.compile(r"&(?:[a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);")


def clean(raw: str) -> tuple[str, dict]:
    """HTML/entity-decoded plain text, one block per line; plus a report of what markup was there."""
    text = raw
    decoded = 0
    while ENTITY.search(text) and decoded < 3:  # double-escaped feeds ("&lt;p&gt;") need a second pass
        text, decoded = html.unescape(text), decoded + 1
    tags = sorted({m.group(1).lower() for m in TAG.finditer(text)})
    dropped = [m.group(1).lower() for m in DROP_BLOCKS.finditer(text)]
    text = DROP_BLOCKS.sub(" ", text)
    text = re.sub(r"<li\b[^>]*>", "\n- ", text, flags=re.I)
    text = BLOCK_TAGS.sub("\n", text)
    text = TAG.sub("", text)
    text = html.unescape(text).replace(" ", " ")
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in text.splitlines()]
    out = "\n".join(ln for ln in lines if ln)
    residue = sorted(set(re.findall(r"</?[a-zA-Z][^>\n]{0,40}>|&(?:[a-zA-Z]+|#\d+);", out)))
    return out, {"entityPasses": decoded, "tags": tags, "droppedBlocks": dropped, "residue": residue}


def heading_of(line: str) -> str | None:
    h = re.sub(r"^#{1,6}\s*", "", line)
    h = re.sub(r"^\*\*|\*\*$", "", h).rstrip(":").strip()
    return next((k for k, r in HEADING_RE.items() if r.match(h)), None)


def evaluate(raw: object) -> dict:
    """field -> items, each traceable to a cleaned line; unsplit => sections empty + reason."""
    if not isinstance(raw, str) or not raw.strip():
        return {"status": "unsplit", "reason": "empty description", "sections": {}, "headings": [], "boilerplate": [], "markup": None, "text": ""}
    text, markup = clean(raw)
    sections: dict[str, list[str]] = {}
    headings: list[dict] = []
    boiler: list[dict] = []
    current = None
    for n, line in enumerate(text.splitlines(), 1):
        hits = [(kind, m.group(0)) for kind, r in BOILERPLATE for m in [r.search(line)] if m]
        if hits:
            boiler += [{"kind": k, "matched": s, "line": n} for k, s in hits]
            current = None  # boilerplate closes any open section and is never an item
            continue
        found = heading_of(line)
        if found:
            current = found
            headings.append({"section": found, "line": n, "text": line})
            continue
        item = BULLET.match(line)
        if current and (item or current in PROSE_SECTIONS):
            value = (item.group(1) if item else line).strip()
            if value not in sections.setdefault(current, []):
                sections[current].append(value)
        else:
            current = None  # a paragraph or unknown heading ends a list
    sections = {k: v for k, v in sections.items() if v}
    if sections:
        status, reason = "split", None
    elif headings:
        status, reason = "unsplit", "explicit headings found but no list items under them"
    else:
        status, reason = "unsplit", "no explicit heading markers"
    return {"status": status, "reason": reason, "sections": sections, "headings": headings, "boilerplate": boiler, "markup": markup, "text": text}


def verify(result: dict) -> list[str]:
    """Honesty check: every section needs an explicit heading, and every item must appear in the cleaned text."""
    problems = []
    lines = result.get("text", "").splitlines()
    heads = {h["section"] for h in result.get("headings", [])}
    for name, items in result.get("sections", {}).items():
        if name not in heads:
            problems.append(f"section {name!r} has no explicit heading")
        for it in items:
            if not any(it in ln for ln in lines):
                problems.append(f"item {it!r} in {name!r} is not in the source text")
    if result.get("status") == "unsplit" and not result.get("reason"):
        problems.append("unsplit without a reason")
    return problems


def adapter_fixture_descriptions(root: pathlib.Path = ROOT) -> list[tuple[str, str | None]]:
    """(id, description) from the raw adapter fixtures, read as the adapters read them."""
    read = lambda f: json.loads((root / "scripts/fixtures" / f).read_text(encoding="utf-8"))
    out = []
    for f in ("greenhouse-response.json", "python-greenhouse-canary.json"):
        out += [(f"{f}#{j['id']}", j.get("content")) for j in read(f)["jobs"]]
    out += [(f"lever-response.json#{j['id']}", j.get("description") or j.get("descriptionPlain")) for j in read("lever-response.json")]
    out += [(f"ashby-response.json#{j['id']}", j.get("descriptionHtml") or j.get("descriptionPlain")) for j in read("ashby-response.json")["jobs"]]
    return out


def summarize(results: list[dict]) -> dict:
    count = lambda pred: sum(1 for r in results if pred(r))
    by_section: dict[str, int] = {}
    for r in results:
        for k in r["sections"]:
            by_section[k] = by_section.get(k, 0) + 1
    reasons: dict[str, int] = {}
    for r in results:
        if r["reason"]:
            reasons[r["reason"]] = reasons.get(r["reason"], 0) + 1
    return {
        "descriptions": len(results),
        "split": count(lambda r: r["status"] == "split"),
        "unsplit": count(lambda r: r["status"] == "unsplit"),
        "unsplitReasons": reasons,
        "sectionsFound": by_section,
        "withMarkup": count(lambda r: r["markup"] and r["markup"]["tags"]),
        "withDroppedScriptOrStyle": count(lambda r: r["markup"] and r["markup"]["droppedBlocks"]),
        "withResidueAfterCleaning": count(lambda r: r["markup"] and r["markup"]["residue"]),
        "withBoilerplate": count(lambda r: r["boilerplate"]),
    }


def main() -> None:
    cases = json.loads((ROOT / "scripts/fixtures/extract_description_cases.json").read_text(encoding="utf-8"))["cases"]
    for name, docs in (("raw adapter fixtures (scripts/fixtures)", adapter_fixture_descriptions()),
                       ("synthetic cases (scripts/fixtures/extract_description_cases.json)", [(c["id"], c["description"]) for c in cases])):
        results = [evaluate(d) for _, d in docs]
        print(f"{name} ({VERSION}): {json.dumps(summarize(results))}")
        for (jid, _), r in zip(docs, results):
            secs = {k: len(v) for k, v in r["sections"].items()}
            boil = [f"{b['kind']}:{b['matched']!r}" for b in r["boilerplate"]]
            print(f"  {jid}: {r['status']} {secs or ''} {('reason=' + r['reason']) if r['reason'] else ''} {('boilerplate=' + ', '.join(boil)) if boil else ''}".rstrip())


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
