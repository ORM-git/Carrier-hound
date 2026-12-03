"""Tests for cov_gap.py. Run: pytest scripts/analysis/cov_gap_test.py"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cov_gap as cg  # noqa: E402


def write(root, rel, text):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8")


def test_scan_ranks_untested_modules_and_applies_exclusions(tmp_path):
    write(tmp_path, "src/lib/a.ts", "export const a = 1;\n")
    write(tmp_path, "src/lib/b.ts", "export function b() {\n  return fetch('x');\n}\n")
    write(tmp_path, "src/lib/tested.ts", "export const t = 1;\n")
    write(tmp_path, "src/lib/mocked.ts", "export const m = 1;\n")
    write(tmp_path, "src/lib/dir/index.ts", "export const d = 1;\n")
    write(tmp_path, "src/lib/inpr.ts", "export const p = 1;\n")
    write(tmp_path, "src/lib/checklist/x.ts", "export const x = 1;\n")
    write(tmp_path, "src/lib/ingestion/y.ts", "export const y = 1;\n")
    write(tmp_path, "src/lib/__tests__/t.test.ts",
          'import { t } from "../tested";\nvi.mock("@/lib/mocked");\nimport "@/lib/dir";\n')
    write(tmp_path, "src/app/api/r1/route.ts", 'import { b } from "@/lib/b";\n')
    write(tmp_path, "src/app/api/r2/route.ts", 'import { b } from "@/lib/b";\nimport { a } from "../../../lib/a";\n')

    rows = cg.scan(tmp_path, {"src/lib/inpr.ts"})
    assert [r["module"] for r in rows] == ["src/lib/b.ts", "src/lib/a.ts"]
    assert rows[0]["route_imports"] == 2 and rows[0]["impure"] == ["fetch"]
    assert rows[1]["route_imports"] == 1 and rows[1]["impure"] == []
    assert "`src/lib/b.ts` | 2 |" in cg.to_markdown(rows)


def test_load_open_pr_paths_accepts_tsv_and_plain(tmp_path):
    f = tmp_path / "files.tsv"
    f.write_text("101\tsrc/lib/a.ts\nsrc\\lib\\b.ts\n\n", encoding="utf-8")
    assert cg.load_open_pr_paths(str(f)) == {"src/lib/a.ts", "src/lib/b.ts"}
    assert cg.load_open_pr_paths(None) == set()
