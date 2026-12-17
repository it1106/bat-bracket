import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeMatchDb } from '@/lib/match-db/build'
import { MatchDbReader } from '@/lib/match-db/query'
import { syncMatchDb } from '@/lib/match-db/sync'
import { pointsFor } from '@/lib/points/bat-points'
import { fixtureInputs } from '../fixtures/matchDbFixtures'

import type { EventCategory } from '@/lib/upcoming/list'

const event = (name: string, startDate: string, endDate: string, level: number | null, tournamentId: string | null, category: EventCategory | null = null) =>
  ({ name, startDate, endDate, venue: `${name} hall`, url: `https://badmintonthai.or.th/e/${name}`, tournamentId, level, category, deadline: name === 'Rising Star' ? '2026-11-18' : null })
const upcoming = [
  event('Past Open', '2026-10-28', '2026-11-01', 3, 'AAAAAAAA-0000-0000-0000-000000000001'),
  event('Rising Star', '2026-12-11', '2026-12-15', 2, 'DC858D20-BA8A-45A9-95C5-2DEC4742C0C7'),
  event('Regional Qualifier', '2027-01-05', '2027-01-11', null, null),
  event('Thailand Masters', '2027-02-16', '2027-02-21', null, null, 'BWF'),
]

describe('upcoming_tournaments and bat_points', () => {
  let dir: string, file: string, reader: MatchDbReader
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-upcoming-'))
    file = path.join(dir, 'batmatch.db')
    const { bat, bwf } = fixtureInputs()
    writeMatchDb(file, { byProvider: { bat: [bat], bwf: [bwf] }, levels: {}, links: [], sourceVersion: 'sv', upcoming, today: '2026-12-11' })
    reader = new MatchDbReader(file)
  })
  afterAll(() => { reader.close(); fs.rmSync(dir, { recursive: true, force: true }) })

  test('upcoming_tournaments holds only events not yet over', async () => {
    const r = await reader.query('SELECT name, start_date, end_date, venue, level, tournament_id, url FROM upcoming_tournaments ORDER BY start_date')
    expect(r.rows).toEqual([
      ['Rising Star', '2026-12-11', '2026-12-15', 'Rising Star hall', 2, 'DC858D20-BA8A-45A9-95C5-2DEC4742C0C7', 'https://badmintonthai.or.th/e/Rising Star'],
      ['Regional Qualifier', '2027-01-05', '2027-01-11', 'Regional Qualifier hall', null, null, 'https://badmintonthai.or.th/e/Regional Qualifier'],
      ['Thailand Masters', '2027-02-16', '2027-02-21', 'Thailand Masters hall', null, null, 'https://badmintonthai.or.th/e/Thailand Masters'],
    ])
  })

  test('entry_deadline holds the last day to apply, NULL when unknown', async () => {
    const r = await reader.query('SELECT name, entry_deadline FROM upcoming_tournaments ORDER BY start_date')
    expect(r.rows).toEqual([['Rising Star', '2026-11-18'], ['Regional Qualifier', null], ['Thailand Masters', null]])
  })

  test('category is stored, and its query from the notes runs', async () => {
    const { UPCOMING_BY_CATEGORY_SQL, SCHEMA_NOTES } = await import('@/lib/match-db/schema')
    expect((await reader.query('SELECT category FROM upcoming_tournaments ORDER BY start_date')).rows).toEqual([[null], [null], ['BWF']])
    expect(SCHEMA_NOTES).toContain(UPCOMING_BY_CATEGORY_SQL)
    expect((await reader.query(UPCOMING_BY_CATEGORY_SQL, ['BWF'])).rows.map(r => r[0])).toEqual(['Thailand Masters'])
  })

  test('bat_points covers every level, age and round', async () => {
    const r = await reader.query('SELECT count(*), count(DISTINCT level), count(DISTINCT age_group), count(DISTINCT round) FROM bat_points')
    expect(r.rows).toEqual([[378, 6, 7, 9]])
  })

  test('points query answers the BS U15 Level 2 winner', async () => {
    const { POINTS_SQL } = await import('@/lib/match-db/schema')
    expect((await reader.query(POINTS_SQL, [2, 'U15', 'Winner'])).rows).toEqual([[8192]])
  })

  test('points match the engine', async () => {
    const { POINTS_SQL } = await import('@/lib/match-db/schema')
    const cells = [[1, 'Open', 'Winner'], [3, 'U19', 'SF'], [6, 'U9', 'R256'], [4, 'U13', 'QF'], [2, 'U17', 'RunnerUp']] as const
    for (const [level, age, round] of cells) {
      expect((await reader.query(POINTS_SQL, [level, age, round])).rows).toEqual([[pointsFor(level, age, round)]])
    }
  })

  test('upcoming query runs from the notes', async () => {
    const { UPCOMING_BY_LEVEL_SQL, POINTS_SQL, SCHEMA_NOTES } = await import('@/lib/match-db/schema')
    expect(SCHEMA_NOTES).toContain(UPCOMING_BY_LEVEL_SQL)
    expect(SCHEMA_NOTES).toContain(POINTS_SQL)
    const r = await reader.query(UPCOMING_BY_LEVEL_SQL, [2])
    expect(r.columns).toEqual(['name', 'start_date', 'end_date', 'venue', 'level', 'entry_deadline'])
    expect(r.rows.map(row => row[0])).toEqual(['Rising Star'])
  })
})

test('a changed upcoming list changes the source version', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matchdb-upcoming-sv-'))
  const file = path.join(dir, 'batmatch.db')
  try {
    const { bat, bwf } = fixtureInputs()
    const extras = (list: typeof upcoming) => async () => ({ levels: {}, links: [], upcoming: list })
    expect((await syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: extras(upcoming) })).status).toBe('built')
    expect((await syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: extras(upcoming) })).status).toBe('unchanged')
    const relevelled = upcoming.map(e => (e.name === 'Rising Star' ? { ...e, level: 3 } : e))
    const extended = relevelled.map(e => (e.name === 'Rising Star' ? { ...e, deadline: '2026-11-20' } : e))
    expect((await syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: extras(relevelled) })).status).toBe('built')
    expect((await syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: extras(extended) })).status).toBe('built')
    const categorised = extended.map(e => (e.name === 'Regional Qualifier' ? { ...e, category: 'Others' as const } : e))
    expect((await syncMatchDb({ bat: [bat], bwf: [bwf] }, { file, loadExtras: extras(categorised) })).status).toBe('built')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('the notes say how to answer when no upcoming event has the asked level', async () => {
  const { SCHEMA_NOTES } = await import('@/lib/match-db/schema')
  expect(SCHEMA_NOTES).toContain('no upcoming level-2 event has been announced with a level yet')
  expect(SCHEMA_NOTES).toMatch(/never say there is no level/i)
})
