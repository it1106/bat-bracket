import fs from 'fs'
import os from 'os'
import path from 'path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { writeMatchDb } from '@/lib/match-db/build'
import { MatchDbReader } from '@/lib/match-db/query'
import { createBatmatchDbServer } from '@/mcp/batmatch-db/server'
import { nameToSlug } from '@/lib/playerIndex'
import { fixtureInputs, match, SEEDED, SEEDED_PLAIN } from '../fixtures/matchDbFixtures'
import { buildLiveSchedule, writeLiveSchedule } from '@/lib/match-db/live'

type TextResult = { content: Array<{ type: string; text: string }>; isError?: boolean }
const json = (r: unknown) => JSON.parse((r as TextResult).content[0].text)

async function connect(reader: MatchDbReader, liveFile = '/nonexistent/live-schedule.json', aliasFile = '/nonexistent/search-aliases.json'): Promise<Client> {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair()
  await createBatmatchDbServer(reader, { liveFile, aliasFile }).connect(serverT)
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(clientT)
  return client
}

describe('batmatch-db MCP server', () => {
  let dir: string, reader: MatchDbReader, client: Client
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-mcp-'))
    const file = path.join(dir, 'batmatch.db')
    const { bat, bwf } = fixtureInputs()
    writeMatchDb(file, { byProvider: { bat: [bat], bwf: [bwf] }, levels: {}, links: [], sourceVersion: 'sv' })
    reader = new MatchDbReader(file)
    client = await connect(reader)
  })
  afterAll(async () => { await client.close(); reader.close(); fs.rmSync(dir, { recursive: true, force: true }) })

  test('lists exactly the six read-only tools', async () => {
    const { tools } = await client.listTools()
    expect(tools.map(t => t.name).sort()).toEqual(['describe_schema', 'find_player', 'get_ranking', 'live_schedule', 'player_club', 'query'])
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true)
  })

  test('query returns rows as JSON', async () => {
    const r = await client.callTool({ name: 'query', arguments: { sql: 'SELECT count(*) AS n FROM matches' } })
    expect((r as TextResult).isError).toBeFalsy()
    expect(json(r)).toMatchObject({ columns: ['n'], rows: [[3]], truncated: false })
  })

  test('a write is refused as a tool error, not a crash', async () => {
    const r = await client.callTool({ name: 'query', arguments: { sql: 'DELETE FROM matches' } }) as TextResult
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toMatch(/SELECT/)
    const after = await client.callTool({ name: 'query', arguments: { sql: 'SELECT count(*) FROM matches' } })
    expect(json(after).rows).toEqual([[3]])
  })

  test('find_player finds a Thai name', async () => {
    const r = await client.callTool({ name: 'find_player', arguments: { name: 'ตระกูลสม' } })
    expect(json(r)).toEqual([expect.objectContaining({ playerKey: nameToSlug(SEEDED), name: SEEDED_PLAIN })])
  })

  test('describe_schema returns tables and notes', async () => {
    const r = await client.callTool({ name: 'describe_schema', arguments: {} })
    const s = json(r)
    expect(s.tables.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(['matches', 'player_matches']))
    expect(s.notes).toMatch(/find_player/)
  })

  test('missing DB is reported as a tool error', async () => {
    const c = await connect(new MatchDbReader(path.join(dir, 'nope.db')))
    const r = await c.callTool({ name: 'describe_schema', arguments: {} }) as TextResult
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toMatch(/not built yet/)
    await c.close()
  })
})

