# Current Club from the BAT Profile Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The bot answers "ทีม / สังกัด / สโมสร" with the club on the player's BAT profile (fetched when asked, cached 7 days) followed by the other affiliations (country, province, school, university) the player entered under in the last 12 months, and the match DB holds the profile club for every BAT player active in the last 12 months (monthly sweep).

**Architecture:** A small `lib/current-club/` module finds a player's BAT profile (latest tournament + player id from the match DB → tournament player page → profile URL), fetches the club and caches it in `.cache/players/bat-current-club.json`. An app route exposes it; a new MCP tool calls the route; the discovery tick sweeps stale players; the DB build copies the cache into `players`.

**Tech Stack:** Next.js route, TypeScript, better-sqlite3, cheerio (existing parsers), jest with saved fixtures.

**Spec:** `docs/superpowers/specs/2026-12-11-current-club-design.md`

## Global Constraints

- Ask-time freshness: serve the cache when the entry is under **7 days** old (`ASK_MAX_AGE_MS = 7 * 86_400_000`).
- Sweep: entries older than **30 days** (`SWEEP_MAX_AGE_MS = 30 * 86_400_000`) or missing, for BAT players with a match in the last **12 months**; at most **6** per tick, **1 s** gap, stop after **3** consecutive failures; leader worker only, not 00:00–08:00 (inside the existing discovery tick).
- Every BAT request goes through `batFetch` with the existing browser `User-Agent` headers.
- A failed fetch never replaces or deletes an existing cache entry; the cache file is written atomically (tmp + rename).
- Never present an entry club as the profile club. With no profile club, the tool returns `profileClub: null` and a `note`.
- Match DB schema version 4 → **5**.
- Affiliation kinds are exactly `'country' | 'province' | 'school' | 'university' | 'club'`; a `club`-kind entry is never called สโมสร (the profile club is).
- Fixtures, not live pages, in tests. Capture new ones once (Task 1).

## Review Focus

1. **Player with no BAT match in the DB** (BWF-only key, or a typo): the route returns 404 `{ error: 'no BAT appearance' }`, the tool says so, nothing is fetched. Test in Task 2.
2. **Profile page without a club line** (unaffiliated player): the cache stores `club: null` with a fresh `fetchedAt`, so it is not re-fetched for 7/30 days; the tool reports `profileClub: null`. Test in Task 2.
3. **Concurrent asks for the same player** (two DMs at once): one BAT round trip, both get the result. Test in Task 2.
4. **Cached `profileUrl` that has gone 404** (BAT merged a profile): the refresh falls back to rediscovering through the latest tournament once before failing. Test in Task 2.
5. **Name that matches several BAT players** in the tool: returns each candidate (up to 5) with its club rather than picking one. Test in Task 4.

---

### Task 1: Profile club fetch and cache

**Files:**
- Create: `lib/current-club/cache.ts`, `lib/current-club/fetch.ts`
- Create: `fixtures/bat-global-profile-thananon.html`, `fixtures/bat-tournament-player-thananon.html`
- Test: `__tests__/current-club-fetch.test.ts`

**Interfaces:**
- Produces:
  - `type ClubEntry = { club: string | null; profileUrl: string; fetchedAt: string }`
  - `currentClubFile(): string` → `path.join(path.dirname(matchDbPath()), 'players', 'bat-current-club.json')`
  - `readClubCache(file?): Record<string, ClubEntry>` (empty on missing/invalid; zod-checked)
  - `writeClubEntry(key: string, entry: ClubEntry, file?): void` (read-modify-write, atomic)
  - `fetchProfileClub(opts: { profileUrl?: string; tournamentId?: string; playerId?: string; fetchHtml?: (url: string) => Promise<string> }): Promise<{ club: string | null; profileUrl: string }>` — uses `profileUrl` when given, else fetches `https://bat.tournamentsoftware.com/sport/player.aspx?id=<tid>&player=<pid>` and takes `extractProfileUrl`; then fetches the profile and takes `parseGlobalProfileDetails(html).club || null`. Throws on HTTP errors or no profile link.

