import fs from 'fs'
import os from 'os'
import path from 'path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { writeMatchDb } from '@/lib/match-db/build'
import { MatchDbReader } from '@/lib/match-db/query'
import { createBatmatchDbServer } from '@/mcp/batmatch-db/server'
import { nameToSlug } from '@/lib/playerIndex'
import { fixtureInputs, SEEDED, SEEDED_PLAIN } from '../fixtures/matchDbFixtures'

type TextResult = { content: Array<{ type: string; text: string }>; isError?: boolean }
const json = (r: unknown) => JSON.parse((r as TextResult).content[0].text)

async function connect(reader: MatchDbReader): Promise<Client> {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair()
  await createBatmatchDbServer(reader).connect(serverT)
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

  test('lists exactly the three read-only tools', async () => {
    const { tools } = await client.listTools()
    expect(tools.map(t => t.name).sort()).toEqual(['describe_schema', 'find_player', 'query'])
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
    await client.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }, 30000)
})
