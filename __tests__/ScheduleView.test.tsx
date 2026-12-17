/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import ScheduleView, { dateRange, type ScheduleEvent } from '@/components/ScheduleView'
import { LanguageProvider } from '@/lib/LanguageContext'

jest.mock('../components/SubpageHeader', () => ({ __esModule: true, default: () => null }))

const event = (over: Partial<ScheduleEvent>): ScheduleEvent => ({
  name: 'Open 2027', startDate: '2027-01-05', endDate: '2027-01-11', venue: 'Hall A',
  url: 'https://badmintonthai.or.th/e/1', level: 4, category: null, deadline: null, closed: false, prospectus: null, ...over,
})
function show(events: ScheduleEvent[], lang: 'en' | 'th' = 'en') {
  localStorage.setItem('batbracket.lang', lang)
  return render(<LanguageProvider><ScheduleView events={events} today="2026-12-17" /></LanguageProvider>)
}
const rowOf = (name: string) => screen.getByText(name).closest('tr')!
afterEach(() => localStorage.clear())

test('a row shows name, date, location, level and deadline, the name linking to the source', () => {
  show([event({ deadline: '2027-01-02' })])
  const row = within(rowOf('Open 2027'))
  expect(row.getByRole('link', { name: 'Open 2027' }).getAttribute('href')).toBe('https://badmintonthai.or.th/e/1')
  for (const text of ['5 – 11 Jan', 'Hall A', 'L4', '2 Jan']) expect(row.getByText(text)).toBeTruthy()
})

test('the prospectus column links to the PDF, or says there is none yet', () => {
  show([event({ name: 'With', prospectus: 'https://badmintonthai.or.th/events/rules/1' }), event({ name: 'Without' })])
  expect(screen.getByRole('columnheader', { name: 'Prospectus' })).toBeTruthy()
  expect(within(rowOf('With')).getByRole('link', { name: 'Prospectus PDF: With' }).getAttribute('href')).toBe('https://badmintonthai.or.th/events/rules/1')
  expect(within(rowOf('Without')).getByLabelText('No prospectus yet')).toBeTruthy()
})

test.each([
  ['2026-12-16', 'Deadline Passed', 'passed'],
  ['2026-12-17', 'Last day', 'soon'],
  ['2026-12-18', '1 day left', 'soon'],
  ['2026-12-24', '7 days left', 'soon'],
  ['2026-12-25', 'Open', 'open'],
])('a deadline of %s reads "%s" in a %s pill', (deadline, label, tone) => {
  show([event({ deadline })])
  expect(within(rowOf('Open 2027')).getByText(label).className).toContain(`sch-pill--${tone}`)
})

test('an event known to be closed, or already started, has passed even with no date', () => {
  show([event({ name: 'Drawn', closed: true }), event({ name: 'Started', startDate: '2026-12-17' })])
  for (const name of ['Drawn', 'Started']) expect(within(rowOf(name)).getByText('Deadline Passed')).toBeTruthy()
})

test('an unknown deadline says so rather than guessing', () => {
  show([event({})])
  expect(within(rowOf('Open 2027')).getByLabelText('No deadline shown')).toBeTruthy()
})

test('events are grouped by month; a non-web address is not linked', () => {
  show([event({}), event({ name: 'Feb Cup', startDate: '2027-02-01', endDate: '2027-02-02', url: 'javascript:alert(1)' })])
  expect(screen.getByText('January 2027')).toBeTruthy()
  expect(screen.getByText('February 2027')).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Feb Cup' })).toBeNull()
})

test('Thai uses Thai labels and Buddhist years', () => {
  show([event({ deadline: '2026-12-16' })], 'th')
  expect(screen.getByText('มกราคม 2570')).toBeTruthy()
  expect(screen.getByText('ปิดรับสมัครแล้ว')).toBeTruthy()
})

test('no events shows a message instead of an empty table', () => {
  show([])
  expect(screen.queryByRole('table')).toBeNull()
  expect(screen.getByText(/isn’t available right now/)).toBeTruthy()
})

