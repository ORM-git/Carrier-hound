"""Deterministic synthetic job/employer corpus generator (Pack 4 A-3). OFFLINE.

Same seed + same knobs => byte-identical output. Uses only random.Random(seed): no wall clock, no network, no
hash()-dependent ordering. Every employer is a clearly synthetic "SynthCo-NNN" (no realistic names that could collide
with real companies); cities are "Synthville-NN". A field the generator decides is missing is written as null and
stays null (nothing downstream may fill it). Ground-truth labels live under "_gen" on each row; evaluators ignore it.
Design note: docs/parity-corpus.md.

    python scripts/analysis/corpus_gen.py                         # regenerate the committed corpus (seed 42)
    python scripts/analysis/corpus_gen.py --seed 7 --count 1000 --out /tmp/corpus.json
"""
from __future__ import annotations

import json
import pathlib
import random
import sys
from datetime import datetime, timedelta, timezone

ROOT = pathlib.Path(__file__).resolve().parents[2]
GENERATOR_VERSION = "parity-corpus-gen-v1"

# ---------------------------------------------------------------- distribution knobs (documented in docs/parity-corpus.md)
KNOBS = {
    "seed": 42,
    "count": 300,                 # job rows (cross-posts and exact duplicates included)
    "employers": 40,              # SynthCo-001 .. SynthCo-040
    "crossPostRate": 0.12,        # share of rows that re-post an earlier vacancy on another vendor (new source_job_id)
    "exactDuplicateRate": 0.03,   # share of rows that repeat an earlier row's (source, source_job_id) verbatim
    "missingFieldRate": 0.15,     # per optional field: probability it is null
    "remoteRate": 0.2,            # share of non-null remote flags that are true
    "headedDescriptionRate": 0.5, # share of descriptions with explicit Requirements/Benefits headings
    "vendorMix": {"greenhouse": 0.35, "lever": 0.25, "ashby": 0.2, "workday": 0.12, "smartrecruiters": 0.08},
    "anchor": "2026-12-01T00:00:00Z",  # fixed reference instant; all timestamps are offsets from it
}
OPTIONAL_FIELDS = ["location", "country_code", "remote", "description", "posted_at", "last_seen_at", "expires_at", "company_id"]

TITLES = ["Software Engineer", "Senior Software Engineer", "Data Scientist", "QA Engineer", "Product Manager",
          "Customer Support Specialist", "HR Generalist", "Security Analyst", "Data Engineer", "Engineering Manager"]
SKILLS = ["Python", "Go", "SQL", "Kubernetes", "TypeScript", "React", "AWS", "Docker", "GraphQL", "Java"]
BENEFITS = ["Health insurance", "Learning budget", "Remote stipend", "Paid parental leave", "Equity"]
COUNTRIES = ["IN", "US", "DE", "GB", "AE", "BR", "SG", "CA"]


def _pick(rng: random.Random, weights: dict[str, float]) -> str:
    keys = list(weights)  # dict order is the knob order: deterministic
    return rng.choices(keys, weights=[weights[k] for k in keys], k=1)[0]


