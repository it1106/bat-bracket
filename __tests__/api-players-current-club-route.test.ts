jest.mock('../lib/current-club/refresh', () => ({ refreshCurrentClub: jest.fn(), ASK_MAX_AGE_MS: 7 * 86_400_000 }))
jest.mock('../lib/current-club/cache', () => ({ readClubCache: jest.fn(() => ({})) }))
jest.mock('../lib/current-club/changes', () => ({
  clubChangesFile: () => 'f',
  readClubChanges: () => [
    { playerKey: 'p', fromClub: 'ซาตี๋', toClub: 'บ้านทองหยอด', noticedAt: '2026-12-11T00:00:00.000Z', previousCheckAt: '2026-11-27T00:00:00.000Z' },
    { playerKey: 'other', fromClub: 'A', toClub: 'B', noticedAt: '2026-12-10T00:00:00.000Z', previousCheckAt: '2026-11-01T00:00:00.000Z' },
  ],
}))
jest.mock('../lib/rate-limit', () => ({ allowUpstream: jest.fn(() => true), tooManyRequests: () => new Response(null, { status: 429 }) }))

import { refreshCurrentClub } from '@/lib/current-club/refresh'
import { readClubCache } from '@/lib/current-club/cache'
import { allowUpstream } from '@/lib/rate-limit'
import { GET } from '@/app/api/players/current-club/route'

const refresh = refreshCurrentClub as jest.Mock
const cache = readClubCache as jest.Mock
const allow = allowUpstream as jest.Mock
const req = (q: string) => new Request(`http://localhost/api/players/current-club${q}`)
const entry = (club: string | null, fetchedAt = new Date().toISOString()) => ({ club, profileUrl: '/player-profile/a', fetchedAt })

beforeEach(() => { refresh.mockReset(); cache.mockReset().mockReturnValue({}); allow.mockReset().mockReturnValue(true) })

test('400 without slug', async () => {
  expect((await GET(req(''))).status).toBe(400)
})

test('200 with a fetched club', async () => {
  refresh.mockResolvedValue({ status: 'fetched', entry: entry('บ้านทองหยอด', '2026-12-11T00:00:00.000Z') })
  const res = await GET(req('?slug=abc'))
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ club: 'บ้านทองหยอด', checkedAt: '2026-12-11T00:00:00.000Z', source: 'fetched', changes: [] })
  expect(refresh.mock.calls[0][0]).toBe('abc')
})

test('a fresh cached club is served without asking BAT or the limiter', async () => {
  cache.mockReturnValue({ abc: entry('บ้านทองหยอด') })
  const res = await GET(req('?slug=abc'))
  expect((await res.json()).source).toBe('cached')
  expect(refresh).not.toHaveBeenCalled()
  expect(allow).not.toHaveBeenCalled()
})

test('429 when over the upstream limit', async () => {
  allow.mockReturnValue(false)
  expect((await GET(req('?slug=abc'))).status).toBe(429)
  expect(refresh).not.toHaveBeenCalled()
})

test('404 for a player with no BAT appearance', async () => {
  refresh.mockResolvedValue({ status: 'not_found' })
  const res = await GET(req('?slug=abc'))
  expect(res.status).toBe(404)
  expect(await res.json()).toEqual({ error: 'no BAT appearance' })
})

test('502 carries the stale club', async () => {
  refresh.mockResolvedValue({ status: 'failed', error: 'HTTP 503', entry: entry('แบดมินตันซาตี๋', '2026-11-01T00:00:00.000Z') })
  const res = await GET(req('?slug=abc'))
  expect(res.status).toBe(502)
  expect(await res.json()).toEqual({ error: 'HTTP 503', club: 'แบดมินตันซาตี๋', checkedAt: '2026-11-01T00:00:00.000Z' })
})

test("the player's club moves come back with the club, newest first", async () => {
  ;(readClubCache as jest.Mock).mockReturnValue({ p: { club: 'บ้านทองหยอด', profileUrl: '/x', fetchedAt: new Date().toISOString() } })
  const body = await (await GET(new Request('http://localhost/api/players/current-club?slug=p'))).json()
  expect(body.changes).toEqual([{ fromClub: 'ซาตี๋', toClub: 'บ้านทองหยอด', noticedAt: '2026-12-11T00:00:00.000Z', previousCheckAt: '2026-11-27T00:00:00.000Z' }])
})
