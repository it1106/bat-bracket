import Database from 'better-sqlite3'
import path from 'path'
import { SCHEMA_SQL, MATCH_DB_SCHEMA_VERSION, SCHEMA_NOTES, matchDbPath } from '@/lib/match-db/schema'

describe('match DB schema', () => {
  test('applies schema to an in-memory db', () => {
    const db = new Database(':memory:')
    db.exec(SCHEMA_SQL)
    const rows = db.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view')").all() as Array<{ name: string; type: string }>
    const tables = rows.filter(r => r.type === 'table').map(r => r.name).sort()
    const views = rows.filter(r => r.type === 'view').map(r => r.name)
    expect(tables).toEqual(['bat_points', 'club_changes', 'entry_club_switches', 'match_players', 'match_sets', 'matches', 'meta', 'players', 'tournaments', 'upcoming_tournaments'])
    expect(views).toEqual(['player_matches'])
    const playerCols = (db.prepare('PRAGMA table_info(players)').all() as Array<{ name: string }>).map(c => c.name)
    expect(playerCols).toEqual(expect.arrayContaining(['linked_key', 'birth_year', 'dob']))
    expect(MATCH_DB_SCHEMA_VERSION).toBe(6)
    const mpCols = (db.prepare("PRAGMA table_info(match_players)").all() as Array<{ name: string }>).map(c => c.name)
    expect(mpCols).toContain("player_id")
    expect(SCHEMA_NOTES.length).toBeGreaterThan(100)
  })

  test('matchDbPath defaults to .cache/batmatch.db and honours BATMATCH_DB', () => {
    const prev = process.env.BATMATCH_DB
    delete process.env.BATMATCH_DB
    expect(matchDbPath()).toBe(path.join(process.cwd(), '.cache', 'batmatch.db'))
    process.env.BATMATCH_DB = '/x/y.db'
    expect(matchDbPath()).toBe('/x/y.db')
    if (prev === undefined) delete process.env.BATMATCH_DB; else process.env.BATMATCH_DB = prev
  })
})
