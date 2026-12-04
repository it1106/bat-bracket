import Database from 'better-sqlite3'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { writeMatchDb, parseEventLabel, parseDurationMinutes } from '@/lib/match-db/build'
import { nameToSlug } from '@/lib/playerIndex'
import { fixtureInputs, SEEDED, SEEDED_PLAIN, RETIRED_WINNER } from '../fixtures/matchDbFixtures'

describe('parseEventLabel', () => {
  test.each([
    ['BS U15', 'MS', 'U15'], ['GS U17', 'WS', 'U17'], ['BD U13', 'MD', 'U13'], ['GD U15', 'WD', 'U15'],
    ['XD-U19', 'XD', 'U19'], ['MS-U19', 'MS', 'U19'], ['WD U15', 'WD', 'U15'], ['Open', null, null],
  ])('%s', (label, discipline, ageGroup) => {
    expect(parseEventLabel(label)).toEqual({ discipline, ageGroup })
  })
})

describe('parseDurationMinutes', () => {
  test.each([['25 min', 25], ['15m', 15], ['1h 05m', 65], ['', null], [undefined, null]])('%s', (raw, want) => {
    expect(parseDurationMinutes(raw as string | undefined)).toBe(want)
  })
})

describe('writeMatchDb', () => {
  let dir: string, file: string, db: Database.Database, result: { matches: number; players: number }
  const winnerKey = nameToSlug(RETIRED_WINNER)
  const seededKey = nameToSlug(SEEDED)

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-'))
    file = path.join(dir, 'test.db')
    const { bat, bwf } = fixtureInputs()
    result = writeMatchDb(file, {
      byProvider: { bat: [bat], bwf: [bwf] },
      levels: { 'T-BAT-1': 3 },
      links: [{ batSlug: nameToSlug('สมหญิง ใจดี'), bwfSlug: nameToSlug('Siti Aminah') }],
      batBirthYears: { 'T-BAT-1': { '1438': '2008', '1188': '2007' } },
      bwfDobs: { b2: '2010-05-06', b3: '2009-11-30' },
      sourceVersion: 'sv-1',
    })
    db = new Database(file, { readonly: true })
  })
  afterAll(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }) })

  test('stores resolved matches only', () => {
    expect(result.matches).toBe(3)
    expect((db.prepare('SELECT count(*) n FROM matches').get() as { n: number }).n).toBe(3)
  })

  test('singles row carries parsed fields', () => {
    const m = db.prepare("SELECT * FROM matches WHERE event_name = 'BS U19'").get() as Record<string, unknown>
    expect(m).toMatchObject({
      provider: 'bat', tournament_id: 'T-BAT-1', discipline: 'MS', age_group: 'U19', round: 'Final',
      winner_side: 2, retired: 1, walkover: 0, duration_min: 21, score_text: '16-15', sets_played: 1,
      date: '2026-07-30', scheduled_time: '10:00',
    })
  })

  test('players are keyed by profile slug with seed split off', () => {
    const p = db.prepare('SELECT * FROM match_players WHERE player_key = ?').get(seededKey) as Record<string, unknown>
    expect(p).toMatchObject({ name: SEEDED_PLAIN, seed: '1', club: 'Club A', side: 1, position: 0, provider: 'bat' })
  })

  test('mixed-nation pair keeps each country', () => {
    const rows = db.prepare(
      "SELECT mp.country FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE m.provider = 'bwf' AND mp.side = 1 ORDER BY mp.position",
    ).all() as Array<{ country: string }>
    expect(rows.map(r => r.country)).toEqual(['THA', 'MAS'])
  })

  test('players table: one row per provider+key, with links and levels', () => {
    const n = (db.prepare('SELECT count(*) n FROM players').get() as { n: number }).n
    expect(n).toBe(2 + 4 + 4)
    const linked = db.prepare("SELECT linked_key FROM players WHERE provider = 'bat' AND player_key = ?").get(nameToSlug('สมหญิง ใจดี')) as { linked_key: string }
    expect(linked.linked_key).toBe(nameToSlug('Siti Aminah'))
    const back = db.prepare("SELECT linked_key FROM players WHERE provider = 'bwf' AND player_key = ?").get(nameToSlug('Siti Aminah')) as { linked_key: string }
    expect(back.linked_key).toBe(nameToSlug('สมหญิง ใจดี'))
    expect(db.prepare("SELECT level FROM tournaments WHERE id = 'T-BAT-1'").get()).toEqual({ level: 3 })
  })

  test('player_matches view for the retirement winner', () => {
    const r = db.prepare('SELECT * FROM player_matches WHERE player_key = ?').get(winnerKey) as Record<string, unknown>
    expect(r).toMatchObject({
      won: 1, sets_won: 0, sets_lost: 0, points_won: 15, points_lost: 16,
      opponent_names: SEEDED_PLAIN, tournament_name: 'BAT Junior 2026',
    })
  })

  test('player_matches counts completed sets for a three-setter', () => {
    const r = db.prepare('SELECT * FROM player_matches WHERE player_key = ?').get(nameToSlug('Kenji Sato')) as Record<string, unknown>
    expect(r).toMatchObject({ won: 0, sets_won: 1, sets_lost: 2, partner_names: 'Yui Sato', duration_min: 65 })
  })

  test('birth year from BAT, birth year and DOB from BWF, unknown stays NULL', () => {
    const birth = (provider: string, name: string) =>
      db.prepare('SELECT birth_year, dob FROM players WHERE provider = ? AND player_key = ?').get(provider, nameToSlug(name))
    expect(birth('bat', SEEDED)).toEqual({ birth_year: 2008, dob: null })
    expect(birth('bwf', 'Siti Aminah')).toEqual({ birth_year: 2010, dob: '2010-05-06' })
    expect(birth('bwf', 'Kenji Sato')).toEqual({ birth_year: 2009, dob: '2009-11-30' })
    expect(birth('bwf', 'Yui Sato')).toEqual({ birth_year: null, dob: null })
    expect(birth('bat', 'มาลี สวยงาม')).toEqual({ birth_year: null, dob: null })
  })

  test('a linked BAT player takes birth year and DOB from BWF', () => {
    expect(db.prepare("SELECT birth_year, dob FROM players WHERE provider = 'bat' AND player_key = ?").get(nameToSlug('สมหญิง ใจดี')))
      .toEqual({ birth_year: 2010, dob: '2010-05-06' })
  })

  test('player_matches carries birth_year', () => {
    expect(db.prepare('SELECT birth_year FROM player_matches WHERE player_key = ?').get(winnerKey)).toEqual({ birth_year: 2007 })
  })

  test('meta and journal mode', () => {
    const meta = Object.fromEntries((db.prepare('SELECT key, value FROM meta').all() as Array<{ key: string; value: string }>).map(r => [r.key, r.value]))
    expect(meta).toMatchObject({ source_version: 'sv-1', schema_version: '2', match_count: '3' })
    expect(meta.built_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(String(db.pragma('journal_mode', { simple: true })).toLowerCase()).not.toBe('wal')
  })
})

