jest.mock('../lib/bracket-cache', () => ({ fetchTournamentPlayerClubs: jest.fn(), hasPlayerRoster: jest.fn(), playerNameCache: new Map() }))
import { flipLastFirst } from '@/lib/openTournamentRoster'

describe('flipLastFirst', () => {
  it('turns the roster page\'s "Last, First" into "First Last"', () => {
    expect(flipLastFirst('อรุณจิตต์, เกรียงไกร')).toBe('เกรียงไกร อรุณจิตต์')
    expect(flipLastFirst('LEE, Ann')).toBe('Ann LEE')
  })
  it('leaves names without exactly one comma alone', () => {
    expect(flipLastFirst('Ann Lee')).toBeNull()
    expect(flipLastFirst('a, b, c')).toBeNull()
    expect(flipLastFirst(', Ann')).toBeNull()
  })
})
