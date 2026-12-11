// batmatch-db: a read-only MCP server over the match DB (.cache/batmatch.db,
// built by lib/match-db). Lets Claude look up players and run SQL over every
// finished BAT / BWF match BATMatch knows about.
//
// Run (stdio):  npx tsx mcp/batmatch-db/server.ts
// Over SSH:     ssh root@172.16.88.198 /usr/bin/node /root/app/node_modules/tsx/dist/cli.mjs /root/app/mcp/batmatch-db/server.ts
// stdout carries the MCP protocol: never print to it. Log to stderr.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import path from 'path'
import { z } from 'zod'
// Relative, not @/: tsx reads tsconfig paths from the working directory, and
// over SSH that is /root, not the app.
import { MatchDbReader, MAX_ROWS, QUERY_TIMEOUT_MS } from '../../lib/match-db/query'
import { filterLiveSchedule, liveSchedulePath, readLiveSchedule } from '../../lib/match-db/live'
import { AliasStore } from '../../lib/search-aliases-store'
import { aliasHits } from '../../lib/searchAliasExpand'
import { getRanking, setRankingDir } from './ranking'
import { playerClub } from './current-club'

/** BATMATCH_DB, else the repo's .cache/batmatch.db located from this file,
 *  so the server works whatever directory SSH starts it in. */
export function serverDbPath(): string {
  return process.env.BATMATCH_DB || path.resolve(__dirname, '..', '..', '.cache', 'batmatch.db')
}

/** Birth years from the match DB (players.player_key is the ranking slug),
 *  loaded once per provider per call. A DB that cannot be read means unknown. */
function birthYearLookup(reader: MatchDbReader): (provider: 'bat' | 'bwf', slug: string) => number | null {
  const maps = new Map<string, Map<string, number>>()
  return (provider, slug) => {
    let m = maps.get(provider)
    if (!m) {
      try { m = reader.birthYears(provider) } catch { m = new Map() }
      maps.set(provider, m)
    }
    let decoded = slug
    try { decoded = decodeURIComponent(slug) } catch { /* keep */ }
    return m.get(slug) ?? m.get(decoded) ?? m.get(encodeURIComponent(decoded)) ?? null
  }
}

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean }

async function run(fn: () => unknown | Promise<unknown>): Promise<ToolResult> {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await fn()) }] }
  } catch (err) {
    return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true }
  }
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

