import { appendNews, newsEventsFrom, type SiteNews } from '@/lib/site-news'
import { recentUpdates } from '@/lib/tournament-news'
import type { Publication } from '@/lib/push/types'

const NOW = Date.parse('2026-11-18T12:00:00Z')
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString()

const pubs: Publication[] = [
  { kind: 'tournament', tournamentId: 'T', tournamentName: 'New', items: [] },
  { kind: 'bracket', tournamentId: 'A', tournamentName: 'Alpha', items: ['MS U15'] },
  { kind: 'schedule', tournamentId: 'B', tournamentName: 'Beta', items: ['2026-11-20'] },
]

describe('newsEventsFrom', () => {
  it('keeps draws and schedules, not new tournaments (discovery announces those)', () => {
    const events = newsEventsFrom(pubs, iso(0))
    expect(events.map((e) => [e.kind, e.tournamentId, e.id])).toEqual([
      ['bracket', 'A', `b:A:${iso(0)}`],
      ['schedule', 'B', `s:B:${iso(0)}`],
    ])
  })
})

describe('appendNews', () => {
  it('drops events older than a week and caps the file', () => {
    const old: SiteNews = { version: 1, events: newsEventsFrom(pubs, iso(24 * 8)) }
    const next = appendNews(old, newsEventsFrom(pubs, iso(0)), NOW)
    expect(next.events.every((e) => e.at === iso(0))).toBe(true)
  })
})

describe('recentUpdates', () => {
  const news: SiteNews = {
    version: 1,
    events: [
      ...newsEventsFrom([pubs[1]], iso(5)),
      ...newsEventsFrom([{ ...pubs[2], items: ['2026-11-17', '2026-11-19'] }], iso(1)),
      ...newsEventsFrom([{ ...pubs[2], tournamentId: 'C', items: ['2026-11-10'] }], iso(2)),
      ...newsEventsFrom([{ ...pubs[1], tournamentId: 'OLD' }], iso(24 * 4)),
      ...newsEventsFrom([{ ...pubs[1], tournamentId: 'HIDDEN' }], iso(1)),
      ...newsEventsFrom([{ ...pubs[1], tournamentId: 'DONE' }], iso(1)),
    ],
  }
  const visible = [
    { id: 'A', name: 'Alpha (listed)' }, { id: 'B', name: 'Beta' }, { id: 'C', name: 'Gamma' },
    { id: 'OLD', name: 'Old' }, { id: 'DONE', name: 'Done', done: true },
  ]

  it('keeps recent updates for shown tournaments, newest first, with past schedule days dropped', () => {
    const out = recentUpdates(news, visible, NOW, '2026-11-18')
    expect(out.map((u) => [u.tournamentId, u.tournamentName, u.items])).toEqual([
      ['B', 'Beta', ['2026-11-19']],
      ['A', 'Alpha (listed)', ['MS U15']],
    ])
  })

  // The real case: one tournament's draws seen over five passes in 30 minutes.
  const batches: Array<[number, string[]]> = [
    [30, ['BD U9', 'GD U9', 'BS U11']],
    [20, ['GS U15', 'XD U15']],
    [15, ['BS U9', 'GS U19']],
    [10, ['GS U9']],
    [0, ['GS U13', 'BD U13', 'GS U15']],
  ]
  const batched: SiteNews = {
    version: 1,
    events: batches.flatMap(([minsAgo, items]) =>
      newsEventsFrom([{ ...pubs[1], tournamentId: 'CR', items }], new Date(NOW - minsAgo * 60_000).toISOString()),
    ),
  }
  const crVisible = [{ id: 'CR', name: 'Chiang Rai' }, { id: 'B', name: 'Beta' }]

  it('lists a tournament once per kind, however many passes saw its draws', () => {
    const out = recentUpdates(batched, crVisible, NOW, '2026-11-18')
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({
      kind: 'bracket',
      tournamentId: 'CR',
      tournamentName: 'Chiang Rai',
      id: batched.events[batched.events.length - 1].id,
      addedAt: iso(0),
      items: ['BD U9', 'GD U9', 'BS U11', 'GS U15', 'XD U15', 'BS U9', 'GS U19', 'GS U9', 'GS U13', 'BD U13'],
    })
  })

  it('merges in publication order whatever order the file holds the events in', () => {
    const shuffled: SiteNews = { version: 1, events: [...batched.events].reverse() }
    expect(recentUpdates(shuffled, crVisible, NOW, '2026-11-18')).toEqual(recentUpdates(batched, crVisible, NOW, '2026-11-18'))
  })

  it('keeps draws and schedules of one tournament as separate rows, and merges schedule days sorted', () => {
    const news: SiteNews = {
      version: 1,
      events: [
        ...batched.events,
        ...newsEventsFrom([{ ...pubs[2], tournamentId: 'CR', items: ['2026-11-21', '2026-11-19'] }], iso(3)),
        ...newsEventsFrom([{ ...pubs[2], tournamentId: 'CR', items: ['2026-11-20', '2026-11-17'] }], iso(2)),
      ],
    }
    const out = recentUpdates(news, crVisible, NOW, '2026-11-18')
    expect(out.map((u) => [u.kind, u.tournamentId, u.items.length])).toEqual([
      ['bracket', 'CR', 10],
      ['schedule', 'CR', 3],
    ])
    expect(out[1].items).toEqual(['2026-11-19', '2026-11-20', '2026-11-21'])
    expect(out[1].addedAt).toBe(iso(2))
  })

  it('applies the cap to tournaments, so one tournament cannot crowd out the rest', () => {
    const news: SiteNews = {
      version: 1,
      events: [...batched.events, ...newsEventsFrom([{ ...pubs[1], tournamentId: 'B' }], iso(1))],
    }
    expect(recentUpdates(news, crVisible, NOW, '2026-11-18').map((u) => u.tournamentId)).toEqual(['CR', 'B'])
  })
})
