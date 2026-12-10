# Upcoming tournaments and points tables: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `upcoming_tournaments` (from badmintonthai.or.th, with levels from
each tournament's link) and `bat_points` (from the points engine) to
`batmatch.db`, so the LINE bot can query them.

**Architecture:**
- `lib/upcoming/bat-events.ts` parses the events page.
- `lib/upcoming/refresh.ts` fetches it at most hourly into
  `.cache/upcoming-bat-events.json` and starts level lookups.
- The discovery cycle calls the refresh and rebuilds when it reports a change.
- `writeMatchDb` writes both tables. The schema notes teach the bot to use them.

**Tech Stack:** TypeScript, better-sqlite3, Jest, saved HTML fixture.

**Spec:** `docs/superpowers/specs/2026-12-11-upcoming-tournaments-and-points-design.md`

## Global Constraints

- **Source URL:** `https://badmintonthai.or.th/events/`. Fetch at most once per
  hour (`UPCOMING_REFRESH_MS = 3_600_000`), never between 00:00 and 08:00
  Asia/Bangkok.
- **Cache file:**
  `path.join(path.dirname(matchDbPath()), 'upcoming-bat-events.json')`,
  shaped `{ fetchedAt: string, events: BatEvent[] }`. A failed fetch, or a
  parse with 0 events, leaves the file untouched.
- **Dates:**
  - Buddhist era − 543 = CE. Output is ISO `YYYY-MM-DD`.
  - Thai months: ม.ค. ก.พ. มี.ค. เม.ย. พ.ค. มิ.ย. ก.ค. ส.ค. ก.ย. ต.ค. พ.ย. ธ.ค. →
    1–12.
- **Tables:**
  - `upcoming_tournaments(name TEXT, start_date TEXT, end_date TEXT, venue TEXT, level INTEGER, tournament_id TEXT, url TEXT)`.
    Rows have `end_date >= today (Asia/Bangkok)` at build time.
  - `bat_points(level INTEGER, age_group TEXT, round TEXT, points INTEGER)`,
    covering every level 1–6 × `AGE_GROUPS` × `POINTS_ROUNDS`, from `pointsFor`.
- **Schema version:** `MATCH_DB_SCHEMA_VERSION` becomes 4.
- **Unchanged:** existing tables and the bot's tools.

## Review Focus

1. **A cross-year range** (`29 ธ.ค. 2569 - 2 ม.ค. 2570`) → start 2026-12-29,
   end 2027-01-02. Task 1 test.
2. **A single-day event** (`5 ม.ค. 2570`) → start = end. Task 1 test.
3. **An event without a tournamentsoftware link** → included, with
   `tournament_id` and `level` NULL. Task 1 and Task 3 tests.
4. **The site returns an error, or a page with no event cards** → the cache is
   kept, and nothing changes. Task 2 test.
5. **The same tournament ID appears on two cards** → one row. Task 1 test
   (deduplicate by ID, keeping the first).

---

### Task 1: Events page parser

**Files:**
- Create: `lib/upcoming/bat-events.ts`
- Fixture: `fixtures/badmintonthai-events.html` (already saved, 70 cards)
- Test: `__tests__/upcoming-bat-events.test.ts`

**Interfaces:**
- Produces:
  - `type BatEvent = { name: string; startDate: string; endDate: string; venue: string; url: string; tournamentId: string | null }`
  - `parseThaiDateRange(text: string): { startDate: string; endDate: string } | null`
  - `parseBatEvents(html: string): BatEvent[]`
- **Fields per card:**
  - `.event-card__date`: the date range.
  - `.event-card__title`: the name (HTML-unescaped, trimmed) and `url`.
  - `.event-card__location`: the venue. Drop the leading
    `"Badminton Association of Thailand | "` and squeeze spaces.
  - `tournamentId`: the GUID (upper-cased) from a
    `bat.tournamentsoftware.com/tournament/<GUID>` link in the card, or null.

