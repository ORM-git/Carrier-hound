"""Tests for budget_audit.py. Run: pytest scripts/analysis/test_budget_audit.py"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import budget_audit as ba  # noqa: E402

SHAPES = json.loads((HERE.parent / "fixtures" / "budget_route_shapes.json").read_text(encoding="utf-8"))


def kinds(name):
    return [f.kind for f in ba.analyze_source("\n".join(SHAPES[name]), f"{name}.ts")]


def test_sequential_independent_awaits_flagged():
    found = ba.analyze_source("\n".join(SHAPES["sequential_awaits"]), "r.ts")
    assert [f.kind for f in found] == ["sequential"]
    assert found[0].line == 2 and "profile" in found[0].detail


def test_dependent_awaits_not_flagged():
    assert kinds("dependent_awaits") == []


def test_loop_await_flagged_with_header_line():
    found = ba.analyze_source("\n".join(SHAPES["loop_await"]), "r.ts")
    assert [f.kind for f in found] == ["loop-await"]
    assert found[0].line == 3 and "first at line 4" in found[0].detail


def test_retry_loop_ignored():
    assert kinds("retry_loop") == []


def test_unbounded_read_flagged():
    found = ba.analyze_source("\n".join(SHAPES["unbounded_read"]), "r.ts")
    assert [f.kind for f in found] == ["unbounded-read"]
    assert found[0].line == 3 and '"saved_jobs"' in found[0].detail


def test_clean_route_has_no_findings():
    text = "\n".join(SHAPES["clean"])
    assert ba.analyze_source(text, "r.ts") == []
    assert ba.budget_findings(text, "r.ts") == []


def test_query_bounded_in_later_statement():
    text = "\n".join([
        "let query = supabase",
        "  .from(\"jobs\")",
        "  .select(\"id\")",
        "  .eq(\"is_active\", true);",
        "if (q) query = query.ilike(\"title\", q);",
        "const { data } = await query",
        "  .order(\"posted_at\")",
        "  .range(0, 49);",
    ])
    assert ba.find_unbounded_reads(text.splitlines(), "r.ts") == []


def test_in_list_and_head_count_not_flagged():
    text = "\n".join([
        "const { data } = await db.from(\"companies\").select(\"id\").in(\"id\", ids);",
        "const { count } = await db.from(\"jobs\").select(\"*\", { count: \"exact\", head: true });",
    ])
    assert ba.find_unbounded_reads(text.splitlines(), "r.ts") == []


def test_nested_loop_reports_innermost_only():
    text = "\n".join([
        "for (const a of as) {",
        "  for (const b of a.bs) {",
        "    await save(b);",
        "  }",
        "}",
    ])
    found = ba.find_loop_awaits(text.splitlines(), "r.ts")
    assert [(f.kind, f.line) for f in found] == [("loop-await", 2)]


def test_missing_budget_names_missing_wrappers():
    found = ba.budget_findings("export async function GET() {\n  return ok();\n}", "r.ts")
    assert len(found) == 1 and found[0].line == 1
    assert "measureRouteBudget" in found[0].detail and "withRouteSpan" in found[0].detail


def test_audit_ranks_routes_and_follows_lib_imports(tmp_path):
    api = tmp_path / "src" / "app" / "api"
    (api / "clean").mkdir(parents=True)
    (api / "clean" / "route.ts").write_text("\n".join(SHAPES["clean"]), encoding="utf-8")
    (api / "busy").mkdir()
    (api / "busy" / "route.ts").write_text(
        'import { sync } from "@/lib/sync";\n' + "\n".join(SHAPES["loop_await"]), encoding="utf-8")
    (tmp_path / "src" / "lib").mkdir(parents=True)
    (tmp_path / "src" / "lib" / "sync.ts").write_text("\n".join(SHAPES["unbounded_read"]), encoding="utf-8")

    rows = ba.audit(tmp_path)
    assert [r["route"] for r in rows] == ["/api/busy", "/api/clean"]
    busy = {(f["kind"], f["file"]) for f in rows[0]["findings"]}
    assert ("unbounded-read", "src/lib/sync.ts") in busy
    assert ("loop-await", "src/app/api/busy/route.ts") in busy
    assert rows[0]["score"] == 3 + 2 + 1
    assert rows[1]["score"] == 0
    md = ba.to_markdown(rows)
    assert "`/api/busy`" in md and "src/lib/sync.ts:3" in md


def test_stream_read_loop_ignored():
    text = "\n".join([
        "while (true) {",
        "  const { done, value } = await reader.read();",
        "  if (done) break;",
        "}",
    ])
    assert ba.find_loop_awaits(text.splitlines(), "r.ts") == []
