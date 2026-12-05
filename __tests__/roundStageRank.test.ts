import { roundStageRank } from '@/lib/i18n'

const sortRounds = (rs: string[]) =>
  [...rs].sort((a, b) => roundStageRank(a) - roundStageRank(b))

describe('roundStageRank', () => {
  it('orders BWF short codes from earliest round to the final', () => {
    expect(sortRounds(['F', 'QF', 'R16', 'R64', 'SF', 'R32', 'R128']))
      .toEqual(['R128', 'R64', 'R32', 'R16', 'QF', 'SF', 'F'])
  })

  it('orders long names the same way', () => {
    expect(sortRounds(['Final', 'Semi final', 'Quarter final', 'Round of 16', 'Round of 32']))
      .toEqual(['Round of 32', 'Round of 16', 'Quarter final', 'Semi final', 'Final'])
  })

  it('treats "Round 1", "Round 2" as ordinal rounds before the quarter-finals', () => {
    expect(sortRounds(['QF', 'Round 2', 'Round 1'])).toEqual(['Round 1', 'Round 2', 'QF'])
  })

  it('puts group / unknown rounds first', () => {
    expect(sortRounds(['R16', 'Groups'])).toEqual(['Groups', 'R16'])
  })
})
