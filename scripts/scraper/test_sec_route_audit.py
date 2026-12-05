"""Static route audit (scripts/analysis/sec_route_audit.py) against route-shape doubles. Lives here so CI's pytest step runs it."""
import json
from pathlib import Path

import pytest

from scripts.analysis import sec_route_audit as audit

SHAPES = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "sec_route_shapes.json").read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("name", sorted(SHAPES))
def test_route_shape(name):
    case = SHAPES[name]
    r = audit.classify(case["src"], [tuple(h) for h in case.get("helpers", [])], case["kind"])
    r["gaps"] = [list(g) for g in audit.gaps(r)]
    for key, want in case["expect"].items():
        assert r[key] == want, f"{name}.{key}: got {r[key]!r}"


def test_delegation_is_followed_one_hop(tmp_path):
    (tmp_path / "src" / "lib").mkdir(parents=True)
    (tmp_path / "src" / "lib" / "h.ts").write_text("export async function handleX(r){ await auth.getUser(t); return j({}, { status: 401 }); }", encoding="utf-8")
    route = tmp_path / "src" / "app" / "api" / "x" / "route.ts"
    route.parent.mkdir(parents=True)
    route.write_text("import { handleX } from '@/lib/h';\nexport async function POST(r){ return handleX(r); }", encoding="utf-8")
    (tmp_path / "netlify" / "functions").mkdir(parents=True)
    [row] = audit.audit(tmp_path)
    assert row["route"] == "/api/x" and row["auth_required"] and row["via"] == ["src/lib/h.ts"]


def test_render_has_one_line_per_route():
    rows = [{"route": "/api/a", "methods": ["GET"], "auth": [], "auth_required": False, "entitlement": False, "rate_limited": True,
             "reads_job_data": False, "job_columns": {}, "gaps": []}]
    out = audit.render(rows).splitlines()
    assert len(out) == 3 and out[2].startswith("| `/api/a` | GET | **none** |")