- [ ] **Step 1: Capture fixtures.** `curl -sA 'Mozilla/5.0' https://bat.tournamentsoftware.com/player-profile/E099B2B5-770B-4BFC-9409-B57135B5DFE1 > fixtures/bat-global-profile-thananon.html` and the tournament player page `https://bat.tournamentsoftware.com/sport/player.aspx?id=A97008D7-AA53-44AA-9BB7-2A6A2734EA47&player=33` > `fixtures/bat-tournament-player-thananon.html`. Check that `grep -c บ้านทองหยอด` on the first is ≥ 1 (a cookie wall means use the browser pane instead).
- [ ] **Step 2: Write failing tests:**
  - `parses the club from a saved profile` → `fetchProfileClub({ profileUrl: '/player-profile/E099…', fetchHtml })` resolves `{ club: 'บ้านทองหยอด', profileUrl: '/player-profile/E099…' }` and fetchHtml was called once.
  - `discovers the profile from a tournament page` → with only `tournamentId`/`playerId`, fetchHtml called twice, first URL contains `player.aspx?id=A97008D7`, result club `'บ้านทองหยอด'`.
  - `no club line gives null` → profile HTML with the club subheading removed → `club: null`.
  - `cache round-trips and keeps other keys` → write two keys to a temp file, read back both; a corrupt file reads as `{}`.
- [ ] **Step 3: Run** `npx jest __tests__/current-club-fetch.test.ts` → FAIL (module missing).
- [ ] **Step 4: Implement** `cache.ts` and `fetch.ts`. Default `fetchHtml` uses `batFetch('player-club', url, { headers })` with the UA from `lib/bat-player-fetch.ts`, throws on `!res.ok`, prefixes relative URLs with `https://bat.tournamentsoftware.com`.
- [ ] **Step 5: Run** the test file → PASS.
- [ ] **Step 6: Commit** `feat(players): fetch and cache the club from a BAT profile`.

### Task 2: Locate and refresh one player

**Files:**
- Create: `lib/current-club/refresh.ts`
- Modify: `lib/match-db/schema.ts` (`match_players.player_id TEXT`, version 5), `lib/match-db/build.ts` (insert `p.playerId ?? null`)
- Test: `__tests__/current-club-refresh.test.ts`, update `__tests__/match-db-schema.test.ts` for version 5

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `latestBatAppearance(db: Database.Database, key: string): { tournamentId: string; playerId: string } | null` — newest `matches.date` with non-null `match_players.player_id`, provider `'bat'`.
  - `refreshCurrentClub(key: string, opts?: { maxAgeMs?: number; now?: Date; file?: string; db?: Database.Database; fetch?: typeof fetchProfileClub }): Promise<{ status: 'cached' | 'fetched'; entry: ClubEntry } | { status: 'not_found' } | { status: 'failed'; error: string; entry?: ClubEntry }>` — default `maxAgeMs = ASK_MAX_AGE_MS`; deduplicates concurrent calls per key; with a cached `profileUrl` tries it first and on failure rediscovers once via `latestBatAppearance`.
  - `ASK_MAX_AGE_MS`, `SWEEP_MAX_AGE_MS` constants.

- [ ] **Step 1: Write failing tests** (in-memory DB built with `writeMatchDb` from a minimal input that has one BAT match with `playerId: '33'`):
  - `fresh cache is served without fetching` (entry 6 days old → `cached`, fetch not called).
  - `stale cache is refetched` (8 days → `fetched`, file updated).
  - `unknown key is not_found and fetches nothing` (Review Focus 1).
  - `null club is cached` (fetch returns `club: null` → entry stored, next call within 7 days is `cached`) (Review Focus 2).
  - `two concurrent calls share one fetch` (Review Focus 3).
  - `dead profileUrl falls back to the tournament page` (first fetch rejects, second with tournament ids resolves) (Review Focus 4).
  - `failure keeps the old entry` → `failed` with the old `entry`, file unchanged.
  - Schema test: `match_players` has `player_id`; `MATCH_DB_SCHEMA_VERSION === 5`.
- [ ] **Step 2: Run** them → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx jest __tests__/current-club-refresh.test.ts __tests__/match-db` → PASS.
- [ ] **Step 5: Commit** `feat(players): look up a BAT player's current club on demand`.

