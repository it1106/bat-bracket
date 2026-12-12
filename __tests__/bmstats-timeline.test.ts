import { parseReflog } from '@/lib/deploys'
import { tournamentSpans } from '@/lib/timeline-tournaments'
import { summarize, type SummaryInput } from '@/lib/bmstats-summary'

describe('parseReflog', () => {
  const log = [
    'a4e1e40aa|HEAD@{1797017669}|pull -q --ff-only: Fast-forward|feat(bmstats): bar values',
    'd2efb6eaa|HEAD@{1797016180}|pull --ff-only: Fast-forward|feat(bmstats): one row per system',
    'ffff000aa|HEAD@{1797016000}|checkout: moving from main to x|wip',
    'e589e68aa|HEAD@{1700000000}|pull --ff-only: Fast-forward|too old',
    'garbage line',
  ].join('\n')

  it('takes each pull as a deploy, newest first, since the given time', () => {
    expect(parseReflog(log, 1_790_000_000_000)).toEqual([
      { at: new Date(1797017669_000).toISOString(), commit: 'a4e1e40', subject: 'feat(bmstats): bar values' },
      { at: new Date(1797016180_000).toISOString(), commit: 'd2efb6e', subject: 'feat(bmstats): one row per system' },
    ])
  })

  it('keeps a subject that contains the separator', () => {
    const one = 'abcdef12|HEAD@{1797017669}|pull: Fast-forward|fix: a|b'
    expect(parseReflog(one, 0)[0].subject).toBe('fix: a|b')
  })
})

describe('tournamentSpans', () => {
  const list = [
    { name: 'Old', provider: 'bat', start: '2026-10-01', end: '2026-10-05' },
    { name: 'Ends inside', provider: 'bat', start: '2026-11-10', end: '2026-11-14' },
    { name: 'Live', provider: 'bat', start: '2026-12-11', end: '2026-12-15' },
    { name: 'BWF', provider: 'bwf', start: '2026-12-07', end: null },
    { name: 'Later', provider: 'bat', start: '2026-12-18', end: '2026-12-22' },
  ]

  it('keeps tournaments that overlap the window, oldest first', () => {
    expect(tournamentSpans(list, '2026-11-13', '2026-12-12').map((t) => t.name)).toEqual(['Ends inside', 'BWF', 'Live'])
  })

  it('treats an unknown end as a one-day tournament', () => {
    expect(tournamentSpans(list, '2026-12-08', '2026-12-12').map((t) => t.name)).toEqual(['Live'])
  })
})

describe('summarize', () => {
  const base: SummaryInput = {
    today: '2026-12-12',
    users: 197,
    bat: { today: 4925, failedToday: 0, down: false },
    bwfFailedToday: 0,
    meters: [{ name: 'CPU', percent: 20 }, { name: 'memory', percent: 60 }, { name: 'disk', percent: 70 }],
    tournaments: [{ name: 'YONEX RISING STAR 2026', provider: 'bat', start: '2026-12-11', end: '2026-12-15' }],
  }
  const text = (s: ReturnType<typeof summarize>) => s.parts.map((p) => (typeof p === 'string' ? p : p.b)).join('')

  it('says all is normal, with the live tournament and today\'s figures', () => {
    const s = summarize(base)
    expect(s.tone).toBe('ok')
    expect(text(s)).toBe('All normal. YONEX RISING STAR 2026 is on day 2 of 5, 197 people have visited so far, and BAT has answered 4,925 requests with no failures.')
  })

  it('names a meter to watch', () => {
    const s = summarize({ ...base, meters: [{ name: 'memory', percent: 80 }] })
    expect(s.tone).toBe('watch')
    expect(text(s)).toMatch(/One thing to watch: memory is at 80%\.$/)
  })

  it('calls a critical meter or BAT down a problem', () => {
    expect(summarize({ ...base, meters: [{ name: 'disk', percent: 95 }] }).tone).toBe('problem')
    const down = summarize({ ...base, bat: { today: 10, failedToday: 7, down: true } })
    expect(down.tone).toBe('problem')
    expect(text(down)).toMatch(/^BAT is down\./)
    expect(text(down)).toContain('with 7 failed')
  })

  it('lists several things to watch, BWF failures included', () => {
    const s = summarize({ ...base, bwfFailedToday: 3, meters: [{ name: 'memory', percent: 80 }, { name: 'disk', percent: 77 }] })
    expect(text(s)).toMatch(/Things to watch: memory is at 80%, disk is at 77%, and 3 BWF requests failed today\.$/)
  })

  it('leaves out the tournament when none is live, and its length when the end is unknown', () => {
    expect(text(summarize({ ...base, tournaments: [] }))).toMatch(/^All normal\. 197 people/)
    const open = summarize({ ...base, tournaments: [{ name: 'X', provider: 'bwf', start: '2026-12-12', end: null }] })
    expect(text(open)).toContain('X is on day 1,')
  })
})