describe('live_schedule tool', () => {
  let dir: string, reader: MatchDbReader
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-live-'))
    const file = path.join(dir, 'batmatch.db')
    const { bat, bwf } = fixtureInputs()
    writeMatchDb(file, { byProvider: { bat: [bat], bwf: [bwf] }, levels: {}, links: [], sourceVersion: 'sv' })
    reader = new MatchDbReader(file)
  })
  afterAll(() => { reader.close(); fs.rmSync(dir, { recursive: true, force: true }) })

  test('returns the matching upcoming matches and how old the snapshot is', async () => {
    const liveFile = path.join(dir, 'live-schedule.json')
    const upcoming = match({
      draw: 'MD U15', round: 'R16', winner: null, scheduledTime: '2026-12-04 13:00:00',
      team1: [{ name: 'Ravin CHUCHAISRI', playerId: '1' }, { name: 'Shuwichak MEECHAI', playerId: '2' }],
      team2: [{ name: 'Do Yeol CHOI', playerId: '3' }, { name: 'LIM Hyun Woo', playerId: '4' }],
    })
    const other = match({ draw: 'WS U15', winner: null, scheduledTime: '2026-12-04 14:00:00',
      team1: [{ name: 'A B', playerId: '5' }], team2: [{ name: 'C D', playerId: '6' }] })
    const data = { days: [{ date: '2026-12-04', dateIso: '2026-12-04', label: '' }], currentDate: '2026-12-04',
      groups: [{ type: 'court', court: 'Court 09', matches: [upcoming, other] }] } as never
    writeLiveSchedule(liveFile, buildLiveSchedule([{ id: 'T1', provider: 'bwf', name: 'Woncheon', data }], '2026-12-04', new Date(Date.now() - 3 * 60_000)))
    const c = await connect(reader, liveFile)
    const r = json(await c.callTool({ name: 'live_schedule', arguments: { player: 'chuchaisri', status: 'scheduled' } }))
    expect(r.ageMinutes).toBe(3)
    expect(r.matches).toHaveLength(1)
    expect(r.matches[0]).toMatchObject({ round: 'R16', court: 'Court 1', scheduled_time: '13:00', status: 'scheduled' })
    expect(r.matches[0].side2.map((p: { name: string }) => p.name)).toEqual(['Do Yeol CHOI', 'LIM Hyun Woo'])
    await c.close()
  })

  test('nicknames from the site search aliases work in find_player and live_schedule', async () => {
    const liveFile = path.join(dir, 'live-nick.json'), aliasFile = path.join(dir, 'search-aliases.json')
    fs.writeFileSync(aliasFile, JSON.stringify({ version: 1, aliases: { 'ren-en': 'Ravin CHUCHAISRI', tks: 'ตระกูลสม' } }))
    const r16 = match({ draw: 'MD U15', round: 'R16', winner: null, scheduledTime: '2026-12-04 13:00:00',
      team1: [{ name: 'Ravin CHUCHAISRI', playerId: '1' }], team2: [{ name: 'Do Yeol CHOI', playerId: '3' }] })
    const data = { days: [{ date: '2026-12-04', dateIso: '2026-12-04', label: '' }], currentDate: '2026-12-04',
      groups: [{ type: 'court', court: 'C', matches: [r16] }] } as never
    writeLiveSchedule(liveFile, buildLiveSchedule([{ id: 'T1', provider: 'bwf', name: 'Woncheon', data }], '2026-12-04'))
    const c = await connect(reader, liveFile, aliasFile)
    const r = json(await c.callTool({ name: 'live_schedule', arguments: { player: 'Ren' } }))
    expect(r.nicknames).toEqual(['ren-en → Ravin CHUCHAISRI'])
    expect(r.matches.map((m: { round: string }) => m.round)).toEqual(['R16'])
    const plain = json(await c.callTool({ name: 'live_schedule', arguments: { player: 'CHOI' } }))
    expect(plain.nicknames).toBeUndefined()
    const hits = json(await c.callTool({ name: 'find_player', arguments: { name: 'TKS' } }))
    expect(hits).toEqual([expect.objectContaining({ name: SEEDED_PLAIN, nickname: 'tks → ตระกูลสม' })])
    await c.close()
  })

  test('no snapshot yet is a tool error', async () => {
    const c = await connect(reader)
    const r = await c.callTool({ name: 'live_schedule', arguments: {} }) as TextResult
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toMatch(/no live schedule/i)
    await c.close()
  })
})

describe('batmatch-db over stdio, started from another directory', () => {
  test('serves tools with a clean stdout and finds the repo DB by default', async () => {
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
    const { serverDbPath } = await import('@/mcp/batmatch-db/server')
    expect(serverDbPath()).toBe(path.join(process.cwd(), '.cache', 'batmatch.db'))

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-stdio-'))
    const file = path.join(dir, 'batmatch.db')
    const { bat, bwf } = fixtureInputs()
    writeMatchDb(file, { byProvider: { bat: [bat], bwf: [bwf] }, levels: {}, links: [], sourceVersion: 'sv' })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), path.join(process.cwd(), 'mcp/batmatch-db/server.ts')],
      cwd: os.tmpdir(),
      env: { PATH: process.env.PATH ?? '', BATMATCH_DB: file },
      stderr: 'pipe',
    })
    const client = new Client({ name: 'test', version: '0' })
    await client.connect(transport)
    const r = await client.callTool({ name: 'query', arguments: { sql: 'SELECT count(*) FROM matches' } })
    expect(json(r).rows).toEqual([[3]])
    // The ranking module loads from another directory too (no @/ imports at
    // runtime): with no ranking cache it answers with a tool error, not a crash.
    const rk = await client.callTool({ name: 'get_ranking', arguments: { category: 'BS U15' } }) as TextResult
    expect(rk.isError).toBe(true)
    expect(rk.content[0].text).toMatch(/No ranking board/)
    await client.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }, 30000)
})
