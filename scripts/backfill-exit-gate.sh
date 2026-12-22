#!/usr/bin/env bash
# Does this drain log carry both halves of the record?
#
# Exit 6 means the drain stopped itself between boards, out of time - it did its job and said where it stopped. That
# only counts as a completed fire when the log actually holds the record: at least one per-source line ("--- <source>:
# ...") and the JSON summary on the last non-empty line. A run that exits 6 with neither has left no evidence of what
# it did, and treating it as success would turn a silent stop into a green job.
#
#   bash scripts/backfill-exit-gate.sh /tmp/backfill.log   # exit 0 when both halves are present
#
# Kept as a script rather than inline shell so it can be tested with fixtures: scripts/test-backfill-exit-gate.ts.
set -uo pipefail
log="${1:-}"
if [ -z "$log" ] || [ ! -f "$log" ]; then
  echo "no log at '${log:-}'" >&2
  exit 2
fi

# The summary must be the last non-empty line, because that is the line the workflow copies into the job summary.
last="$(grep -v '^[[:space:]]*$' "$log" | tail -n 1)"
case "$last" in
  "Done. {"*) ;;
  *) echo "last line is not the JSON summary: ${last:0:120}" >&2; exit 1 ;;
esac

payload="${last#Done. }"
if ! printf '%s' "$payload" | jq -e . >/dev/null 2>&1; then
  echo "the summary line does not parse as JSON" >&2
  exit 1
fi

# ...and it has to cover something: a fire that stopped before it started has no per-source line, and its "{}" is not
# a record of work.
if ! grep -qE '^--- [a-z_]+: [0-9]+ boards visited' "$log"; then
  echo "no per-source line in the log" >&2
  exit 1
fi

echo "summary present and parses: $(printf '%s' "$payload" | jq -r 'keys | length') source(s)"
exit 0
