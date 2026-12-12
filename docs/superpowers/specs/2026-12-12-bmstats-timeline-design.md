# /bmstats: summary sentence and one shared timeline

Design 2 of the round-3 renders (`docs/reports/bmstats-designs/round-3/2-summary-30-day-timeline.png`).

## Goal

Open /bmstats and know in one sentence whether anything needs you, then see
the past month on one timeline where cause and effect line up: tournaments
drive traffic, outages show up as failed requests, deploys sit next to both.

## Page

1. **Summary card**, right under the header. One sentence built from the
   figures already on the page:
   - opening: "All normal." / "Needs attention." / "BAT is down."
   - the live tournament(s) and their day ("YONEX RISING STAR 2026 is on day
     2 of 5"), when the dates are known
   - users so far today, and BAT requests today with their failures
   - "One thing to watch: memory is at 99%." for any meter at High or
     Critical, and BWF failures.
   A dot before it: green when normal, amber for something to watch, red for
   a problem (BAT down, a Critical meter).
2. **Timeline card** with **Today** and **30 days** pills (30 days by
   default) and a legend. A 7-day view is left out: 30-minute figures are only
   kept for today.
   - *30 days*: lanes Users, Site requests, Requests to BAT (blue), BAT failed
     (red), one bar per day.
   - *Today*: lanes Page loads, Site requests, Requests to BAT, Requests to
     BWF, one bar per 30 minutes since midnight.
   - Events row on top: tournaments as spans (BAT amber, BWF red), stacked so
     overlapping ones stay readable; outages of 20 minutes or more shaded the
     full height with their length on a red pin; shorter outages and deploys
     as small ticks. Today's deploys get a dashed line through the lanes.
   - Hovering a column shows that day's (or half hour's) figures and events in
     the readout line, like the other charts.
3. The BAT and BWF rows keep their tiles; their own 30-minute charts go, since
   the timeline has them. "BAT, past 30 days" goes for the same reason;
   "Recent BAT outages" stays, full width.

## Data

`/api/bmstats` gains `timeline`:

- `deploys: { at, commit, subject }[]`, past 30 days, from the git reflog of
  the app checkout (each `pull` is a deploy: the time it was pulled, the
  commit it moved to). Read once per worker start and cached; empty where
  there is no git checkout (Vercel).
- `tournaments: { name, provider, start, end }[]`, tournaments overlapping
  the past 30 days and today. Start from the tournament meta or full cache;
  end from the full cache's last day, the BWF sidecar, or the upcoming BAT
  events list; otherwise the start day.

`site` gains `perHalfHour` (the counter already keeps it). Outages and daily
history are already in the response.

## Out of scope

Normal-range baselines, 7-day 30-minute history, a picked-day drill-down.
