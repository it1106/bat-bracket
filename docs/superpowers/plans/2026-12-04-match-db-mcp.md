# Match DB + MCP Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a read-only SQLite copy of every resolved match (`.cache/batmatch.db`), keep it in step with the player index, and expose it to Claude through a stdio MCP server started over SSH.

**Architecture:** `rebuildAll()` already assembles per-provider `PlayerIndexTournamentInput[]`; a new `lib/match-db/` module turns those into SQLite in one transaction, writes to a unique temp file and renames it into place. A second module opens that file read-only and answers schema / SQL / player-search requests; a thin MCP server (`mcp/batmatch-db/server.ts`, run with `tsx`) wraps it.

**Tech Stack:** TypeScript, `better-sqlite3`, `@modelcontextprotocol/sdk` + `zod`, `tsx`, Jest (node env, `__tests__/`).

**Spec:** `docs/superpowers/specs/2026-12-04-match-db-mcp-design.md`

## Global Constraints

- Server runs Node **v20.20.2** at `/usr/bin/node`; app at `/root/app`. No `node:sqlite`.
- `better-sqlite3` must be listed in `serverComponentsExternalPackages` in `next.config.js`.
- DB path: `path.join(process.cwd(), '.cache', 'batmatch.db')`, overridable by env `BATMATCH_DB`.
- Build = one transaction, prepared statements, default journal mode (never WAL).
- Temp file name: `batmatch.db.<pid>-<8 hex>.tmp` in `.cache/`; atomic `fs.rename` into place.
- A DB build failure logs `[match-db] build failed err=<msg>` and never throws out of `rebuildAll()`.
- Player keys come from `nameToSlug()`; rounds from `normalizeRound()`; seeds stripped with `stripSeed()` — all in `lib/playerIndex.ts`. Only matches passing `isResolvedMatch()` are stored.
- MCP opens the DB with `{ readonly: true, fileMustExist: true }` and `PRAGMA query_only = ON`; `query` accepts one `SELECT`/`WITH` statement, returns at most **500** rows, aborts after **5 s**.
- Nothing may write to stdout in the MCP server except the MCP transport (logs go to stderr).
- Disk on the server has ~1.8 GB free: delete leftover `batmatch.db.*.tmp` files older than 1 hour at the start of each build.

## Review Focus

1. **Thai names with seeds and odd spacing** ("ณณฐ ตระกูลสม [1]") — must land on the same `player_key` the profile page uses, and `find_player` must find them by a partial Thai or English string. → test in Task 2 and Task 4.
2. **BWF mixed-nation doubles** — each player keeps their own `country`. → test in Task 2.
3. **A tournament with no resolved matches / an empty provider** — build still succeeds and that provider simply has no rows. → test in Task 3.
4. **Two builds racing** (pm2 cluster mode is configured for 2 instances) — both finish, file is a valid DB, no temp files left. → test in Task 3.
5. **SQL that tries to write through a read path** (`WITH x AS (...) DELETE ...`, `SELECT ...; DROP ...`, `ATTACH`, `PRAGMA writable_schema`) — rejected with a clear error, DB unchanged. → test in Task 4.

---

### Task 1: Add better-sqlite3 and prove the Next build accepts it

**Files:**
- Modify: `package.json` (deps: `better-sqlite3`; devDeps: `@types/better-sqlite3`, `tsx`)
- Modify: `next.config.js:4` (add `'better-sqlite3'` to `serverComponentsExternalPackages`)
- Create: `lib/match-db/schema.ts`
- Test: `__tests__/match-db-schema.test.ts`

