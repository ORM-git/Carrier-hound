"""Row 26 offline evaluator: description markup residue, boilerplate, and explicit-heading section split.

Reads repo fixtures only (no network, no DB, no adapter code). Reports; never rewrites a posting.

Honesty rules:
- A section exists only under an explicit recognised heading line. Heading regexes mirror
  `src/lib/jobs/descriptionSections.ts` (`headings`) plus `about`, which that module does not have.
- Responsibilities/requirements/... lift only bullets under the heading, like the TS parser; `about` also keeps
  prose lines, because about-sections are prose. A paragraph or unknown heading closes a bullet list.
- No headings => `split: "unsplit"` with a reason; nothing is guessed from keywords.
- Boilerplate is reported with the exact matched string and line; it is never assigned to a section.

Usage: python -m scripts.analysis.extract_description [case.json ...]   (default: repo fixtures)
"""
from __future__ import annotations

import html
import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
FIXTURES = REPO / "scripts" / "fixtures"

HEADINGS: dict[str, re.Pattern[str]] = {
    "responsibilities": re.compile(r"^(?:(?:(?:key|your|main) )?(?:responsibilities|duties)|what you(?:'|’)ll do)$", re.I),
    "requirements": re.compile(r"^(?:(?:required|minimum|basic|essential) )?(?:qualifications|requirements)$", re.I),
    "preferred": re.compile(r"^(?:preferred|desired|nice.to.have) (?:qualifications|requirements|skills)$", re.I),
    "benefits": re.compile(r"^(?:(?:(?:employee|our) )?(?:benefits|perks)|what we offer)$", re.I),
    "education": re.compile(r"^(?:education(?: requirements)?|educational qualifications)$", re.I),
    "languages": re.compile(r"^(?:languages|language requirements)$", re.I),
    "about": re.compile(r"^(?:about (?:us|the company|the team)|who we are|company overview)$", re.I),
}
PROSE_SECTIONS = {"about"}
BULLET = re.compile(r"^\s*(?:[-*•●▪◦]|\d+[.)])\s+(.+)$")

BOILERPLATE: list[tuple[str, re.Pattern[str]]] = [
    ("eeo", re.compile(r"equal (?:employment )?opportunity employer|without regard to (?:race|sex|gender|age|religion)|\bEEO\b", re.I)),
    ("cookie", re.compile(r"we use cookies|cookie (?:policy|settings|preferences)|accept (?:all )?cookies", re.I)),
    ("legal", re.compile(r"privacy (?:notice|policy)|\bE-Verify\b|reasonable accommodations?|pay transparency|applicant privacy", re.I)),
]

_BLOCK = {"p", "div", "br", "ul", "ol", "section", "h1", "h2", "h3", "h4", "h5", "h6", "tr"}
_DROP = {"script", "style", "iframe", "object"}


