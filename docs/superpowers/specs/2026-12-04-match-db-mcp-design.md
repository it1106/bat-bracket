# Match database (SQLite) + MCP server for AI analysis — design

Date: 2026-12-04

## Intent

Ed wants an AI (Claude) to analyse BATMatch's match data: ask open-ended
questions about players, tournaments, results and trends, and get answers
grounded in the real data.

Today there is no database. The scraper writes JSON under `.cache/`. The
per-tournament files are small and bounded, but the two player-index files
(on the server: `.cache/players/index-combined.json` 185 MB,
`index-bat.json` 178 MB, as of 2026-12-04) hold
every match ever played, are read and parsed whole, and grow with every
tournament. An AI cannot usefully query 124 MB of JSON; it can query SQL.

## Goals

- A SQLite file, `.cache/batmatch.db`, holding every resolved match the
  player index knows about, in plain tables an AI can query with SQL.
- It is rebuilt automatically whenever the player index is rebuilt, so it is
  never more stale than the player profiles on the site.
- An MCP server that lets Claude (Desktop / Code) inspect the schema and run
  read-only SQL against that file.

## Non-goals

- Moving the app off JSON. The scraper and every cache module keep writing
  JSON exactly as today; the DB is a derived copy.
- Making the app's player profiles read from SQLite. Possible later, separate
  change.
- Exposing the MCP server publicly or to app users.
- Live / in-progress match data. The DB covers what the player index covers.

## Anti-goals (would be a failure even if it works)

- Anything the AI does can change data, or slow / crash the live app.
- A broken DB build breaks the player-index rebuild or the site.
- A new network port or public endpoint on `ezebat.lan` / `batmatch.app`.

## Approaches considered

1. **MCP calls the existing `/api/*` routes.** No new storage, but the AI only
   gets the questions those routes already answer; no free-form analysis.
2. **Full migration to Postgres/SQLite as the primary store.** Fixes the
   124 MB files properly, but means rewriting the scraper and every cache
   module and running another service. Far too much risk for the goal.
3. **Derived SQLite built from the cache + read-only MCP over SQL** —
   *chosen by Ed.* JSON stays the source of truth; the DB is disposable
   (delete and rebuild); the AI gets full SQL.

## Design

### Where the DB is built

`lib/player-index-rebuild.ts` `rebuildAll()` already gathers, per provider
(`bat`, `bwf`), a list of `PlayerIndexTournamentInput` (tournament id, name,
date, full `MatchesData` with day caches merged in, club map). That is
exactly the input the DB needs.

After the per-provider loop, `rebuildAll()` calls a new
`buildMatchDb(inputsByProvider, identityMap)` in a new `lib/match-db.ts`:

