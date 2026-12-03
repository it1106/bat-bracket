import Database from 'better-sqlite3'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { writeMatchDb } from '@/lib/match-db/build'
import { MatchDbReader, QueryRejected } from '@/lib/match-db/query'
import { SCHEMA_NOTES } from '@/lib/match-db/schema'
import { nameToSlug } from '@/lib/playerIndex'
import { fixtureInputs, match, SEEDED, SEEDED_PLAIN } from '../fixtures/matchDbFixtures'

function buildInto(file: string, extraMatches = 0): void {
  const { bat, bwf } = fixtureInputs()
  for (let i = 0; i < extraMatches; i++) {
    bat.data.groups[0].matches.push(match({
      draw: 'BS U13', winner: 1, team1: [{ name: `Extra A${i}`, playerId: `x${i}` }], team2: [{ name: `Extra B${i}`, playerId: `y${i}` }],
      scores: [{ t1: 21, t2: 1 }, { t1: 21, t2: 2 }],
    }))
  }
  writeMatchDb(file, { byProvider: { bat: [bat], bwf: [bwf] }, levels: {}, links: [], sourceVersion: 'sv' })
}

describe('MatchDbReader', () => {
  let dir: string, file: string, reader: MatchDbReader
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-q-'))
    file = path.join(dir, 'batmatch.db')
    buildInto(file)
    reader = new MatchDbReader(file)
  })
  afterAll(() => { reader.close(); fs.rmSync(dir, { recursive: true, force: true }) })

  test('query returns columns and rows', async () => {
    const r = await reader.query('SELECT event_name, count(*) AS n FROM matches GROUP BY 1 ORDER BY 1')
    expect(r.columns).toEqual(['event_name', 'n'])
    expect(r.rows).toEqual([['BS U19', 1], ['GD U15', 1], ['XD-U19', 1]])
    expect(r).toMatchObject({ rowCount: 3, truncated: false })
  })

  test('query accepts bound parameters', async () => {
    const r = await reader.query('SELECT name FROM match_players WHERE player_key = ?', [nameToSlug(SEEDED)])
    expect(r.rows).toEqual([[SEEDED_PLAIN]])
  })

  test.each([
    'DELETE FROM matches',
    'WITH x AS (SELECT 1) DELETE FROM matches',
    'SELECT 1; DROP TABLE matches',
    "ATTACH DATABASE '/tmp/x.db' AS x",
    'PRAGMA writable_schema = 1',
    "INSERT INTO meta VALUES ('a', 'b')",
    'UPDATE matches SET winner_side = 1',
  ])('rejects %s', async sql => {
    await expect(reader.query(sql)).rejects.toBeInstanceOf(QueryRejected)
    const n = (await reader.query('SELECT count(*) FROM matches')).rows[0][0]
    expect(n).toBe(3)
  })

  test('allows a trailing semicolon and comments', async () => {
    const r = await reader.query('-- how many\nSELECT count(*) /* all */ FROM matches;')
    expect(r.rows).toEqual([[3]])
  })

  test('caps results at 500 rows', async () => {
    const r = await reader.query('WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000) SELECT i FROM n')
    expect(r).toMatchObject({ rowCount: 500, truncated: true })
    expect(r.rows).toHaveLength(500)
  })

  test('stops a query after 5 s', async () => {
    const started = Date.now()
    await expect(reader.query(
      'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000000000) SELECT sum(i) FROM n',
    )).rejects.toThrow(/5 s/)
    expect(Date.now() - started).toBeLessThan(7000)
  }, 15000)

  test('reports SQL errors', async () => {
    await expect(reader.query('SELECT nope FROM matches')).rejects.toThrow(/no such column/)
  })

  test('findPlayer matches partial Thai names and strips seeds', () => {
    for (const q of ['ตระกูลสม', 'ณณฐ']) {
      const hits = reader.findPlayer(q)
      expect(hits[0]).toMatchObject({ provider: 'bat', playerKey: nameToSlug(SEEDED), name: SEEDED_PLAIN, club: 'Club A', matches: 1 })
    }
  })

  test('findPlayer is case-insensitive for Latin names', () => {
    const hits = reader.findPlayer('kenji')
    expect(hits).toEqual([expect.objectContaining({ provider: 'bwf', name: 'Kenji Sato', country: 'JPN', matches: 1 })])
  })

  test('findPlayer treats % and _ literally', () => {
    expect(reader.findPlayer('%')).toEqual([])
    expect(reader.findPlayer('_')).toEqual([])
  })

  test('describeSchema lists tables, the view, counts and notes', () => {
    const s = reader.describeSchema()
    expect(s.sourceVersion).toBe('sv')
    expect(s.builtAt).toMatch(/^\d{4}-/)
    expect(s.notes).toBe(SCHEMA_NOTES)
    const byName = Object.fromEntries(s.tables.map(t => [t.name, t]))
    expect(byName.matches).toMatchObject({ type: 'table', rows: 3 })
    expect(byName.player_matches).toMatchObject({ type: 'view', rows: 10 })
    expect(byName.matches.columns).toEqual(expect.arrayContaining([{ name: 'winner_side', type: 'INTEGER' }]))
  })
})

describe('MatchDbReader after a rebuild', () => {
  test('sees the new file once it is renamed into place', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-re-'))
    const file = path.join(dir, 'batmatch.db')
    buildInto(file)
    const reader = new MatchDbReader(file)
    expect(reader.describeSchema().tables.find(t => t.name === 'matches')?.rows).toBe(3)
    const tmp = `${file}.next.tmp`
    buildInto(tmp, 2)
    fs.renameSync(tmp, file)
    expect(reader.describeSchema().tables.find(t => t.name === 'matches')?.rows).toBe(5)
    expect((await reader.query('SELECT count(*) FROM matches')).rows[0][0]).toBe(5)
    reader.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  test('missing file gives a clear error', () => {
    const reader = new MatchDbReader('/nonexistent/batmatch.db')
    expect(() => reader.describeSchema()).toThrow(/not built yet/)
  })

  test('opened read-only', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-ro-'))
    const file = path.join(dir, 'batmatch.db')
    buildInto(file)
    const reader = new MatchDbReader(file)
    reader.describeSchema()
    const db = new Database(file, { readonly: true })
    expect((db.prepare('SELECT count(*) n FROM matches').get() as { n: number }).n).toBe(3)
    db.close(); reader.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