### Task 3: Club in the match DB

**Files:**
- Create: `lib/current-club/affiliation-kind.ts`
- Modify: `lib/match-db/schema.ts` (`players.profile_club TEXT`, `players.profile_club_at TEXT`, `match_players.club_kind TEXT`; SCHEMA_NOTES lines), `lib/match-db/build.ts` (`MatchDbInputs.profileClubs?: Record<string, ClubEntry>`; `club_kind` = `classifyAffiliation(club)` when club is set), `lib/match-db/sync.ts` (extras + hash), `lib/match-db/query.ts` (`PlayerHit.profileClub: string | null`)
- Test: `__tests__/match-db-profile-club.test.ts`, `__tests__/affiliation-kind.test.ts`

**Interfaces:**
- Consumes: `readClubCache` (Task 1).
- Produces: `players.profile_club`, `players.profile_club_at` for BAT rows; `match_players.club_kind`; `findPlayer` hits carry `profileClub`; `type AffiliationKind = 'country' | 'province' | 'school' | 'university' | 'club'` and `classifyAffiliation(name: string): AffiliationKind` (rules in the spec's "Affiliation types"; THAI_PROVINCES is the 77 names, กรุงเทพมหานคร included, also matching กรุงเทพ / กทม.).

- [ ] **Step 1: Write failing tests:**
  - `classifies affiliations` (test.each): `Thailand`→country, `อุทัยธานี`→province, `จังหวัดลำปาง`→province, `จ.ชลบุรี`→province, `กทม.`→province, `รร.พิทักษ์ศิษย์วิทยา`→school, `โรงเรียนสาธิต`→school, `มรภ.พระนคร`→university, `ม.ธรรมศาสตร์`→university, `ซาตี๋`→club, `แบดมินตันซาตี๋`→club, `TANANON BADMINTON CLUB`→club.
  - `build stores club_kind` → a match entered as `อุทัยธานี` has `club_kind = 'province'`.
  - `build copies the profile club` → inputs with `profileClubs: { [key]: { club: 'บ้านทองหยอด', … } }` → that player row has `profile_club = 'บ้านทองหยอด'` and `club` (entry club) unchanged.
  - `a new club changes the source version` → `syncMatchDb` with `loadExtras` returning a different `profileClubs` rebuilds (status `built`), same one is `unchanged`.
  - `findPlayer returns profileClub`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** SCHEMA_NOTES lines: `players.club is the name the player entered under most often (any kind); players.profile_club is the club (สโมสร) on their BAT profile now (profile_club_at = when checked, NULL = not checked yet). "ทีม", "สังกัด", "สโมสร", team and club mean profile_club; for a fresh value use the player_club tool.` and `match_players.club is the affiliation the player entered that tournament under; club_kind is country, province, school, university or club (club = an entry name, not necessarily their club). Latest school: filter club_kind = 'school', newest date first.`
- [ ] **Step 4: Run** `npx jest __tests__/match-db` → PASS.
- [ ] **Step 5: Commit** `feat(match-db): store the BAT profile club per player`.

### Task 4: Route and `player_club` tool

**Files:**
- Create: `app/api/players/current-club/route.ts`, `mcp/batmatch-db/current-club.ts`
- Modify: `mcp/batmatch-db/server.ts` (register tool)
- Test: `__tests__/api-players-current-club-route.test.ts`, `__tests__/mcp-player-club.test.ts`

**Interfaces:**
- Consumes: `refreshCurrentClub` (Task 2), `MatchDbReader.findPlayer` (Task 3).
- Produces:
  - `GET /api/players/current-club?slug=<player_key>` → 200 `{ club, checkedAt, source: 'cached' | 'fetched' }`; 404 `{ error: 'no BAT appearance' }`; 502 `{ error, club?, checkedAt? }` on failure with the stale entry if any; 400 without `slug`. `dynamic = 'force-dynamic'`, `maxDuration = 30`.
  - Tool `player_club` input `{ player: string }` → `{ players: Array<{ name, playerKey, profileClub: string | null, checkedAt: string | null, affiliations: Array<{ kind: AffiliationKind; name: string; lastPlayed: string; tournament: string }>, note?: string }> }` — BAT hits of `findPlayer(player, 5)`; for each, call the route (via `appUrl`, 25 s timeout, like `fetchDetailViaApp`); `affiliations`: for each `club_kind`, the newest entry in the last 12 months (one per kind, plus every distinct `club`-kind name in that window, newest first, max 3).
  - Tool description must say: "ทีม, สังกัด, สโมสร, team and club mean the club on the BAT profile (profileClub): give it first, then the other affiliations by kind (โรงเรียน, จังหวัด, มหาวิทยาลัย, ทีมชาติ). A club-kind affiliation is only a name they entered under (ลงในนาม), never their สโมสร. For a question about one kind (school, province), answer from that kind's entry with its tournament and date."

- [ ] **Step 1: Write failing tests:**
  - Route: 400 without slug; 200 with a mocked `refreshCurrentClub` returning `fetched`; 404 for `not_found`; 502 carries the stale club.
  - Tool: `one player returns profile club and affiliations by kind` (route stub returns บ้านทองหยอด; DB has entries ซาตี๋, อุทัยธานี, รร.พิทักษ์ศิษย์วิทยา, Thailand → `affiliations` has one each of club/province/school/country with the right names); `several matches return each candidate` (Review Focus 5); `app unreachable gives profileClub null with a note`; `appUrl null never fetches`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the two files plus `__tests__/line-mcp-tools.test.ts` → PASS (the LINE bot lists the new tool automatically; update that test's expected tool list if it pins names).
- [ ] **Step 5: Commit** `feat(mcp): player_club tool for a player's current BAT club`.

### Task 5: Monthly sweep

**Files:**
- Modify: `lib/current-club/refresh.ts` (add sweep), `instrumentation.ts` (call it in the discovery tick after the upcoming refresh)
- Test: `__tests__/current-club-sweep.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: `sweepCurrentClubs(opts?: { now?: Date; limit?: number; gapMs?: number; file?: string; db?: Database.Database; refresh?: typeof refreshCurrentClub }): Promise<{ refreshed: number; failed: number; changed: boolean }>` — candidates: distinct BAT `player_key` with `matches.date >= now − 12 months`, whose cache entry is missing or older than 30 days, oldest `fetchedAt` first (missing first); calls `refresh(key, { maxAgeMs: SWEEP_MAX_AGE_MS })` one at a time; stops after 3 consecutive failures; `changed` is true when any club differs from before.

- [ ] **Step 1: Write failing tests:** `takes at most 6, missing first then oldest`; `skips players with no match in 12 months`; `skips entries under 30 days`; `stops after 3 consecutive failures`; `changed only when a club differs`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement**, then in `instrumentation.ts` after `refreshUpcomingBatEvents`: `const clubs = await sweepCurrentClubs().catch(() => ({ changed: false }))` and add `clubs.changed ||` to the rebuild condition next to `upcoming.changed`. Comment: `// Profile clubs of active BAT players, about monthly (6 per tick).`
- [ ] **Step 4: Full check:** `npx tsc --noEmit -p .` → no output; `npx jest --ci` → all pass; `npm run build` → exit 0.
- [ ] **Step 5: Docs.** One line in `docs/line-webhook.md` under "Upcoming tournaments and points": the `player_club` tool, 7-day ask cache, monthly sweep of players active in 12 months.
- [ ] **Step 6: Commit** `feat(players): sweep active BAT players' clubs monthly`.

### Task 6: Ship (needs Ed's approval)

- [ ] **Step 1:** Push and deploy with the DEPLOY.md one-liner.
- [ ] **Step 2:** `curl -s 'http://127.0.0.1:3000/api/players/current-club?slug=<ธนานนท์'s key>'` on the server → `club: "บ้านทองหยอด"`.
- [ ] **Step 3:** Ed asks the bot `ธนานนท์ พิสฐศาสน์ อยู่ทีมอะไร` → สโมสร บ้านทองหยอด, then โรงเรียน, จังหวัด and ทีมชาติ, with ซาตี๋ as a name he entered under.
