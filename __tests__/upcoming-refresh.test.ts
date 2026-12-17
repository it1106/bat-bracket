import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseBatEvents } from '@/lib/upcoming/bat-events'
import { readUpcomingEvents, refreshUpcomingBatEvents, parseEventPageLevel, parseEventPageCategory, parseEventPageProspectus, MAX_EVENT_PAGES_PER_REFRESH } from '@/lib/upcoming/refresh'

const html = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'badmintonthai-events.html'), 'utf8')
const ids = new Set(parseBatEvents(html).map(e => e.tournamentId).filter(Boolean))
let dir: string, file: string
beforeEach(() => {
  // Event pages are never fetched for real in tests.
  jest.spyOn(global, 'fetch').mockRejectedValue(new Error('no network in tests'))
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batmatch-upcoming-'))
  file = path.join(dir, 'upcoming-bat-events.json')
})
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })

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

const sprc = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'badmintonthai-event-sprc-2027.html'), 'utf8')
const phrae = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'badmintonthai-event-phrae-2026.html'), 'utf8')
const unlinked = parseBatEvents(html).filter(e => !e.tournamentId && e.endDate >= '2026-12-11')
const noLevelPage = sprc.replace(/ระดับการแข่งขัน/g, 'x').replace(/Level 2/g, '')
const base = { fetchHtml: async () => html, resolveLevel: async () => {}, readLevel: async () => null, pageGapMs: 0 }

test('the event page level is read from its ระดับการแข่งขัน line', () => {
  expect(parseEventPageLevel(sprc)).toBe(2)
  expect(parseEventPageLevel(noLevelPage)).toBeNull()
  expect(parseEventPageLevel('<div>ระดับการแข่งขัน</div><span> Level 5 </span>')).toBe(5)
})

const pstm = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'badmintonthai-event-pstm-2027.html'), 'utf8')

test('a ระดับการแข่งขัน that is not a BAT level is the category', () => {
  expect(parseEventPageLevel(pstm)).toBeNull()
  expect(parseEventPageCategory(pstm)).toBe('Super 300')
  expect(parseEventPageCategory(sprc)).toBeNull()
  const page = (label: string) => `<dt><i></i> ระดับการแข่งขัน</dt>\n <dd>${label}</dd>`
  expect(parseEventPageCategory(page('International Challenge (Grade 3)'))).toBe('International Challenge')
  expect(parseEventPageCategory(page('คัดภาค'))).toBe('คัดภาค')
  for (const none of ['', ' - ']) expect(parseEventPageCategory(page(none))).toBeNull()
})

test('a page with no level, cached before categories were collected, is read again', async () => {
  for (let i = 0; i < 5; i++) await refreshUpcomingBatEvents({ ...base, file, now: later(181 * i), fetchEventPage: async () => noLevelPage })
  const cache = JSON.parse(fs.readFileSync(file, 'utf8'))
  const [url, other] = Object.keys(cache.pageLevels)
  delete cache.pageLevels[url].category
  delete cache.pageLevels[other].category
  cache.pageLevels[other].level = 3
  fs.writeFileSync(file, JSON.stringify(cache))
  const fetchEventPage = jest.fn(async (_u: string) => pstm)
  const r = await refreshUpcomingBatEvents({ ...base, file, now: later(181 * 5), fetchEventPage })
  expect(fetchEventPage.mock.calls.map(c => c[0])).toEqual([url])
  expect(r).toEqual({ changed: true }) // so the match DB is rebuilt with it
  expect(readUpcomingEvents(file).find(e => e.url === url)?.category).toBe('Super 300')
})

test('an event with no BAT level takes the level from its own page', async () => {
  const target = unlinked[0]
  const fetchEventPage = jest.fn(async (url: string) => (url === target.url ? sprc : noLevelPage))
  const r = await refreshUpcomingBatEvents({ ...base, file, now: t0, fetchEventPage })
  expect(r).toEqual({ changed: true })
  expect(readUpcomingEvents(file).find(e => e.url === target.url)?.pageLevel).toBe(2)
  expect(fetchEventPage.mock.calls.map(c => c[0])).toContain(target.url)
})

