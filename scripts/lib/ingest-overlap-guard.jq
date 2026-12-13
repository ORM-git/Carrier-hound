# The ingest overlap guard's decision, as the program the workflow runs.
#
# Input:  {runs: [{id, status, conclusion, created_at, jobs: [{name, status, conclusion}]}],
#          runId: <this run>, sinceIso: <window start>, jobTimeoutMinutes?: <default 120>}
# Output: {skip: true|false, reason: "..."}
#
# The same decision as decideOverlap() in scripts/lib/ingest-overlap-guard.ts, and the test drives both over the
# same table so the two cannot drift. Two questions, kept separate:
#   ACTIVE - another run that has not completed, whatever its age, with an "Ingest Jobs" job executing right now.
#            Only a job in progress writes; an in-progress job is capped by its own job timeout, so a hung run can
#            delay the next fire but cannot stall ingestion.
#   RECENT - a run created inside the window that already finished its ingest work. Its work is this fire's work.

def ingest_jobs: [.jobs[]? | select(.name | startswith("Ingest Jobs"))];

. as $in
| ($in.jobTimeoutMinutes // 120) as $cap
| [$in.runs[]? | select((.id | tonumber) != ($in.runId | tonumber))] as $others
| ([$others[]
    | select(.status != "completed")
    | {run: ., writing: ([ingest_jobs[] | select(.status == "in_progress")] | length)}
    | select(.writing > 0)] | first) as $active
| if $active != null then
    {skip: true,
     reason: ("run \($active.run.id) is writing right now (\($active.writing) ingest job(s) in progress, created \($active.run.created_at)); it is capped by its own \($cap)-minute job timeout, so this fire waits rather than overlapping it")}
  else
    ([$others[]
      | select(.conclusion == "success")
      | select((.created_at | fromdateiso8601) >= ($in.sinceIso | fromdateiso8601))
      | {run: ., done: ([ingest_jobs[] | select(.conclusion == "success")] | length)}
      | select(.done > 0)] | first) as $recent
    | if $recent != null then
        {skip: true, reason: ("run \($recent.run.id) finished \($recent.done) ingest job(s) inside the window (created \($recent.run.created_at))")}
      else
        {skip: false, reason: "no run is writing now and none finished ingest work inside the window"}
      end
  end
