import { groupOlderEvents } from '@/lib/olderEventGroups'
import type { TournamentInfo } from '@/lib/types'

const t = (id: string, startDateIso?: string, provider?: 'bat' | 'bwf'): TournamentInfo =>
  ({ id, name: id, done: true, ...(startDateIso && { startDateIso }), ...(provider && { provider }) })

describe('groupOlderEvents', () => {
  it('groups by provider (BAT first), then year (newest first), keeping input order inside', () => {
    const groups = groupOlderEvents([
      t('b1', '2026-03-01'),
      t('w1', '2026-05-01', 'bwf'),
      t('b2', '2026-01-01', 'bat'),
      t('b3', '2025-11-01'),
      t('w2', '2025-08-01', 'bwf'),
    ])
    expect(groups.map((g) => [g.label, g.items.map((x) => x.id)])).toEqual([
      ['BAT 2026', ['b1', 'b2']],
      ['BAT 2025', ['b3']],
      ['BWF 2026', ['w1']],
      ['BWF 2025', ['w2']],
    ])
  })

  it('puts undated entries last within their provider', () => {
    const groups = groupOlderEvents([t('u'), t('b', '2025-01-01')])
    expect(groups.map((g) => g.label)).toEqual(['BAT 2025', 'BAT'])
  })

  it('is empty for no events', () => {
    expect(groupOlderEvents([])).toEqual([])
  })
})
