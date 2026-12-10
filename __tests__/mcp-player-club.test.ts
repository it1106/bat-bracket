import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeMatchDb } from '@/lib/match-db/build'
import { MatchDbReader } from '@/lib/match-db/query'
import { nameToSlug } from '@/lib/playerIndex'
import { playerClub } from '@/mcp/batmatch-db/current-club'
import { match, tournament } from '../fixtures/matchDbFixtures'

const NAME = 'ธนานนท์ พิสฐศาสน์'
const KEY = nameToSlug(NAME)
const now = new Date('2026-12-11T10:00:00Z')

function t(id: string, day: string, club: string, name = NAME, pid = '1') {
  return tournament(id, `Event ${id}`, day, [match({
    draw: 'BS U13', winner: 1, dateIso: day, scores: [{ t1: 15, t2: 3 }],
    team1: [{ name, playerId: pid }], team2: [{ name: `คู่แข่ง ${id}`, playerId: '99' }],
  })], { [pid]: club })
}

let dir: string, reader: MatchDbReader
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-club-'))
  const file = path.join(dir, 'batmatch.db')
  writeMatchDb(file, { byProvider: { bat: [
    t('T1', '2025-10-03', 'ซาตี๋'),
    t('T2', '2026-02-23', 'รร.พิทักษ์ศิษย์วิทยา'),
    t('T3', '2026-05-12', 'อุทัยธานี'),
    t('T4', '2026-09-25', 'Thailand'),
    t('T5', '2026-11-02', 'ซาตี๋'),
    t('T6', '2024-01-10', 'รร.เก่า'),
    t('T7', '2026-11-02', 'ชมรม ก', 'ธนานนท์ อื่น', '2'),
  ], bwf: [] }, levels: {}, links: [], sourceVersion: 'sv' })
  reader = new MatchDbReader(file)
})
afterAll(() => { reader.close(); fs.rmSync(dir, { recursive: true, force: true }) })

const app = (body: object, status = 200) => jest.fn(async (_url: RequestInfo | URL) => new Response(JSON.stringify(body), { status }))

test('one player returns profile club and affiliations by kind', async () => {
  const fetchImpl = app({ club: 'บ้านทองหยอด', checkedAt: '2026-12-11T00:00:00.000Z', source: 'fetched' })
  const r = await playerClub(reader, { player: NAME, appUrl: 'http://app', fetchImpl, now })
  expect(r.players).toHaveLength(1)
  const p = r.players[0]
  expect(p).toMatchObject({ name: NAME, playerKey: KEY, profileClub: 'บ้านทองหยอด', checkedAt: '2026-12-11T00:00:00.000Z' })
  expect(p.affiliations).toEqual([
    { kind: 'club', name: 'ซาตี๋', lastPlayed: '2026-11-02', tournament: 'Event T5' },
    { kind: 'country', name: 'Thailand', lastPlayed: '2026-09-25', tournament: 'Event T4' },
    { kind: 'province', name: 'อุทัยธานี', lastPlayed: '2026-05-12', tournament: 'Event T3' },
    { kind: 'school', name: 'รร.พิทักษ์ศิษย์วิทยา', lastPlayed: '2026-02-23', tournament: 'Event T2' },
  ])
  expect(fetchImpl.mock.calls[0][0]).toBe(`http://app/api/players/current-club?slug=${encodeURIComponent(KEY)}`)
})

test('several matches return each candidate', async () => {
  const r = await playerClub(reader, { player: 'ธนานนท์', appUrl: 'http://app', fetchImpl: app({ club: 'x', checkedAt: 'c', source: 'cached' }), now })
  expect(r.players.map(p => p.name).sort()).toEqual(['ธนานนท์ พิสฐศาสน์', 'ธนานนท์ อื่น'])
})

test('app unreachable gives profileClub null with a note', async () => {
  const fetchImpl = jest.fn(async () => { throw new Error('ECONNREFUSED') })
  const r = await playerClub(reader, { player: NAME, appUrl: 'http://app', fetchImpl, now })
  expect(r.players[0].profileClub).toBeNull()
  expect(r.players[0].note).toMatch(/ECONNREFUSED/)
})

test('a 502 with a stale club returns it with a note', async () => {
  const r = await playerClub(reader, { player: NAME, appUrl: 'http://app', fetchImpl: app({ error: 'HTTP 503', club: 'แบดมินตันซาตี๋', checkedAt: '2026-11-01T00:00:00.000Z' }, 502), now })
  expect(r.players[0]).toMatchObject({ profileClub: 'แบดมินตันซาตี๋', checkedAt: '2026-11-01T00:00:00.000Z' })
  expect(r.players[0].note).toMatch(/503/)
})

test('appUrl null never fetches', async () => {
  const fetchImpl = jest.fn()
  const r = await playerClub(reader, { player: NAME, appUrl: null, fetchImpl, now })
  expect(fetchImpl).not.toHaveBeenCalled()
  expect(r.players[0].note).toBeDefined()
})

test('no BAT player found', async () => {
  expect((await playerClub(reader, { player: 'ไม่มีชื่อนี้', appUrl: 'http://app', fetchImpl: jest.fn(), now })).players).toEqual([])
})

test('a playerKey finds that exact player', async () => {
  const r = await playerClub(reader, { player: KEY, appUrl: 'http://app', fetchImpl: app({ club: 'บ้านทองหยอด', checkedAt: 'x' }) as never, now })
  expect(r.players.map(p => p.playerKey)).toEqual([KEY])
})

test('candidates are checked in parallel and a slow check gives up in time', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
  try {
    let started = 0
    const slow = jest.fn((_u: RequestInfo | URL, init?: RequestInit) => {
      started++
      return new Promise<Response>((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('timeout'))))
    })
    const done = playerClub(reader, { player: 'ธนานนท์', appUrl: 'http://app', fetchImpl: slow as never, now })
    await jest.advanceTimersByTimeAsync(0)
    expect(started).toBe(2)
    await jest.advanceTimersByTimeAsync(7_000)
    const r = await done
    expect(r.players).toHaveLength(2)
    expect(r.players[0].note).toMatch(/not checked/)
    expect(r.players[0].affiliations.length).toBeGreaterThan(0)
  } finally { jest.useRealTimers() }
})

test('club moves from the app are passed through', async () => {
  const moves = [{ fromClub: 'ซาตี๋', toClub: 'บ้านทองหยอด', noticedAt: '2026-12-11T00:00:00.000Z', previousCheckAt: '2026-11-27T00:00:00.000Z' }]
  const r = await playerClub(reader, { player: KEY, appUrl: 'http://app', fetchImpl: app({ club: 'บ้านทองหยอด', checkedAt: 'x', changes: moves }) as never, now })
  expect(r.players[0].changes).toEqual(moves)
})

test('without the app, club moves come from the match DB', async () => {
  const r = await playerClub(reader, { player: KEY, appUrl: null, now })
  expect(r.players[0].changes).toEqual([])
})

test('entry-name switches come with each player', async () => {
  const r = await playerClub(reader, { player: KEY, appUrl: null, now })
  expect(r.players[0].entrySwitches).toEqual([])
})