- [ ] **Step 1: Write the failing tests.**
  - `parses a same-month range`: `11 - 15 ธ.ค. 2569` →
    `{startDate:'2026-12-11', endDate:'2026-12-15'}`.
  - `parses a cross-month range`: `27 พ.ย. - 2 ธ.ค. 2569` → 2026-11-27 to
    2026-12-02.
  - `parses a cross-year range`: `29 ธ.ค. 2569 - 2 ม.ค. 2570` → 2026-12-29 to
    2027-01-02.
  - `parses a single day`: `5 ม.ค. 2570` → 2027-01-05 for both.
  - `rejects garbage`: `'TBA'` → null.
  - `reads the fixture`:
    - 70 events, each with valid ISO dates.
    - The first is
      `{ name: 'YONEX RISING STAR 2026', startDate: '2026-12-11', endDate: '2026-12-15', tournamentId: 'DC858D20-BA8A-45A9-95C5-2DEC4742C0C7' }`
      with a venue containing `Winning Seven`.
    - At least one event has `tournamentId === null`.
  - `deduplicates by tournament ID`: two copies of one card → 1 event.
  - `cards with unparseable dates are skipped`.
- [ ] **Step 2: Run them.** `npx jest __tests__/upcoming-bat-events.test.ts` →
  FAIL (module missing).
- [ ] **Step 3: Implement.** Use regex over the card markup, splitting on
  `card h-100`. No new dependency.