export function createBatmatchDbServer(reader: MatchDbReader, opts: {
  liveFile?: string
  aliasFile?: string
  /** The app's .cache/players directory (ranking boards and player detail). */
  rankingDir?: string
  /** The running app, for fetching a player's missing ranking detail. Null: never fetch. */
  appUrl?: string | null
} = {}): McpServer {
  const liveFile = opts.liveFile ?? liveSchedulePath(serverDbPath())
  setRankingDir(opts.rankingDir ?? path.join(path.dirname(serverDbPath()), 'players'))
  const appUrl = opts.appUrl === undefined ? (process.env.BATMATCH_APP_URL || 'http://127.0.0.1:3000') : opts.appUrl
  // Nicknames are the site's search aliases (managed on /bmstats), kept next
  // to the DB. Re-read when the file changes.
  const aliasStore = new AliasStore(opts.aliasFile ?? path.join(path.dirname(serverDbPath()), 'search-aliases.json'))
  const server = new McpServer({ name: 'batmatch-db', version: '1.0.0' })

  server.registerTool('describe_schema', {
    description: 'Start here. Describes the BATMatch match database (Thai badminton: BAT junior/national tournaments and BWF events): '
      + 'tables, columns, row counts, when it was built, and the conventions you need to write correct SQL.',
    inputSchema: {},
    annotations: READ_ONLY,
  }, () => run(() => reader.describeSchema()))

  server.registerTool('find_player', {
    description: 'Find players by part of their name (Thai or English, case-insensitive). Returns provider, playerKey, name, club or '
      + 'country, birth year (null when unknown) and match count. Use it before filtering by a player: names are mostly Thai and the same name can exist under both providers. '
      + 'It matches the stored name: a Thai BAT player is found by their Thai name, a BWF player by their English one. '
      + 'Nicknames work too: a short name the site knows (e.g. "Ren") also finds the full names it stands for, listed first with '
      + 'nickname saying which ("ren → รวิณ"). One person can come back twice, once per provider.',
    inputSchema: {
      name: z.string().min(1).describe('Part of the player name, or a nickname'),
      limit: z.number().int().min(1).max(50).optional().describe('Maximum results, default 10'),
    },
    annotations: READ_ONLY,
  }, ({ name, limit }) => run(() => reader.findPlayer(name, limit, aliasStore.list())))

  server.registerTool('query', {
    description: `Run one read-only SQLite SELECT (or WITH ... SELECT) against the match database. Returns columns and rows as JSON, `
      + `at most ${MAX_ROWS} rows (truncated: true when cut), stopped after ${QUERY_TIMEOUT_MS / 1000} s. `
      + 'Aggregate in SQL rather than fetching raw rows. The player_matches view (one row per player per match) answers most player questions.',
    inputSchema: {
      sql: z.string().min(1).describe('A single SELECT / WITH statement'),
      params: z.array(z.union([z.string(), z.number(), z.null()])).optional().describe('Values for ? placeholders'),
    },
    annotations: READ_ONLY,
  }, ({ sql, params }) => run(() => reader.query(sql, params ?? [])))

  server.registerTool('live_schedule', {
    description: 'Matches of tournaments being played now, from today on: scheduled (in the order of play), in_progress, '
      + 'finished, or not_scheduled (a match-up the published bracket already shows but the order of play does not list yet: '
      + 'no date, time or court). Use it for upcoming match-ups ("who does X play next", "when is the QF"): the match database '
      + 'holds finished matches only and is rebuilt at most hourly. source says where a match came from (schedule or bracket). '
      + 'An open bracket slot has an empty side and side1_from/side2_from: the match whose winner fills it. Refreshed every few '
      + 'minutes; ageMinutes says how old it is. Each player carries player_key, the same key as in the database, so past '
      + 'meetings can be looked up with query.',
    inputSchema: {
      player: z.string().optional().describe('Part of a player name (Thai or English, case-insensitive), a nickname the site knows (e.g. "Ren"), or an exact player_key'),
      tournament: z.string().optional().describe('Part of the tournament name or id'),
      status: z.enum(['scheduled', 'in_progress', 'finished', 'not_scheduled']).optional().describe('Only matches with this status'),
      country: z.string().min(2).max(3).optional().describe('Only matches with a player from this country code on either side, e.g. THA for Thai players (BWF events list countries; BAT events do not). Use it with tournament for "how are Thai players doing at X"'),
      limit: z.number().int().min(1).max(500).optional().describe('Maximum matches, default 100'),
    },
    annotations: { ...READ_ONLY, idempotentHint: false },
  }, (args) => run(() => {
    const live = readLiveSchedule(liveFile)
    if (!live) throw new Error('No live schedule yet: the app writes it every few minutes while it runs.')
    const aliases = aliasStore.list()
    const matches = filterLiveSchedule(live, args, aliases)
    const ageMinutes = Math.max(0, Math.round((Date.now() - Date.parse(live.generatedAt)) / 60_000))
    const nicknames = args.player ? aliasHits(args.player, aliases).map(a => `${a.key} → ${a.value}`) : []
    return { generatedAt: live.generatedAt, ageMinutes, ...(nicknames.length && { nicknames }), count: matches.length, matches }
  }))

  server.registerTool('get_ranking', {
    description: 'Official BAT and BWF (Badminton Asia Junior) rankings, from the weekly publications BATMatch keeps. '
      + 'Without a player: the board for a category (top `limit`). With a player: every category they are ranked in — rank, '
      + 'points, partner for doubles, and the results that make up the points (tournament, credit, whether it is in the counted '
      + 'top 10, and dropsOn: the first publication without it) — plus deductions: each future publication where the total '
      + 'changes, what drops, what replaces it from outside the top 10, and the points before and after (to as_of, else a year '
      + 'ahead). Give as_of (YYYY-MM-DD) for the projected points and rank on that date, with the players around them. '
      + 'Rankings count the best 10 results over 52 weeks; projections assume no new results, and competitors without a '
      + 'cached ranking detail keep their current points (competitorsWithDetail says how many were projected). '
      + 'A projection into a later year applies junior age limits by year of birth (U15 in 2027: born 2013 or later): '
      + 'older players drop off the board and are listed under agedOut. '
      + 'Categories use the BAT labels: BS/GS/BD/GD/XD with an age group (BS U15, XD U13), or MS/WS/MD/WD/XD for open. '
      + 'Players are found by registered name (Thai on BAT, English on BWF) or a nickname the site knows (e.g. "Ren").',
    inputSchema: {
      player: z.string().optional().describe('Part of a player name, a nickname the site knows, or a playerKey'),
      category: z.string().optional().describe('e.g. "BS U15", "GD U13", "XD U17", "MS"; required without a player'),
      provider: z.enum(['bat', 'bwf']).optional().describe('Only this provider; default both'),
      as_of: z.string().optional().describe('Project to this date, YYYY-MM-DD (e.g. 2027-03-31)'),
      limit: z.number().int().min(1).max(500).optional().describe('Board rows to return, default 20'),
    },
    annotations: { ...READ_ONLY, idempotentHint: false, openWorldHint: true },
  }, (args) => run(() => getRanking({
    player: args.player, category: args.category, provider: args.provider, asOf: args.as_of, limit: args.limit,
    aliases: aliasStore.list(), appUrl, birthYear: birthYearLookup(reader),
  })))

  server.registerTool('player_club', {
    description: 'A BAT player\'s team / affiliation. ทีม, สังกัด, สโมสร, team and club mean the club on their BAT profile '
      + '(profileClub, checked at most a week ago): give it first, then the other affiliations by kind — โรงเรียน (school), '
      + 'จังหวัด (province), มหาวิทยาลัย (university), ทีมชาติ (country) — each with the tournament and date they last entered under it. '
      + 'A club-kind affiliation is only a name they entered under (ลงในนาม), never their สโมสร. For a question about one kind '
      + '(which school, which province), answer from that kind\'s entry. profileClub null with checkedAt and no note: their BAT '
      + 'profile lists no club. profileClub null with a note: the profile could not be checked now. Either way never present an '
      + 'entry name as their club. changes lists club moves we noticed (from → to, between previousCheckAt and noticedAt); '
      + 'only moves since BatMatch began checking profiles in December 2026 are known. entrySwitches are one-way switches in the '
      + 'club name they entered tournaments under (ลงในนาม X until lastAsFrom, Y from firstAsTo): evidence of a move, older history '
      + 'included; say it is from entries. For moves across players, query club_changes and entry_club_switches. '
      + 'Several players can match a name: list them.',
    inputSchema: {
      player: z.string().min(1).describe('Part of a player name (Thai), a nickname the site knows, or a playerKey'),
    },
    annotations: { ...READ_ONLY, idempotentHint: false, openWorldHint: true },
  }, ({ player }) => run(() => playerClub(reader, { player, appUrl, aliases: aliasStore.list() })))

  return server
}

async function main(): Promise<void> {
  const file = serverDbPath()
  await createBatmatchDbServer(new MatchDbReader(file)).connect(new StdioServerTransport())
  console.error(`[batmatch-db] ready, db=${file}`)
}

if (require.main === module) {
  main().catch(err => { console.error('[batmatch-db] fatal', err); process.exit(1) })
}
