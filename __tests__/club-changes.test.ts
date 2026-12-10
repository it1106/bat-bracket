import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeClubEntry } from '@/lib/current-club/cache'
import { readClubChanges, clubChangesFile } from '@/lib/current-club/changes'
import { refreshCurrentClub } from '@/lib/current-club/refresh'
import { writeMatchDb } from '@/lib/match-db/build'
import { MatchDbReader } from '@/lib/match-db/query'
import { match, tournament } from '../fixtures/matchDbFixtures'

const now = new Date('2026-12-11T10:00:00Z')
const old = '2026-11-20T00:00:00.000Z'
let dir: string, file: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'club-changes-')); file = path.join(dir, 'players', 'bat-current-club.json') })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const fetchClub = (club: string | null) => jest.fn(async () => ({ club, profileUrl: '/player-profile/x' }))

test('a re-check that finds a different club records the move', async () => {
  writeClubEntry('k', { club: 'ซาตี๋', profileUrl: '/player-profile/x', fetchedAt: old }, file)
  await refreshCurrentClub('k', { file, now, maxAgeMs: 0, fetch: fetchClub('บ้านทองหยอด') as never })
  expect(readClubChanges(clubChangesFile(file))).toEqual([
    { playerKey: 'k', fromClub: 'ซาตี๋', toClub: 'บ้านทองหยอด', noticedAt: now.toISOString(), previousCheckAt: old },
  ])
})

test('same club, a first check, or a failed check records nothing', async () => {
  writeClubEntry('same', { club: 'ซาตี๋', profileUrl: '/player-profile/x', fetchedAt: old }, file)
  writeClubEntry('down', { club: 'ซาตี๋', profileUrl: '/player-profile/x', fetchedAt: old }, file)
  await refreshCurrentClub('same', { file, now, maxAgeMs: 0, fetch: fetchClub('ซาตี๋') as never })
  await refreshCurrentClub('down', { file, now, maxAgeMs: 0, fetch: jest.fn(async () => { throw new Error('x') }) as never, db: undefined })
    .catch(() => undefined)
  expect(readClubChanges(clubChangesFile(file))).toEqual([])
})

test('club to no club is a move too', async () => {
  writeClubEntry('k', { club: 'ซาตี๋', profileUrl: '/player-profile/x', fetchedAt: old }, file)
  await refreshCurrentClub('k', { file, now, maxAgeMs: 0, fetch: fetchClub(null) as never })
  expect(readClubChanges(clubChangesFile(file))[0]).toMatchObject({ fromClub: 'ซาตี๋', toClub: null })
})

test('the match DB has club_changes, newest first through the reader', async () => {
  const t = tournament('T-1', 'Games', '2026-05-01', [match({
    draw: 'BS U13', winner: 1, dateIso: '2026-05-02', scores: [{ t1: 15, t2: 3 }],
    team1: [{ name: 'ก ข', playerId: '7' }], team2: [{ name: 'ค ง', playerId: '8' }],
  })])
  const db = path.join(dir, 'm.db')
  writeMatchDb(db, { byProvider: { bat: [t], bwf: [] }, levels: {}, links: [], sourceVersion: 'sv', clubChanges: [
    { playerKey: 'a', fromClub: 'X', toClub: 'Y', noticedAt: '2026-12-01T00:00:00.000Z', previousCheckAt: old },
    { playerKey: 'a', fromClub: 'Y', toClub: 'Z', noticedAt: '2026-12-10T00:00:00.000Z', previousCheckAt: '2026-12-01T00:00:00.000Z' },
  ] })
  const r = new MatchDbReader(db)
  expect((await r.query('SELECT player_key, from_club, to_club, noticed_at, previous_check_at FROM club_changes ORDER BY noticed_at')).rows)
    .toEqual([['a', 'X', 'Y', '2026-12-01T00:00:00.000Z', old], ['a', 'Y', 'Z', '2026-12-10T00:00:00.000Z', '2026-12-01T00:00:00.000Z']])
  expect(r.clubChanges('a').map(c => c.toClub)).toEqual(['Z', 'Y'])
  r.close()
})
