# /bmstats layout: one row per system

Date: 2026-12-12 · Status: approved (design 4 of the round-2 renders in
`docs/reports/bmstats-designs/round-2/4-one-row-per-system.png`)

## Problem

/bmstats had grown to one column of twelve cards, about 6,000 px tall at
desktop width. The figures checked most often — CPU, memory and disk, requests
to BAT and requests to BWF — were split across the top, the middle and near the
bottom, between long explanatory paragraphs and tables that are rarely read.

## Layout

The page widens from the site's usual 1,080 px to 1,640 px. Top to bottom:

1. **Header.** Title, "Updated …" line, Log out, and two tabs: **Status** and
   **Announcement & aliases**. The admin editors move to the second tab, apart
   from the figures.
2. **Systems card**, one row per system, each with its name and a status dot on
   the left:
   - **Server** — CPU, memory and disk meters, and the worker's memory (a meter
     against its limit when one is known). Status is the worst of the three
     meters.
   - **BAT** — today, past 60 minutes, failed today (with all-time highs), and
     how fast BAT answered (typical, slowest 5%, over 5 s), next to the
     per-minute chart. Status: Answering, or Down during an outage.
   - **BWF** — the same figures and chart, from the BWF counters and response
     times recorded since 2026-12-12, then the BWF browser's memory, CPU and
     processes. Status: No failures, or Failing when any request failed today.
     (BWF has no outage tracking, so this is the only signal there is.)
3. **BAT, past 30 days** — a bar per day with pills for Requests, Failed and
   Minutes down, next to **Recent BAT outages** (latest three).
4. **More** — a row of tabs that opens one of the remaining sections below it,
   with its full content as before: Visitors, Site requests, Page loads,
   Match alerts, Past 30 days, BAT details (requests by type, player cache,
   full outage list) and Server details (disk use, worker starts). None is open
   at first; clicking the open one closes it.

Explanatory paragraphs on the always-visible cards move behind the "?" help
button already used on /leaderboards. Inside the More sections they stay as they
were.

## Small screens

Below 900 px the rows stack: name and status above the figures, the chart under
the tiles, and the 30-day and outage cards one above the other. Tiles fall back
to the existing auto-fit grid.

## Not changing

The API, the polling interval, login, the Home button and theme toggle, the
footer, fonts and colours. The "unofficial" disclaimer wording is untouched.
