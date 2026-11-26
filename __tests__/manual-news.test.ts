import { noteManualEntries, recentlyAddedManual, type ManualSeen } from '@/lib/manual-news'
import type { DiscoveredEntry, DiscoveryStore } from '@/lib/discovery-store'

const NOW = Date.parse('2026-11-26T12:00:00Z')
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString()
const NOW_ISO = new Date(NOW).toISOString()
const seen = (s: Record<string, string>): ManualSeen => ({ version: 1, seen: s })
const store = (...entries: DiscoveredEntry[]): DiscoveryStore => ({ version: 1, entries })
const disc = (id: string, hasBracket = true): DiscoveredEntry => ({
  id, name: id, hasBracket, discoveredAt: hoursAgo(500), lastSeenOnUpcomingAt: hoursAgo(1),
})

describe('noteManualEntries', () => {
  it('records the first list as a silent baseline', () => {
    expect(noteManualEntries(null, [{ id: 'a', name: 'A' }, { id: 'B', name: 'B' }], NOW_ISO))
      .toEqual(seen({ A: '', B: '' }))
  })

  it('stamps entries not seen before and keeps earlier ones', () => {
    expect(noteManualEntries(seen({ A: '' }), [{ id: 'A', name: 'A' }, { id: 'c', name: 'C' }], NOW_ISO))
      .toEqual(seen({ A: '', C: NOW_ISO }))
  })

  it('returns null when nothing is new', () => {
    expect(noteManualEntries(seen({ A: hoursAgo(5) }), [{ id: 'a', name: 'A' }], NOW_ISO)).toBeNull()
  })
})

describe('recentlyAddedManual', () => {
  it('announces recent, visible, not-done entries with the dropdown name', () => {
    const s = seen({ NEW: hoursAgo(2), BASE: '', OLD: hoursAgo(73), DONE: hoursAgo(1), HIDDEN: hoursAgo(1) })
    const visible = [
      { id: 'NEW', name: 'New one' }, { id: 'BASE', name: 'b' }, { id: 'OLD', name: 'o' },
      { id: 'DONE', name: 'd', done: true },
    ]
    expect(recentlyAddedManual(s, visible, store(), NOW)).toEqual([
      { id: 'NEW', name: 'New one', addedAt: hoursAgo(2) },
    ])
  })

  it('leaves tournaments discovery already listed to the discovery path', () => {
    const s = seen({ X: hoursAgo(1), Y: hoursAgo(1) })
    const visible = [{ id: 'X', name: 'x' }, { id: 'Y', name: 'y' }]
    expect(recentlyAddedManual(s, visible, store(disc('X'), disc('Y', false)), NOW).map((t) => t.id)).toEqual(['Y'])
  })
})