def _iso(anchor: datetime, hours: float) -> str:
    return (anchor + timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")


def _description(rng: random.Random, title: str, employer: str, headed: bool) -> str:
    intro = f"{employer} is hiring a {title} to work on synthetic product {rng.randint(1, 99):02d}."
    skills = rng.sample(SKILLS, 3)
    if not headed:
        return f"{intro} You will use {skills[0]} and {skills[1]} every day."
    benefits = rng.sample(BENEFITS, 2)
    return (f"{intro}\n\nRequirements\n- {skills[0]}\n- {skills[1]}\n\nNice to have\n- {skills[2]}\n\n"
            f"Benefits\n- {benefits[0]}\n- {benefits[1]}")


def generate(knobs: dict | None = None) -> dict:
    k = {**KNOBS, **(knobs or {})}
    rng = random.Random(k["seed"])
    anchor = datetime.strptime(k["anchor"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    employers = [{"employerId": f"synth-emp-{i:03d}", "name": f"SynthCo-{i:03d}", "country_code": rng.choice(COUNTRIES)}
                 for i in range(1, k["employers"] + 1)]
    rows: list[dict] = []
    counters: dict[str, int] = {}
    labels = {"original": 0, "cross_post": 0, "exact_duplicate": 0}
    for n in range(1, k["count"] + 1):
        roll = rng.random()
        if rows and roll < k["exactDuplicateRate"]:
            src = rng.choice([r for r in rows if r["_gen"]["kind"] != "exact_duplicate"])
            row = {**json.loads(json.dumps(src)), "id": f"synth-job-{n:04d}", "_gen": {"kind": "exact_duplicate", "of": src["id"]}}
            rows.append(row)
            labels["exact_duplicate"] += 1
            continue
        if rows and roll < k["exactDuplicateRate"] + k["crossPostRate"]:
            src = rng.choice([r for r in rows if r["_gen"]["kind"] == "original"])
            vendor = _pick(rng, {v: w for v, w in k["vendorMix"].items() if v != src["source"]} or k["vendorMix"])
            counters[vendor] = counters.get(vendor, 0) + 1
            row = {**json.loads(json.dumps(src)), "id": f"synth-job-{n:04d}", "source": vendor,
                   "source_job_id": f"{vendor[:2]}-{counters[vendor]:05d}", "board": f"synthco-{src['company'][-3:]}",
                   "_gen": {"kind": "cross_post", "of": src["id"]}}
            rows.append(row)
            labels["cross_post"] += 1
            continue
        emp = rng.choice(employers)
        vendor = _pick(rng, k["vendorMix"])
        counters[vendor] = counters.get(vendor, 0) + 1
        title = rng.choice(TITLES)
        first_seen = -rng.uniform(1, 24 * 40)
        row = {
            "id": f"synth-job-{n:04d}",
            "source": vendor,
            "source_job_id": f"{vendor[:2]}-{counters[vendor]:05d}",
            "board": f"synthco-{emp['name'][-3:]}",
            "title": title,
            "company": emp["name"],
            "company_id": emp["employerId"],
            "location": f"Synthville-{rng.randint(1, 30):02d}",
            "country_code": emp["country_code"],
            "remote": rng.random() < k["remoteRate"],
            "description": _description(rng, title, emp["name"], rng.random() < k["headedDescriptionRate"]),
            "posted_at": _iso(anchor, first_seen - rng.uniform(0, 72)),
            "first_seen_at": _iso(anchor, first_seen),
            "last_seen_at": _iso(anchor, min(0, first_seen + rng.uniform(0, 24 * 40))),
            "created_at": _iso(anchor, first_seen),
            "expires_at": _iso(anchor, first_seen + 24 * 60),
            "is_active": True,
            "status": "active",
            "_gen": {"kind": "original", "missing": []},
        }
        for f in OPTIONAL_FIELDS:  # the generator's own decision to omit; written as null, never filled later
            if rng.random() < k["missingFieldRate"]:
                row[f] = None
                row["_gen"]["missing"].append(f)
        rows.append(row)
        labels["original"] += 1
    return {
        "_meta": {"generator": GENERATOR_VERSION, "synthetic": True, "knobs": k, "labels": labels,
                  "note": "SYNTHETIC corpus. Employers are SynthCo-NNN, cities Synthville-NN. null = deliberately missing; never fill it. '_gen' is ground truth for tests; evaluators must ignore it."},
        "employers": employers,
        "rows": rows,
    }


def dumps(corpus: dict) -> str:
    return json.dumps(corpus, ensure_ascii=False, indent=1) + "\n"


def default_out(seed: int) -> pathlib.Path:
    return ROOT / "scripts" / "fixtures" / f"parity_corpus_seed{seed}.json"


def main(argv: list[str]) -> int:
    knobs = {}
    if "--seed" in argv:
        knobs["seed"] = int(argv[argv.index("--seed") + 1])
    if "--count" in argv:
        knobs["count"] = int(argv[argv.index("--count") + 1])
    out = pathlib.Path(argv[argv.index("--out") + 1]) if "--out" in argv else default_out(knobs.get("seed", KNOBS["seed"]))
    corpus = generate(knobs)
    out.write_text(dumps(corpus), encoding="utf-8", newline="\n")
    print(f"wrote {out} rows={len(corpus['rows'])} labels={corpus['_meta']['labels']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
