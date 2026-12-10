import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeMatchDb } from '@/lib/match-db/build'
import { nameToSlug } from '@/lib/playerIndex'
import { writeClubEntry, type ClubEntry } from '@/lib/current-club/cache'
import { sweepCurrentClubs, SWEEP_MAX_AGE_MS, type RefreshResult } from '@/lib/current-club/refresh'
import { match, tournament } from '../fixtures/matchDbFixtures'

const now = new Date('2026-12-11T10:00:00Z')
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString()
const NAMES = Array.from({ length: 9 }, (_, i) => `ผู้เล่น ${i + 1}`)
const key = (i: number) => nameToSlug(NAMES[i])
const OLD = 'ผู้เล่น เก่า'

let dir: string, file: string, db: Database.Database
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'club-sweep-'))
  file = path.join(dir, 'players', 'bat-current-club.json')
  const recent = NAMES.map((n, i) => match({
    draw: 'BS U13', winner: 1, dateIso: '2026-11-02', scores: [{ t1: 15, t2: 3 }],
    team1: [{ name: n, playerId: String(i + 1) }], team2: [{ name: 'BYE คน', playerId: '100' }],
  }))
  const t1 = tournament('T-NEW', 'New', '2026-11-01', recent)
  const t2 = tournament('T-OLD', 'Old', '2025-06-01', [match({
    draw: 'BS U13', winner: 1, dateIso: '2025-06-02', scores: [{ t1: 15, t2: 3 }],
    team1: [{ name: OLD, playerId: '50' }], team2: [{ name: 'อื่น', playerId: '51' }],
  })])
  const dbFile = path.join(dir, 'batmatch.db')
  writeMatchDb(dbFile, { byProvider: { bat: [t1, t2], bwf: [] }, levels: {}, links: [], sourceVersion: 'sv' })
  db = new Database(dbFile, { readonly: true })
})
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }) })

const entry = (club: string | null, fetchedAt: string): ClubEntry => ({ club, profileUrl: '/p', fetchedAt })
const ok = (club: string) => jest.fn(async (_k: string, _opts?: object): Promise<RefreshResult> => ({ status: 'fetched', entry: entry(club, now.toISOString()) }))
const run = (refresh: jest.Mock, extra: object = {}) => sweepCurrentClubs({ now, file, db, gapMs: 0, limit: 6, isBatDown: () => false, refresh: refresh as never, ...extra })

test('takes at most 6, missing first then oldest', async () => {
  // Players 0-2 have old entries (0 is oldest); 3-8 have none.
  writeClubEntry(key(0), entry('a', daysAgo(90)), file)
  writeClubEntry(key(1), entry('a', daysAgo(40)), file)
  writeClubEntry(key(2), entry('a', daysAgo(60)), file)
  const refresh = ok('a')
  const r = await run(refresh)
  expect(refresh).toHaveBeenCalledTimes(6)
  const keys = refresh.mock.calls.map(c => c[0])
  expect(keys.slice(0, 6).every(k => [3, 4, 5, 6, 7, 8].map(key).includes(k))).toBe(true)
  expect(refresh.mock.calls[0][1]).toMatchObject({ maxAgeMs: SWEEP_MAX_AGE_MS })
  expect(r.refreshed).toBe(6)
})

test('after the missing ones, the oldest entry comes first', async () => {
  for (let i = 3; i < 9; i++) writeClubEntry(key(i), entry('a', daysAgo(1)), file)
  writeClubEntry(nameToSlug('BYE คน'), entry('a', daysAgo(1)), file)
  writeClubEntry(key(0), entry('a', daysAgo(90)), file)
  writeClubEntry(key(1), entry('a', daysAgo(40)), file)
  writeClubEntry(key(2), entry('a', daysAgo(60)), file)
  const refresh = ok('a')
  await run(refresh)
  expect(refresh.mock.calls.map(c => c[0])).toEqual([key(0), key(2), key(1)])
})

test('skips players with no match in 12 months', async () => {
  const refresh = ok('a')
  await run(refresh, { limit: 50 })
  expect(refresh.mock.calls.map(c => c[0])).not.toContain(nameToSlug(OLD))
  expect(refresh).toHaveBeenCalledTimes(10) // 9 players + the BYE opponent
})

test('skips entries under 14 days', async () => {
  for (let i = 0; i < 9; i++) writeClubEntry(key(i), entry('a', daysAgo(13)), file)
  writeClubEntry(nameToSlug('BYE คน'), entry('a', daysAgo(13)), file)
  const refresh = ok('a')
  expect(await run(refresh)).toEqual({ refreshed: 0, failed: 0, changed: false })
  expect(refresh).not.toHaveBeenCalled()
})

