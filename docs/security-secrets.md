# Secrets scan (SEC-TASK 3, design only, no workflow)

- **Tool:** `python -m scripts.analysis.sec_secrets_scan`. Add `--all` to also list allowlisted hits. The exit code is 1 when anything is found that is not allowlisted.
- **Tests:** `scripts/scraper/test_sec_secrets_scan.py`, run by CI's existing pytest step. It includes a whole-tree test, so a new key-shaped string fails CI today without a new workflow.

## What it scans
It scans every git-tracked text file (`git ls-files`). Binary assets are skipped, and so is `package-lock.json`, whose integrity hashes are high-entropy by design. Each finding is reported as `path:line  type`. **The matched value is never printed or returned**: findings have no value field.

| type | shape |
|---|---|
| `private_key_block` | `-----BEGIN [RSA/EC/DSA/OPENSSH/ENCRYPTED] PRIVATE KEY-----` |
| `stripe_live` | `sk_live_` / `rk_live_` followed by 16+ characters |
| `razorpay_key` | `rzp_live_` / `rzp_test_` followed by 14 characters |
| `aws_access_key` | `AKIA` / `ASIA` followed by 16 characters |
| `supabase_service_role_jwt` | a JWT whose decoded payload has `"role": "service_role"` |
| `jwt` | any other three-part `eyJ…` token |
| `high_entropy` | a quoted or assigned token of 32+ characters with Shannon entropy ≥ 4.5. Hex hashes and paths are excluded. It is only checked on lines with no typed hit. |

## Allowlist
The allowlist is `scripts/fixtures/sec_secrets_allowlist.json`.
- Each entry has a path glob, a type (or `*`) and a required `reason`.
- A test fails if any entry has no reason.
- The scan reports unused entries, so the list cannot quietly grow stale.
- To add an entry, first confirm that the value is fake. Do this without pasting it anywhere: check it for a placeholder marker, or decode a JWT signature segment. Then add one entry per file and type.

## Result on main `acf6eb82` (3 Dec 2026)
- **0 real findings.**
- 13 hits are allowlisted, all fake test values:
  - placeholder `rzp_test_` key ids;
  - a fake webhook secret;
  - the redaction test's placeholder `sk_live_` string and the public jwt.io example token;
  - hand-built test JWTs, including two service_role-shaped `FAKE_KEY`s, whose signatures decode to plain words;
  - one character-set literal.

## Limits and next steps (not built)
- Only the **current tree** is scanned, not git history. History is already covered elsewhere: the existing **Gitleaks** job in `.github/workflows/security-scan.yml` scans each PR's commits, and the weekly Monday 04:00 UTC scheduled run scans the full history (`fetch-depth: 0`). This scan adds two things on top:
  - per-file, per-type allowlist entries, each with a reason. `.gitleaks.toml` skips all of `scripts/test-.*`, `scripts/lib/.*` and `security/.*` by path, and every `rzp_test_` value by regex, so a real key placed in those paths would pass Gitleaks;
  - a decoded check for the Supabase `service_role` JWT.

  Narrowing `.gitleaks.toml` is an owner decision. A key that was committed and later removed still needs rotating (`docs/security/secrets-rotation-runbook.md`).
- Regex and entropy heuristics will miss keys in unusual shapes, for example short hex API keys. Those are excluded on purpose, because the repo is full of commit hashes.
- **Wiring.** The pytest whole-tree test already gates PRs. A pre-commit hook or a dedicated workflow would be the owner's call; this PR adds no workflow.
