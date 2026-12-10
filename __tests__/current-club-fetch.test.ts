import fs from 'fs'
import os from 'os'
import path from 'path'
import { fetchProfileClub } from '@/lib/current-club/fetch'
import { readClubCache, writeClubEntry } from '@/lib/current-club/cache'

const profileHtml = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'bat-global-profile-thananon.html'), 'utf8')
const tournamentHtml = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'bat-tournament-player-thananon.html'), 'utf8')
const PROFILE = '/player-profile/E099B2B5-770B-4BFC-9409-B57135B5DFE1'

test('parses the club from a saved profile', async () => {
  const fetchHtml = jest.fn(async (_url: string) => profileHtml)
  await expect(fetchProfileClub({ profileUrl: PROFILE, fetchHtml })).resolves.toEqual({ club: 'บ้านทองหยอด', profileUrl: PROFILE })
  expect(fetchHtml).toHaveBeenCalledTimes(1)
  expect(fetchHtml.mock.calls[0][0]).toBe(`https://bat.tournamentsoftware.com${PROFILE}`)
})

test('discovers the profile from a tournament page', async () => {
  const fetchHtml = jest.fn(async (url: string) => url.includes('player.aspx') ? tournamentHtml : profileHtml)
  const r = await fetchProfileClub({ tournamentId: 'A97008D7-AA53-44AA-9BB7-2A6A2734EA47', playerId: '33', fetchHtml })
  expect(fetchHtml).toHaveBeenCalledTimes(2)
  expect(fetchHtml.mock.calls[0][0]).toContain('player.aspx?id=A97008D7')
  expect(fetchHtml.mock.calls[0][0]).toContain('player=33')
  expect(r.club).toBe('บ้านทองหยอด')
  expect(r.profileUrl.toLowerCase()).toBe(PROFILE.toLowerCase())
})

test('no club line gives null', async () => {
  const noClub = profileHtml.replace(/icon-club/g, 'icon-none')
  await expect(fetchProfileClub({ profileUrl: PROFILE, fetchHtml: async () => noClub })).resolves.toEqual({ club: null, profileUrl: PROFILE })
})

test('a tournament page without a profile link throws', async () => {
  await expect(fetchProfileClub({ tournamentId: 'T', playerId: '1', fetchHtml: async () => '<html></html>' })).rejects.toThrow(/profile/)
})

test('cache round-trips and keeps other keys', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'club-cache-'))
  const file = path.join(dir, 'players', 'bat-current-club.json')
  expect(readClubCache(file)).toEqual({})
  const a = { club: 'บ้านทองหยอด', profileUrl: PROFILE, fetchedAt: '2026-12-11T00:00:00.000Z' }
  const b = { club: null, profileUrl: '/player-profile/x', fetchedAt: '2026-12-10T00:00:00.000Z' }
  writeClubEntry('a', a, file)
  writeClubEntry('b', b, file)
  expect(readClubCache(file)).toEqual({ a, b })
  fs.writeFileSync(file, '{not json')
  expect(readClubCache(file)).toEqual({})
})

test('a 200 page that is not a player profile throws', async () => {
  const home = '<html><head><title>BAT</title></head><body><h1>Tournaments</h1></body></html>'
  await expect(fetchProfileClub({ profileUrl: PROFILE, fetchHtml: async () => home })).rejects.toThrow(/not a player profile/)
})

test('one bad entry is dropped, the rest kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'club-cache-'))
  const file = path.join(dir, 'c.json')
  fs.writeFileSync(file, JSON.stringify({ good: { club: 'x', profileUrl: '/p', fetchedAt: 't' }, bad: { club: 3 } }))
  expect(readClubCache(file)).toEqual({ good: { club: 'x', profileUrl: '/p', fetchedAt: 't' } })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a read error other than a missing file never overwrites the cache', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'club-cache-'))
  const file = path.join(dir, 'c.json')
  fs.writeFileSync(file, '{"a":{"club":"x","profileUrl":"/p","fetchedAt":"t"}')  // truncated JSON
  expect(() => writeClubEntry('b', { club: 'y', profileUrl: '/q', fetchedAt: 't' }, file)).toThrow()
  expect(fs.readFileSync(file, 'utf8')).toBe('{"a":{"club":"x","profileUrl":"/p","fetchedAt":"t"}')
  fs.rmSync(dir, { recursive: true, force: true })
})
