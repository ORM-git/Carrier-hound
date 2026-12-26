# GitHub cron is a delivery window, not a clock

Status: **measured, not proposed**. Measured 26 Dec 2026 against `Source Health Monitoring`
(`.github/workflows/source-health-cron.yml`), which has two daily slots at `30 4 * * *` and `30 12 * * *`.

## The measurement

Every fire for the eight days 18-26 Dec, from the Actions API (`created_at` of each run, event `schedule` unless noted):

| day | fires (UTC) |
| --- | --- |
| 26 Dec | 11:13Z |
| 25 Dec | 11:44Z, 18:53Z |
| 24 Dec | 11:51Z, 19:01Z |
| 23 Dec | 11:45Z, 19:12Z |
| 22 Dec | 11:58Z, 19:30Z |
| 21 Dec | 12:14Z, 21:12Z |
| 20 Dec | 10:21Z, 17:26Z |
| 19 Dec | 10:15Z |
| 18 Dec | 10:44Z |

**Not one fire landed on its cron.** The `04:30Z` slot arrives between **09:35Z and 12:14Z**; the `12:30Z` slot between
**17:26Z and 21:12Z**. On 19 and 26 Dec only one of the two arrived at all, and 26 Dec's single fire was the morning
slot arriving six hours and forty-three minutes late.

## It is the scheduler, not the file

Checked on 26 Dec before concluding anything:

- the workflow object reports `state: "active"`, `updated_at: 2026-12-12` - it is not disabled, and has not been
  edited since 12 Dec;
- `GET /actions/workflows/source-health-cron.yml/runs?created=>2026-12-26T00:00:00Z` returned **one** run for that
  day, with a conclusion. There was no queued, cancelled or conclusion-less run, so no runner picked a job up and
  stalled: the event was never created.

The workflow file has recorded the same behaviour since 19 Dec in its own comment ("11 of 14 daily slots fired between
6 and 19 Dec, and the ones that did fire arrived hours late"), and the second daily slot was added on 20 Dec because
of it.

## The two rules

1. **A slot that has not arrived by mid-afternoon has not been missed.** On 26 Dec the `12:30Z` slot was called
   missing at 14:01Z and, on the pattern above, would have arrived around 18:00-21:00Z. Do not open a defect for a
   slot that is merely late.
2. **Do not build anything time-critical on a GitHub schedule.** Anything that must happen at a specific minute
   belongs in a lane that is already awake. A daily check whose lateness costs nothing is a fine fit for a cron; a
   job that must run at 09:00 is not.

Adding machinery to buy punctuality - dispatching from another workflow, for instance - adds a moving part to a guard
that currently has none. For `Source Health Monitoring` that trade was considered and refused on 26 Dec: the job is a
daily check, the second slot already covers a dropped one, and lateness costs nothing that matters.
