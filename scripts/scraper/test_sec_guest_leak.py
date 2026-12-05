"""Guest field-leak audit (scripts/analysis/sec_guest_leak.py) against response-shape doubles. Lives here so CI's pytest step runs it."""
import json
from pathlib import Path

import pytest

from scripts.analysis import sec_guest_leak as g

SHAPES = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "sec_guest_shapes.json").read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("name", sorted(SHAPES))
def test_shape(name):
    got = g.audit_source(SHAPES[name]["src"])
    for key, want in SHAPES[name]["expect"].items():
        assert got[key] == want, f"{name}.{key}: {got[key]!r}"


@pytest.mark.parametrize("cond,want", [
    ("isPro", False), ("!isPro", True), ("!userId", True), ("user?.id", False), ("isPro && hasServiceKey", False),
    ("isPro || hasServiceKey", None), ("!isPro || x", True), ("isInactive || !isPro", True), ("!(isPro && x)", True),
    ("isSignedIn ? 1 : 0", None), ("isPro === true", None), ("Boolean(userId)", None), ("isGuest", True),
])
def test_three_valued_guest_logic(cond, want):
    assert g.evaluate(cond) is want


def test_ternary_split_ignores_optional_chaining_and_nullish():
    assert g.split_ternary('a?.b ?? c ? x : y') == ("a?.b ?? c", "x", "y")
    assert g.split_ternary("a ? (b ? 1 : 2) : 3") == ("a", "(b ? 1 : 2)", "3")
    assert g.split_ternary("a ? b ? 1 : 2 : 3") == ("a", "b ? 1 : 2", "3")


def test_real_tree_runs_and_masks_paid_fields_on_search():
    rows = {r["file"]: r for r in g.audit()}
    search = rows["src/app/api/jobs/search/route.ts"]
    assert {"applyUrl", "company", "description", "salary", "skills"} <= set(search["masked"])
    assert "title" in search["exposed"]
