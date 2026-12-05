import { suggestionsFromHits } from '@/lib/usePlayerNameSuggestions'

describe('suggestionsFromHits', () => {
  it('turns BAT and BWF search hits into player suggestions, BAT first, without repeats', () => {
    expect(suggestionsFromHits(
      [{ name: 'Somchai Rakdee' }, { name: 'Somsak Dee' }],
      [{ name: 'SOMCHAI RAKDEE' }, { name: 'Som Lee' }],
    )).toEqual([
      { value: 'Somchai Rakdee', kind: 'player' },
      { value: 'Somsak Dee', kind: 'player' },
      { value: 'Som Lee', kind: 'player' },
    ])
  })

  it('skips blank or malformed hits', () => {
    expect(suggestionsFromHits([{ name: '  ' }, {} as { name: string }], null)).toEqual([])
  })
})
