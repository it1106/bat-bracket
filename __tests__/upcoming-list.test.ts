jest.mock('../lib/upcoming/refresh', () => ({
  ...jest.requireActual('../lib/upcoming/refresh'), readUpcomingEvents: jest.fn(),
}))
jest.mock('../lib/tournament-meta', () => ({ readMeta: jest.fn(async (id: string) => (id === 'A' ? { level: 2 } : null)) }))
jest.mock('../lib/tournaments-txt-files', () => ({ readTournamentsTxt: () => '# deny-name อาวุโส' }))
import { eventCategory, listUpcomingEvents } from '@/lib/upcoming/list'
import { readUpcomingEvents } from '@/lib/upcoming/refresh'

test('levels are filled in and hidden tournaments left out', async () => {
  const e = (name: string, tournamentId: string | null, pageLevel: number | null) =>
    ({ name, tournamentId, pageLevel, category: 'Super 300', startDate: '2027-01-05', endDate: '2027-01-06', venue: '', url: name, deadline: null })
  ;(readUpcomingEvents as jest.Mock).mockReturnValue([e('Linked', 'A', 5), e('Unlinked', null, 5), e('Masters', null, null), e('กีฬาอาวุโสแห่งชาติ', null, 4)])
  expect((await listUpcomingEvents()).map(x => [x.name, x.level, x.category])).toEqual([['Linked', 2, null], ['Unlinked', 5, null], ['Masters', null, 'BWF']])
})

test.each([
  ['Super 300', 'BWF'], ['Super 500', 'BWF'], ['International Challenge', 'BWF'],
  ['Junior Inter', 'BWF Jr.'], ['Junior International Challenge', 'BWF Jr.'], ['Junior International Series', 'BWF Jr.'],
  ['คัดภาค', 'Others'], ['กีฬาหน่วยงานอื่นๆ', 'Others'],
])('%s is grouped as %s', (label, group) => expect(eventCategory(label)).toBe(group))