**Interfaces:**
- Produces: `export const MATCH_DB_SCHEMA_VERSION = 1`; `export const SCHEMA_SQL: string` (all `CREATE TABLE` / `CREATE INDEX` / `CREATE VIEW` from the spec's Schema section); `export const SCHEMA_NOTES: string` (plain-English conventions for the AI — see Task 4); `export function matchDbPath(): string` (env `BATMATCH_DB` or `.cache/batmatch.db`).

- [ ] **Step 1: Install** — `npm install better-sqlite3 && npm install -D @types/better-sqlite3 tsx`. Expected: installs without a native compile error.
- [ ] **Step 2: Write the failing test** `applies schema to an in-memory db`: `new Database(':memory:')`, `db.exec(SCHEMA_SQL)`, assert `sqlite_master` contains tables `meta, tournaments, players, matches, match_sets, match_players` and view `player_matches`; assert `matchDbPath()` ends with `.cache/batmatch.db` and equals `/x/y.db` when `process.env.BATMATCH_DB='/x/y.db'`.
- [ ] **Step 3: Run** `npx jest __tests__/match-db-schema.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 4: Implement `lib/match-db/schema.ts`.** Column names exactly as in the spec. `player_matches` view: one row per `match_players` row joined to `matches` + `tournaments`; `won = (side = winner_side)`; `sets_won/sets_lost/points_won/points_lost` summed from `match_sets` oriented to the player's side; `partner_names`, `opponent_names`, `opponent_keys` via `group_concat(... , ' / ')` over the other rows of the same match.
- [ ] **Step 5: Run** the test — Expected: PASS.
- [ ] **Step 6: Edit `next.config.js`, then run `npm run build`.** Expected: build succeeds. If it fails on `better-sqlite3`, stop and report — do not switch library silently.
- [ ] **Step 7: Commit** — `git add package.json package-lock.json next.config.js lib/match-db/schema.ts __tests__/match-db-schema.test.ts && git commit -m "feat(match-db): add better-sqlite3 and the match DB schema"`

### Task 2: Build the DB from tournament inputs

**Files:**
- Create: `lib/match-db/build.ts`
- Test: `__tests__/match-db-build.test.ts` (fixtures inline, shaped as `PlayerIndexTournamentInput`)

**Interfaces:**
- Consumes: `SCHEMA_SQL`, `MATCH_DB_SCHEMA_VERSION` (Task 1); `nameToSlug`, `stripSeed`, `normalizeRound`, `isResolvedMatch` from `lib/playerIndex.ts`.
- Produces:
  ```ts
  export interface MatchDbInputs {
    byProvider: Partial<Record<'bat' | 'bwf', PlayerIndexTournamentInput[]>>
    levels: Record<string, number>          // upper-cased tournament id -> BAT level
    links: Array<{ batSlug: string; bwfSlug: string }>  // identity map, non-rejected only
    sourceVersion: string
  }
  export function writeMatchDb(file: string, inputs: MatchDbInputs): { matches: number; players: number }
  export function parseEventLabel(label: string): { discipline: 'MS'|'WS'|'MD'|'WD'|'XD'|null; ageGroup: string|null }
  export function parseDurationMinutes(raw?: string): number | null
  ```

- [ ] **Step 1: Write failing tests:**
  - `parseEventLabel`: `'BS U15'→{MS,'U15'}`, `'GS U17'→{WS,'U17'}`, `'BD U13'→{MD,'U13'}`, `'GD U15'→{WD,'U15'}`, `'XD-U19'→{XD,'U19'}`, `'MS-U19'→{MS,'U19'}`, `'WD U15'→{WD,'U15'}`, `'Open'→{null,null}`.
  - `parseDurationMinutes`: `'25 min'→25`, `'15m'→15`, `'1h 05m'→65`, `''→null`, `undefined→null`.
  - `writeMatchDb` with one BAT tournament (singles final `"ณณฐ ตระกูลสม [1]"` vs `"กฤษิกร เชยกีวงศ์ [2]"`, winner 2, retired, scores `[{t1:16,t2:15}]`, `draw:'BS U19'`, `dateIso:'2026-07-30'`, `duration:'21m'`, clubs map for both playerIds), one BAT doubles walkover, one unresolved match (`winner:null`, not walkover/retired), and one BWF tournament with an XD match whose two side-1 players have `country:'THA'` and `'MAS'`:
    - `matches` row count = 3 (unresolved skipped); returned `{ matches: 3 }`.
    - singles row: `discipline='MS'`, `age_group='U19'`, `round='Final'`, `winner_side=2`, `retired=1`, `duration_min=21`, `score_text='16-15'`, `sets_played=1`, `date='2026-07-30'`.
    - `match_players` for that match: `player_key = nameToSlug('ณณฐ ตระกูลสม [1]')`, `name='ณณฐ ตระกูลสม'`, `seed='1'`, `club` from the clubs map.
    - BWF XD: the two side-1 players have `country` `'THA'` and `'MAS'`.
    - `players` has one row per (provider, key); `linked_key` set when `links` pairs them.
    - `player_matches` for the singles winner: `won=1`, `sets_won=1`, `points_won=15`, `points_lost=16`, `opponent_names='ณณฐ ตระกูลสม'`.
    - `meta` has `source_version`, `schema_version='1'`, `built_at`, `match_count='3'`.
    - `PRAGMA journal_mode` on the written file is not `wal`.
- [ ] **Step 2: Run** `npx jest __tests__/match-db-build.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement `lib/match-db/build.ts`.** Opens `file` with `better-sqlite3`, `exec(SCHEMA_SQL)`, then one `db.transaction(() => ...)()` with prepared inserts. Event label = `m.eventName || m.draw`. Discipline: first two letters of the label upper-cased, map `BS|MS→MS, GS|WS→WS, BD|MD→MD, GD|WD→WD, XD→XD`; age: `/U\s*-?\s*(\d{2})/i`. Seed: the text inside a leading/trailing `[...]`/`(...)` the `stripSeed` regexes remove. `players.club` = the most frequent club across that player's matches (same rule as the index's `clubs[0]`); `players.country` = first seen. Add `linked_key TEXT` to `players` in `SCHEMA_SQL` (spec calls it `combined_key`; holds the other provider's slug). Close the DB before returning.
- [ ] **Step 4: Run** the test — Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(match-db): write matches, players and sets to SQLite"`

### Task 3: Keep the DB in step with the player index

**Files:**
- Create: `lib/match-db/sync.ts`
- Modify: `lib/player-index-rebuild.ts` (extract input gathering; call sync at the end of `rebuildAll`)
- Create: `scripts/build-match-db.ts`
- Test: `__tests__/match-db-sync.test.ts`

**Interfaces:**
- Consumes: `writeMatchDb`, `MatchDbInputs` (Task 2); `matchDbPath`, `MATCH_DB_SCHEMA_VERSION` (Task 1); `readMeta` from `lib/tournament-meta.ts`; `readIdentityMap` from `lib/player-index-cache.ts`.
- Produces:
  ```ts
  // lib/player-index-rebuild.ts
  export async function collectProviderInputs(provider: 'bat' | 'bwf', opts?: { ensureDay?: EnsureDay; activeData?: Map<string, MatchesData> }): Promise<PlayerIndexTournamentInput[]>
  // lib/match-db/sync.ts
  export type SyncResult = { status: 'built'; matches: number } | { status: 'unchanged' } | { status: 'failed'; error: string }
  export async function syncMatchDb(byProvider: MatchDbInputs['byProvider'], opts?: { file?: string; force?: boolean }): Promise<SyncResult>
  ```

- [ ] **Step 1: Write failing tests** (temp dir via `fs.mkdtemp`, pass `file`):
  - `builds when no db exists` → `status:'built'`, file opens, `matches` count matches fixture.
  - `skips when source version unchanged` → second call `status:'unchanged'`, file mtime unchanged.
  - `rebuilds when inputs change` → add a match, `status:'built'`.
  - `force rebuilds` → `{ force: true }` gives `status:'built'`.
  - `empty provider` → `byProvider: { bat: [], bwf: [fixture] }` builds; no BAT rows.
  - `failure is contained` → make `writeMatchDb` throw (jest.spyOn) → resolves `status:'failed'`, existing DB file untouched, no `*.tmp` left, `console.log` called with a string starting `[match-db] build failed err=`.
  - `concurrent builds` → `Promise.all([syncMatchDb(a,{file,force:true}), syncMatchDb(a,{file,force:true})])` → both `built`, file valid, no `*.tmp` in the dir.
  - `stale temp cleanup` → a `batmatch.db.1-deadbeef.tmp` with mtime 2 h ago is gone after a build; one with mtime now is kept.
- [ ] **Step 2: Run** `npx jest __tests__/match-db-sync.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement `syncMatchDb`.** Source version = sha256 of `MATCH_DB_SCHEMA_VERSION` + each tournament's id + a hash of its resolved matches (reuse the approach of `computeSourceVersion` in `player-index-rebuild.ts`; export it if that's the simplest way). Read the existing file's `meta.source_version` read-only (missing/corrupt file ⇒ rebuild). Levels from `readMeta(id)?.level` for each BAT tournament; links from `readIdentityMap()` excluding `rejected`. Write to the unique temp name, `fs.rename`, `fs.rm` the temp on failure. Whole body in try/catch.
- [ ] **Step 4: Refactor `rebuildAll`.** Move the per-provider candidate/input loop body (`player-index-rebuild.ts:45-136`) into `collectProviderInputs`, unchanged in behaviour. In `rebuildAll`, keep each provider's inputs in a map; after the combined step call `await syncMatchDb(inputsMap)` and log `[match-db] <status> matches=<n>`. A provider whose collection threw contributes nothing and the DB sync is skipped for that run (don't build a DB missing a provider that normally has data).
- [ ] **Step 5: Run** `npx jest __tests__/match-db-sync.test.ts` and the existing index tests: `npx jest player-index` — Expected: all PASS.
- [ ] **Step 6: Write `scripts/build-match-db.ts`** (`// Run with: npx tsx scripts/build-match-db.ts [--force]`): collects both providers with `collectProviderInputs`, calls `syncMatchDb(..., { force })`, prints the result as JSON, exits 1 on `failed`. Run it locally: Expected: `{"status":"built","matches":<~20000+>}` and `.cache/batmatch.db` exists.
- [ ] **Step 7: Cross-check on the real cache:** for 5 players from `.cache/players/index-bat.json` (take the top 5 by `totals.matches`), `SELECT count(*), sum(won) FROM player_matches WHERE provider='bat' AND player_key=?` equals `totals.matches` / `totals.wins`. Expected: all equal. A mismatch is a bug in Task 2, not something to explain away.
- [ ] **Step 8: Commit** — `git commit -m "feat(match-db): rebuild the match DB alongside the player index"`

### Task 4: Read-only query layer

**Files:**
- Create: `lib/match-db/query.ts`
- Test: `__tests__/match-db-query.test.ts`

**Interfaces:**
- Consumes: `matchDbPath`, `SCHEMA_NOTES` (Task 1); a DB built by `writeMatchDb` (Task 2) in tests.
- Produces:
  ```ts
  export class MatchDbReader {
    constructor(file?: string)                      // default matchDbPath()
    describeSchema(): { builtAt: string; sourceVersion: string; tables: Array<{ name: string; type: 'table'|'view'; rows: number; columns: Array<{ name: string; type: string }> }>; notes: string }
    query(sql: string, params?: unknown[]): { columns: string[]; rows: unknown[][]; rowCount: number; truncated: boolean }
    findPlayer(text: string, limit?: number): Array<{ provider: string; playerKey: string; name: string; club: string|null; country: string|null; matches: number }>
  }
  export class QueryRejected extends Error {}
  ```

- [ ] **Step 1: Write failing tests** against a fixture DB:
  - `query` returns columns + rows for `SELECT event_name, count(*) FROM matches GROUP BY 1`.
  - `query` rejects with `QueryRejected`: `DELETE FROM matches`, `WITH x AS (SELECT 1) DELETE FROM matches`, `SELECT 1; DROP TABLE matches`, `ATTACH DATABASE '/tmp/x' AS x`, `PRAGMA writable_schema=1`, `INSERT INTO meta VALUES ('a','b')`; afterwards `matches` count is unchanged.
  - `query` caps: `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1000) SELECT i FROM n` → 500 rows, `truncated:true`, `rowCount:500`.
  - `query` timeout: a recursive CTE to 1e9 rows with an aggregate → throws an error whose message contains `5 s` within ~6 s.
  - `findPlayer('ตระกูลสม')` and `findPlayer('ณณฐ')` both find the seeded fixture player, name without seed; case-insensitive Latin match for a BWF fixture name.
  - `describeSchema()` lists all tables + `player_matches`, non-zero row counts, and `notes === SCHEMA_NOTES`.
  - `reopens after rebuild`: build fixture A, read count; rebuild file via rename with fixture B (different count); next `query` returns B's count.
- [ ] **Step 2: Run** `npx jest __tests__/match-db-query.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Guard: strip comments, trim trailing `;`, reject if any `;` remains, require `^\s*(SELECT|WITH)\b` (case-insensitive), then `stmt.reader === true` (better-sqlite3) as the final check. Timeout: `db.function`-free approach — run with `stmt.iterate()` and check elapsed time every 1000 rows plus `db.pragma` progress isn't available, so use `better-sqlite3`'s `timeout` for locks and interrupt via a worker if iterate-based checking can't stop a single long aggregate; pick whichever passes the timeout test and note it in a code comment. Reopen when `fs.statSync(file).mtimeMs` or `ino` differs from what was opened. `findPlayer`: `LIKE '%'||?||'%'` on `players.display_name` (Latin lowered both sides), ordered by match count desc, default limit 10. Write `SCHEMA_NOTES` in Task 1's file: rounds (`R64…QF, SF, Final, RR`), disciplines, `age_group`, BAT vs BWF providers, `player_key` = profile slug, walkovers count as results but have no sets, dates are ISO, names are mostly Thai — use `find_player` first.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(match-db): read-only query layer for the match DB"`

### Task 5: MCP server

**Files:**
- Modify: `package.json` (deps: `@modelcontextprotocol/sdk`, `zod`)
- Create: `mcp/batmatch-db/server.ts`
- Test: `__tests__/mcp-batmatch-db.test.ts`

**Interfaces:**
- Consumes: `MatchDbReader`, `QueryRejected` (Task 4).
- Produces: `export function createBatmatchDbServer(reader: MatchDbReader): McpServer`; when run as main (`tsx mcp/batmatch-db/server.ts`) connects it to `StdioServerTransport`.
- Tools (names exact): `describe_schema` (no input), `query` (`{ sql: string }`), `find_player` (`{ name: string, limit?: number (1-50) }`). Results returned as one text content block of JSON. `QueryRejected` and SQL errors come back as `isError: true` with the message, never thrown out of the server. All three tools annotated `readOnlyHint: true`.

- [ ] **Step 1: Install** — `npm install @modelcontextprotocol/sdk zod`.
- [ ] **Step 2: Write failing test:** link `createBatmatchDbServer(new MatchDbReader(fixtureFile))` to an SDK `Client` via `InMemoryTransport.createLinkedPair()`; assert `listTools()` names are exactly the three above; `callTool('query', { sql: 'SELECT count(*) AS n FROM matches' })` text parses to `rows[0][0] === <fixture count>`; `callTool('query', { sql: 'DELETE FROM matches' })` has `isError: true`; `callTool('find_player', { name: 'ตระกูลสม' })` returns the fixture player.
- [ ] **Step 3: Run** `npx jest __tests__/mcp-batmatch-db.test.ts` — Expected: FAIL.
- [ ] **Step 4: Implement `mcp/batmatch-db/server.ts`.** Tool descriptions tell the AI to call `describe_schema` first and `find_player` before filtering by a player. Main entry logs only to stderr. If the DB file is missing, tools return `isError` with "match DB not built yet — run `npx tsx scripts/build-match-db.ts` on the server".
- [ ] **Step 5: Run** — Expected: PASS. Also run the server by hand: `npx tsx mcp/batmatch-db/server.ts < /dev/null` exits cleanly with nothing on stdout.
- [ ] **Step 6: Run the full suite and build:** `npm test && npm run build` — Expected: all PASS, build succeeds (the `mcp/` file is type-checked by Next's `**/*.ts` include).
- [ ] **Step 7: Commit** — `git commit -m "feat(mcp): batmatch-db MCP server over the match DB"`

### Task 6: Deploy, register in Claude, document

Push, deploy and SSH steps each need Ed's go-ahead at the time.

**Files:**
- Modify: `DEPLOY.md` (new section "Match DB + MCP server")
- Modify: `README.md` (one line under Features or Stack)

- [ ] **Step 1: Deploy** with the one-liner in `DEPLOY.md` (push, pull, `npm install`, build, `pm2 reload bat-bracket`). Expected: `pm2 list` shows `bat-bracket` online.
- [ ] **Step 2: First build on the server:** `ssh root@172.16.88.198 'cd /root/app && npx tsx scripts/build-match-db.ts'` — Expected: `{"status":"built",...}`; `ls -la .cache/batmatch.db` shows a file in the tens of MB; `df -h /root` still shows > 1.5 GB free.
- [ ] **Step 3: Repeat the Task 3 Step 7 cross-check on the server's DB** against the server's `index-bat.json`. Expected: equal.
- [ ] **Step 4: Register in Claude Code** (user scope):
  ```bash
  claude mcp add batmatch-db --scope user -- ssh -o BatchMode=yes root@172.16.88.198 /usr/bin/node /root/app/node_modules/tsx/dist/cli.mjs /root/app/mcp/batmatch-db/server.ts
  ```
  (and the same command/args in Claude Desktop's config if Ed wants it there). Expected: `claude mcp list` shows `batmatch-db` connected.
- [ ] **Step 5: Smoke test from Claude:** `describe_schema`, `find_player` for a known player, and one analysis query (e.g. a player's win rate by discipline this year). Expected: sensible answers, no errors.
- [ ] **Step 6: Confirm automatic refresh:** after the next scheduled index rebuild, `pm2 logs bat-bracket --lines 200 | grep match-db` shows a `[match-db] built` or `unchanged` line.
- [ ] **Step 7: Document** in `DEPLOY.md`: what the DB is, that it's disposable (`rm .cache/batmatch.db && npx tsx scripts/build-match-db.ts`), the registration command, and the SSH/stdout caveat. Commit — `git commit -m "docs: match DB and batmatch-db MCP server"`