test('date ranges', () => {
  expect(dateRange('2026-12-29', '2027-01-02', 'en')).toBe('29 Dec – 2 Jan')
  expect(dateRange('2027-01-05', '2027-01-05', 'en')).toBe('5 Jan')
})

test('calendar spans both months and stacks tournaments that overlap', () => {
  show([
    event({ name: 'New Year Open', startDate: '2026-12-30', endDate: '2027-01-04' }),
    event({ name: 'January Cup', startDate: '2027-01-03', endDate: '2027-01-03', url: 'https://badmintonthai.or.th/e/2', level: 6 }),
  ])
  fireEvent.click(screen.getByRole('button', { name: 'Calendar' }))
  const calendar = screen.getByRole('region', { name: 'December 2026' })
  const bars = () => Array.from(calendar.querySelectorAll<HTMLElement>('.sch-cal-event'))
  expect(bars().map(bar => [bar.textContent, bar.style.gridColumn, bar.style.gridRow]))
    .toEqual([['New Year Open', '3 / 5', '2']])
  expect(calendar.querySelector('time[aria-current="date"]')?.getAttribute('datetime')).toBe('2026-12-17')
  fireEvent.click(screen.getByRole('button', { name: 'Next month' }))
  expect(screen.getByRole('heading', { name: 'January 2027' })).toBeTruthy()
  expect(bars().map(bar => [bar.textContent, bar.style.gridColumn, bar.style.gridRow])).toEqual([
    ['New Year Open', '5 / 8', '2'],
    ['January Cup', '7 / 8', '3'],
    ['New Year Open', '1 / 2', '2'],
  ])
  fireEvent.click(screen.getByRole('button', { name: 'L6' }))
  expect(bars().map(bar => bar.textContent)).toEqual(['January Cup'])
  fireEvent.click(screen.getByRole('button', { name: 'Today' }))
  expect(screen.getByText('No events to show this month.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'List' }))
  expect(screen.getByRole('table')).toBeTruthy()
  expect(rowOf('January Cup')).toBeTruthy()
})

test('calendar event bars and filters use matching colors for each level and category', () => {
  const categories = [
    ...[1, 2, 3, 4, 5, 6].map(level => ({ label: `L${level}`, color: String(level), level, category: null })),
    { label: 'BWF', color: 'BWF', level: null, category: 'BWF' },
    { label: 'BWF Jr.', color: 'BWF Jr.', level: null, category: 'BWF Jr.' },
    { label: 'Others', color: 'Others', level: null, category: 'Others' },
    { label: 'No level yet', color: 'none', level: null, category: null },
  ] as const
  show(categories.map(({ level, category }, index) => event({
    name: `Cup ${index + 1}`, startDate: '2026-12-20', endDate: '2026-12-20',
    url: `https://badmintonthai.or.th/e/${index + 1}`, level, category,
  })))
  fireEvent.click(screen.getByRole('button', { name: 'Calendar' }))
  const calendar = screen.getByRole('region', { name: 'December 2026' })
  const agenda = within(calendar).getByRole('list', { name: 'Events this month' })
  categories.forEach(({ label, color }, index) => {
    const filter = screen.getByRole('button', { name: label })
    const eventLink = within(calendar).getByRole('link', { name: `Cup ${index + 1} · ${label} · 20 Dec` })
    expect(filter.querySelector('.sch-cal-swatch')?.getAttribute('data-event-color')).toBe(color)
    expect(eventLink.closest('.sch-cal-event')?.getAttribute('data-event-color')).toBe(color)
    expect(within(agenda).getByText(label).getAttribute('data-event-color')).toBe(color)
  })
})

test('a horizontal swipe changes months without treating vertical scrolls or taps as swipes', () => {
  show([event({})])
  fireEvent.click(screen.getByRole('button', { name: 'Calendar' }))
  const grid = screen.getByRole('region', { name: 'December 2026' }).querySelector('.sch-cal-grid')!
  function gesture(from: number[], to: number[], target: Element = grid) {
    const touch = ([clientX, clientY]: number[]) => ({ identifier: 1, clientX, clientY })
    fireEvent.touchStart(target, { touches: [touch(from)] })
    return fireEvent.touchEnd(target, { touches: [], changedTouches: [touch(to)] })
  }
  expect(gesture([120, 110], [225, 110])).toBe(false)
  expect(gesture([220, 100], [130, 250])).toBe(true)
  expect(screen.getByRole('heading', { name: 'December 2026' })).toBeTruthy()
  expect(gesture([220, 100], [120, 101])).toBe(false)
  expect(screen.getByRole('heading', { name: 'January 2027' })).toBeTruthy()
  const [link] = within(grid as HTMLElement).getAllByRole('link', { name: /Open 2027/ })
  expect(gesture([220, 100], [210, 101], link)).toBe(true)
  expect(gesture([220, 100], [120, 101], link)).toBe(false)
  expect(screen.getByRole('heading', { name: 'January 2027' })).toBeTruthy()
  expect(gesture([120, 110], [225, 110], link)).toBe(false)
  expect(screen.getByRole('heading', { name: 'December 2026' })).toBeTruthy()
})

describe('search and level filter', () => {
  const list = [
    event({ name: 'YOUNG – PHRAE MASTER 2026', level: 4 }),
    event({ name: 'Starlight Thailand 2027', level: 6 }),
    event({ name: 'คัดภาค 3 กีฬาเยาวชนแห่งชาติ', level: null }),
  ]
  const names = () => screen.queryAllByRole('link').map(a => a.textContent).filter(n => n !== 'badmintonthai.or.th')

  test('search matches every word in any order, ignoring case, and clears', () => {
    show(list)
    const box = screen.getByRole('searchbox', { name: 'Search events by name' })
    fireEvent.change(box, { target: { value: ' master  young' } })
    expect(names()).toEqual(['YOUNG – PHRAE MASTER 2026'])
    fireEvent.change(box, { target: { value: 'เยาวชน' } })
    expect(names()).toEqual(['คัดภาค 3 กีฬาเยาวชนแห่งชาติ'])
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(names()).toHaveLength(3)
  })

  test('a category stands in for a missing level, in the row and the filter', () => {
    show([...list, event({ name: 'Thailand Masters', level: null, category: 'BWF' }),
      event({ name: 'Qualifier', level: null, category: 'Others' })])
    expect(within(rowOf('Thailand Masters')).getByText('BWF')).toBeTruthy()
    expect(within(rowOf('Qualifier')).getByText('Others')).toBeTruthy()
    const group = within(screen.getByRole('group', { name: 'Level' }))
    expect(group.getAllByRole('button').map(b => b.textContent))
      .toEqual(['All levels', 'L4', 'L6', 'BWF', 'Others', 'No level yet'])
    fireEvent.click(group.getByText('BWF'))
    expect(group.getByText('BWF').getAttribute('aria-pressed')).toBe('true')
    expect(names()).toEqual(['Thailand Masters'])
    fireEvent.click(group.getByText('No level yet'))
    expect(names()).toEqual(['คัดภาค 3 กีฬาเยาวชนแห่งชาติ'])
  })

  test('only levels in the list are offered, and they combine with search', () => {
    show(list)
    const group = within(screen.getByRole('group', { name: 'Level' }))
    expect(group.getAllByRole('button').map(b => b.textContent)).toEqual(['All levels', 'L4', 'L6', 'No level yet'])
    fireEvent.click(group.getByText('L6'))
    expect(group.getByText('L6').getAttribute('aria-pressed')).toBe('true')
    expect(names()).toEqual(['Starlight Thailand 2027'])
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'young' } })
    expect(names()).toEqual([])
    expect(screen.getByRole('status').textContent).toBe('No events match your search.')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
    fireEvent.click(group.getByText('No level yet'))
    expect(names()).toEqual(['คัดภาค 3 กีฬาเยาวชนแห่งชาติ'])
  })
})