class _Text(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self.drop = 0

    def handle_starttag(self, tag, attrs):
        if tag in _DROP:
            self.drop += 1
        elif tag == "li":
            self.out.append("\n- ")
        elif tag in _BLOCK:
            self.out.append("\n")

    def handle_endtag(self, tag):
        if tag in _DROP:
            self.drop = max(0, self.drop - 1)
        elif tag in _BLOCK or tag == "li":
            self.out.append("\n")

    def handle_data(self, data):
        if not self.drop:
            self.out.append(data)


def markup_findings(raw: str) -> dict:
    """Counts on the raw input: what cleaning had to remove."""
    return {
        "tags": len(re.findall(r"<[a-zA-Z/][^>]*>", raw)),
        "escaped_tags": len(re.findall(r"&lt;/?[a-zA-Z]", raw)),
        "script_style_blocks": len(re.findall(r"(?:<|&lt;)(?:script|style|iframe|object)\b", raw, re.I)),
        "entities": len(re.findall(r"&(?:#x?[0-9a-f]+|[a-z]+);", raw, re.I)),
    }


def clean(raw: str) -> str:
    text = raw
    for _ in range(3):  # feeds double-escape; bounded like jobDescriptionText
        decoded = html.unescape(text)
        if decoded == text:
            break
        text = decoded
    parser = _Text()
    parser.feed(text)
    parser.close()
    lines = [re.sub(r"[ \t ]+", " ", line).strip() for line in "".join(parser.out).splitlines()]
    return "\n".join(line for line in lines if line)


def heading_of(line: str, headings: dict[str, re.Pattern[str]]) -> str | None:
    bare = re.sub(r"^#{1,6}\s*", "", line).strip("*").rstrip(":").strip()
    return next((key for key, rx in headings.items() if rx.match(bare)), None)


def lift_sections(text: str, headings: dict[str, re.Pattern[str]] = HEADINGS, prose: set[str] = PROSE_SECTIONS) -> tuple[dict, int]:
    """Explicit-heading split. Returns ({section: [{text, line, heading_line}]}, headings_seen)."""
    sections: dict[str, list[dict]] = {}
    open_: tuple[str, int] | None = None
    seen = 0
    for no, line in enumerate(text.splitlines()):
        found = heading_of(line, headings)
        if found:
            open_, seen = (found, no), seen + 1
            continue
        if any(rx.search(line) for _, rx in BOILERPLATE):
            open_ = None  # footer text never joins a section
            continue
        item = BULLET.match(line)
        if open_ and (item or open_[0] in prose):
            body = item.group(1).strip() if item else line
            items = sections.setdefault(open_[0], [])
            if body not in (i["text"] for i in items):
                items.append({"text": body, "line": no, "heading_line": open_[1]})
        else:
            open_ = None
    return sections, seen


def evaluate(record_id: str, source: str, raw: str | None) -> dict:
    report = {"id": record_id, "source": source, "sections": {}, "markup": None, "boilerplate": [], "split": "unsplit", "unsplit_reason": None}
    if not isinstance(raw, str) or not raw.strip():
        report["unsplit_reason"] = "no description in source"
        return report
    text = clean(raw)
    report["markup"] = {**markup_findings(raw), "residual_after_clean": re.findall(r"<[a-zA-Z/][^>]*>|&(?:#x?[0-9a-f]+|[a-z]+);", text, re.I)}
    for no, line in enumerate(text.splitlines()):
        for kind, rx in BOILERPLATE:
            if m := rx.search(line):
                report["boilerplate"].append({"kind": kind, "match": m.group(0), "line": no})
    sections, seen = lift_sections(text)
    report["sections"] = sections
    if sections:
        report["split"] = "split"
    else:
        report["unsplit_reason"] = "headings present but no items under them" if seen else "no explicit heading markers"
    report["clean_text"] = text
    return report


def verify(report: dict) -> list[str]:
    """Honesty check, independent of the splitter: every emitted item must be traceable to the cleaned text."""
    errors = []
    lines = report.get("clean_text", "").splitlines()
    for name, items in report["sections"].items():
        if name not in HEADINGS:
            errors.append(f"unknown section {name!r}")
        for it in items:
            line = lines[it["line"]] if 0 <= it.get("line", -1) < len(lines) else ""
            head = lines[it["heading_line"]] if 0 <= it.get("heading_line", -1) < len(lines) else ""
            if it["text"] not in line:
                errors.append(f"{name}: {it['text']!r} not at its source line")
            if heading_of(head, {name: HEADINGS[name]}) != name or it["heading_line"] >= it["line"]:
                errors.append(f"{name}: {it['text']!r} has no explicit heading above it")
    if report["split"] == "unsplit" and (report["sections"] or not report["unsplit_reason"]):
        errors.append("unsplit report must have no sections and a reason")
    for b in report["boilerplate"]:
        if b["match"] not in (lines[b["line"]] if b["line"] < len(lines) else ""):
            errors.append(f"boilerplate {b['match']!r} not at line {b['line']}")
    return errors


def fixture_records(paths: list[Path] | None = None):
    """(id, source, description) from the repo's ATS response fixtures and extract_* case files."""
    if paths:
        for p in paths:
            for case in json.loads(p.read_text(encoding="utf-8")):
                yield case["id"], p.name, case.get("description")
        return
    gh = json.loads((FIXTURES / "greenhouse-response.json").read_text(encoding="utf-8"))
    for j in gh["jobs"]:
        yield f"greenhouse:{j['id']}", "greenhouse-response.json", j.get("content")
    for j in json.loads((FIXTURES / "lever-response.json").read_text(encoding="utf-8")):
        yield f"lever:{j['id']}", "lever-response.json", j.get("description")
    for j in json.loads((FIXTURES / "ashby-response.json").read_text(encoding="utf-8"))["jobs"]:
        yield f"ashby:{j['id']}", "ashby-response.json", j.get("descriptionHtml")
    yield from fixture_records([FIXTURES / "extract_description_cases.json"])


def main(argv: list[str]) -> int:
    reports = [evaluate(*r) for r in fixture_records([Path(a) for a in argv] or None)]
    bad = {r["id"]: e for r in reports if (e := verify(r))}
    for r in reports:
        r.pop("clean_text", None)
    print(json.dumps({"reports": reports, "honesty_errors": bad}, indent=2, ensure_ascii=False))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