- [ ] **Step 4: Run them again.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(upcoming): parse BAT events page`.

### Task 2: Hourly refresh, level lookup, rebuild trigger

**Files:**
- Create: `lib/upcoming/refresh.ts`
- Modify: `instrumentation.ts` (the discovery tick)
- Test: `__tests__/upcoming-refresh.test.ts`

**Interfaces:**
- Consumes `parseBatEvents` and `BatEvent` (Task 1), and `resolveBatLevel(id)`
  from `lib/providers/bat-level-runtime`.
- Produces:
  - `readUpcomingEvents(file?: string): BatEvent[]`. Returns `[]` when the
    file is missing or invalid.
  - `refreshUpcomingBatEvents(deps?: { fetchHtml?: () => Promise<string>; now?: Date; file?: string; resolveLevel?: (id: string) => Promise<void> }): Promise<{ changed: boolean }>`
- **Behaviour:**
  1. If the cache's `fetchedAt` is less than 1 h old, return
     `{changed:false}` without fetching.
  2. Fetch with a 15 s timeout and a browser User-Agent.
  3. Parse. If there are 0 events, or the fetch failed, keep the file and
     return `{changed:false}`.
  4. Write the file atomically (temp file, then rename).
  5. `changed` = the JSON of `events` differs from before.
  6. For every `tournamentId`, call `resolveLevel` without awaiting each in
     turn, swallowing errors. The existing `levelChecked` sentinel avoids
     re-fetching.

- [ ] **Step 1: Write the failing tests.** Use a temp file, a fake
  `fetchHtml` returning the fixture, and a fake `resolveLevel`.
  - `first refresh writes the cache and reports a change`: `changed: true`, 70
    events, and `resolveLevel` called once per distinct ID (14 at most).
  - `a refresh within an hour does not fetch`: `fetchHtml` is not called the
    second time (now + 30 min).
  - `an unchanged page reports no change`: now + 61 min with the same HTML →
    `changed: false`.
  - `a fetch error keeps the cache`: `fetchHtml` rejects → the file is
    unchanged and `changed: false`.
  - `a page with no cards keeps the cache`.
  - `readUpcomingEvents on a missing or corrupt file returns []`.
- [ ] **Step 2: Run them.** They FAIL.
- [ ] **Step 3: Implement `refresh.ts`.**
- [ ] **Step 4: Hook it into the discovery tick in `instrumentation.ts`.**
  1. After `runDiscoveryCycle`, which already skips the 00–08 window, run
     `const up = await refreshUpcomingBatEvents().catch(() => ({ changed: false }))`.
  2. Add `|| up.changed` to the existing `shouldRebuildIndex(...)` condition,
     so a list change triggers `rebuildAll`. If the condition's shape makes
     that awkward, call `rebuildAll` directly when `up.changed`, and ledger
     the choice.
- [ ] **Step 5: Run the tests again.** Expected: PASS.
- [ ] **Step 6: Commit.** Message: `feat(upcoming): refresh BAT events hourly and look up their levels`.

### Task 3: Tables, schema notes, full check

**Files:**
- Modify: `lib/match-db/schema.ts` (SQL, version 4, notes, two example-query
  constants), `lib/match-db/build.ts`, `lib/match-db/sync.ts`
- Test: `__tests__/match-db-upcoming.test.ts`, and the existing match-db tests
  stay green

**Interfaces:**
- `MatchDbInputs` gains `upcoming?: Array<BatEvent & { level: number | null }>`
  and `today?: string` (ISO, defaulting to today in Asia/Bangkok).
- **`defaultExtras`:**
  - Reads `readUpcomingEvents()`.
  - Sets each event's level from `readMeta(id)?.level`, else from the
    `tournaments.txt` override (`getLevelOverrides()`), else null.
  - `sourceVersion` hashes `upcoming`.
- **Exports in `schema.ts`:**
  - `UPCOMING_BY_LEVEL_SQL`: params `[minLevel]`, which is the level number
    (Level 1 is the highest). It selects
    `name, start_date, end_date, venue, level` ordered by `start_date`.
  - `POINTS_SQL`: params `[level, age_group, round]` → `points`.
  - Both are quoted in `SCHEMA_NOTES` with one-line explanations:
    - Upcoming tournaments are BAT only; `level` is 1–6 and NULL if unknown.
    - Points are BAT accumulated ranking points, the same for every discipline
      in an age group. Age group `Open` covers MS/WS/MD/WD/XD with no U-age.
    - Round names are as listed.

- [ ] **Step 1: Write the failing tests.** Build a DB with
  `buildInto`-style fixtures plus
  `upcoming: [3 events: one past (end 2026-11-01), one level 2, one unlinked with level null]`
  and `today: '2026-12-11'`.
  - `upcoming_tournaments holds only events not yet over`: 2 rows; the
    unlinked one has NULL `tournament_id` and `level`.
  - `bat_points covers every level, age and round`:
    `count(*) = 6 × 7 × 9 = 378`.
  - `points query answers the BS U15 Level 2 winner`: `POINTS_SQL` with
    `[2,'U15','Winner']` → `[[8192]]`.
  - `points match the engine`: for 5 sample cells, the result equals
    `pointsFor(...)`.
  - `upcoming query runs from the notes`: `SCHEMA_NOTES` contains both SQL
    constants, and `UPCOMING_BY_LEVEL_SQL` with `[2]` returns the level-2
    event.
  - `a changed upcoming list changes the source version` (sync test with
    `loadExtras`).
- [ ] **Step 2: Run them.** They FAIL.
- [ ] **Step 3: Implement.** Write the schema SQL, the inserts in
  `writeMatchDb`, the extras, the version and the notes.
- [ ] **Step 4: Run them again.** `npx jest __tests__/match-db` → PASS.
- [ ] **Step 5: Add docs.** In `docs/line-webhook.md`, add one line under
  free-form saying the bot can answer upcoming-tournament and points questions.
- [ ] **Step 6: Run the full check.**
  - `npx tsc --noEmit -p .` → no output.
  - `npx jest --ci` → exit 0.
  - `npm run build` → exit 0.
- [ ] **Step 7: Commit.** Message: `feat(match-db): add upcoming_tournaments and bat_points tables`.

### Task 4: Ship (needs Ed's approval)

- [ ] **Step 1: Merge and deploy.** Merge into main, push, and deploy with the
  DEPLOY.md one-liner.
- [ ] **Step 2: Check the cache.** After the next discovery tick (≤ 15 min,
  outside 00–08), `.cache/upcoming-bat-events.json` exists and the log shows
  `[match-db] built`.
- [ ] **Step 3: Ed tests in LINE.**
  - `!bat BS U15 Level 2 แชมป์ได้กี่คะแนน` → 8,192.
  - `!bat รายการ Level 4 เดือนหน้ามีอะไรบ้าง` → the matching upcoming
    tournaments.