describe('writeMatchDb birth data conflicts', () => {
  test('a linked DOB that contradicts the BAT birth year is not copied', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-'))
    const file = path.join(dir, 'test.db')
    try {
      const { bat, bwf } = fixtureInputs()
      writeMatchDb(file, {
        byProvider: { bat: [bat], bwf: [bwf] }, levels: {},
        links: [{ batSlug: nameToSlug('สมหญิง ใจดี'), bwfSlug: nameToSlug('Siti Aminah') }],
        batBirthYears: { 'T-BAT-1': { '10': '2011' } }, bwfDobs: { b2: '2010-05-06' }, sourceVersion: 'sv',
      })
      const db = new Database(file, { readonly: true })
      expect(db.prepare("SELECT birth_year, dob FROM players WHERE provider = 'bat' AND player_key = ?").get(nameToSlug('สมหญิง ใจดี')))
        .toEqual({ birth_year: 2011, dob: null })
      db.close()
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('builds without any birth data', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-'))
    const file = path.join(dir, 'test.db')
    try {
      const { bat, bwf } = fixtureInputs()
      writeMatchDb(file, { byProvider: { bat: [bat], bwf: [bwf] }, levels: {}, links: [], sourceVersion: 'sv' })
      const db = new Database(file, { readonly: true })
      expect(db.prepare('SELECT count(*) n FROM players WHERE birth_year IS NOT NULL OR dob IS NOT NULL').get()).toEqual({ n: 0 })
      db.close()
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
