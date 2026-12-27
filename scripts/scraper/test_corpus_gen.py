"""Tests for scripts/analysis/corpus_gen.py (Pack 4 A-3), run by the existing CI pytest step."""
import json
import re

from scripts.analysis import corpus_gen as cg

COMMITTED = cg.default_out(42)


def test_same_seed_is_byte_identical():
    assert cg.dumps(cg.generate()) == cg.dumps(cg.generate())


def test_committed_corpus_equals_regeneration():
    # Drift guard: the committed file is exactly what the generator produces for its recorded knobs.
    committed = COMMITTED.read_text(encoding="utf-8")
    knobs = json.loads(committed)["_meta"]["knobs"]
    assert cg.dumps(cg.generate(knobs)) == committed.replace("\r\n", "\n")


def test_different_seed_differs():
    assert cg.dumps(cg.generate({"seed": 7})) != cg.dumps(cg.generate({"seed": 42}))


def test_names_are_clearly_synthetic():
    c = cg.generate()
    assert all(re.fullmatch(r"SynthCo-\d{3}", e["name"]) for e in c["employers"])
    assert all(r["company"] is None or re.fullmatch(r"SynthCo-\d{3}", r["company"]) for r in c["rows"])
    assert all(r["location"] is None or re.fullmatch(r"Synthville-\d{2}", r["location"]) for r in c["rows"])


def test_missing_fields_are_null_and_labelled():
    c = cg.generate()
    for r in c["rows"]:
        if r["_gen"]["kind"] != "original":
            continue
        for f in cg.OPTIONAL_FIELDS:
            assert (r[f] is None) == (f in r["_gen"]["missing"]), (r["id"], f)
    originals = [r for r in c["rows"] if r["_gen"]["kind"] == "original"]
    rate = sum(len(r["_gen"]["missing"]) for r in originals) / (len(originals) * len(cg.OPTIONAL_FIELDS))
    assert abs(rate - cg.KNOBS["missingFieldRate"]) < 0.04


def test_duplicate_labels_are_true():
    c = cg.generate()
    by_id = {r["id"]: r for r in c["rows"]}
    strip = lambda r: {k: v for k, v in r.items() if k not in ("id", "_gen")}
    for r in c["rows"]:
        g = r["_gen"]
        if g["kind"] == "exact_duplicate":
            assert strip(r) == strip(by_id[g["of"]])
        if g["kind"] == "cross_post":
            src = by_id[g["of"]]
            assert (r["source"], r["source_job_id"]) != (src["source"], src["source_job_id"])
            assert (r["title"], r["company"], r["description"]) == (src["title"], src["company"], src["description"])
    labels = c["_meta"]["labels"]
    assert sum(labels.values()) == len(c["rows"]) == cg.KNOBS["count"]
    assert labels["cross_post"] > 0 and labels["exact_duplicate"] > 0


def test_identity_is_unique_except_exact_duplicates():
    c = cg.generate()
    keys = [(r["source"], r["source_job_id"]) for r in c["rows"] if r["_gen"]["kind"] != "exact_duplicate"]
    assert len(keys) == len(set(keys))


def test_vendor_mix_follows_knobs():
    c = cg.generate({"count": 2000})
    share = sum(r["source"] == "greenhouse" for r in c["rows"]) / 2000
    assert abs(share - cg.KNOBS["vendorMix"]["greenhouse"]) < 0.05


def test_no_wall_clock_timestamps_are_anchor_relative():
    a = cg.generate({"anchor": "2026-12-01T00:00:00Z"})
    b = cg.generate({"anchor": "2027-12-01T00:00:00Z"})
    assert a["rows"][0]["id"] == b["rows"][0]["id"] and a["rows"][0]["first_seen_at"] != b["rows"][0]["first_seen_at"]
