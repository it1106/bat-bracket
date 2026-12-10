# Upcoming BAT tournaments and points in the match DB — design

Status: approved by Ed, 2026-12-11.

## Intent

The LINE bot should answer questions about upcoming BAT tournaments (dates,
venue, level) and about ranking points. An example is "how many points does the
winner of BS U15 Level 2 get?". It answers them with SQL against
`batmatch.db`, as it does for match history.

## Decisions (Ed)

- Store the data in `batmatch.db`, in a separate `upcoming_tournaments` table.
- The list comes from https://badmintonthai.or.th/events/.
- Each level comes from the tournament's own link.
- The bot must answer points questions by level, age group and round.

## Approaches

1. **A separate `upcoming_tournaments` table in `batmatch.db` (chosen).**
   The bot can join it with match history in one query.
2. **Add the rows to `tournaments` with a status column.** Rejected: every
   existing query would have to filter out upcoming rows.
3. **A separate tool, outside the DB.** Rejected: it can't be combined with
   history in SQL.

## Design

- **The event list.**
  - Fetch and parse https://badmintonthai.or.th/events/ at most hourly, outside
    the overnight quiet window. Cache it as `.cache/upcoming-bat-events.json`.
  - A failed fetch, or a parse that finds no events, keeps the last good file.
  - Each event has:
    - its name;
    - its start and end dates, converted from Thai Buddhist-era text (e.g.
      `11 - 15 ธ.ค. 2569`, `28 ก.พ. - 3 มี.ค. 2570`) to ISO CE dates;
    - its venue;
    - its BAT tournamentsoftware link and tournament ID, when the event has one.
- **Level.**
  - For an event with a tournament ID, the level comes from the existing
    regulations lookup (`resolveBatLevel` → `.cache/meta`). That lookup is
    started for any upcoming ID not yet checked.
  - Events with no link, or regulations with no level, get `NULL`.
- **`upcoming_tournaments` table.**
  - Columns: `name`, `start_date`, `end_date`, `venue`, `level`,
    `tournament_id` (NULL if not linked), `url`.
  - Only events whose end date is today or later (Asia/Bangkok) at build time.
- **`bat_points` table.**
  - Columns: `level` (1–6), `age_group` (Open, U19, U17, U15, U13, U11, U9),
    `round` (Winner, RunnerUp, SF, QF, R16, R32, R64, R128, R256), `points`.
  - It's generated from `lib/points/bat-points.ts` (`pointsFor`), so it matches
    the rest of BatMatch.
  - Points don't depend on discipline (BS and GS U15 share a row).
- **Rebuilds.**
  - Both tables are written by `writeMatchDb`.
  - The upcoming list and its levels feed the DB's source version, so a change
    triggers a rebuild.
  - When the hourly refresh finds a change, it requests a rebuild, so the table
    stays current even when no tournament is in play.
  - The schema version is bumped.
- **Bot.** The schema notes describe both tables, with one tested example query
  each: upcoming tournaments by level and date, and points for level × age ×
  round.

## Anti-goals

- Changing existing tables, the website, or the bot's tools.
- Fetching badmintonthai.or.th more than hourly.

## Left to the builder

- Module names, the Thai month table, and how the refresh hooks into the
  discovery cycle.
- Parser tests run against a saved fixture of the events page.
