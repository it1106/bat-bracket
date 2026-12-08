import { buildUrlSearch, parseUrlState } from '@/lib/urlState'

describe('urlState', () => {
  it('parses empty search string to defaults', () => {
    expect(parseUrlState('')).toEqual({
      tournament: '',
      view: 'matches',
      day: '',
      draw: '',
      q: '',
      name: undefined,
    })
  })

  it('parses full tournament, view, day, draw, and query params', () => {
    expect(parseUrlState('?tournament=T1&view=bracket&draw=12&q=GRANULAR')).toEqual({
      tournament: 'T1',
      view: 'bracket',
      day: '',
      draw: '12',
      q: 'GRANULAR',
      name: undefined,
    })
  })

  it('falls back to matches for invalid view values', () => {
    expect(parseUrlState('?tournament=T1&view=invalid').view).toBe('matches')
  })

  it('round-trips scoreboard match links with a day', () => {
    const match = '["12","Girls Singles U17","QF",["101"],["202"]]'
    const search = buildUrlSearch({ tournament: 'T1', view: 'matches', day: '20261208', match })
    expect(parseUrlState(search)).toMatchObject({ tournament: 'T1', day: '20261208', match })
    expect(parseUrlState('?tournament=T1&match=ignored').match).toBeUndefined()
  })

  it('builds clean query strings omitting default matches view', () => {
    expect(buildUrlSearch({ tournament: 'T1', view: 'matches', day: '20261207' })).toBe(
      '?tournament=T1&day=20261207',
    )
    expect(buildUrlSearch({ tournament: 'T1', view: 'bracket', draw: '7', q: 'U17' })).toBe(
      '?tournament=T1&view=bracket&draw=7&q=U17',
    )
    expect(buildUrlSearch({ tournament: '', view: 'matches', q: '' })).toBe('')
  })
})
