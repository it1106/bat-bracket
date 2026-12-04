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

/** BATMATCH_DB, else the repo's .cache/batmatch.db located from this file,
 *  so the server works whatever directory SSH starts it in. */
export function serverDbPath(): string {
  return process.env.BATMATCH_DB || path.resolve(__dirname, '..', '..', '.cache', 'batmatch.db')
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

export function createBatmatchDbServer(reader: MatchDbReader): McpServer {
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
      + 'It matches the stored name only: a Thai BAT player is found by their Thai name; their English (BWF) row, if any, carries linked_key.',
    inputSchema: {
      name: z.string().min(1).describe('Part of the player name'),
      limit: z.number().int().min(1).max(50).optional().describe('Maximum results, default 10'),
    },
    annotations: READ_ONLY,
  }, ({ name, limit }) => run(() => reader.findPlayer(name, limit)))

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