test('the prospectus link is the ระเบียบการแข่งขัน button', () => {
  expect(parseEventPageProspectus(phrae)).toBe('https://badmintonthai.or.th/events/rules/fd5896d5-0780-4e02-b189-a771caf7626d')
  expect(parseEventPageProspectus(sprc)).toBeNull()
  const button = (href: string) => `<a class="event-view__btn" href="${href}"><i></i> ระเบียบการแข่งขัน</a>`
  expect(parseEventPageProspectus(button('/upload/a.pdf?x=1&amp;y=2'))).toBe('https://badmintonthai.or.th/upload/a.pdf?x=1&y=2')
  expect(parseEventPageProspectus(button('javascript:alert(1)'))).toBeNull()
})

test('events with a BAT level still get their prospectus', async () => {
  const fetchEventPage = jest.fn(async (_u: string) => phrae)
  await refreshUpcomingBatEvents({ ...base, file, now: t0, readLevel: async () => 4, fetchEventPage })
  const linked = readUpcomingEvents(file).find(e => e.tournamentId && e.endDate >= '2026-12-11')!
  expect(linked.prospectus).toMatch(/\/events\/rules\//)
})

test('a page cached before prospectuses were collected is read again', async () => {
  await refreshUpcomingBatEvents({ ...base, file, now: t0, fetchEventPage: async () => noLevelPage })
  const cache = JSON.parse(fs.readFileSync(file, 'utf8'))
  const url = Object.keys(cache.pageLevels)[0]
  for (const p of Object.values<{ prospectus?: string | null }>(cache.pageLevels)) delete p.prospectus
  fs.writeFileSync(file, JSON.stringify(cache))
  const fetchEventPage = jest.fn(async (_u: string) => phrae)
  for (let i = 1; i < 5; i++) await refreshUpcomingBatEvents({ ...base, file, now: later(181 * i), fetchEventPage })
  expect(fetchEventPage.mock.calls.map(c => c[0])).toContain(url)
})

test('at most MAX_EVENT_PAGES_PER_REFRESH pages a refresh; the next refresh continues', async () => {
  const fetchEventPage = jest.fn(async (_u: string) => noLevelPage)
  await refreshUpcomingBatEvents({ ...base, file, now: t0, fetchEventPage })
  expect(fetchEventPage).toHaveBeenCalledTimes(Math.min(MAX_EVENT_PAGES_PER_REFRESH, unlinked.length))
  const first = new Set(fetchEventPage.mock.calls.map(c => c[0]))
  fetchEventPage.mockClear()
  await refreshUpcomingBatEvents({ ...base, file, now: later(181), fetchEventPage })
  expect(fetchEventPage.mock.calls.every(c => !first.has(c[0]))).toBe(true)
})

test.each([['without a prospectus', 'a day', 1], ['with one', '7 days', 7]])(
  'a page %s is read again after %s', async (kind, _wait, days) => {
    const page = kind === 'with one' ? phrae : noLevelPage
    const fetchEventPage = jest.fn(async (_u: string) => page)
    for (let i = 0; i < 5; i++) await refreshUpcomingBatEvents({ ...base, file, now: later(181 * i), fetchEventPage })
    const calls = fetchEventPage.mock.calls.map(c => c[0])
    expect(new Set(calls).size).toBe(calls.length)
    fetchEventPage.mockClear()
    await refreshUpcomingBatEvents({ ...base, file, now: later(days * 1440 - 1), fetchEventPage })
    expect(fetchEventPage).not.toHaveBeenCalled()
    await refreshUpcomingBatEvents({ ...base, file, now: later(days * 1440 + 181), fetchEventPage })
    expect(fetchEventPage.mock.calls.some(c => calls.includes(c[0]))).toBe(true)
  })

test('a failed page fetch stops page lookups for that refresh and records nothing', async () => {
  const fetchEventPage = jest.fn(async (_u: string): Promise<string> => { throw new Error('down') })
  await refreshUpcomingBatEvents({ ...base, file, now: t0, fetchEventPage })
  expect(fetchEventPage).toHaveBeenCalledTimes(1)
  expect(readUpcomingEvents(file).every(e => e.pageLevel === null)).toBe(true)
  const again = jest.fn(async (_u: string) => noLevelPage)
  await refreshUpcomingBatEvents({ ...base, file, now: later(181), fetchEventPage: again })
  expect(again.mock.calls.length).toBeGreaterThan(0)
})

test('BAT level wins; the event page fills the gap', async () => {
  const { eventLevel } = await import('@/lib/upcoming/refresh')
  expect(eventLevel(4, 2)).toBe(4)
  expect(eventLevel(null, 2)).toBe(2)
  expect(eventLevel(null, null)).toBeNull()
})

// Starlight Thailand Granular X HNDRD 2027 #1: "รับสมัครถึง 13 ม.ค. 2570".
const NOTICE = 'รับสมัครถึง 13 ม.ค. 2570'
const deadlineOf = () => readUpcomingEvents(file).find(e => e.name.startsWith('Starlight Thailand Granular X HNDRD 2027 ครั้งที่ 1'))?.deadline
const withoutNotice = html.replace(/<div class="event-countdown[^>]*>(?:(?!<\/div>)[\s\S])*13 ม\.ค\. 2570<\/div>/, '')
const refreshAt = (page: string, now: Date) => refreshUpcomingBatEvents({ ...base, fetchHtml: async () => page, file, now })

test('the calendar deadlines are read, and only where shown', async () => {
  await refreshAt(html, t0)
  expect(readUpcomingEvents(file).map(e => e.deadline).filter(Boolean)).toEqual(['2027-01-07', '2027-01-13', '2027-01-27'])
  expect(deadlineOf()).toBe('2027-01-13')
})

test('a moved deadline is taken and reported as a change', async () => {
  await refreshAt(html, t0)
  expect(await refreshAt(html.replace(NOTICE, 'รับสมัครถึง 15 ม.ค. 2570'), later(181))).toEqual({ changed: true })
  expect(deadlineOf()).toBe('2027-01-15')
})

test('a passed deadline is kept once the calendar stops showing it', async () => {
  expect(withoutNotice).not.toBe(html)
  await refreshAt(html, t0)
  await refreshAt(withoutNotice, new Date('2027-01-13T17:30:00Z')) // 14 Jan in Bangkok
  expect(deadlineOf()).toBe('2027-01-13')
})

test('a deadline withdrawn before its day is dropped', async () => {
  await refreshAt(html, t0)
  await refreshAt(withoutNotice, later(181))
  expect(deadlineOf()).toBeNull()
})

test('a notice without a readable date keeps the known deadline', async () => {
  await refreshAt(html, t0)
  await refreshAt(html.replace(NOTICE, 'เหลือเวลาอีก 2 วัน'), later(181))
  expect(deadlineOf()).toBe('2027-01-13')
})

test('a cache written before deadlines were read still loads', async () => {
  await refreshAt(html, t0)
  const c = JSON.parse(fs.readFileSync(file, 'utf8'))
  for (const e of c.events) delete e.deadline
  fs.writeFileSync(file, JSON.stringify(c))
  expect(readUpcomingEvents(file)).toHaveLength(70)
  expect(deadlineOf()).toBeNull()
})

test('an upcoming event whose draws are out counts as closed', async () => {
  await refreshAt(html, t0)
  const closed = readUpcomingEvents(file).filter(e => e.closed && e.endDate >= '2026-12-11').map(e => e.startDate)
  expect(closed).toEqual(['2026-12-11', '2026-12-18', '2026-12-23', '2026-12-26'])
})
