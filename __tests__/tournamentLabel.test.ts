import { tournamentLabel } from '@/lib/tournamentLabel'

describe('tournamentLabel', () => {
  it('puts the start date in front of the name and level', () => {
    expect(tournamentLabel({ id: 'a', name: 'Open', level: 5, startDateIso: '2026-11-12' }, 'en'))
      .toBe('12 Nov · Open (L5)')
  })
  it('uses Thai month names in Thai', () => {
    expect(tournamentLabel({ id: 'a', name: 'Open', startDateIso: '2026-11-12' }, 'th'))
      .toBe('12 พ.ย. · Open')
  })
  it('leaves undated tournaments as before', () => {
    expect(tournamentLabel({ id: 'a', name: 'Open', level: 3 }, 'en')).toBe('Open (L3)')
  })
  it('ignores a malformed date', () => {
    expect(tournamentLabel({ id: 'a', name: 'Open', startDateIso: 'soon' }, 'en')).toBe('Open')
  })
})
