# Per-site adapter fixtures

One file per site, captured from the live careers page and committed so `scripts/test-site-adapters.ts`
never depends on the site being up. Each file is the part of the page the adapter parses, not the whole
document: the site's header, footer, nav and analytics markup are dropped, the listing markup is kept
byte-for-byte as served.

| Fixture | Site | Captured | Kept | Roles at capture |
|---|---|---|---|---|
| `mphatek-careers.html` | https://mphatek.com/careers.html | 2026-12-14 | the `<script type="application/json" id="jobs-data">` block, verbatim | 26 |
| `ascenthr-careers.html` | https://ascent-hr.com/careers/ | 2026-12-14 | the `<table class="vacancy_table">` element, verbatim | 16 |
| `magi-careers.html` | https://magiconsult.com/careers/ | 2026-12-14 | the `<table class="vacancy_table">` element, verbatim | 3 |
| `capitalnumbers-careers.html` | https://www.capitalnumbers.com/careers | 2026-12-14 | the openings `<table>` element, verbatim | 4 |
| `flextrade-careers.html` | https://flextrade.com/careers/ | 2026-12-14 | all seven `careers-table` elements, verbatim, in document order | 29 |
| `deque-careers.html` | https://www.deque.com/company/careers/ | 2026-12-14 | the `careers-list__sections` table, verbatim | 11 |
| `adscrey-careers.html` | https://adscrey.com/pages/career | 2026-12-14 | the `career-table` element, verbatim | 12 |
| `egearz-careers.html` | https://egearz.co/career | 2026-12-14 | the `career-table` element, verbatim | 6 |

When a site changes its markup, capture the new fragment, replace the fixture, and update the expected
counts in the test. A fixture is evidence of what the page looked like, so do not hand-edit a row inside
one to make a test pass: if the page and the parser disagree, the parser is what changes.
