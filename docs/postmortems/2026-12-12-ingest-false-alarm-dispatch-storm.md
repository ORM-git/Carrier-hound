# 2026-12-12: cancelled runs read as failures, and a dispatch storm of our own

## Summary

`source-health-cron` went red at 05:15Z reporting "intermittent: 4 of the last 6 cycles failed". Ingest had not broken: the cycles it counted had been **cancelled**, not failed.

There are two separate events in this file and the later one cannot explain the earlier one:

1. **The 05:15Z red.** The cancellations it counted existed by 05:15Z - the 11 Dec 16:54Z cancel of run 48773397069 was one of them. The ingest rows the check actually read at 05:15Z have not been shown here, so **that cause is unconfirmed**; what is confirmed is that no failure occurred, only cancellations.
2. **The 11:34-11:35Z storm.** 31 ingest dispatches fired from a single wake to test whether dispatch worked, of which 30 were cancelled by GitHub's concurrency rule and one ran. That produced another batch of cancellations by the same mechanism, hours after the red.

## Impact

- One red workflow (`source-health-cron`) and one red-adjacent stuck workflow (`dunning-dispatch-cron`).
- No user-facing impact. No data lost. Ingest itself ran: the surviving dispatch completed in 53 seconds of actual work.
- Cost: runner minutes for 31 dispatches, and a false explanation given to the owner ("GitHub's scheduler has stopped firing"), corrected the same evening.

## Timeline

| Time (UTC) | Event |
| --- | --- |
| 11 Dec 11:28:33 | GitHub's own scheduler fires ingest (`event: schedule`, run 48773397069) |
| 11 Dec 16:43 | Owner asks for CPU load to be cut; scheduled workflows disabled |
| 11 Dec 16:54:24 | Run 48773397069 is **cancelled** mid-flight. Nothing scheduled has fired since |
| 12 Dec 05:15 | `source-health-cron` exits 1: "intermittent: 4 of the last 6 cycles failed" - the four are cancellations |
| 12 Dec 11:34:27-11:35:12 | **31 ingest dispatches, ~2s apart.** 30 cancelled, one runs and succeeds |
| 12 Dec 19:40 | Storm traced to our own wake; explanation to the owner corrected |

## Root cause

Two mechanisms compounded. The freshness rule in (2) is what turned a cancellation into a reported failure, and that is what made the 05:15Z red red; mechanism (1) is what produced the 11:34Z batch. Where the cancellations the 05:15Z check counted came from is not established here - see the action item.

1. **Concurrency replaces pending runs.** `ingest.yml` sets `concurrency: {group: ingest-pipeline, cancel-in-progress: false}`. That protects the *running* run, not the *queued* ones: only one run may be pending in a group, so each new dispatch cancels the previously pending one. N dispatches therefore produce N-1 cancellations with no cancel call anywhere in the workflow or in the dispatcher worker.
2. **A freshness rule reads cancellation as failure.** `source-health` counts a cancelled run as a cycle that did not happen - defensible, since it did no work - so our own test dispatches looked exactly like an unreliable pipeline.

The same shape produced the "GitHub stopped firing crons" story: the last scheduled run was cancelled during the CPU stand-down, the workflows were then disabled, and the absence of fires was read as the scheduler failing rather than as our own shutdown.

## What went well

- The health check was right that the cycles did not run; it was the interpretation that was wrong.
- The storm was traced to a transcript entry within one evening, and the owner was corrected in the same conversation rather than left with the wrong explanation.
- No dispatch or cancel was taken on the money path while the cause was unknown.

## What went poorly

- A hypothesis about "something holding our token" was offered before checking our own logs for what we had just done.
- `source-health`'s message ("4 of the last 6 cycles failed") does not distinguish a failed run from a cancelled one, which is the difference between "the pipeline is broken" and "we cancelled it".
- A run queued indefinitely is silent: `dunning-dispatch-cron` has been queued since 01:33Z, GitHub refuses to cancel it (409, "has not been queued yet"), and the dispatcher reads any active run as "leave it alone".

## Action items

- [ ] Show the ingest rows the 05:15Z check read, so its cause is evidenced rather than inferred. Until then the 05:15Z red is an open question, not a solved one.
- [ ] `source-health`: report cancellations separately from failures, and never as "cycles failed".
- [ ] Dispatcher: a run queued longer than its workflow's own `timeout-minutes` is a defect to report, not a state to wait on.
- [ ] Never dispatch a workflow in a loop to test it: one dispatch, then read the run.
- [ ] Add the mail secrets (`APPS_SCRIPT_MAIL_URL`, `APPS_SCRIPT_MAIL_SECRET`, alert recipients) so `dunning` and `source-health` can actually raise their hands - owner step.