- Skip if a `meta` row in the existing DB records the same combined source
  version (hash of both providers' `computeSourceVersion`) — no work when
  nothing changed.
- Otherwise write a fresh DB to a uniquely named temp file
  (`.cache/batmatch.db.<pid>-<random>.tmp`), then atomically rename it over
  `.cache/batmatch.db`. Readers never see a half-built file. The name must be
  unique because pm2 runs **two cluster instances** (`ecosystem.config.js`)
  and both can run `rebuildAll()`; last rename wins, which is fine since both
  build from the same inputs.
- Wrapped in try/catch: a failure logs
  `[match-db] build failed err=...` and returns. It must never make
  `rebuildAll()` fail or skip the index write.
- Also a CLI entry, `scripts/build-match-db.ts`, that builds the DB from the
  current `.cache/` on demand (for first run, local dev, and debugging).

Inputs that the player index skips are skipped here too: use the same
`isResolvedMatch` filter, so the DB and the profile pages agree on counts.

### Hard constraints (each one protects an anti-goal)

1. **Build compatibility first.** Before anything else, import
   `better-sqlite3` in `lib/match-db.ts` and run `npm run build` (locally and
   in the server's deploy flow, since it is a native module).
2. **One transaction, prepared statements.** SQLite calls are synchronous and
   block the event loop. The whole build is a single transaction with
   prepared inserts (~20k matches, ~80k player rows: well under a second).
   Never autocommit row by row.
3. **Default journal mode, not WAL**, so renaming the main file leaves no
   `-wal`/`-shm` files behind.
4. **MCP reopens on change.** After the rename, a long-running MCP server
   would still hold the old file. It checks the file's mtime on each call and
   reopens when it changed.
5. **SSH-safe startup.** The MCP command uses the absolute path to `node` on
   the box (non-interactive SSH often lacks nvm's PATH), and nothing may print
   to stdout before the MCP stream starts.
6. `MatchEntry.dateIso` is already stamped on every match in the inputs
   `rebuildAll()` builds (`player-index-rebuild.ts:92-116`); use it for
   `matches.date`.

### SQLite library

`better-sqlite3`. The server runs **Node v20.20.2** (`/usr/bin/node`, checked
2026-12-04), and the built-in `node:sqlite` needs Node 22.5+, so it is out.
`better-sqlite3` ships prebuilt binaries for linux x86_64 / Node 20; add it to
`serverComponentsExternalPackages` in `next.config.js` and confirm
`npm run build` passes before writing anything else.

### Schema

Names, slugs and rounds come from the same helpers the player index uses
(`nameToSlug`, `stripSeed`, `normalizeRound`, `classifyDiscipline` in
`lib/playerIndex.ts`), so a `player_key` here is the same slug as the
`/player/<slug>` page.

```sql
meta(key TEXT PRIMARY KEY, value TEXT)
  -- built_at, source_version, schema_version, match_count

tournaments(
  id TEXT PRIMARY KEY,          -- upper-cased tournament GUID
  provider TEXT,                -- 'bat' | 'bwf'
  name TEXT,
  start_date TEXT,              -- YYYY-MM-DD
  level INTEGER                 -- BAT level 1-6, NULL if unknown
)

players(
  provider TEXT,
  player_key TEXT,              -- slug, matches /player/<slug>
  display_name TEXT,
  club TEXT,                    -- BAT: latest known club; NULL for BWF
  country TEXT,                 -- BWF: country code; NULL for BAT
  combined_key TEXT,            -- identity-map link BAT<->BWF, NULL if none
  PRIMARY KEY (provider, player_key)
)

matches(
  id INTEGER PRIMARY KEY,
  provider TEXT,
  tournament_id TEXT REFERENCES tournaments(id),
  event_name TEXT,              -- e.g. 'BS U17'
  draw TEXT, draw_num TEXT,
  discipline TEXT,              -- MS/WS/MD/WD/XD (from classifyDiscipline)
  age_group TEXT,               -- 'U13'...'U19', 'Open', NULL if unparsable
  round TEXT,                   -- normalised: 'R64'...'QF','SF','F', group rounds
  date TEXT,                    -- YYYY-MM-DD
  scheduled_time TEXT,          -- HH:MM
  court TEXT,
  duration_min INTEGER,
  winner_side INTEGER,          -- 1 or 2
  walkover INTEGER, retired INTEGER,   -- 0/1
  sets_played INTEGER,
  score_text TEXT               -- '21-8 21-8', for display
)

match_sets(match_id, set_no, side1_points, side2_points,
           PRIMARY KEY (match_id, set_no))

match_players(match_id, side, position, provider, player_key,
              name, seed, club, country,
              PRIMARY KEY (match_id, side, position))
```

Plus one view, because almost every player question needs it:

```sql
player_matches  -- one row per player per match
  (player_key, provider, match_id, tournament_id, tournament_name, date,
   event_name, discipline, age_group, round,
   won INTEGER, walkover, retired,
   partner_names, opponent_names, opponent_keys,
   sets_won, sets_lost, points_won, points_lost, duration_min)
```

Indexes on `match_players(player_key)`, `matches(tournament_id)`,
`matches(date)`, `matches(event_name)`.

### MCP server

A small stdio MCP server, `mcp/batmatch-db/server.ts` (TypeScript, official
`@modelcontextprotocol/sdk`), opening the DB **read-only**
(`BATMATCH_DB` env var, default `<repo>/.cache/batmatch.db`).

Tools:

| Tool | What it does |
|---|---|
| `describe_schema` | Tables, columns, the view, row counts, `meta` (built_at), plus short notes on conventions (rounds, disciplines, slugs, Thai names, walkovers). The AI calls this first. |
| `query` | Runs one `SELECT` / `WITH` statement. Rejects anything else. Caps results at 500 rows (says when truncated) and stops after a few seconds. Returns rows as JSON. |
| `find_player` | Name search (Thai or English, partial match, seeds stripped) returning `provider`, `player_key`, display name, club/country and match count — so the AI picks the right player before querying. |

Read-only is enforced three ways: the file is opened read-only, the
statement must start with `SELECT`/`WITH` and be a single statement, and
`PRAGMA query_only = ON`.

### How Claude reaches it

The DB lives on `ezebat.lan`. Claude runs on Ed's Mac. The MCP server runs on
the box and is started over SSH, so no port is opened:

```json
"batmatch-db": {
  "command": "ssh",
  "args": ["root@172.16.88.198", "/usr/bin/node", "/root/app/mcp/batmatch-db/dist/server.js"]
}
```

For local dev the same server runs directly against the local `.cache/`.
(The direct IP is used because `ezebat.lan` mDNS is flaky.)

### Server facts (checked 2026-12-04)

App at `/root/app` under pm2 (2 cluster instances). Disk: 1.8 GB free of
6.9 GB (74% used); `.cache/` is 1.3 GB. The DB is expected to be tens of MB,
plus one temp copy during a build. RAM 8 GB, ~6.4 GB available.

## Testing

- Jest: `buildMatchDb` from small fixtures (BAT singles, BAT doubles, BWF
  mixed-nation pair, walkover, retired, unresolved match skipped) → expected
  rows; rebuild skipped when source version unchanged; failure doesn't throw
  out of `rebuildAll`.
- Jest: `query` guard rejects `INSERT`, `DROP`, `ATTACH`, `PRAGMA`, multiple
  statements; row cap works.
- Cross-check on real cache: per-player win/loss totals from `player_matches`
  equal the player index `totals` for a sample of players.

## Calls made by Claude (Ed to check)

- Who uses it: Ed only, through Claude on Ed's Mac (confirmed by Ed). Not app users.
- DB build hooked into `rebuildAll()` rather than a separate cron.
- `better-sqlite3` (server is on Node 20, so no built-in SQLite).
- MCP over SSH stdio rather than an HTTP endpoint.
- Three tools (schema / SQL / find player) rather than many canned
  question-specific tools: raw SQL lets the AI answer questions we haven't
  thought of.
- `age_group` parsed from the event name; NULL when it can't be.

## Left to the builder

- Exact parsing of `duration` strings and seeds (reuse existing helpers).
- Where the MCP server's build output goes and how it's deployed alongside
  the app (follow `DEPLOY.md`).
- Whether `players.club` is the latest club or the most frequent one.
