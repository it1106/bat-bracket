import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeMatchDb } from '@/lib/match-db/build'
import { MatchDbReader } from '@/lib/match-db/query'
import { syncMatchDb } from '@/lib/match-db/sync'
import { nameToSlug } from '@/lib/playerIndex'
import { match, tournament } from '../fixtures/matchDbFixtures'

const NAME = 'ธนานนท์ พิสฐศาสน์'
const KEY = nameToSlug(NAME)
const entry = (club: string | null) => ({ club, profileUrl: '/player-profile/abc', fetchedAt: '2026-12-11T00:00:00.000Z' })

const inputs = () => {
  const t = tournament('T-1', 'Provincial Games', '2026-05-01', [match({
    draw: 'BS U13', winner: 1, dateIso: '2026-05-02', scores: [{ t1: 15, t2: 3 }],
    team1: [{ name: NAME, playerId: '7' }], team2: [{ name: 'อื่น หนึ่ง', playerId: '8' }],
  })], { '7': 'อุทัยธานี', '8': 'ซาตี๋' })
  return { bat: [t], bwf: [] }
}

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-club-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

test('build stores club_kind', async () => {
  const file = path.join(dir, 'a.db')
  writeMatchDb(file, { byProvider: inputs(), levels: {}, links: [], sourceVersion: 'sv' })
  const r = new MatchDbReader(file)
  expect((await r.query('SELECT club, club_kind FROM match_players ORDER BY side')).rows).toEqual([['อุทัยธานี', 'province'], ['ซาตี๋', 'club']])
  r.close()
})

test('build copies the profile club', async () => {
  const file = path.join(dir, 'b.db')
  writeMatchDb(file, { byProvider: inputs(), levels: {}, links: [], sourceVersion: 'sv', profileClubs: { [KEY]: entry('บ้านทองหยอด') } })
  const r = new MatchDbReader(file)
  expect((await r.query('SELECT club, profile_club, profile_club_at FROM players WHERE player_key = ?', [KEY])).rows)
    .toEqual([['อุทัยธานี', 'บ้านทองหยอด', '2026-12-11T00:00:00.000Z']])
  expect((await r.query("SELECT profile_club FROM players WHERE display_name = 'อื่น หนึ่ง'")).rows).toEqual([[null]])
  r.close()
})

test('findPlayer returns profileClub', () => {
  const file = path.join(dir, 'c.db')
  writeMatchDb(file, { byProvider: inputs(), levels: {}, links: [], sourceVersion: 'sv', profileClubs: { [KEY]: entry('บ้านทองหยอด') } })
  const r = new MatchDbReader(file)
  expect(r.findPlayer('ธนานนท์')[0]).toMatchObject({ club: 'อุทัยธานี', profileClub: 'บ้านทองหยอด' })
  r.close()
})

test('a new club changes the source version', async () => {
  const file = path.join(dir, 'd.db')
  const extras = (club: string) => async () => ({ levels: {}, links: [], batBirthYears: {}, bwfDobs: {}, upcoming: [], profileClubs: { [KEY]: entry(club) } })
  expect((await syncMatchDb(inputs(), { file, loadExtras: extras('แบดมินตันซาตี๋') })).status).toBe('built')
  expect((await syncMatchDb(inputs(), { file, loadExtras: extras('แบดมินตันซาตี๋') })).status).toBe('unchanged')
  expect((await syncMatchDb(inputs(), { file, loadExtras: extras('บ้านทองหยอด') })).status).toBe('built')
})
