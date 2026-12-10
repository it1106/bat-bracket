import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeMatchDb } from '@/lib/match-db/build'
import { nameToSlug } from '@/lib/playerIndex'
import { readClubCache, writeClubEntry } from '@/lib/current-club/cache'
import { latestBatAppearance, refreshCurrentClub, ASK_MAX_AGE_MS, SWEEP_MAX_AGE_MS } from '@/lib/current-club/refresh'
import { match, tournament } from '../fixtures/matchDbFixtures'

const NAME = 'ธนานนท์ พิสฐศาสน์'
const KEY = nameToSlug(NAME)
const now = new Date('2026-12-11T10:00:00Z')
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString()

let dir: string, dbFile: string, file: string, db: Database.Database
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'club-refresh-'))
  dbFile = path.join(dir, 'batmatch.db')
  file = path.join(dir, 'players', 'bat-current-club.json')
  const older = tournament('T-OLD', 'Old Open', '2026-05-01', [match({
    draw: 'BS U13', winner: 1, dateIso: '2026-05-02', scores: [{ t1: 15, t2: 3 }],
    team1: [{ name: NAME, playerId: '7' }], team2: [{ name: 'อื่น หนึ่ง', playerId: '8' }],
  })])
  const newer = tournament('A97008D7-AA53-44AA-9BB7-2A6A2734EA47', 'Jorakay 3', '2026-10-29', [match({
    draw: 'BS U13', winner: 1, dateIso: '2026-11-02', scores: [{ t1: 15, t2: 3 }],
    team1: [{ name: NAME, playerId: '33' }], team2: [{ name: 'อื่น สอง', playerId: '34' }],
  })])
  writeMatchDb(dbFile, { byProvider: { bat: [older, newer], bwf: [] }, levels: {}, links: [], sourceVersion: 'sv' })
  db = new Database(dbFile, { readonly: true })
})
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }) })

const fetched = (club: string | null, profileUrl = '/player-profile/abc') => jest.fn(async () => ({ club, profileUrl }))

test('constants', () => {
  expect(ASK_MAX_AGE_MS).toBe(7 * 86_400_000)
  expect(SWEEP_MAX_AGE_MS).toBe(14 * 86_400_000)
})

test('latest appearance is the newest tournament', () => {
  expect(latestBatAppearance(db, KEY)).toEqual({ tournamentId: 'A97008D7-AA53-44AA-9BB7-2A6A2734EA47', playerId: '33' })
  expect(latestBatAppearance(db, 'nobody')).toBeNull()
})

test('fresh cache is served without fetching', async () => {
  writeClubEntry(KEY, { club: 'บ้านทองหยอด', profileUrl: '/player-profile/abc', fetchedAt: daysAgo(6) }, file)
  const fetch = fetched('x')
  const r = await refreshCurrentClub(KEY, { now, file, db, fetch })
  expect(r).toEqual({ status: 'cached', entry: expect.objectContaining({ club: 'บ้านทองหยอด' }) })
  expect(fetch).not.toHaveBeenCalled()
})

test('stale cache is refetched through the cached profile URL', async () => {
  writeClubEntry(KEY, { club: 'แบดมินตันซาตี๋', profileUrl: '/player-profile/abc', fetchedAt: daysAgo(8) }, file)
  const fetch = fetched('บ้านทองหยอด')
  const r = await refreshCurrentClub(KEY, { now, file, db, fetch })
  expect(r).toEqual({ status: 'fetched', entry: { club: 'บ้านทองหยอด', profileUrl: '/player-profile/abc', fetchedAt: now.toISOString() } })
  expect(fetch).toHaveBeenCalledWith({ profileUrl: '/player-profile/abc' })
  expect(readClubCache(file)[KEY].club).toBe('บ้านทองหยอด')
})

test('first lookup goes through the latest tournament', async () => {
  const fetch = fetched('บ้านทองหยอด')
  await refreshCurrentClub(KEY, { now, file, db, fetch })
  expect(fetch).toHaveBeenCalledWith({ tournamentId: 'A97008D7-AA53-44AA-9BB7-2A6A2734EA47', playerId: '33' })
})

