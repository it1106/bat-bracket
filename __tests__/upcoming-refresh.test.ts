import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseBatEvents } from '@/lib/upcoming/bat-events'
import { readUpcomingEvents, refreshUpcomingBatEvents } from '@/lib/upcoming/refresh'

const html = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'badmintonthai-events.html'), 'utf8')
const ids = new Set(parseBatEvents(html).map(e => e.tournamentId).filter(Boolean))
let dir: string, file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batmatch-upcoming-'))
  file = path.join(dir, 'upcoming-bat-events.json')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const t0 = new Date('2026-12-11T10:00:00Z')
const later = (min: number) => new Date(t0.getTime() + min * 60_000)

test('first refresh writes the cache and reports a change', async () => {
  const resolveLevel = jest.fn(async () => {})
  const r = await refreshUpcomingBatEvents({ fetchHtml: async () => html, now: t0, file, resolveLevel })
  expect(r).toEqual({ changed: true })
  expect(readUpcomingEvents(file)).toHaveLength(70)
  expect(resolveLevel).toHaveBeenCalledTimes(ids.size)
  expect(ids.size).toBeGreaterThan(0)
})

test('a refresh within 3 hours does not fetch', async () => {
  await refreshUpcomingBatEvents({ fetchHtml: async () => html, now: t0, file, resolveLevel: async () => {} })
  const fetchHtml = jest.fn(async () => html)
  expect(await refreshUpcomingBatEvents({ fetchHtml, now: later(179), file, resolveLevel: async () => {} })).toEqual({ changed: false })
  expect(fetchHtml).not.toHaveBeenCalled()
})

test('an unchanged page reports no change', async () => {
  await refreshUpcomingBatEvents({ fetchHtml: async () => html, now: t0, file, resolveLevel: async () => {} })
  const fetchHtml = jest.fn(async () => html)
  expect(await refreshUpcomingBatEvents({ fetchHtml, now: later(181), file, resolveLevel: async () => {} })).toEqual({ changed: false })
  expect(fetchHtml).toHaveBeenCalledTimes(1)
})

test('a fetch error keeps the cache', async () => {
  await refreshUpcomingBatEvents({ fetchHtml: async () => html, now: t0, file, resolveLevel: async () => {} })
  const before = fs.readFileSync(file, 'utf8')
  const r = await refreshUpcomingBatEvents({ fetchHtml: async () => { throw new Error('down') }, now: later(181), file, resolveLevel: async () => {} })
  expect(r).toEqual({ changed: false })
  expect(fs.readFileSync(file, 'utf8')).toBe(before)
})

test('a page with no cards keeps the cache', async () => {
  await refreshUpcomingBatEvents({ fetchHtml: async () => html, now: t0, file, resolveLevel: async () => {} })
  const before = fs.readFileSync(file, 'utf8')
  const r = await refreshUpcomingBatEvents({ fetchHtml: async () => '<html>maintenance</html>', now: later(181), file, resolveLevel: async () => {} })
  expect(r).toEqual({ changed: false })
  expect(fs.readFileSync(file, 'utf8')).toBe(before)
})

test('a failing level lookup does not fail the refresh', async () => {
  const r = await refreshUpcomingBatEvents({ fetchHtml: async () => html, now: t0, file, resolveLevel: async () => { throw new Error('x') } })
  expect(r).toEqual({ changed: true })
})

test('readUpcomingEvents on a missing or corrupt file returns []', () => {
  expect(readUpcomingEvents(file)).toEqual([])
  fs.writeFileSync(file, '{nope')
  expect(readUpcomingEvents(file)).toEqual([])
})

test('level lookups finish before the refresh returns', async () => {
  let done = 0
  const resolveLevel = async () => { await new Promise(r => setTimeout(r, 5)); done++ }
  await refreshUpcomingBatEvents({ fetchHtml: async () => html, now: t0, file, resolveLevel, readLevel: async () => null })
  expect(done).toBe(ids.size)
})

test('a newly found level reports a change even when the list is the same', async () => {
  await refreshUpcomingBatEvents({ fetchHtml: async () => html, now: t0, file, resolveLevel: async () => {}, readLevel: async () => null })
  const r = await refreshUpcomingBatEvents({ fetchHtml: async () => html, now: later(181), file, resolveLevel: async () => {},
    readLevel: async id => (id === 'DC858D20-BA8A-45A9-95C5-2DEC4742C0C7' ? 4 : null) })
  expect(r).toEqual({ changed: true })
})
