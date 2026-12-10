import Database from 'better-sqlite3'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { writeMatchDb } from '@/lib/match-db/build'
import { MatchDbReader, QueryRejected, startQueryRunner, MAX_CELL_CHARS } from '@/lib/match-db/query'
import { SCHEMA_NOTES } from '@/lib/match-db/schema'
import { nameToSlug } from '@/lib/playerIndex'
import { fixtureInputs, match, tournament, SEEDED, SEEDED_PLAIN } from '../fixtures/matchDbFixtures'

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

  test('a runaway query dies on its own even if the parent never kills it', async () => {
    const child = startQueryRunner()
    const exited = new Promise<{ code: number | null; signal: string | null }>(res => child.once('exit', (code, signal) => res({ code, signal })))
    child.send({ file, sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c', params: [], maxRows: 500 })
    const started = Date.now()
    const r = await exited
    expect(r.code === 0 && r.signal === null).toBe(false)
    expect(Date.now() - started).toBeLessThan(10000)
  }, 15000)

  test('a huge string fails instead of exhausting memory', async () => {
    await expect(reader.query("SELECT printf('%.*c', 500000000, 'x')")).rejects.toThrow(/memory|too big|exited/i)
  }, 15000)

  test('long cells are cut and flagged', async () => {
    const r = await reader.query("SELECT printf('%.*c', 100000, 'x') AS s")
    expect(String(r.rows[0][0]).length).toBeLessThanOrEqual(MAX_CELL_CHARS + 40)
    expect(r.truncated).toBe(true)
  })

  test('total result size is capped', async () => {
    const r = await reader.query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200) SELECT printf('%.*c', 60000, 'x') FROM n")
    expect(r.truncated).toBe(true)
    expect(r.rows.length).toBeLessThan(200)
  })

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

describe('findPlayer with nicknames', () => {
  const NICKNAMES = { ren: 'รวิณ', 'ren-en': 'Ravin CHUCHAISRI' }
  let dir: string, reader: MatchDbReader
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-nick-'))
    const file = path.join(dir, 'batmatch.db')
    const win = (a: string, b: string, id: string) => match({ draw: 'MS', eventName: 'MS-U15', winner: 1,
      scores: [{ t1: 21, t2: 5 }, { t1: 21, t2: 5 }], team1: [{ name: a, playerId: `${id}a` }], team2: [{ name: b, playerId: `${id}b` }] })
    // Lorenzo has more matches, so plain "ren" alone would list him first.
    const bwf = tournament('T-NB', 'Nick Open', '2026-08-01', [
      win('Lorenzo RENZI', 'X ONE', '1'), win('Lorenzo RENZI', 'X TWO', '2'), win('Lorenzo RENZI', 'X THREE', '3'),
      win('Ravin CHUCHAISRI', 'X FOUR', '4'),
    ])
    const bat = tournament('T-NT', 'BAT Nick', '2026-08-01', [win('รวิณ ชูชัยศรี', 'ก ข', '5')])
    writeMatchDb(file, { byProvider: { bat: [bat], bwf: [bwf] }, levels: {}, links: [], sourceVersion: 'sv' })
    reader = new MatchDbReader(file)
  })
  afterAll(() => { reader.close(); fs.rmSync(dir, { recursive: true, force: true }) })

  test('a nickname finds the players its aliases name, first, saying which alias matched', () => {
    const hits = reader.findPlayer('Ren', 10, NICKNAMES)
    expect(hits.slice(0, 2).map(h => [h.name, h.nickname]).sort()).toEqual([
      ['Ravin CHUCHAISRI', 'ren-en → Ravin CHUCHAISRI'], ['รวิณ ชูชัยศรี', 'ren → รวิณ'],
    ])
    expect(hits[2]).toMatchObject({ name: 'Lorenzo RENZI' })
    expect(hits[2].nickname).toBeUndefined()
    expect(reader.findPlayer('ren', 2, NICKNAMES).map(h => h.name).sort()).toEqual(['Ravin CHUCHAISRI', 'รวิณ ชูชัยศรี'])
  })

  test('without aliases it is a plain name search', () => {
    expect(reader.findPlayer('ren').map(h => h.name)).toEqual(['Lorenzo RENZI'])
  })
})

describe('names with odd spacing', () => {
  test('findPlayer matches names stored with double spaces', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-sp-'))
    const file = path.join(dir, 'batmatch.db')
    const t = tournament('T-SP', 'Spacing Open', '2026-08-01', [match({
      draw: 'WS', eventName: 'WS-U19', winner: 2, scores: [{ t1: 10, t2: 21 }, { t1: 12, t2: 21 }],
      team1: [{ name: 'ธนากร  จันทร์แท่น', playerId: 'b5' }], team2: [{ name: 'Jaleesa KINSEY  CONDEZ', playerId: 'b6' }],
    })])
    writeMatchDb(file, { byProvider: { bwf: [t] }, levels: {}, links: [], sourceVersion: 'sv' })
    const reader = new MatchDbReader(file)
    expect(reader.findPlayer('ธนากร จันทร์แท่น')).toEqual([expect.objectContaining({ name: 'ธนากร จันทร์แท่น' })])
    expect(reader.findPlayer('kinsey condez')).toEqual([expect.objectContaining({ name: 'Jaleesa KINSEY CONDEZ' })])
    reader.close()
    fs.rmSync(dir, { recursive: true, force: true })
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

describe('documented opponent birth-year query', () => {
  let dir: string, file: string, reader: MatchDbReader
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-opp-'))
    file = path.join(dir, 'batmatch.db')
    buildInto(file)
    reader = new MatchDbReader(file)
  })
  afterAll(() => { reader.close(); fs.rmSync(dir, { recursive: true, force: true }) })

  test('is in the schema notes and runs with provider and player_key as parameters', async () => {
    const { OPPONENT_BIRTH_YEARS_SQL } = await import('@/lib/match-db/schema')
    expect(SCHEMA_NOTES).toContain(OPPONENT_BIRTH_YEARS_SQL)
    const seeded = await reader.query('SELECT provider, player_key FROM match_players WHERE player_key = ? LIMIT 1', [nameToSlug(SEEDED)])
    const [provider, key] = seeded.rows[0] as [string, string]
    const r = await reader.query(OPPONENT_BIRTH_YEARS_SQL, [provider, key])
    expect(r.columns).toEqual(['match_id', 'date', 'discipline', 'won', 'walkover', 'oldest_opponent_birth_year'])
    expect(r.rowCount).toBeGreaterThan(0)
  })
})

describe('documented losses query', () => {
  let dir: string, file: string, reader: MatchDbReader
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-loss-'))
    file = path.join(dir, 'batmatch.db')
    buildInto(file)
    reader = new MatchDbReader(file)
  })
  afterAll(() => { reader.close(); fs.rmSync(dir, { recursive: true, force: true }) })

  test('is in the schema notes and lists a player\'s losses with the score', async () => {
    const { LOSSES_SQL } = await import('@/lib/match-db/schema')
    expect(SCHEMA_NOTES).toContain(LOSSES_SQL)
    const loser = await reader.query(
      'SELECT mp.provider, mp.player_key FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE mp.side <> m.winner_side LIMIT 1')
    const [provider, key] = loser.rows[0] as [string, string]
    const r = await reader.query(LOSSES_SQL, [provider, key])
    expect(r.columns).toEqual(['date', 'tournament_name', 'event_name', 'round', 'opponent_names', 'score_text', 'walkover', 'retired'])
    expect(r.rowCount).toBeGreaterThan(0)
  })
})