test('unknown key is not_found and fetches nothing', async () => {
  const fetch = fetched('x')
  expect(await refreshCurrentClub('nobody', { now, file, db, fetch })).toEqual({ status: 'not_found' })
  expect(fetch).not.toHaveBeenCalled()
})

test('null club is cached', async () => {
  const fetch = fetched(null)
  expect((await refreshCurrentClub(KEY, { now, file, db, fetch })).status).toBe('fetched')
  expect((await refreshCurrentClub(KEY, { now, file, db, fetch })).status).toBe('cached')
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('two concurrent calls share one fetch', async () => {
  let release!: () => void
  const fetch = jest.fn(() => new Promise<{ club: string | null; profileUrl: string }>(r => { release = () => r({ club: 'บ้านทองหยอด', profileUrl: '/p' }) }))
  const a = refreshCurrentClub(KEY, { now, file, db, fetch })
  const b = refreshCurrentClub(KEY, { now, file, db, fetch })
  await new Promise(r => setImmediate(r))
  release()
  expect((await a).status).toBe('fetched')
  expect((await b).status).toBe('fetched')
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('dead profileUrl falls back to the tournament page', async () => {
  writeClubEntry(KEY, { club: 'old', profileUrl: '/player-profile/dead', fetchedAt: daysAgo(40) }, file)
  const fetch = jest.fn()
    .mockRejectedValueOnce(new Error('HTTP 404'))
    .mockResolvedValueOnce({ club: 'บ้านทองหยอด', profileUrl: '/player-profile/new' })
  const r = await refreshCurrentClub(KEY, { now, file, db, fetch })
  expect(fetch.mock.calls[1][0]).toEqual({ tournamentId: 'A97008D7-AA53-44AA-9BB7-2A6A2734EA47', playerId: '33' })
  expect(r).toEqual({ status: 'fetched', entry: expect.objectContaining({ club: 'บ้านทองหยอด', profileUrl: '/player-profile/new' }) })
})

test('failure keeps the old entry', async () => {
  const old = { club: 'แบดมินตันซาตี๋', profileUrl: '/player-profile/abc', fetchedAt: daysAgo(10) }
  writeClubEntry(KEY, old, file)
  const before = fs.readFileSync(file, 'utf8')
  const fetch = jest.fn(async () => { throw new Error('down') })
  const r = await refreshCurrentClub(KEY, { now, file, db, fetch })
  expect(r).toEqual({ status: 'failed', error: 'down', entry: old })
  expect(fs.readFileSync(file, 'utf8')).toBe(before)
})

test('at most 2 BAT lookups run at once per worker', async () => {
  const { refreshCurrentClub, MAX_CONCURRENT_LOOKUPS } = await import('@/lib/current-club/refresh')
  expect(MAX_CONCURRENT_LOOKUPS).toBe(2)
  let running = 0, peak = 0
  const release: Array<() => void> = []
  const slow = jest.fn(() => {
    running++; peak = Math.max(peak, running)
    return new Promise<{ club: string | null; profileUrl: string }>(r => release.push(() => { running--; r({ club: 'x', profileUrl: '/player-profile/x' }) }))
  })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'club-cap-'))
  const file = path.join(dir, 'c.json')
  for (const k of ['a', 'b', 'c']) writeClubEntry(k, { club: 'old', profileUrl: '/player-profile/' + k, fetchedAt: '2020-01-01T00:00:00Z' }, file)
  const all = ['a', 'b', 'c'].map(k => refreshCurrentClub(k, { file, fetch: slow as never }))
  await new Promise(r => setImmediate(r))
  expect(running).toBe(2)
  while (release.length) { release.shift()!(); await new Promise(r => setImmediate(r)) }
  await Promise.all(all)
  expect(peak).toBe(2)
  expect(slow).toHaveBeenCalledTimes(3)
  fs.rmSync(dir, { recursive: true, force: true })
})
