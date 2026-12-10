import fs from 'node:fs'
import path from 'node:path'
import { parseBatEvents, parseThaiDateRange } from '@/lib/upcoming/bat-events'

const html = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'badmintonthai-events.html'), 'utf8')
const ISO = /^\d{4}-\d{2}-\d{2}$/

test('parses a same-month range', () => {
  expect(parseThaiDateRange('11 - 15 ธ.ค. 2569')).toEqual({ startDate: '2026-12-11', endDate: '2026-12-15' })
})

test('parses a cross-month range', () => {
  expect(parseThaiDateRange('27 พ.ย. - 2 ธ.ค. 2569')).toEqual({ startDate: '2026-11-27', endDate: '2026-12-02' })
})

test('parses a cross-year range', () => {
  expect(parseThaiDateRange('29 ธ.ค. 2569 - 2 ม.ค. 2570')).toEqual({ startDate: '2026-12-29', endDate: '2027-01-02' })
})

test('parses a single day', () => {
  expect(parseThaiDateRange('5 ม.ค. 2570')).toEqual({ startDate: '2027-01-05', endDate: '2027-01-05' })
})

test('rejects garbage', () => {
  expect(parseThaiDateRange('TBA')).toBeNull()
  expect(parseThaiDateRange('31 ก.พ. 2570')).toBeNull()
})

test('reads the fixture', () => {
  const events = parseBatEvents(html)
  expect(events).toHaveLength(70)
  for (const e of events) {
    expect(e.startDate).toMatch(ISO)
    expect(e.endDate).toMatch(ISO)
    expect(e.endDate >= e.startDate).toBe(true)
    expect(e.name.length).toBeGreaterThan(0)
  }
  expect(events[0]).toMatchObject({
    name: 'YONEX RISING STAR 2026', startDate: '2026-12-11', endDate: '2026-12-15',
    tournamentId: 'DC858D20-BA8A-45A9-95C5-2DEC4742C0C7', url: expect.stringContaining('badmintonthai.or.th/e/'),
  })
  expect(events[0].venue).toContain('Winning Seven')
  expect(events[0].venue.startsWith('Badminton Association')).toBe(false)
  expect(events.some(e => e.tournamentId === null)).toBe(true)
})

const card = (date: string, id = 'DC858D20-BA8A-45A9-95C5-2DEC4742C0C7') => `
<div class="card h-100 card-no-gutters">
<div class="event-card__date">${date}</div>
<a class="event-card__title mb-0" href="https://badmintonthai.or.th/e/x">A &amp; B Open</a>
<div class="event-card__location"><i class="tio-poi"></i> Badminton Association of Thailand | ณ   Hall  1</div>
<a class="event-card__btn" href="https://bat.tournamentsoftware.com/tournament/${id.toLowerCase()}/matches">x</a>
</div>`

test('deduplicates by tournament ID', () => {
  const events = parseBatEvents(card('1 - 2 ม.ค. 2570') + card('1 - 2 ม.ค. 2570'))
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ name: 'A & B Open', venue: 'ณ Hall 1', tournamentId: 'DC858D20-BA8A-45A9-95C5-2DEC4742C0C7' })
})

test('cards with unparseable dates are skipped', () => {
  expect(parseBatEvents(card('TBA'))).toEqual([])
})
