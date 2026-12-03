# TS ↔ Python parity harness (design and how to extend)

The harness is `scripts/analysis/parity_check.py`. Its test is `scripts/scraper/test_parity_check.py`, which runs in CI's existing `pytest scripts/scraper/` step.

## What it does

The Pack 1–2 TS evaluators cover rows 20, 24, 30, 34, 37, 38 and 84. Each one's check logic is re-implemented in Python. Both sides run over the same input file, `scripts/fixtures/parity_cases.json`. Where an evaluator also reads the repo adapter fixtures (`scripts/fixtures/{greenhouse,lever,ashby}-response.json`, `python-greenhouse-canary.json`), both sides read those too. Their findings must be identical: the same counts, flagged ids, reasons and detail strings. Any difference fails the test with a path-level diff, for example `row38.rows[7].violations[0].detail: ts=… py=…`.

- **Only logic is ported.** Data is shared: inputs, the occupation map, the alias table and the policy live in `parity_cases.json`, and the country names come from `src/lib/countries.ts`. Rule constants that sit inside TS code are copied into Python, and the mutation tests show that changing one is caught. Examples: SOURCE_FIELDS, the denylist, AGENCY_RULES and the heading regexes.
- **The TS side runs live or from a golden file:**
  - *live*: the evaluator's `.ts` file is in the checkout and `node_modules` exists. A temporary runner is executed with `tsx`; CI has both, because `npm ci` runs before pytest.
  - *golden*: otherwise the harness uses `scripts/fixtures/parity_ts_golden.json`. It was captured from the PR head SHA listed in `SOURCES`, and it stores the sha256 of `parity_cases.json`. Editing the cases without re-capturing fails the test.

  On 3 Dec none of the 7 TS files is on main yet, so CI runs golden. Each row switches to live by itself once its PR merges.
- **Known divergence, pinned rather than hidden.** V8's `Date.parse` reads non-ISO strings such as `"Dec 1, 2026"` in the machine's local zone. The Python port follows the ISO format only. This is listed in `KNOWN_DATE_DIVERGENCE`, and a test asserts the two sides still differ. Such inputs are kept out of `parity_cases.json`.

## Adding a new evaluator

1. Put the Python port in `parity_check.py` as `rowNN(...)`. Return exactly the object the TS side returns: same keys, and `null` where TS omits nothing. Use the JS-semantics helpers (`js_str_ok`, `js_round`, `js_string`, `js_json`, `js_date_parse`, `clean_title`, `clean_company`) instead of Python defaults. For example, Python's `round()` rounds half to even while `Math.round` does not, and JS `\w` and `\b` are ASCII-only.
2. Add one line to `TS_RUNNER` that imports the `.ts` file and stores its output under `out.rowNN`.
3. Add `"rowNN": (ts_file, pr_number, head_sha)` to `SOURCES`, and add its inputs under `"rowNN"` in `parity_cases.json`. Include edge probes, but not inputs whose JS behaviour depends on the machine (local time zone, astral-plane characters).
4. Re-capture the golden from a checkout that contains the TS file:
   `PARITY_NODE_MODULES=<repo>/node_modules python -m scripts.analysis.parity_check --capture <checkout>`
5. Add the row to `test_findings_are_substantive`, and add a mutation case in `test_drifted_*`, so an empty or insensitive comparison cannot pass.
6. Run `python -m pytest -q scripts/scraper/test_parity_check.py`. Then run `python -m scripts.analysis.parity_check` for the per-row report, which also says whether each row ran live or golden.