test('stops after 3 consecutive failures', async () => {
  const refresh = jest.fn(async (): Promise<RefreshResult> => ({ status: 'failed', error: 'down' }))
  const r = await run(refresh)
  expect(refresh).toHaveBeenCalledTimes(3)
  expect(r).toEqual({ refreshed: 0, failed: 3, changed: false })
})

test('changed only when a club differs', async () => {
  for (let i = 0; i < 9; i++) writeClubEntry(key(i), entry('same', daysAgo(40)), file)
  writeClubEntry(nameToSlug('BYE คน'), entry('same', daysAgo(40)), file)
  expect((await run(ok('same'))).changed).toBe(false)
  expect((await run(ok('different'))).changed).toBe(true)
})

test('does nothing while BAT is down or blocking', async () => {
  const refresh = ok('a')
  expect(await run(refresh, { isBatDown: () => true })).toEqual({ refreshed: 0, failed: 0, changed: false })
  expect(refresh).not.toHaveBeenCalled()
})

test('defaults to 6 players a tick, 5 s apart', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
  try {
    const refresh = ok('a')
    const done = sweepCurrentClubs({ now, file, db, refresh: refresh as never, isBatDown: () => false })
    await jest.advanceTimersByTimeAsync(4_999)
    expect(refresh).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(30_000)
    await done
    expect(refresh).toHaveBeenCalledTimes(6)
  } finally { jest.useRealTimers() }
})

const seedAll = (age: number, except: number[] = []) => {
  for (let i = 0; i < 9; i++) if (!except.includes(i)) writeClubEntry(key(i), entry('a', daysAgo(age)), file)
  writeClubEntry(nameToSlug('BYE คน'), entry('a', daysAgo(age)), file)
}

test('players that fail wait 14 days instead of blocking the queue', async () => {
  seedAll(40, [0, 1, 2]) // 0-2 never checked, so they come first
  const failing = new Set([key(0), key(1), key(2)])
  const refresh = jest.fn(async (k: string, _o?: object): Promise<RefreshResult> =>
    failing.has(k) ? { status: 'failed', error: 'gone' } : { status: 'fetched', entry: entry('a', now.toISOString()) })
  await run(refresh)
  expect(refresh).toHaveBeenCalledTimes(3) // three failures end the tick
  refresh.mockClear()
  await run(refresh, { now: new Date(now.getTime() + 60_000) })
  expect(refresh.mock.calls.map(c => c[0]).filter(k => failing.has(k))).toEqual([])
  expect(refresh).toHaveBeenCalledTimes(6)
  refresh.mockClear()
  await run(refresh, { now: new Date(now.getTime() + SWEEP_MAX_AGE_MS + 60_000), limit: 50 })
  expect(refresh.mock.calls.map(c => c[0])).toContain(key(0))
})

test('not_found players also wait their turn', async () => {
  seedAll(40, [0])
  const refresh = jest.fn(async (k: string, _o?: object): Promise<RefreshResult> =>
    k === key(0) ? { status: 'not_found' } : { status: 'fetched', entry: entry('a', now.toISOString()) })
  await run(refresh, { limit: 1 })
  expect(refresh.mock.calls[0][0]).toBe(key(0))
  refresh.mockClear()
  await run(refresh, { limit: 1 })
  expect(refresh.mock.calls[0][0]).not.toBe(key(0))
})

test('a first fill is not a change; only a known club that differs is', async () => {
  const refresh = ok('ใหม่')
  expect((await run(refresh)).changed).toBe(false)
})

test('players with no recorded BAT player id are not swept', async () => {
  const extra = tournament('T-NOID', 'NoId', '2026-11-05', [match({
    draw: 'BS U13', winner: 1, dateIso: '2026-11-05', scores: [{ t1: 15, t2: 3 }],
    team1: [{ name: 'ไม่มี ไอดี', playerId: undefined as unknown as string }], team2: [{ name: 'BYE คน', playerId: '100' }],
  })])
  const dbFile = path.join(dir, 'noid.db')
  writeMatchDb(dbFile, { byProvider: { bat: [extra], bwf: [] }, levels: {}, links: [], sourceVersion: 'sv2' })
  const db2 = new Database(dbFile, { readonly: true })
  try {
    const refresh = ok('a')
    await run(refresh, { db: db2, limit: 50 })
    expect(refresh.mock.calls.map(c => c[0])).toEqual([nameToSlug('BYE คน')])
  } finally { db2.close() }
})
